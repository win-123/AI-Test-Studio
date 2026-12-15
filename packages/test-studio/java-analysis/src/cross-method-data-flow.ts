import type { JavaParameterFlow } from './parameter-flow.js'
import type { JavaDataFlowRelation } from './data-flow.js'

export interface JavaCrossMethodDataFlow {
  id: string
  edgeId: string
  caller: string
  callee: string
  parameterName: string
  argumentExpression: string | null
  relationId: string
  relationKind: JavaDataFlowRelation['kind']
  targetIdentifier: string | null
  sourceIdentifiers: string[]
  expression: string
  sourcePath: string
  startLine: number
  endLine: number
  confidence: 'resolved' | 'candidate'
  evidence: 'call-argument-and-target-method-syntax'
  limitation: 'parameter-shadowing-and-lexical-scope-unresolved'
}

/**
 * Bridges a call-site argument to lexical dependencies inside the target method.
 * It only links an argument to facts that read the corresponding formal parameter;
 * it does not claim interprocedural alias, heap, or runtime value semantics.
 */
export function traceJavaCrossMethodDataFlows(
  parameterFlows: readonly JavaParameterFlow[],
  relations: readonly JavaDataFlowRelation[],
): JavaCrossMethodDataFlow[] {
  const byDeclaration = new Map<string, JavaDataFlowRelation[]>()
  for (const relation of relations) {
    const list = byDeclaration.get(relation.declarationId) ?? []
    list.push(relation)
    byDeclaration.set(relation.declarationId, list)
  }

  const result: JavaCrossMethodDataFlow[] = []
  for (const flow of parameterFlows) {
    for (const binding of flow.bindings) {
      if (!binding.parameterName) continue
      for (const relation of byDeclaration.get(flow.targetDeclarationId) ?? []) {
        if (!relation.sourceIdentifiers.includes(binding.parameterName)) continue
        result.push({
          id: `${flow.edgeId}:${binding.index}:${relation.id}`,
          edgeId: flow.edgeId,
          caller: flow.sourceQualifiedName,
          callee: flow.targetQualifiedName,
          parameterName: binding.parameterName,
          argumentExpression: binding.argumentExpression,
          relationId: relation.id,
          relationKind: relation.kind,
          targetIdentifier: relation.targetIdentifier,
          sourceIdentifiers: [...relation.sourceIdentifiers],
          expression: relation.expression,
          sourcePath: relation.sourcePath,
          startLine: relation.startLine,
          endLine: relation.endLine,
          // Identifier matching is lexical; without scope binding a same-name local may shadow the formal parameter.
          confidence: 'candidate',
          evidence: 'call-argument-and-target-method-syntax',
          limitation: 'parameter-shadowing-and-lexical-scope-unresolved',
        })
      }
    }
  }
  return result
}
