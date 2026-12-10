import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { access, mkdir, realpath } from 'node:fs/promises';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { PerformanceEngine } from '@ai-test-studio/performance-engine';

const MAX_TIMEOUT_MS = 10 * 60_000;
const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const MAX_CAPTURE_BYTES = 2 * 1024 * 1024;
const SAFE_ENVIRONMENT_KEYS = new Set([
  'PATH', 'JAVA_HOME', 'JRE_HOME', 'HOME', 'USERPROFILE',
  'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'SystemRoot',
]);

export interface PerformanceProcessOptions {
  engine: PerformanceEngine;
  /** Caller-generated stable run id for cancellation and result lookup. */
  id?: string;
  /** Explicitly selected executable path returned by runtime setup. */
  executablePath: string;
  workspaceRoot: string;
  scriptPath: string;
  signal: AbortSignal;
  timeoutMs?: number;
  /** Only non-secret runtime configuration; values are never included in results. */
  environment?: Record<string, string>;
  /** Receives bounded, already-sanitized output chunks while the child is running. */
  onOutput?: (event: { stream: 'stdout' | 'stderr'; text: string; at: string }) => void;
}

export interface PerformanceProcessResult {
  id: string;
  engine: PerformanceEngine;
  status: 'passed' | 'failed' | 'cancelled' | 'error';
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  outputTruncated: boolean;
  artifacts: { summaryPath?: string; resultsPath?: string; logPath?: string };
  message: string;
}

function within(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel !== '' && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}

function safeOutput(value: string): string {
  return value
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/g, '$1?[REDACTED]')
    .replace(/(authorization\s*[:=]\s*)([^\s,;]+)/ig, '$1[REDACTED]')
    .slice(0, MAX_CAPTURE_BYTES);
}

function makeArguments(engine: PerformanceEngine, scriptPath: string, artifactDirectory: string): { args: string[]; artifacts: PerformanceProcessResult['artifacts'] } {
  if (engine === 'k6') {
    const summary = resolve(artifactDirectory, 'summary.json');
    return {
      args: ['run', '--summary-export', summary, scriptPath],
      artifacts: { summaryPath: summary },
    };
  }
  const results = resolve(artifactDirectory, 'results.jtl');
  const log = resolve(artifactDirectory, 'jmeter.log');
  return {
    args: ['-n', '-t', scriptPath, '-l', results, '-j', log],
    artifacts: { resultsPath: results, logPath: log },
  };
}

/**
 * Runs a reviewed performance script in the Host process.
 * No shell, command-string interpolation, package installation or target discovery is used.
 * Callers must enforce the Host-owned origin and load policy before invoking this adapter.
 */
export async function runPerformanceProcess(options: PerformanceProcessOptions): Promise<PerformanceProcessResult> {
  const id = options.id ?? 'perf-' + randomUUID();
  const startedAt = new Date().toISOString();
  const started = Date.now();
  const finish = (status: PerformanceProcessResult['status'], exitCode: number | null, stdout: string, stderr: string,
    outputTruncated: boolean, artifacts: PerformanceProcessResult['artifacts'], message: string): PerformanceProcessResult => ({
    id, engine: options.engine, status, startedAt, finishedAt: new Date().toISOString(),
    durationMs: Date.now() - started, exitCode,
    stdout: safeOutput(stdout), stderr: safeOutput(stderr), outputTruncated, artifacts, message,
  });

  if (options.signal.aborted) return finish('cancelled', null, '', '', false, {}, 'Performance run cancelled before process start.');
  if (!isAbsolute(options.executablePath)) return finish('error', null, '', '', false, {}, 'Runtime executable must be an absolute, user-approved path.');
  if (options.engine === 'jmeter' && options.executablePath.toLowerCase().endsWith('.bat')) {
    return finish('error', null, '', '', false, {}, 'Windows JMeter batch launchers are not supported because execution must not invoke a command shell.');
  }

  let root: string;
  let executable: string;
  let script: string;
  let artifactDirectory: string;
  try {
    root = await realpath(options.workspaceRoot);
    executable = await realpath(options.executablePath);
    script = await realpath(options.scriptPath);
    if (!within(root, script)) throw new Error('Performance script must be inside the selected workspace.');
    await access(executable, constants.X_OK);
    const scriptExtension = options.engine === 'k6' ? '.js' : '.jmx';
    if (!script.toLowerCase().endsWith(scriptExtension)) throw new Error(`Expected a ${scriptExtension} performance script.`);
    artifactDirectory = resolve(root, '.ai-test-studio', 'artifacts', 'performance', id);
    await mkdir(artifactDirectory, { recursive: true });
    const actual = await realpath(artifactDirectory);
    if (!within(root, actual)) throw new Error('Performance artifact directory escaped the selected workspace.');
    artifactDirectory = actual;
  } catch (error) {
    return finish('error', null, '', '', false, {}, error instanceof Error ? error.message : 'Unable to prepare performance execution.');
  }

  const { args, artifacts } = makeArguments(options.engine, script, artifactDirectory);
  const timeoutMs = Math.min(Math.max(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, 1000), MAX_TIMEOUT_MS);
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(options.environment ?? {})) {
    if (SAFE_ENVIRONMENT_KEYS.has(key) && typeof value === 'string' && !value.includes('\0')) env[key] = value;
  }
  env.PATH = options.environment?.PATH ?? process.env.PATH ?? '';
  if (process.platform === 'win32') env.SystemRoot = options.environment?.SystemRoot ?? process.env.SystemRoot;

  return await new Promise<PerformanceProcessResult>((resolveResult) => {
    let stdout = '';
    let stderr = '';
    let capturedBytes = 0;
    let outputTruncated = false;
    let settled = false;
    let timedOut = false;
    let cancelled = false;
    const child = spawn(executable, args, {
      cwd: root, env, shell: false, windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const append = (current: string, chunk: Buffer): string => {
      const remaining = Math.max(0, MAX_CAPTURE_BYTES - capturedBytes);
      const accepted = chunk.subarray(0, remaining);
      capturedBytes += accepted.length;
      if (accepted.length < chunk.length) outputTruncated = true;
      return current + accepted.toString('utf8');
    };
    const emit = (stream: 'stdout' | 'stderr', chunk: Buffer) => {
      const text = chunk.toString('utf8').slice(0, MAX_CAPTURE_BYTES);
      try { options.onOutput?.({ stream, text: safeOutput(text), at: new Date().toISOString() }); } catch { /* Logging must never interrupt the child process. */ }
    };
    child.stdout.on('data', (chunk: Buffer) => { stdout = append(stdout, chunk); emit('stdout', chunk); });
    child.stderr.on('data', (chunk: Buffer) => { stderr = append(stderr, chunk); emit('stderr', chunk); });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    const onAbort = () => {
      cancelled = true;
      child.kill();
    };
    options.signal.addEventListener('abort', onAbort, { once: true });
    if (options.signal.aborted) onAbort();
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
      resolveResult(finish('error', null, stdout, stderr, outputTruncated, artifacts, error.message));
    });
    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      options.signal.removeEventListener('abort', onAbort);
      if (cancelled) resolveResult(finish('cancelled', code, stdout, stderr, outputTruncated, artifacts, 'Performance run cancelled.'));
      else if (timedOut) resolveResult(finish('error', code, stdout, stderr, outputTruncated, artifacts, 'Performance run exceeded its execution timeout.'));
      else if (code === 0) resolveResult(finish('passed', code, stdout, stderr, outputTruncated, artifacts, 'Performance process completed successfully.'));
      else resolveResult(finish('failed', code, stdout, stderr, outputTruncated, artifacts, `Performance process exited with code ${String(code)}.`));
    });
  });
}
