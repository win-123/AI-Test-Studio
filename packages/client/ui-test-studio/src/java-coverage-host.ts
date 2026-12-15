import { createHash, randomUUID } from 'node:crypto'
import { importJaCoCoXml } from '@ai-test-studio/java-coverage'
import type { JavaCoverageReport } from '@ai-test-studio/java-coverage'

const MAX_JSON_BYTES = 22 * 1024 * 1024
const MAX_REPORT_JSON_BYTES = 18 * 1024 * 1024

type CoverageProject = { id: string }
export type StoredJavaCoverageReport = {
  id: string
  projectId: string
  reportName: string
  importedAt: string
  reportFingerprint: string | null
  provenance: { format: 'jacoco-xml'; buildIdentity: 'unverified'; sourceIdentity: 'unverified' }
  report: JavaCoverageReport
}
type Dependencies = {
  getProject: (id: string) => CoverageProject | undefined
  listReports: (projectId: string) => StoredJavaCoverageReport[]
  saveReport: (record: StoredJavaCoverageReport) => Promise<void>
}

class InvalidContentLengthError extends Error {}

function errorResponse(message: string, status = 400): Response {
  return Response.json({ error: message }, { status, headers: { 'cache-control': 'no-store' } })
}

async function readBoundedRequestBody(request: Request, limit: number): Promise<string> {
  const declaredLength = request.headers.get('content-length')
  if (declaredLength !== null) {
    if (!/^\d+$/.test(declaredLength)) throw new InvalidContentLengthError('Invalid Content-Length header.')
    if (Number(declaredLength) > limit) throw new RangeError('JaCoCo import request exceeds the 22 MiB request limit.')
  }
  if (!request.body) return ''
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        await reader.cancel('Request body limit exceeded.')
        throw new RangeError('JaCoCo import request exceeds the 22 MiB request limit.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
}

/** Import and persist actual JaCoCo runtime coverage, scoped to an existing project. */
export async function handleJavaCoverageRequest(request: Request, dependencies: Dependencies): Promise<Response> {
  if (request.method === 'GET') {
    const projectId = new URL(request.url).searchParams.get('projectId')
    if (!projectId || !dependencies.getProject(projectId)) return errorResponse('A valid projectId is required.', 404)
    const reports = dependencies.listReports(projectId).map(record => ({
      ...record,
      reportFingerprint: typeof record.reportFingerprint === 'string' ? record.reportFingerprint : null,
      provenance: record.provenance ?? {
        format: 'jacoco-xml' as const, buildIdentity: 'unverified' as const, sourceIdentity: 'unverified' as const,
      },
      report: {
        ...record.report,
        packages: record.report.packages.map(pkg => ({
          ...pkg,
          classes: pkg.classes.map(cls => ({ ...cls, classId: typeof cls.classId === 'string' ? cls.classId : null })),
        })),
      },
    }))
    return Response.json({ reports }, {
      headers: { 'cache-control': 'no-store' },
    })
  }
  if (request.method !== 'POST') {
    return Response.json({ error: 'Method not allowed.' }, {
      status: 405,
      headers: { allow: 'GET, POST', 'cache-control': 'no-store' },
    })
  }

  try {
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
      return errorResponse('Expected application/json.')
    }
    let body: string
    try {
      body = await readBoundedRequestBody(request, MAX_JSON_BYTES)
    } catch (error) {
      if (error instanceof RangeError) return errorResponse(error.message, 413)
      if (error instanceof InvalidContentLengthError) return errorResponse(error.message, 400)
      if (error instanceof TypeError) return errorResponse('JaCoCo import request must contain valid UTF-8.', 400)
      throw error
    }
    const value: unknown = JSON.parse(body)
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return errorResponse('Project id and JaCoCo XML are required.')
    }
    const input = value as Record<string, unknown>
    if (typeof input.projectId !== 'string' || !/^[a-z0-9-]{1,80}$/.test(input.projectId)
      || typeof input.xml !== 'string' || !input.xml.trim()) {
      return errorResponse('Project id and non-empty JaCoCo XML are required.')
    }
    if (!dependencies.getProject(input.projectId)) return errorResponse('Project was not found.', 404)

    const report = importJaCoCoXml(input.xml)
    const record: StoredJavaCoverageReport = {
      id: `coverage-${randomUUID()}`,
      projectId: input.projectId,
      reportName: report.reportName || 'JaCoCo report',
      importedAt: new Date().toISOString(),
      reportFingerprint: createHash('sha256').update(input.xml, 'utf8').digest('hex'),
      provenance: { format: 'jacoco-xml', buildIdentity: 'unverified', sourceIdentity: 'unverified' },
      report,
    }
    if (Buffer.byteLength(JSON.stringify(record), 'utf8') > MAX_REPORT_JSON_BYTES) {
      return errorResponse('Parsed JaCoCo report exceeds the 18 MiB storage limit. Import a smaller report.', 413)
    }
    await dependencies.saveReport(record)
    return Response.json({ report: record }, {
      headers: { 'cache-control': 'no-store' },
    })
  } catch (error) {
    return errorResponse(error instanceof Error ? error.message : 'Unable to import JaCoCo XML.', 422)
  }
}
