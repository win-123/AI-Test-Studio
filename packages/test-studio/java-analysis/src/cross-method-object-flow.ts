import type { JavaParsedSource } from './parser.js'
import type { JavaParameterFlow } from './parameter-flow.js'
import type { JavaObjectInstanceFact } from './object-instance-flow.js'

function normalizedType(type: string): string {
  return type.trim().replace(/\s+/g, '').replace(/<.*>$/, '').replace(/\[\]$/, '[]')
}

function sameKnownType(actual: string, expected: string): boolean {
  const left = normalizedType(actual)
  const right = normalizedType(expected)
  if (!left || !right) return false
  return left === right || (!left.includes('.') && !right.includes('.') && left.split('.').at(-1) === right.split('.').at(-1))
}

/**
 * Propagate a known allocation identity through resolved calls when an argument is
 * exactly one local variable and the formal parameter has the same known type.
 * Candidate dispatch, expressions, unknown types, and conflicting caller instances
 * are not promoted to resolved heap identity.
 */
export function traceJavaCrossMethodObjectFlows(
  sources: readonly JavaParsedSource[],
  parameterFlows: readonly JavaParameterFlow[],
  localInstances: readonly JavaObjectInstanceFact[],
): JavaObjectInstanceFact[] {
  const declarations = new Map<string, { source: JavaParsedSource; declaration: JavaParsedSource['declarations'][number] }>()
  const calls = new Map<string, { source: JavaParsedSource; call: JavaParsedSource['callSites'][number] }>()
  for (const source of sources) {
    for (const declaration of source.declarations) declarations.set(declaration.id, { source, declaration })
    for (const call of source.callSites) calls.set(call.id, { source, call })
  }

  const propagated: JavaObjectInstanceFact[] = []
  const seen = new Set<string>()
  const maximumPasses = Math.max(1, parameterFlows.length + 1)
  for (let pass = 0; pass < maximumPasses; pass += 1) {
    let changed = false
    const available = [...localInstances, ...propagated]
    for (const flow of parameterFlows) {
      if (flow.confidence !== 'resolved') continue
      const callEntry = calls.get(flow.callSiteId)
      const targetEntry = declarations.get(flow.targetDeclarationId)
      if (!callEntry || !targetEntry || targetEntry.declaration.range.startOffset < 0) continue
      const target = targetEntry.declaration
      const targetPath = targetEntry.source.path
      if (target.kind !== 'methodDeclaration' && target.kind !== 'constructorDeclaration') continue

      for (const binding of flow.bindings) {
        if (!binding.parameterName || !binding.parameterType || !binding.argumentExpression) continue
        const argument = binding.argumentExpression.trim()
        if (!/^[A-Za-z_$][\w$]*$/.test(argument)) continue
        const formalType = target.parameterTypes?.[binding.index]
        if (!formalType || !sameKnownType(formalType, binding.parameterType)) continue

        const matching = available.filter(instance =>
          instance.sourcePath === callEntry.source.path
          && instance.declarationId === flow.sourceDeclarationId
          && instance.variableName === argument
          && instance.startOffset <= callEntry.call.range.startOffset
          && callEntry.call.range.startOffset < instance.endOffset
          && sameKnownType(instance.allocatedType, formalType))
        const identities = new Map(matching.map(instance => [instance.creationCallSiteId, instance]))
        if (identities.size !== 1) continue
        const instance = [...identities.values()][0]!
        const id = targetPath + '#object-parameter:' + target.id + ':' + binding.index + ':' + instance.creationCallSiteId
        if (seen.has(id)) continue
        seen.add(id)
        propagated.push({
          ...instance,
          id,
          variableName: binding.parameterName,
          declaredType: formalType,
          declarationId: target.id,
          methodName: target.qualifiedName,
          sourcePath: targetPath,
          startOffset: target.range.startOffset,
          endOffset: target.range.endOffset,
          startLine: target.range.startLine,
          endLine: target.range.endLine,
          bindingKind: 'parameter',
          confidence: 'resolved-cross-method-parameter-binding',
          evidence: 'resolved-call-argument-and-formal-parameter-type',
        })
        changed = true
      }
    }
    if (!changed) break
  }
  return propagated
}
