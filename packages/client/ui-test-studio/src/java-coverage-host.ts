import { randomUUID } from 'node:crypto'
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
  report: JavaCoverageReport
}
type Dependencies = {
  getProject: (id: string) => CoverageProject | undefined
  listReports: (projectId: string) => StoredJavaCoverageReport[]
  saveReport: (record: StoredJavaCoverageReport) => Promise<void>
}

function errorResponse(message: string, status = 400): Response {
  return Response.json({ error: message }, { status, headers: { 'cache-control': 'no-store' } })
}

/** Import and persist actual JaCoCo runtime coverage, scoped to an existing project. */
export async function handleJavaCoverageRequest(request: Request, dependencies: Dependencies): Promise<Response> {
  if (request.method === 'GET') {
    const projectId = new URL(request.url).searchParams.get('projectId')
    if (!projectId || !dependencies.getProject(projectId)) return errorResponse('A valid projectId is required.', 404)
    return Response.json({ reports: dependencies.listReports(projectId) }, {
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
    const declaredLength = Number(request.headers.get('content-length') ?? 0)
    if (Number.isFinite(declaredLength) && declaredLength > MAX_JSON_BYTES) {
      return errorResponse('JaCoCo import request exceeds the 22 MiB request limit.', 413)
    }
    const body = await request.text()
    if (Buffer.byteLength(body, 'utf8') > MAX_JSON_BYTES) {
      return errorResponse('JaCoCo import request exceeds the 22 MiB request limit.', 413)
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
