import { createHash } from 'node:crypto'

/** Stable digest of the exact selected workspace-relative Java source bytes. */
export function createJavaSourceFingerprint(
  sources: readonly { path: string; content: string }[],
): string {
  const hash = createHash('sha256')
  for (const source of [...sources].sort((a, b) => a.path.localeCompare(b.path))) {
    const path = Buffer.from(source.path, 'utf8')
    const content = Buffer.from(source.content, 'utf8')
    const pathLength = Buffer.allocUnsafe(4)
    const contentLength = Buffer.allocUnsafe(8)
    pathLength.writeUInt32BE(path.byteLength)
    contentLength.writeBigUInt64BE(BigInt(content.byteLength))
    hash.update(pathLength).update(path).update(contentLength).update(content)
  }
  return hash.digest('hex')
}
