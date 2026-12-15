import { loadJavaSourceWorkspace, parseJavaSource } from '@ai-test-studio/java-analysis'
import type { JavaParserBackend } from '@ai-test-studio/java-analysis'
import { generateJavaJUnitTestDraftsFromParsedSources } from './java-test-codegen.js'
import type { JavaTestGapRecommendation } from './java-test-gap-recommendations.js'
import { resolveAuthorizedJavaWorkspace } from './java-analysis-host.js'
import { createJavaSourceFingerprint } from './java-source-fingerprint.js'

type Project = { id: string; workspacePath?: string | undefined }
type Dependencies = {
  getProject: (id: string) => Project | undefined
  getParserBackend: () => JavaParserBackend | null
  isParserInitializationFailed: () => boolean
}
type RecordValue = Record<string, unknown>

function isRecord(value: unknown): value is RecordValue {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value))
}
function fail(message: string, status = 400): Response {
  return Response.json({ error: message }, { status, headers: { 'cache-control': 'no-store' } })
}
function isRecommendation(value: unknown): value is JavaTestGapRecommendation {
  if (!isRecord(value)) return false
  return typeof value.id === 'string' && value.id.length <= 200
    && typeof value.target === 'string' && value.target.length <= 512
    && typeof value.methodName === 'string' && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value.methodName)
    && typeof value.methodDescriptor === 'string' && /^\((?:\[*(?:[ZBCSIJFD]|L[A-Za-z0-9_$/]+;))*\)(?:V|[ZBCSIJFD]|L[A-Za-z0-9_$/]+;)$/.test(value.methodDescriptor)
    && typeof value.objective === 'string' && value.objective.length <= 2000
    && typeof value.rationale === 'string' && value.rationale.length <= 4000
    && Array.isArray(value.suggestedChecks) && value.suggestedChecks.length <= 20
    && value.suggestedChecks.every(item => typeof item === 'string' && item.length <= 2000)
    && Array.isArray(value.evidence) && value.evidence.length <= 40
    && value.evidence.every(item => typeof item === 'string' && item.length <= 2000)
    && value.confidence === 'evidence-backed' && value.status === 'draft'
    && Array.isArray(value.callChains) && Array.isArray(value.entryPoints)
    && Array.isArray(value.unresolvedDependencies) && Array.isArray(value.testScenarios)
}
export async function handleJavaTestDraftGenerationRequest(request: Request, dependencies: Dependencies): Promise<Response> {
  if (request.method !== 'POST') return new Response(null, { status: 405, headers: { allow: 'POST' } })
  try {
    if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') return fail('Expected application/json.')
    const body = await request.text()
    if (Buffer.byteLength(body, 'utf8') > 1024 * 1024) return fail('Java test draft generation request is too large.', 413)
    const value: unknown = JSON.parse(body)
    if (!isRecord(value) || typeof value.projectId !== 'string'
      || typeof value.sourceFingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.sourceFingerprint)
      || !Array.isArray(value.paths) || value.paths.length < 1 || value.paths.length > 100
      || !value.paths.every(path => typeof path === 'string' && path.length > 0 && path.length <= 4096)
      || !isRecommendation(value.recommendation)) {
      return fail('A project, 1–100 workspace-relative Java paths, and a valid evidence-backed recommendation are required.')
    }
    const project = dependencies.getProject(value.projectId)
    if (!project) return fail('Project was not found.', 404)
    const parser = dependencies.getParserBackend()
    if (!parser) return fail(dependencies.isParserInitializationFailed() ? 'Java parser runtime could not be initialized.' : 'Java parser runtime is not ready.', 503)
    const root = await resolveAuthorizedJavaWorkspace(project.workspacePath)
    const workspace = await loadJavaSourceWorkspace(root, value.paths as string[], { maxFiles: 100, maxFileBytes: 256 * 1024, maxTotalBytes: 2 * 1024 * 1024 })
    if (workspace.diagnostics.length) return fail('Source diagnostics prevent reliable JUnit draft generation. Resolve or remove the affected files and retry.', 422)
    if (createJavaSourceFingerprint(workspace.sources) !== value.sourceFingerprint) {
      return fail('Selected Java source changed after analysis. Re-run source analysis and regenerate the draft from current evidence.', 409)
    }
    const parsed = workspace.sources.map(source => parseJavaSource(source, parser, { maxNodes: 50_000, maxDepth: 128 }))
    if (workspace.diagnostics.length || parsed.some(source => source.diagnostics.length)) {
      return fail('Source diagnostics prevent reliable JUnit draft generation. Resolve or remove the affected files and retry.', 422)
    }
    const drafts = generateJavaJUnitTestDraftsFromParsedSources([value.recommendation], parsed)
    if (!drafts.length) return fail('No safe JUnit draft could be generated from the selected source evidence.', 422)
    return Response.json({
      projectId: project.id,
      parser: { id: parser.id, grammarVersion: parser.grammarVersion },
      drafts: drafts.map(draft => ({
        recommendationId: draft.recommendationId,
        target: draft.target,
        methodDescriptor: draft.methodDescriptor,
        fileName: draft.fileName,
        source: draft.source,
        scenarioIds: draft.scenarioIds,
        status: draft.status,
        fixtureStatus: draft.fixtureStatus,
        warnings: draft.warnings,
      })),
      note: 'Generated JUnit source is an unexecuted draft. Review fixtures, business assertions, imports, and build dependencies before use.',
    }, { headers: { 'cache-control': 'no-store' } })
  } catch (error) {
    return fail(error instanceof Error ? error.message : 'Unable to generate Java test drafts.', 422)
  }
}
