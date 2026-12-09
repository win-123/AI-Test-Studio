import { mkdtemp, realpath, rm, symlink } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  JavaWorkspaceAuthorizationError,
  resolveAuthorizedJavaWorkspace,
} from '../src/java-analysis-host.js'

const roots: string[] = []

async function createWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ai-test-studio-java-host-'))
  const canonical = await realpath(root)
  roots.push(canonical)
  return canonical
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('resolveAuthorizedJavaWorkspace', () => {
  it('requires a workspace that was explicitly authorized', async () => {
    await expect(resolveAuthorizedJavaWorkspace(undefined))
      .rejects.toBeInstanceOf(JavaWorkspaceAuthorizationError)
    await expect(resolveAuthorizedJavaWorkspace(undefined))
      .rejects.toThrow('Authorize a project workspace before Java analysis.')
  })

  it('accepts the unchanged canonical non-root workspace directory', async () => {
    const root = await createWorkspace()
    await expect(resolveAuthorizedJavaWorkspace(root)).resolves.toBe(root)
  })

  it('rejects a workspace whose canonical path changed after authorization', async () => {
    if (process.platform === 'win32') return
    const root = await createWorkspace()
    const alias = path.join(os.tmpdir(), `ai-test-studio-java-alias-${process.pid}-${Date.now()}`)
    roots.push(alias)
    await symlink(root, alias, 'dir')
    await expect(resolveAuthorizedJavaWorkspace(alias))
      .rejects.toThrow('The authorized workspace path changed after authorization.')
  })

  it('rejects filesystem roots as project workspaces', async () => {
    const filesystemRoot = path.parse(process.cwd()).root
    await expect(resolveAuthorizedJavaWorkspace(filesystemRoot))
      .rejects.toThrow('The authorized workspace is no longer a valid non-root directory.')
  })

  it('rejects a workspace that was removed after authorization', async () => {
    const root = await createWorkspace()
    await rm(root, { recursive: true, force: true })
    await expect(resolveAuthorizedJavaWorkspace(root))
      .rejects.toThrow('The authorized workspace is no longer available.')
  })
})
