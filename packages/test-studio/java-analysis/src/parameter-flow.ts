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
 * Describes syntactic argument-to-parameter correspondence for resolved local calls.
 * It does not evaluate expressions, follow assignments, or claim runtime value flow.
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
    if (edge.resolution !== 'resolved' || !edge.targetId) continue
    const callEntry = callSites.get(edge.callSiteId)
    const callerEntry = declarations.get(edge.sourceId)
    const targetEntry = declarations.get(edge.targetId)
    if (!callEntry || !callerEntry || !targetEntry) continue

    const call = callEntry.call
    const target = targetEntry.declaration
    if (target.kind !== 'methodDeclaration' && target.kind !== 'constructorDeclaration') continue
    const arity = call.argumentCount
    if (arity === null || arity === 0) continue
    const parameterNames = target.parameterNames ?? []
    const parameterTypes = target.signature?.slice(target.signature.indexOf('(') + 1, target.signature.lastIndexOf(')'))
      .split(',').map(value => value.trim()).filter(Boolean) ?? []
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
