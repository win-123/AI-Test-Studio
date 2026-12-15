import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { inspectJavaClassFile } from '@ai-test-studio/java-coverage'
import type { JavaCoverageReport } from '@ai-test-studio/java-coverage'
import type { JavaClassFileIdentity } from '@ai-test-studio/java-coverage'
import { resolveAuthorizedJavaWorkspace, JavaWorkspaceAuthorizationError } from './java-analysis-host.js'

const MAX_CLASS_FILES = 5_000
const MAX_CLASS_FILE_BYTES = 32 * 1024 * 1024
const MAX_TOTAL_CLASS_BYTES = 256 * 1024 * 1024

export interface ScannedJavaClassFile extends JavaClassFileIdentity {
  path: string
  sha256: string
}

export interface JavaClassDirectoryScan {
  classes: ScannedJavaClassFile[]
  diagnostics: Array<{ path: string; reason: string }>
  totalBytes: number
}

/** Resolve a user-selected build output directory without allowing workspace escape. */
async function resolveBuildDirectory(workspaceRoot: string, relativeDirectory: string): Promise<string> {
  if (!relativeDirectory || isAbsolute(relativeDirectory)
    || relativeDirectory.split(/[\\/]/).some(part => !part || part === '.' || part === '..')) {
    throw new JavaWorkspaceAuthorizationError('Select a build output directory using a safe workspace-relative path.')
  }
  const candidate = resolve(workspaceRoot, relativeDirectory)
  const canonical = await realpath(candidate)
  const rel = relative(workspaceRoot, canonical)
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new JavaWorkspaceAuthorizationError('The selected build output directory escapes the authorized workspace.')
  }
  const info = await lstat(candidate)
  if (info.isSymbolicLink() || !info.isDirectory()) {
    throw new JavaWorkspaceAuthorizationError('The selected build output must be a real directory, not a symbolic link.')
  }
  return canonical
}

/**
 * Scans .class files under a selected build directory. Symbolic links are never
 * traversed; files are opened without following a final symlink on POSIX systems.
 * No JVM is started and no bytecode is loaded or executed.
 */
export async function scanAuthorizedJavaClassDirectory(
  workspacePath: string | undefined,
  relativeDirectory: string,
): Promise<JavaClassDirectoryScan> {
  const workspaceRoot = await resolveAuthorizedJavaWorkspace(workspacePath)
  const buildRoot = await resolveBuildDirectory(workspaceRoot, relativeDirectory)
  const classes: ScannedJavaClassFile[] = []
  const diagnostics: JavaClassDirectoryScan['diagnostics'] = []
  let totalBytes = 0

  async function visit(directory: string): Promise<void> {
    const directoryInfo = await lstat(directory)
    const canonicalDirectory = await realpath(directory)
    const directoryRel = relative(buildRoot, canonicalDirectory)
    if (directoryInfo.isSymbolicLink() || !directoryInfo.isDirectory() || !directoryRel
      || directoryRel === '..' || directoryRel.startsWith(`..${sep}`) || isAbsolute(directoryRel)) {
      diagnostics.push({ path: relative(buildRoot, directory).split(sep).join('/'), reason: 'Directory changed or escaped the selected build output.' })
      return
    }
    const entries = await readdir(directory, { withFileTypes: true })
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const absolute = resolve(directory, entry.name)
      const relativePath = relative(buildRoot, absolute).split(sep).join('/')
      if (entry.isSymbolicLink()) {
        diagnostics.push({ path: relativePath, reason: 'Symbolic links are not followed.' })
        continue
      }
      if (entry.isDirectory()) {
        await visit(absolute)
        continue
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith('.class')) continue
      if (classes.length >= MAX_CLASS_FILES) {
        diagnostics.push({ path: relativePath, reason: 'Class-file count limit exceeded.' })
        return
      }
      let handle: Awaited<ReturnType<typeof open>> | undefined
      try {
        const before = await lstat(absolute)
        if (!before.isFile() || before.isSymbolicLink()) throw new Error('Not a regular file.')
        if (before.size > MAX_CLASS_FILE_BYTES) throw new Error('Class file exceeds the 32 MiB per-file limit.')
        if (totalBytes + before.size > MAX_TOTAL_CLASS_BYTES) throw new Error('Build output exceeds the 256 MiB total class-file limit.')
        const canonicalFile = await realpath(absolute)
        const fileRel = relative(buildRoot, canonicalFile)
        if (!fileRel || fileRel === '..' || fileRel.startsWith(`..${sep}`) || isAbsolute(fileRel)) {
          throw new Error('Resolved class-file path escapes the selected build directory.')
        }
        const noFollow = process.platform === 'win32' ? 0 : constants.O_NOFOLLOW
        handle = await open(absolute, constants.O_RDONLY | noFollow)
        const opened = await handle.stat()
        if (!opened.isFile() || opened.size !== before.size) throw new Error('Class file changed while being opened.')
        const bytes = await handle.readFile()
        if (bytes.byteLength !== opened.size || bytes.byteLength > MAX_CLASS_FILE_BYTES) {
          throw new Error('Class file changed or exceeded its size limit while being read.')
        }
        const identity = inspectJavaClassFile(bytes)
        classes.push({
          path: relativePath,
          ...identity,
          sha256: createHash('sha256').update(bytes).digest('hex'),
        })
        totalBytes += bytes.byteLength
      } catch (error) {
        diagnostics.push({ path: relativePath, reason: error instanceof Error ? error.message : 'Unable to read class file.' })
      } finally {
        await handle?.close()
      }
    }
  }

  await visit(buildRoot)
  return { classes, diagnostics, totalBytes }
}

type ClassScanProject = { id: string; workspacePath?: string | undefined }

/** Host HTTP boundary for scanning a selected, authorized build output directory. */
export async function handleJavaClassFileScanRequest(
  request: Request,
  dependencies: { getProject: (id: string) => ClassScanProject | undefined },
): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed.' }, {
      status: 405, headers: { allow: 'POST', 'cache-control': 'no-store' },
    })
  }
  try {
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      return Response.json({ error: 'Expected application/json.' }, { status: 400, headers: { 'cache-control': 'no-store' } })
    }
    const body = await request.text()
    if (Buffer.byteLength(body, 'utf8') > 16 * 1024) {
      return Response.json({ error: 'Class scan request exceeds the 16 KiB limit.' }, { status: 413, headers: { 'cache-control': 'no-store' } })
    }
    const value: unknown = JSON.parse(body)
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || typeof (value as Record<string, unknown>).projectId !== 'string'
      || typeof (value as Record<string, unknown>).relativeDirectory !== 'string') {
      return Response.json({ error: 'Project id and workspace-relative build directory are required.' }, {
        status: 400, headers: { 'cache-control': 'no-store' },
      })
    }
    const input = value as { projectId: string; relativeDirectory: string }
    if (!/^[a-z0-9-]{1,80}$/.test(input.projectId)) {
      return Response.json({ error: 'Invalid project id.' }, { status: 400, headers: { 'cache-control': 'no-store' } })
    }
    const project = dependencies.getProject(input.projectId)
    if (!project) return Response.json({ error: 'Project was not found.' }, { status: 404, headers: { 'cache-control': 'no-store' } })
    const result = await scanAuthorizedJavaClassDirectory(project.workspacePath, input.relativeDirectory)
    return Response.json({ projectId: project.id, ...result }, { headers: { 'cache-control': 'no-store' } })
  } catch (error) {
    const status = error instanceof JavaWorkspaceAuthorizationError ? 409 : 422
    return Response.json({ error: error instanceof Error ? error.message : 'Unable to scan Java class files.' }, {
      status, headers: { 'cache-control': 'no-store' },
    })
  }
}

type ClassVerificationReport = {
  id: string
  projectId: string
  reportFingerprint?: string | null
  report: JavaCoverageReport
}

/** Correlate one persisted JaCoCo report with a fresh, authorized class-directory scan. */
export async function handleJavaClassFileVerificationRequest(
  request: Request,
  dependencies: {
    getProject: (id: string) => ClassScanProject | undefined
    getReport: (id: string) => ClassVerificationReport | undefined
  },
): Promise<Response> {
  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed.' }, {
      status: 405, headers: { allow: 'POST', 'cache-control': 'no-store' },
    })
  }
  try {
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      return Response.json({ error: 'Expected application/json.' }, { status: 400, headers: { 'cache-control': 'no-store' } })
    }
    const body = await request.text()
    if (Buffer.byteLength(body, 'utf8') > 16 * 1024) {
      return Response.json({ error: 'Class verification request exceeds the 16 KiB limit.' }, { status: 413, headers: { 'cache-control': 'no-store' } })
    }
    const value: unknown = JSON.parse(body)
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return Response.json({ error: 'Project id, report id and workspace-relative build directory are required.' }, { status: 400, headers: { 'cache-control': 'no-store' } })
    }
    const input = value as Record<string, unknown>
    if (typeof input.projectId !== 'string' || !/^[a-z0-9-]{1,80}$/.test(input.projectId)
      || typeof input.reportId !== 'string' || !/^coverage-[a-f0-9-]{36}$/.test(input.reportId)
      || typeof input.relativeDirectory !== 'string') {
      return Response.json({ error: 'Invalid project id, report id or build directory.' }, { status: 400, headers: { 'cache-control': 'no-store' } })
    }
    const project = dependencies.getProject(input.projectId)
    if (!project) return Response.json({ error: 'Project was not found.' }, { status: 404, headers: { 'cache-control': 'no-store' } })
    const report = dependencies.getReport(input.reportId)
    if (!report || report.projectId !== project.id) {
      return Response.json({ error: 'JaCoCo report was not found in this project.' }, { status: 404, headers: { 'cache-control': 'no-store' } })
    }
    const scan = await scanAuthorizedJavaClassDirectory(project.workspacePath, input.relativeDirectory)
    const reportClasses = report.report.packages.flatMap(pkg => pkg.classes)
    // The scan has already parsed bytes; correlate by the verified class IDs without
    // retaining or re-reading bytecode in the report response.
    const byName = new Map<string, ScannedJavaClassFile[]>()
    for (const item of scan.classes) {
      const entries = byName.get(item.internalName) ?? []
      entries.push(item)
      byName.set(item.internalName, entries)
    }
    const scannedAt = new Date().toISOString()
    const classInventoryFingerprint = createHash('sha256').update(JSON.stringify({
      classes: scan.classes.map(item => ({
        path: item.path, internalName: item.internalName, classId: item.classId, sha256: item.sha256,
      })),
      diagnostics: scan.diagnostics,
    })).digest('hex')
    const matches = reportClasses.map(item => {
      const entries = byName.get(item.name) ?? []
      const reportClassId = typeof item.classId === 'string' ? item.classId.toLowerCase() : null
      const status = !reportClassId ? 'missing-class-id'
        : entries.length === 0 ? 'missing-class-file'
        : entries.length > 1 ? 'ambiguous-class-file'
        : entries[0]!.classId.toLowerCase() === reportClassId ? 'matched' : 'class-id-mismatch'
      return {
        className: item.name,
        reportClassId,
        classFileId: entries.length === 1 ? entries[0]!.classId : null,
        classFileSha256: entries.length === 1 ? entries[0]!.sha256 : null,
        status,
        paths: entries.map(entry => entry.path),
        methods: item.methods.map(method => {
          const classFileMethods = entries.length === 1 ? entries[0]!.methods : []
          const candidates = classFileMethods.filter(candidate =>
            candidate.name === method.name && candidate.descriptor === method.descriptor)
          const methodStatus = status !== 'matched' ? status
            : candidates.length === 1 ? 'matched' : 'missing-method'
          return {
            name: method.name,
            descriptor: method.descriptor,
            firstLine: method.firstLine,
            status: methodStatus,
            accessFlags: candidates.length === 1 ? candidates[0]!.accessFlags : null,
            kind: candidates.length === 1 ? candidates[0]!.kind : null,
            isBridge: candidates.length === 1 ? candidates[0]!.isBridge : null,
            isSynthetic: candidates.length === 1 ? candidates[0]!.isSynthetic : null,
          }
        }),
      }
    })
    return Response.json({
      projectId: project.id,
      reportId: report.id,
      reportFingerprint: report.reportFingerprint ?? null,
      buildDirectory: input.relativeDirectory,
      scannedAt,
      classInventoryFingerprint,
      classFileCount: scan.classes.length,
      totalBytes: scan.totalBytes,
      diagnostics: scan.diagnostics,
      matches,
      summary: {
        matched: matches.filter(item => item.status === 'matched').length,
        missingClassId: matches.filter(item => item.status === 'missing-class-id').length,
        missingClassFile: matches.filter(item => item.status === 'missing-class-file').length,
        ambiguous: matches.filter(item => item.status === 'ambiguous-class-file').length,
        mismatched: matches.filter(item => item.status === 'class-id-mismatch').length,
      },
      verificationLevel: 'bytecode-identity-only',
      sourceIdentity: 'unverified',
      buildIdentity: 'unverified',
    }, { headers: { 'cache-control': 'no-store' } })
  } catch (error) {
    const status = error instanceof JavaWorkspaceAuthorizationError ? 409 : 422
    return Response.json({ error: error instanceof Error ? error.message : 'Unable to verify Java class files.' }, {
      status, headers: { 'cache-control': 'no-store' },
    })
  }
}
