import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { runPerformanceProcess } from '../src/performance-process.js';

const directories: string[] = [];
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'ai-test-performance-'));
  directories.push(root);
  const script = join(root, 'scenario.js');
  writeFileSync(script, 'export default function () {}', 'utf8');
  const executable = join(root, 'fake-k6');
  writeFileSync(executable, '#!/bin/sh\nprintf "run completed\\n"\nprintf "Authorization: bearer-secret\\n" >&2\n', 'utf8');
  chmodSync(executable, 0o755);
  return { root, script, executable };
}
afterEach(() => { for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true }); });

describe('performance process runner', () => {
  it.skipIf(process.platform === 'win32')('runs k6 without a shell and redacts credentials', async () => {
    const { root, script, executable } = fixture();
    const outputEvents: Array<{ stream: string; text: string }> = []
    const result = await runPerformanceProcess({ engine: 'k6', executablePath: executable, workspaceRoot: root, scriptPath: script, signal: new AbortController().signal, onOutput: event => outputEvents.push(event) });
    expect(result).toMatchObject({ status: 'passed', exitCode: 0, engine: 'k6' });
    expect(outputEvents.some(event => event.stream === 'stdout' && event.text.includes('run completed'))).toBe(true)
    expect(outputEvents.some(event => event.text.includes('bearer-secret'))).toBe(false)
    expect(result.stdout).toContain('run completed');
    expect(result.stderr).not.toContain('bearer-secret');
    expect(result.artifacts.summaryPath).toContain('.ai-test-studio/artifacts/performance/');
  });
  it.skipIf(process.platform === 'win32')('rejects scripts outside the selected workspace', async () => {
    const { root, executable } = fixture();
    const outside = mkdtempSync(join(tmpdir(), 'ai-test-outside-'));
    directories.push(outside);
    const script = join(outside, 'outside.js');
    writeFileSync(script, '', 'utf8');
    const result = await runPerformanceProcess({ engine: 'k6', executablePath: executable, workspaceRoot: root, scriptPath: script, signal: new AbortController().signal });
    expect(result.status).toBe('error');
    expect(result.message).toContain('inside the selected workspace');
  });
  it('does not start a process when already cancelled', async () => {
    const { root, script, executable } = fixture();
    const controller = new AbortController();
    controller.abort();
    const result = await runPerformanceProcess({ engine: 'k6', executablePath: executable, workspaceRoot: root, scriptPath: script, signal: controller.signal });
    expect(result.status).toBe('cancelled');
    expect(result.exitCode).toBeNull();
  });
});
