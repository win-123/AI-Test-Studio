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
  evidence: 'variable-declarator-range-contains-object-creation'
}

/**
 * Bind a local variable declarator to a constructor call only when the
 * constructor CST range is contained by that declarator and declared/allocated
 * types match exactly (or the declaration uses Java's local `var`).
 * This identifies a local allocation site, not runtime object identity across
 * assignments, aliases, branches, fields, or method boundaries.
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
      const match = text.match(/^(?:(?:final|volatile|transient)\\s+)*(?<type>[\\w.$<>?,\\s\\[\\]]+?)\\s+(?<name>[A-Za-z_$][\\w$]*)\\s*=\\s*$/)
      // The initializer is retained in the complete declarator text; parse the
      // left side separately so nested generic/array type spelling is preserved.
      const left = text.split('=', 1)[0]?.trim() ?? ''
      const leftMatch = left.match(/^(?:(?:final)\\s+)*(?<type>[\\w.$<>?,\\s\\[\\]]+?)\\s+(?<name>[A-Za-z_$][\\w$]*)$/)
      const variableName = leftMatch?.groups?.name
      const declaredType = leftMatch?.groups?.type?.trim().replace(/\\s+/g, ' ')
      if (!variableName || !declaredType) continue
      const creations = source.callSites.filter(call =>
        call.kind === 'objectCreationExpression'
        && call.callerDeclarationId === fact.declarationId
        && call.range.startOffset >= fact.range.startOffset
        && call.range.endOffset <= fact.range.endOffset)
      if (creations.length !== 1) continue
      const creation = creations[0]!
      const allocatedType = creation.name.replace(/\\s+/g, '')
      const normalizedDeclared = declaredType.replace(/\\s+/g, '')
      if (normalizedDeclared !== 'var' && normalizedDeclared !== allocatedType) continue
      result.push({
        id: `${source.path}#object-instance:${creation.range.startOffset}:${variableName}`,
        variableName, declaredType, allocatedType, creationCallSiteId: creation.id,
        declarationId: fact.declarationId, methodName: method.name, sourcePath: source.path,
        startLine: fact.range.startLine, endLine: fact.range.endLine,
        confidence: 'resolved-local-constructor-binding',
        evidence: 'variable-declarator-range-contains-object-creation',
      })
    }
  }
  return result
}