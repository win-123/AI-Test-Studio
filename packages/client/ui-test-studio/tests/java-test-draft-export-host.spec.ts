import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { handleJavaTestDraftExportRequest } from '../src/java-test-draft-export-host.js'

const roots: string[] = []
async function workspace(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'ai-test-studio-java-export-'))
  roots.push(root)
  return root
}

function post(body: unknown): Request {
  return new Request('http://localhost/api/test-studio/java/test-drafts/export', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
}

describe('Java test draft workspace export', () => {
  afterEach(async () => {
    await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
  })

  it('writes generated Java drafts under the authorized workspace and returns traceable paths', async () => {
    const root = await workspace()
    const response = await handleJavaTestDraftExportRequest(post({
      projectId: 'project-1', drafts: [{ fileName: 'PaymentsRefundGeneratedTest.java', source: 'class PaymentsRefundGeneratedTest {}\\n' }],
    }), { getProject: id => id === 'project-1' ? { id, workspacePath: root } : undefined, createExportId: () => 'export-12345678' })
    expect(response.status).toBe(200)
    const result = await response.json() as { directory: string; files: Array<{ fileName: string; path: string; bytes: number }>; status: string }
    expect(result.status).toBe('exported-for-review')
    expect(result.directory).toContain('.ai-test-studio/artifacts/java-test-drafts/export-12345678')
    expect(result.files).toHaveLength(1)
    expect(result.files[0]?.path).toBe(result.directory + '/PaymentsRefundGeneratedTest.java')
    expect(await readFile(join(root, result.files[0]!.path), 'utf8')).toBe('class PaymentsRefundGeneratedTest {}\\n')
  })

  it('requires an authorized workspace and rejects traversal or duplicate filenames', async () => {
    const noWorkspace = await handleJavaTestDraftExportRequest(post({ projectId: 'project-1', drafts: [{ fileName: 'PaymentsRefundGeneratedTest.java', source: 'class Test {}' }] }), { getProject: id => ({ id }) })
    expect(noWorkspace.status).toBe(409)
    const root = await workspace()
    const traversal = await handleJavaTestDraftExportRequest(post({ projectId: 'project-1', drafts: [{ fileName: '../EscapeGeneratedTest.java', source: 'class Escape {}' }] }), { getProject: id => ({ id, workspacePath: root }) })
    expect(traversal.status).toBe(400)
    const duplicate = await handleJavaTestDraftExportRequest(post({ projectId: 'project-1', drafts: [{ fileName: 'SameGeneratedTest.java', source: 'class Same {}' }, { fileName: 'SameGeneratedTest.java', source: 'class Same {}' }] }), { getProject: id => ({ id, workspacePath: root }) })
    expect(duplicate.status).toBe(400)
  })

  it('does not overwrite an existing draft artifact', async () => {
    const root = await workspace()
    const dependencies = { getProject: (id: string) => ({ id, workspacePath: root }), createExportId: () => 'export-87654321' }
    const body = { projectId: 'project-1', drafts: [{ fileName: 'PaymentsRefundGeneratedTest.java', source: 'class PaymentsRefundGeneratedTest {}' }] }
    expect((await handleJavaTestDraftExportRequest(post(body), dependencies)).status).toBe(200)
    expect((await handleJavaTestDraftExportRequest(post(body), dependencies)).status).toBe(409)
  })

  it('rejects oversized source and unsupported methods', async () => {
    const root = await workspace()
    const oversized = await handleJavaTestDraftExportRequest(post({ projectId: 'project-1', drafts: [{ fileName: 'LargeGeneratedTest.java', source: 'x'.repeat(256 * 1024 + 1) }] }), { getProject: id => ({ id, workspacePath: root }) })
    expect(oversized.status).toBe(413)
    const get = await handleJavaTestDraftExportRequest(new Request('http://localhost/export'), { getProject: id => ({ id, workspacePath: root }) })
    expect(get.status).toBe(405)
  })
})