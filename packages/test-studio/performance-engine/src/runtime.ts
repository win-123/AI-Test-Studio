import { constants } from 'node:fs';
import { accessSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { spawnSync } from 'node:child_process';

export type RuntimeVerification = 'verified' | 'not_verified' | 'unavailable';

export interface PerformanceRuntimeStatus {
  engine: 'k6' | 'jmeter';
  available: boolean;
  executablePath?: string;
  version?: string;
  verification: RuntimeVerification;
  message: string;
}

export interface RuntimeDetectionOptions {
  platform?: NodeJS.Platform;
  pathValue?: string;
  timeoutMs?: number;
}

const ENGINE_CANDIDATES: Record<'k6' | 'jmeter', Record<string, string[]>> = {
  k6: {
    win32: ['k6.exe'],
    default: ['k6'],
  },
  jmeter: {
    win32: ['jmeter.exe', 'jmeter.bat'],
    default: ['jmeter'],
  },
};

function findExecutable(
  engine: 'k6' | 'jmeter',
  platform: NodeJS.Platform,
  pathValue: string,
): string | undefined {
  const candidates = ENGINE_CANDIDATES[engine][platform] ?? ENGINE_CANDIDATES[engine].default!;
  for (const directory of pathValue.split(delimiter).filter(Boolean)) {
    for (const name of candidates) {
      const candidate = join(directory, name);
      try {
        accessSync(candidate, platform === 'win32' ? constants.F_OK : constants.X_OK);
        return candidate;
      } catch {
        // Continue searching PATH entries; no command is executed during lookup.
      }
    }
  }
  return undefined;
}

/**
 * Detects installed load-test tools without installing anything or contacting a target.
 * Only fixed version arguments are executed, with shell execution disabled.
 */
export function detectPerformanceRuntimes(options: RuntimeDetectionOptions = {}): PerformanceRuntimeStatus[] {
  const platform = options.platform ?? process.platform;
  const pathValue = options.pathValue ?? process.env.PATH ?? '';
  const timeout = Math.min(Math.max(options.timeoutMs ?? 5000, 250), 10000);

  return (['k6', 'jmeter'] as const).map((engine) => {
    const executablePath = findExecutable(engine, platform, pathValue);
    if (!executablePath) {
      return {
        engine,
        available: false,
        verification: 'unavailable',
        message: `${engine} was not found on PATH. Install it separately or configure its location.`,
      };
    }

    // Windows batch files require a command shell. Do not invoke them through a shell.
    if (platform === 'win32' && executablePath.toLowerCase().endsWith('.bat')) {
      return {
        engine,
        available: true,
        executablePath,
        verification: 'not_verified',
        message: 'Found the JMeter batch launcher. Version verification is skipped to avoid shell execution.',
      };
    }

    const result = spawnSync(executablePath, ['--version'], {
      encoding: 'utf8',
      timeout,
      maxBuffer: 64 * 1024,
      windowsHide: true,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { PATH: pathValue, ...(platform === 'win32' && process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}) },
    });
    const output = [result.stdout, result.stderr].filter(Boolean).join('\n').trim();
    if (result.error || result.status !== 0) {
      return {
        engine,
        available: true,
        executablePath,
        verification: 'not_verified',
        message: result.error?.message ?? `The ${engine} version command exited with status ${result.status}.`,
      };
    }
    return {
      engine,
      available: true,
      executablePath,
      ...(output.split(/\r?\n/)[0] ? { version: output.split(/\r?\n/)[0]!.slice(0, 200) } : {}),
      verification: 'verified',
      message: output.split(/\r?\n/)[0]?.slice(0, 200) || 'Runtime detected.',
    };
  });
}
