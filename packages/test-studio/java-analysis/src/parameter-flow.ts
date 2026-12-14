import type { JavaCallGraph, JavaCallGraphEdge } from './call-graph.js'
import type { JavaCallSite, JavaDeclaration, JavaParsedSource } from './parser.js'

export interface JavaParameterBinding {
  index: number
  parameterName: string | null
  parameterType: string | null
  argumentExpression: string | null
  argumentType: string | null
  evidence: 'source-expression' | 'argument-position-only'
}

export interface JavaParameterFlow {
  confidence: 'resolved' | 'candidate'
  edgeId: string
  callSiteId: string
  sourceDeclarationId: string
  targetDeclarationId: string
  sourceQualifiedName: string
  targetQualifiedName: string
  sourcePath: string
  targetPath: string
  bindings: JavaParameterBinding[]
}

/**
 * Describes syntactic argument-to-parameter correspondence for resolved calls and
 * unique candidates whose argument types are unknown. Candidate mappings are not
 * confirmed dispatch. This does not evaluate expressions or claim runtime value flow.
 */
export function mapJavaCallArgumentsToParameters(
  sources: readonly JavaParsedSource[],
  graph: JavaCallGraph,
): JavaParameterFlow[] {
  const declarations = new Map<string, { declaration: JavaDeclaration; path: string }>()
  const callSites = new Map<string, { call: JavaCallSite; path: string }>()
  for (const source of sources) {
    for (const declaration of source.declarations) declarations.set(declaration.id, { declaration, path: source.path })
    for (const call of source.callSites) callSites.set(call.id, { call, path: source.path })
  }

  const flows: JavaParameterFlow[] = []
  for (const edge of graph.edges) {
    const targetId = edge.resolution === 'resolved' ? edge.targetId
      : edge.reason === 'insufficient-argument-type-information' ? edge.candidateTargetId ?? null : null
    if (!targetId) continue
    const callEntry = callSites.get(edge.callSiteId)
    const callerEntry = declarations.get(edge.sourceId)
    const targetEntry = declarations.get(targetId)
    if (!callEntry || !callerEntry || !targetEntry) continue

    const call = callEntry.call
    const target = targetEntry.declaration
    if (target.kind !== 'methodDeclaration' && target.kind !== 'constructorDeclaration') continue
    const arity = call.argumentCount
    if (arity === null || arity === 0) continue
    const parameterNames = target.parameterNames ?? []
    const parameterTypes = target.parameterTypes ?? []
    const hasExpressions = call.argumentExpressions?.length === arity
    const hasTypes = call.argumentTypes?.length === arity
    const bindings = Array.from({ length: arity }, (_, index): JavaParameterBinding => ({
      index,
      parameterName: parameterNames[index] ?? null,
      parameterType: parameterTypes[index] ?? null,
      argumentExpression: hasExpressions ? call.argumentExpressions?.[index] ?? null : null,
      argumentType: hasTypes ? call.argumentTypes?.[index] ?? null : null,
      evidence: hasExpressions ? 'source-expression' : 'argument-position-only',
    }))
    flows.push({
      confidence: edge.resolution === 'resolved' ? 'resolved' : 'candidate',
      edgeId: edge.id,
      callSiteId: call.id,
      sourceDeclarationId: callerEntry.declaration.id,
      targetDeclarationId: target.id,
      sourceQualifiedName: callerEntry.declaration.qualifiedName,
      targetQualifiedName: target.qualifiedName,
      sourcePath: callerEntry.path,
      targetPath: targetEntry.path,
      bindings,
    })
  }
  return flows
}
