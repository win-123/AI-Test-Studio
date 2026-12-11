import { open, realpath } from 'node:fs/promises';
import path from 'node:path';
import type { JavaSourceDiagnostic, JavaSourceFile, JavaSourceWorkspaceOptions, JavaSourceWorkspaceResult } from './types.js';

const DEFAULTS = {
  maxFiles: 5_000,
  maxFileBytes: 1_048_576,
  maxTotalBytes: 20 * 1_048_576,
} as const;

function isWithinRoot(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function normalizeRelativePath(input: string): string | null {
  if (input.length === 0 || input.includes('\0')) return null;
  const normalized = input.replaceAll('\\', '/');
  if (normalized.startsWith('/') || /^[A-Za-z]:/.test(normalized)) return null;
  const segments = normalized.split('/');
  if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) return null;
  if (segments.at(-1)?.toLowerCase().endsWith('.java') !== true) return null;
  return segments.join('/');
}

/**
 * Reads only explicitly selected Java files from an authorized workspace.
 * Real paths are checked after symlink resolution; source code is never executed.
 */
export async function loadJavaSourceWorkspace(
  workspaceRoot: string,
  selectedPaths: readonly string[],
  options: JavaSourceWorkspaceOptions = {},
): Promise<JavaSourceWorkspaceResult> {
  const limits = {
    maxFiles: options.maxFiles ?? DEFAULTS.maxFiles,
    maxFileBytes: options.maxFileBytes ?? DEFAULTS.maxFileBytes,
    maxTotalBytes: options.maxTotalBytes ?? DEFAULTS.maxTotalBytes,
  };
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) {
      throw new RangeError(`${name} must be a positive safe integer`);
    }
  }

  const root = await realpath(workspaceRoot);
  const diagnostics: JavaSourceDiagnostic[] = [];
  const sources: JavaSourceFile[] = [];
  const seen = new Set<string>();
  let totalBytes = 0;

  if (selectedPaths.length > limits.maxFiles) {
    diagnostics.push({
      code: 'FILE_COUNT_LIMIT',
      path: null,
      message: `Selected ${selectedPaths.length} files; limit is ${limits.maxFiles}`,
    });
  }

  // Validate in caller-supplied order so diagnostics are stable and duplicate
  // selections are reported against the later occurrence, not reordered paths.
  for (const selectedPath of selectedPaths.slice(0, limits.maxFiles)) {
    const relativePath = normalizeRelativePath(selectedPath);
    if (!relativePath) {
      diagnostics.push({
        code: 'INVALID_RELATIVE_PATH',
        path: selectedPath,
        message: 'Only normalized workspace-relative .java paths are accepted',
      });
      continue;
    }
    if (seen.has(relativePath)) {
      diagnostics.push({
        code: 'DUPLICATE_PATH',
        path: relativePath,
        message: 'The same normalized source path was selected more than once',
      });
      continue;
    }
    seen.add(relativePath);

    const candidate = path.resolve(root, ...relativePath.split('/'));
    try {
      const resolved = await realpath(candidate);
      if (!isWithinRoot(root, resolved)) {
        diagnostics.push({
          code: 'PATH_OUTSIDE_WORKSPACE',
          path: relativePath,
          message: 'Resolved source path escapes the authorized workspace',
        });
        continue;
      }

      const handle = await open(resolved, 'r');
      try {
        const metadata = await handle.stat();
        if (!metadata.isFile()) {
          diagnostics.push({
            code: 'NOT_A_FILE',
            path: relativePath,
            message: 'Selected source path is not a regular file',
          });
          continue;
        }
        if (metadata.size > limits.maxFileBytes) {
          diagnostics.push({
            code: 'FILE_SIZE_LIMIT',
            path: relativePath,
            message: `File is ${metadata.size} bytes; per-file limit is ${limits.maxFileBytes}`,
          });
          continue;
        }
        const remainingBytes = limits.maxTotalBytes - totalBytes;
        if (metadata.size > remainingBytes) {
          diagnostics.push({
            code: 'TOTAL_SIZE_LIMIT',
            path: relativePath,
            message: `Workspace source limit of ${limits.maxTotalBytes} bytes would be exceeded`,
          });
          break;
        }

        // Read in bounded chunks and allow one extra byte to detect a file that
        // grows after stat(), without ever buffering beyond the configured limit.
        const allowedBytes = Math.min(limits.maxFileBytes, remainingBytes);
        const chunks: Buffer[] = [];
        let byteLength = 0;
        let exceededLimit = false;
        while (byteLength <= allowedBytes) {
          const chunk = Buffer.allocUnsafe(Math.min(64 * 1_024, allowedBytes - byteLength + 1));
          const { bytesRead } = await handle.read(chunk, 0, chunk.byteLength, null);
          if (bytesRead === 0) break;
          byteLength += bytesRead;
          if (byteLength > allowedBytes) {
            exceededLimit = true;
            break;
          }
          chunks.push(Buffer.from(chunk.subarray(0, bytesRead)));
        }
        if (exceededLimit) {
          const isFileLimit = limits.maxFileBytes <= remainingBytes;
          diagnostics.push({
            code: isFileLimit ? 'FILE_SIZE_LIMIT' : 'TOTAL_SIZE_LIMIT',
            path: relativePath,
            message: isFileLimit
              ? `File grew beyond the per-file limit of ${limits.maxFileBytes} bytes while being read`
              : `Workspace source limit of ${limits.maxTotalBytes} bytes would be exceeded`,
          });
          if (!isFileLimit) break;
          continue;
        }

        const bytes = Buffer.concat(chunks, byteLength);
        let sourceText: string;
        try {
          sourceText = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
        } catch {
          diagnostics.push({
            code: 'INVALID_UTF8',
            path: relativePath,
            message: 'Java source is not valid UTF-8',
          });
          continue;
        }
        totalBytes += bytes.byteLength;
        sources.push({ path: relativePath, content: sourceText, byteLength: bytes.byteLength });
      } finally {
        await handle.close();
      }
    } catch (error) {
      diagnostics.push({
        code: 'READ_FAILED',
        path: relativePath,
        message: error instanceof Error ? error.message : 'Unable to read selected source file',
      });
    }
  }

  sources.sort((a, b) => a.path.localeCompare(b.path));
  return { workspaceRoot: root, sources, diagnostics, totalBytes };
}
