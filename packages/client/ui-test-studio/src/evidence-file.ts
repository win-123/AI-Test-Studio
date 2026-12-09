import type { FileHandle } from 'node:fs/promises'

/**
 * Read at most maxBytes + 1 bytes from an already-validated file handle.
 * The extra byte detects a file that grew after its initial stat() check.
 */
export async function readBoundedEvidence(handle: Pick<FileHandle, 'read'>, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let bytesRead = 0
  while (bytesRead <= maxBytes) {
    const chunk = Buffer.alloc(Math.min(64 * 1024, maxBytes + 1 - bytesRead))
    const result = await handle.read(chunk, 0, chunk.length, bytesRead)
    if (result.bytesRead === 0) break
    chunks.push(chunk.subarray(0, result.bytesRead))
    bytesRead += result.bytesRead
  }
  return Buffer.concat(chunks, bytesRead)
}

/**
 * Return undefined when the runtime cannot guarantee no-follow opens.
 * In particular, Node.js does not expose O_NOFOLLOW on Windows.
 *
 * A future Windows adapter must use one native handle for validation and reading:
 * open with CreateFileW + FILE_FLAG_OPEN_REPARSE_POINT, reject
 * FILE_ATTRIBUTE_REPARSE_POINT via GetFileInformationByHandleEx(FileAttributeTagInfo),
 * and verify GetFinalPathNameByHandleW stays beneath the canonical workspace root.
 * The same handle must back the size check and bounded reads. A path-only attribute
 * check followed by fs.open() is not an acceptable substitute because it reintroduces
 * a path-swap race. Until that adapter is shipped and covered by Windows tests, keep
 * the evidence route fail-closed rather than dropping the no-follow guarantee.
 */
export function getEvidenceOpenFlags(readOnlyFlag: number, noFollowFlag: number | undefined): number | undefined {
  if (noFollowFlag === undefined) return undefined
  return readOnlyFlag | noFollowFlag
}
