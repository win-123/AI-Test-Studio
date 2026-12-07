import { mkdtempSync, writeFileSync, chmodSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { detectPerformanceRuntimes } from '../src/runtime.js';

const temporaryDirectories: string[] = [];

function createExecutable(name: string, content: string): string {
  const directory = mkdtempSync(join(tmpdir(), 'ai-test-studio-runtime-'));
  temporaryDirectories.push(directory);
  const executable = join(directory, name);
  writeFileSync(executable, content, 'utf8');
  chmodSync(executable, 0o755);
  return directory;
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe('performance runtime detection', () => {
  it('verifies k6 using a fixed version argument without shell execution', () => {
    const pathValue = createExecutable('k6', '#!/bin/sh\nprintf "k6 v0.55.0\\n"\n');
    const [k6, jmeter] = detectPerformanceRuntimes({ platform: 'darwin', pathValue });
    if (!k6 || !jmeter) throw new Error('Runtime detection must return both engine statuses.');
    expect(k6).toMatchObject({ engine: 'k6', available: true, verification: 'verified', version: 'k6 v0.55.0' });
    expect(jmeter).toMatchObject({ engine: 'jmeter', available: false, verification: 'unavailable' });
  });

  it('does not invoke Windows batch launchers through a shell', () => {
    const pathValue = createExecutable('jmeter.bat', '@echo off\necho Apache JMeter 5.6.3\n');
    const [, jmeter] = detectPerformanceRuntimes({ platform: 'win32', pathValue });
    if (!jmeter) throw new Error('Runtime detection must return a JMeter status.');
    expect(jmeter).toMatchObject({ engine: 'jmeter', available: true, verification: 'not_verified' });
  });

  it('reports missing tools without attempting installation', () => {
    const [k6, jmeter] = detectPerformanceRuntimes({ platform: 'darwin', pathValue: '' });
    if (!k6 || !jmeter) throw new Error('Runtime detection must return both engine statuses.');
    expect(k6.available).toBe(false);
    expect(jmeter.available).toBe(false);
  });
});
