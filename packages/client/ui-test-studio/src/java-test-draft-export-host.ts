import { randomUUID } from 'node:crypto'
import { mkdir, realpath, writeFile } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'

type ExportProject = { id: string; workspacePath?: string | undefined }
type Dependencies = {
  getProject: (id: string) => ExportProject | undefined
  createExportId?: () => string
}

type JsonRecord = Record<string, unknown>
const MAX_DRAFTS = 50
const MAX_DRAFT_BYTES = 256 * 1024
const MAX_EXPORT_BYTES = 2 * 1024 * 1024

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function errorResponse(message: string, status = 400): Response {
  return Response.json({ error: message }, { status, headers: { 'cache-control': 'no-store' } })
}

/** Persist reviewed Java test drafts as non-overwriting, workspace-confined artifacts. */
export async function handleJavaTestDraftExportRequest(
  request: Request,
  dependencies: Dependencies,
): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed.' }, {
      status: 405, headers: { allow: 'POST', 'cache-control': 'no-store' },
    })
  }

  try {
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      return errorResponse('Expected application/json.')
    }
    const declaredLength = Number(request.headers.get('content-length') ?? 0)
    if (Number.isFinite(declaredLength) && declaredLength > MAX_EXPORT_BYTES + 64 * 1024) {
      return errorResponse('Java test draft export request is too large.', 413)
    }
    const body = await request.text()
    if (Buffer.byteLength(body, 'utf8') > MAX_EXPORT_BYTES + 64 * 1024) {
      return errorResponse('Java test draft export request is too large.', 413)
    }
    const value: unknown = JSON.parse(body)
    if (!isRecord(value) || typeof value.projectId !== 'string'
      || !/^[a-z0-9-]{1,80}$/.test(value.projectId)
      || !Array.isArray(value.drafts) || value.drafts.length < 1 || value.drafts.length > MAX_DRAFTS) {
      return errorResponse('A valid project id and between 1 and 50 Java test drafts are required.')
    }

    const drafts: Array<{ fileName: string; source: string }> = []
    const names = new Set<string>()
    let totalBytes = 0
    for (const draft of value.drafts) {
      if (!isRecord(draft) || typeof draft.fileName !== 'string'
        || !/^[A-Za-z_$][A-Za-z0-9_$]{0,119}GeneratedTest\.java$/.test(draft.fileName)
        || typeof draft.source !== 'string' || !draft.source.trim()) {
        return errorResponse('Each draft must have a safe generated-test filename and non-empty Java source.')
      }
      if (names.has(draft.fileName)) return errorResponse('Java test draft filenames must be unique.')
      names.add(draft.fileName)
      const bytes = Buffer.byteLength(draft.source, 'utf8')
      if (bytes > MAX_DRAFT_BYTES) return errorResponse('A Java test draft exceeds the 256 KiB per-file limit.', 413)
      totalBytes += bytes
      if (totalBytes > MAX_EXPORT_BYTES) return errorResponse('Java test drafts exceed the 2 MiB export limit.', 413)
      drafts.push({ fileName: draft.fileName, source: draft.source })
    }

    const project = dependencies.getProject(value.projectId)
    if (!project) return errorResponse('Project was not found.', 404)
    if (!project.workspacePath) return errorResponse('Authorize a project workspace before exporting Java test drafts.', 409)
    const workspaceRoot = await realpath(project.workspacePath)
    if (workspaceRoot !== project.workspacePath) return errorResponse('The authorized workspace path changed. Select it again before exporting.', 409)
    const exportId = (dependencies.createExportId ?? randomUUID)()
    if (!/^[a-zA-Z0-9-]{8,80}$/.test(exportId)) return errorResponse('Unable to create a safe export identifier.', 500)

    const exportDirectory = resolve(workspaceRoot, '.ai-test-studio', 'artifacts', 'java-test-drafts', exportId)
    await mkdir(exportDirectory, { recursive: true, mode: 0o700 })
    const actualDirectory = await realpath(exportDirectory)
    const relativeDirectory = relative(workspaceRoot, actualDirectory)
    if (!relativeDirectory || relativeDirectory.startsWith('..') || isAbsolute(relativeDirectory)) {
      return errorResponse('Java test draft export path escaped the authorized workspace.', 403)
    }

    const files: Array<{ fileName: string; path: string; bytes: number }> = []
    for (const draft of drafts) {
      const filePath = resolve(actualDirectory, draft.fileName)
      await writeFile(filePath, draft.source, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      files.push({
        fileName: draft.fileName,
        path: relative(workspaceRoot, filePath).split('\\').join('/'),
        bytes: Buffer.byteLength(draft.source, 'utf8'),
      })
    }

    return Response.json({
      exportId,
      projectId: project.id,
      directory: relative(workspaceRoot, actualDirectory).split('\\').join('/'),
      files,
      totalBytes,
      status: 'exported-for-review',
      note: 'Generated tests are drafts. Review fixtures, business assertions, and dependencies before compiling or executing them.',
    }, { headers: { 'cache-control': 'no-store' } })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') return errorResponse('A Java test draft export with these filenames already exists; create a new export.', 409)
    return errorResponse(error instanceof Error ? error.message : 'Unable to export Java test drafts.', 422)
  }
}
