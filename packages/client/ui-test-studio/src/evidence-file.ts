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
