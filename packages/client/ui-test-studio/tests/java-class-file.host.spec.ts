import { mkdtemp, mkdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectJavaClassFile } from '@ai-test-studio/java-coverage'
import { handleJavaClassFileScanRequest, handleJavaClassFileVerificationRequest, scanAuthorizedJavaClassDirectory } from '../src/java-class-file-host.js'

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

function classFileWithRunMethod(): Uint8Array {
  return Uint8Array.from([
    0xca, 0xfe, 0xba, 0xbe, 0x00, 0x00, 0x00, 0x34,
    0x00, 0x07,
    0x01, 0x00, 0x01, 0x41,
    0x07, 0x00, 0x01,
    0x01, 0x00, 0x10,
    0x6a, 0x61, 0x76, 0x61, 0x2f, 0x6c, 0x61, 0x6e,
    0x67, 0x2f, 0x4f, 0x62, 0x6a, 0x65, 0x63, 0x74,
    0x07, 0x00, 0x03,
    0x01, 0x00, 0x03, 0x72, 0x75, 0x6e,
    0x01, 0x00, 0x03, 0x28, 0x29, 0x56,
    0x00, 0x21, 0x00, 0x02, 0x00, 0x04,
    0x00, 0x00, 0x00, 0x00,
    0x00, 0x01, 0x00, 0x01, 0x00, 0x05, 0x00, 0x06, 0x00, 0x00,
    0x00, 0x00,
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

describe('Java class-file scan HTTP route', () => {
  it('scans only an existing project workspace and returns class identities', async () => {
    const root = await workspace()
    await mkdir(path.join(root, 'target/classes'), { recursive: true })
    await writeFile(path.join(root, 'target/classes/A.class'), minimalClassFile())
    const response = await handleJavaClassFileScanRequest(new Request('http://localhost/api/test-studio/projects/java-class-files/scan', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'payments', relativeDirectory: 'target/classes' }),
    }), { getProject: id => id === 'payments' ? { id, workspacePath: root } : undefined })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      projectId: 'payments',
      classes: [{ path: 'A.class', internalName: 'java/lang/Object' }],
      diagnostics: [],
    })
  })

  it('rejects unknown projects, malformed input and unsupported methods', async () => {
    const root = await workspace()
    const deps = { getProject: (id: string) => id === 'payments' ? { id, workspacePath: root } : undefined }
    const missing = await handleJavaClassFileScanRequest(new Request('http://localhost/scan', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'missing', relativeDirectory: 'target/classes' }),
    }), deps)
    expect(missing.status).toBe(404)
    const malformed = await handleJavaClassFileScanRequest(new Request('http://localhost/scan', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}',
    }), deps)
    expect(malformed.status).toBe(400)
    const method = await handleJavaClassFileScanRequest(new Request('http://localhost/scan'), deps)
    expect(method.status).toBe(405)
  })
})

describe('Java class-file verification HTTP route', () => {
  it('compares report class IDs with the selected project build output', async () => {
    const root = await workspace()
    await mkdir(path.join(root, 'build/classes'), { recursive: true })
    await writeFile(path.join(root, 'build/classes/A.class'), minimalClassFile())
    const response = await handleJavaClassFileVerificationRequest(new Request('http://localhost/verify', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'payments', reportId: 'coverage-12345678-1234-1234-1234-123456789abc', relativeDirectory: 'build/classes' }),
    }), {
      getProject: id => id === 'payments' ? { id, workspacePath: root } : undefined,
      getReport: id => id === 'coverage-12345678-1234-1234-1234-123456789abc' ? {
        id, projectId: 'payments', reportFingerprint: 'a'.repeat(64),
        report: { reportName: 'test', packages: [{ name: 'java/lang', classes: [{
          name: 'java/lang/Object', classId: inspectJavaClassFile(minimalClassFile()).classId, sourceFile: 'Object.java',
          methods: [], lines: [], counters: [],
        }] }] },
      } as never : undefined,
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      reportFingerprint: 'a'.repeat(64),
      verificationLevel: 'bytecode-identity-only',
      sourceIdentity: 'unverified',
      summary: { matched: 1, mismatched: 0 },
      matches: [{ className: 'java/lang/Object', status: 'matched' }],
    })
  })

  it('correlates JaCoCo method name and descriptor with class-file signatures', async () => {
    const root = await workspace()
    await mkdir(path.join(root, 'build/classes'), { recursive: true })
    await writeFile(path.join(root, 'build/classes/A.class'), classFileWithRunMethod())
    const reportId = 'coverage-12345678-1234-1234-1234-123456789abc'
    const response = await handleJavaClassFileVerificationRequest(new Request('http://localhost/verify', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'payments', reportId, relativeDirectory: 'build/classes' }),
    }), {
      getProject: id => ({ id, workspacePath: root }),
      getReport: id => id === reportId ? {
        id, projectId: 'payments', reportFingerprint: 'c'.repeat(64),
        report: { reportName: 'test', packages: [{ name: 'java/lang', classes: [{
          name: 'java/lang/Object', classId: inspectJavaClassFile(classFileWithRunMethod()).classId,
          sourceFile: 'Object.java',
          methods: [
            { name: 'run', descriptor: '()V', firstLine: 12, counters: [] },
            { name: 'missing', descriptor: '()V', firstLine: 20, counters: [] },
          ],
          lines: [], counters: [],
        }] }] },
      } as never : undefined,
    })
    expect(response.status).toBe(200)
    const payload = await response.json() as { matches: Array<{ methods: Array<{ name: string; status: string; accessFlags: number | null }> }> }
    expect(payload.matches[0]?.methods).toEqual([
      { name: 'run', descriptor: '()V', firstLine: 12, status: 'matched', accessFlags: 0x0001, kind: 'method', isBridge: false, isSynthetic: false },
      { name: 'missing', descriptor: '()V', firstLine: 20, status: 'missing-method', accessFlags: null, kind: null, isBridge: null, isSynthetic: null },
    ])
  })

  it('changes the inventory fingerprint when class-file paths change', async () => {
    const root = await workspace()
    const build = path.join(root, 'build/classes')
    await mkdir(build, { recursive: true })
    const classPath = path.join(build, 'A.class')
    await writeFile(classPath, minimalClassFile())
    const reportId = 'coverage-12345678-1234-1234-1234-123456789abc'
    const request = () => handleJavaClassFileVerificationRequest(new Request('http://localhost/verify', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'payments', reportId, relativeDirectory: 'build/classes' }),
    }), {
      getProject: id => ({ id, workspacePath: root }),
      getReport: id => id === reportId ? {
        id, projectId: 'payments', reportFingerprint: 'b'.repeat(64),
        report: { reportName: 'test', packages: [{ name: 'java/lang', classes: [{
          name: 'java/lang/Object', classId: inspectJavaClassFile(minimalClassFile()).classId,
          sourceFile: 'Object.java', methods: [], lines: [], counters: [],
        }] }] },
      } as never : undefined,
    })
    const first = await (await request()).json() as { classInventoryFingerprint: string }
    await rename(classPath, path.join(build, 'Renamed.class'))
    const second = await (await request()).json() as { classInventoryFingerprint: string }
    expect(second.classInventoryFingerprint).not.toBe(first.classInventoryFingerprint)
  })

  it('does not allow a report from another project to be used', async () => {
    const root = await workspace()
    const response = await handleJavaClassFileVerificationRequest(new Request('http://localhost/verify', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ projectId: 'payments', reportId: 'coverage-12345678-1234-1234-1234-123456789abc', relativeDirectory: 'build/classes' }),
    }), {
      getProject: id => ({ id, workspacePath: root }),
      getReport: id => ({ id, projectId: 'other', report: { reportName: 'x', packages: [] } } as never),
    })
    expect(response.status).toBe(404)
  })
})
