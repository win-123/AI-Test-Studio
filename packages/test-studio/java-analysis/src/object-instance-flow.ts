import type { JavaParsedSource } from './parser.js'

export interface JavaObjectInstanceFact {
  id: string
  variableName: string
  declaredType: string
  allocatedType: string
  creationCallSiteId: string
  declarationId: string
  methodName: string
  sourcePath: string
  startLine: number
  endLine: number
  confidence: 'resolved-local-constructor-binding'
  evidence: 'variable-declarator-contains-object-creation'
}

/**
 * Bind a local variable declarator to one constructor call contained in its CST
 * range. Declared and allocated types must match exactly, except for local var.
 * This is an allocation-site identity, not proof of runtime identity after aliasing.
 */
export function traceJavaObjectInstanceFacts(
  sources: readonly JavaParsedSource[],
): JavaObjectInstanceFact[] {
  const result: JavaObjectInstanceFact[] = []
  for (const source of sources) {
    const declarations = new Map(source.declarations.map(item => [item.id, item]))
    for (const fact of source.dataFlowFacts ?? []) {
      if (fact.kind !== 'variable-declaration' || !fact.declarationId) continue
      const method = declarations.get(fact.declarationId)
      if (!method) continue
      const text = fact.expression.trim().replace(/;$/, '').trim()
      const left = text.split('=', 1)[0]?.trim() ?? ''
      const leftMatch = left.match(/^(?:(?:final)\s+)*(?<type>[\w.$<>?,\s\[\]]+?)\s+(?<name>[A-Za-z_$][\w$]*)$/)
      const variableName = leftMatch?.groups?.name
      const declaredType = leftMatch?.groups?.type?.trim().replace(/\s+/g, ' ')
      if (!variableName || !declaredType || !text.includes('=')) continue

      const creations = source.callSites.filter(call =>
        call.kind === 'objectCreationExpression'
        && call.callerDeclarationId === fact.declarationId
        && call.range.startOffset >= fact.range.startOffset
        && call.range.endOffset <= fact.range.endOffset)
      if (creations.length !== 1) continue
      const creation = creations[0]!
      const allocatedType = creation.name.replace(/\s+/g, '')
      const normalizedDeclared = declaredType.replace(/\s+/g, '')
      if (normalizedDeclared !== 'var' && normalizedDeclared !== allocatedType) continue

      result.push({
        id: source.path + '#object-instance:' + creation.range.startOffset + ':' + variableName,
        variableName,
        declaredType,
        allocatedType,
        creationCallSiteId: creation.id,
        declarationId: fact.declarationId,
        methodName: method.name,
        sourcePath: source.path,
        startLine: fact.range.startLine,
        endLine: fact.range.endLine,
        confidence: 'resolved-local-constructor-binding',
        evidence: 'variable-declarator-contains-object-creation',
      })
    }
  }
  return result
}
