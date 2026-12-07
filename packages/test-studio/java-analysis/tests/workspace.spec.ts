import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadJavaSourceWorkspace } from '../src/workspace.js';

const roots: string[] = [];

async function createWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ai-test-studio-java-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('loadJavaSourceWorkspace', () => {
  it('loads explicitly selected Java files in deterministic path order', async () => {
    const root = await createWorkspace();
    await mkdir(path.join(root, 'src', 'b'), { recursive: true });
    await mkdir(path.join(root, 'src', 'a'), { recursive: true });
    await writeFile(path.join(root, 'src', 'b', 'B.java'), 'package b; class B {}');
    await writeFile(path.join(root, 'src', 'a', 'A.java'), 'package a; class A {}');

    const result = await loadJavaSourceWorkspace(root, ['src/b/B.java', 'src/a/A.java']);
    expect(result.sources.map((source) => source.path)).toEqual(['src/a/A.java', 'src/b/B.java']);
    expect(result.totalBytes).toBe(Buffer.byteLength('package a; class A {}package b; class B {}'));
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects absolute paths, traversal, non-Java files and duplicate normalized paths', async () => {
    const root = await createWorkspace();
    await writeFile(path.join(root, 'A.java'), 'class A {}');

    const result = await loadJavaSourceWorkspace(root, [
      '/etc/passwd',
      '../outside.java',
      'A.txt',
      'A.java',
      'A.java',
    ]);
    expect(result.sources).toHaveLength(1);
    expect(result.diagnostics.map((item) => item.code)).toEqual([
      'INVALID_RELATIVE_PATH',
      'INVALID_RELATIVE_PATH',
      'INVALID_RELATIVE_PATH',
      'DUPLICATE_PATH',
    ]);
  });

  it.skipIf(process.platform === 'win32')('rejects a symlink whose real target escapes the workspace', async () => {
    const root = await createWorkspace();
    const outside = await createWorkspace();
    await writeFile(path.join(outside, 'Secret.java'), 'class Secret {}');
    await symlink(path.join(outside, 'Secret.java'), path.join(root, 'Secret.java'));

    const result = await loadJavaSourceWorkspace(root, ['Secret.java']);
    expect(result.sources).toHaveLength(0);
    expect(result.diagnostics[0]?.code).toBe('PATH_OUTSIDE_WORKSPACE');
  });

  it('enforces per-file, total-byte and file-count limits', async () => {
    const root = await createWorkspace();
    await writeFile(path.join(root, 'A.java'), 'class A {}');
    await writeFile(path.join(root, 'B.java'), 'class B {}');

    const perFile = await loadJavaSourceWorkspace(root, ['A.java'], { maxFileBytes: 2 });
    expect(perFile.diagnostics[0]?.code).toBe('FILE_SIZE_LIMIT');

    const total = await loadJavaSourceWorkspace(root, ['A.java', 'B.java'], { maxTotalBytes: 4 });
    expect(total.diagnostics[0]?.code).toBe('TOTAL_SIZE_LIMIT');
    expect(total.sources).toHaveLength(0);

    const count = await loadJavaSourceWorkspace(root, ['A.java', 'B.java'], { maxFiles: 1 });
    expect(count.diagnostics[0]?.code).toBe('FILE_COUNT_LIMIT');
    expect(count.sources).toHaveLength(1);
  });

  it('rejects invalid UTF-8 without exposing partial text', async () => {
    const root = await createWorkspace();
    await writeFile(path.join(root, 'Broken.java'), Buffer.from([0xc3, 0x28]));

    const result = await loadJavaSourceWorkspace(root, ['Broken.java']);
    expect(result.sources).toHaveLength(0);
    expect(result.diagnostics[0]?.code).toBe('INVALID_UTF8');
  });

  it('validates resource limits before reading files', async () => {
    const root = await createWorkspace();
    await expect(loadJavaSourceWorkspace(root, [], { maxFiles: 0 })).rejects.toThrow(/positive safe integer/);
  });
});
