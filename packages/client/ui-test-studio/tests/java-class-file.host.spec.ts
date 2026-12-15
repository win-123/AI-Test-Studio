import { mkdtemp, mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { scanAuthorizedJavaClassDirectory } from '../src/java-class-file-host.js'

const roots: string[] = []
async function workspace(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ai-test-studio-class-scan-'))
  const canonical = await realpath(root)
  roots.push(canonical)
  return canonical
}
afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

function minimalClassFile(): Uint8Array {
  return Uint8Array.from([
    0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x34,
    0x00, 0x05, 0x01, 0x00, 0x01, 0x41, 0x07, 0x00, 0x01,
    0x01, 0x00, 0x10, 0x6a, 0x61, 0x76, 0x61, 0x2f, 0x6c,
    0x61, 0x6e, 0x67, 0x2f, 0x4f, 0x62, 0x6a, 0x65, 0x63,
    0x74, 0x07, 0x00, 0x03, 0x00, 0x21, 0x00, 0x04, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
  ])
}

describe('scanAuthorizedJavaClassDirectory', () => {
  it('scans nested class files and returns class identity plus SHA-256', async () => {
    const root = await workspace()
    await mkdir(path.join(root, 'build/classes/demo'), { recursive: true })
    await writeFile(path.join(root, 'build/classes/demo/A.class'), minimalClassFile())
    await writeFile(path.join(root, 'build/classes/notes.txt'), 'not a class')
    const result = await scanAuthorizedJavaClassDirectory(root, 'build/classes')
    expect(result.classes).toHaveLength(1)
    expect(result.classes[0]).toMatchObject({ path: 'demo/A.class', internalName: 'java/lang/Object' })
    expect(result.classes[0]?.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(result.totalBytes).toBe(minimalClassFile().byteLength)
    expect(result.diagnostics).toEqual([])
  })

  it('rejects absolute, traversal and symlink build directories', async () => {
    const root = await workspace()
    await expect(scanAuthorizedJavaClassDirectory(root, '../outside')).rejects.toThrow()
    await expect(scanAuthorizedJavaClassDirectory(root, path.resolve(root, 'build'))).rejects.toThrow()
    if (process.platform !== 'win32') {
      const outside = await workspace()
      await symlink(outside, path.join(root, 'linked-build'), 'dir')
      await expect(scanAuthorizedJavaClassDirectory(root, 'linked-build')).rejects.toThrow()
    }
  })

  it('does not follow symbolic links found inside a build output directory', async () => {
    if (process.platform === 'win32') return
    const root = await workspace()
    const outside = await workspace()
    await mkdir(path.join(root, 'build'), { recursive: true })
    await writeFile(path.join(outside, 'Escape.class'), minimalClassFile())
    await symlink(outside, path.join(root, 'build', 'linked'), 'dir')
    const result = await scanAuthorizedJavaClassDirectory(root, 'build')
    expect(result.classes).toEqual([])
    expect(result.diagnostics).toContainEqual({ path: 'linked', reason: 'Symbolic links are not followed.' })
  })

  it('requires the previously authorized canonical workspace', async () => {
    await expect(scanAuthorizedJavaClassDirectory(undefined, 'build')).rejects.toThrow(/Authorize a project workspace/)
  })
})
