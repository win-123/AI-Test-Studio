import { realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'

/** An authorization boundary that must be reselected before analysis can continue. */
export class JavaWorkspaceAuthorizationError extends Error {
  readonly status = 409

  constructor(message: string) {
    super(message)
    this.name = 'JavaWorkspaceAuthorizationError'
  }
}

/** Resolve and revalidate the canonical, previously authorized project workspace. */
export async function resolveAuthorizedJavaWorkspace(workspacePath: string | undefined): Promise<string> {
  if (!workspacePath) {
    throw new JavaWorkspaceAuthorizationError('Authorize a project workspace before Java analysis.')
  }

  let canonicalPath: string
  try {
    canonicalPath = await realpath(workspacePath)
  } catch {
    throw new JavaWorkspaceAuthorizationError('The authorized workspace is no longer available. Select it again.')
  }

  if (canonicalPath !== workspacePath) {
    throw new JavaWorkspaceAuthorizationError('The authorized workspace path changed after authorization. Select it again.')
  }

  const info = await stat(canonicalPath)
  if (!info.isDirectory() || resolve(canonicalPath, '..') === canonicalPath) {
    throw new JavaWorkspaceAuthorizationError('The authorized workspace is no longer a valid non-root directory.')
  }

  return canonicalPath
}
