import { realpath, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createJavaSourceFingerprint } from './java-source-fingerprint.js'
import {
  buildJavaCallGraph,
  loadJavaSourceWorkspace,
  parseJavaSource,
  extractJavaSpringEndpoints,
  traceJavaEndpointCallChains,
  mapJavaCallArgumentsToParameters,
  extractJavaDataFlowRelations,
  traceJavaCrossMethodDataFlows,
  traceJavaCrossMethodReturnFlows,
  extractJavaFieldAccessFacts,
  traceJavaFieldStateFlows,
  traceJavaObjectInstanceFacts,
  traceJavaCrossMethodObjectFlows,
  extractJavaSpringDependencyFacts,
} from '@ai-test-studio/java-analysis'
import type { JavaParserBackend } from '@ai-test-studio/java-analysis'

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

type JavaAnalysisProject = { id: string; workspacePath?: string | undefined }
type JavaAnalysisRouteDependencies = {
  getProject: (id: string) => JavaAnalysisProject | undefined
  getParserBackend: () => JavaParserBackend | null
  isParserInitializationFailed: () => boolean
}

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

function jsonError(message: string, status = 400): Response {
  return Response.json({ error: message }, {
    status,
    headers: { 'cache-control': 'no-store' },
  })
}

async function readJson(request: Request): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') {
    throw new Error('Expected application/json.')
  }
  const length = Number(request.headers.get('content-length') ?? 0)
  if (Number.isFinite(length) && length > 1024 * 1024) throw new Error('Request body too large.')
  const body = await request.text()
  if (new TextEncoder().encode(body).byteLength > 1024 * 1024) throw new Error('Request body too large.')
  return JSON.parse(body) as unknown
}

/** HTTP boundary for Java analysis; dependencies are injected so the real route is integration-testable. */
export async function handleJavaAnalysisRequest(
  request: Request,
  dependencies: JavaAnalysisRouteDependencies,
): Promise<Response> {
  try {
    const value = await readJson(request)
    if (!isRecord(value) || typeof value.projectId !== 'string'
      || !Array.isArray(value.paths) || value.paths.length === 0 || value.paths.length > 100
      || !value.paths.every(item => typeof item === 'string' && item.length > 0 && item.length <= 4096)) {
      return jsonError('Project id and between 1 and 100 workspace-relative Java paths are required.')
    }
    const project = dependencies.getProject(value.projectId)
    if (!project) return jsonError('Project was not found.', 404)

    const parserBackend = dependencies.getParserBackend()
    if (!parserBackend) {
      return jsonError(dependencies.isParserInitializationFailed()
        ? 'Java parser runtime could not be initialized in this Host environment.'
        : 'Java parser runtime is not ready.', 503)
    }

    const workspaceRoot = await resolveAuthorizedJavaWorkspace(project.workspacePath)
    const workspace = await loadJavaSourceWorkspace(workspaceRoot, value.paths as string[], {
      maxFiles: 100,
      maxFileBytes: 256 * 1024,
      maxTotalBytes: 2 * 1024 * 1024,
    })
    const parsedSources = workspace.sources.map(source => parseJavaSource(source, parserBackend, {
      maxNodes: 50_000,
      maxDepth: 128,
    }))
    const callGraph = buildJavaCallGraph(parsedSources)
    const endpoints = parsedSources.flatMap(source => extractJavaSpringEndpoints(source))
    const endpointCallChains = traceJavaEndpointCallChains(endpoints, callGraph)
    const parameterFlows = mapJavaCallArgumentsToParameters(parsedSources, callGraph)
    const dataFlowRelations = extractJavaDataFlowRelations(parsedSources)
    const crossMethodDataFlows = traceJavaCrossMethodDataFlows(parameterFlows, dataFlowRelations)
    const crossMethodReturnFlows = traceJavaCrossMethodReturnFlows(parameterFlows, parsedSources.flatMap(source => source.callSites), dataFlowRelations)
    const localObjectInstanceFacts = traceJavaObjectInstanceFacts(parsedSources)
    const crossMethodObjectFlows = traceJavaCrossMethodObjectFlows(parsedSources, parameterFlows, localObjectInstanceFacts)
    const objectInstanceFacts = [...localObjectInstanceFacts, ...crossMethodObjectFlows]
    const springDependencyFacts = extractJavaSpringDependencyFacts(parsedSources)
    const fieldAccessFacts = extractJavaFieldAccessFacts(parsedSources, objectInstanceFacts)
    const fieldStateFlows = traceJavaFieldStateFlows(fieldAccessFacts)
    const result = {
      projectId: project.id,
      parser: { id: parserBackend.id, grammarVersion: parserBackend.grammarVersion },
      sourceFingerprint: createJavaSourceFingerprint(workspace.sources),
      files: parsedSources,
      diagnostics: workspace.diagnostics,
      totalBytes: workspace.totalBytes,
      callGraph,
      endpoints: endpoints.map((endpoint, index) => {
        const callChain = endpointCallChains[index]!
        const edgeIds = new Set([...callChain.edges, ...callChain.unresolvedEdges].map(edge => edge.id))
        const reachableDeclarationIds = new Set(callChain.nodes.map(node => node.id))
        return { ...endpoint, callChain: {
          ...callChain,
          parameterFlows: parameterFlows.filter(flow => edgeIds.has(flow.edgeId)),
          dataFlowRelations: dataFlowRelations.filter(relation => reachableDeclarationIds.has(relation.declarationId)),
          crossMethodDataFlows: crossMethodDataFlows.filter(flow => edgeIds.has(flow.edgeId)),
          crossMethodReturnFlows: crossMethodReturnFlows.filter(flow => edgeIds.has(flow.edgeId)),
          crossMethodObjectFlows: crossMethodObjectFlows.filter(flow => reachableDeclarationIds.has(flow.declarationId)),
          fieldAccessFacts: fieldAccessFacts.filter(fact => reachableDeclarationIds.has(fact.declarationId)),
          objectInstanceFacts: objectInstanceFacts.filter(fact => reachableDeclarationIds.has(fact.declarationId)),
          springDependencyFacts: springDependencyFacts.filter(fact => reachableDeclarationIds.has(fact.ownerDeclarationId)),
          fieldStateFlows: fieldStateFlows.filter(flow => reachableDeclarationIds.has(flow.writerDeclarationId) && reachableDeclarationIds.has(flow.readerDeclarationId)),
        } }
      }),
    }
    const serialized = JSON.stringify(result)
    if (Buffer.byteLength(serialized, 'utf8') > 2 * 1024 * 1024) {
      return jsonError('Java analysis response exceeds the 2 MiB response limit. Select fewer or smaller source files.', 413)
    }
    return new Response(serialized, {
      headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
    })
  } catch (error) {
    if (error instanceof JavaWorkspaceAuthorizationError) return jsonError(error.message, error.status)
    return jsonError(error instanceof Error ? error.message : 'Unable to analyze the selected Java sources.', 422)
  }
}
