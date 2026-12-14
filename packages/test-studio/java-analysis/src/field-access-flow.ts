import type { JavaParsedSource } from './parser.js'

export interface JavaFieldAccessFact {
  id: string
  declarationId: string
  methodName: string
  methodQualifiedName: string
  ownerQualifiedName: string | null
  receiverExpression: string
  fieldName: string
  access: 'read' | 'write' | 'read-write'
  sourcePath: string
  startLine: number
  endLine: number
  confidence: 'syntax-only' | 'declared-on-current-class'
  evidence: 'tree-sitter-field-access'
}

/**
 * Extracts explicit Java field_access expressions. A write is asserted only
 * when the exact access is the assignment LHS; compound assignments are read-write.
 * Receiver type resolution is deliberately not inferred from variable names.
 */
export function extractJavaFieldAccessFacts(
  sources: readonly JavaParsedSource[],
): JavaFieldAccessFact[] {
  const output: JavaFieldAccessFact[] = []
  for (const source of sources) {
    const declarations = new Map(source.declarations.map(item => [item.id, item]))
    const facts = source.dataFlowFacts ?? []
    for (const fact of facts) {
      if (fact.kind !== 'field-access' || !fact.declarationId) continue
      const expression = fact.expression.trim()
      const split = expression.lastIndexOf('.')
      if (split <= 0 || split === expression.length - 1) continue
      const receiverExpression = expression.slice(0, split).trim()
      const fieldName = expression.slice(split + 1).trim()
      if (!/^[A-Za-z_$][\w$]*$/.test(fieldName)) continue

      let access: JavaFieldAccessFact['access'] = 'read'
      for (const assignment of facts) {
        if (assignment.kind !== 'assignment' || assignment.declarationId !== fact.declarationId) continue
        const text = assignment.expression.trim().replace(/;$/, '').trim()
        const escaped = expression.replace(/[.*+?^\u0024{}()|[\]\\]/g, '\\$&')
        const match = text.match(new RegExp('^\\s*' + escaped + '\\s*(=|[+\\-*/%&|^]=)'))
        if (match) {
          access = match[1] === '=' ? 'write' : 'read-write'
          break
        }
      }

      const method = declarations.get(fact.declarationId)
      const owner = method?.ownerId ? declarations.get(method.ownerId) : undefined
      const isThis = receiverExpression === 'this'
      const declaredHere = isThis && source.declarations.some(item =>
        item.kind === 'fieldDeclaration' && item.ownerId === owner?.id && item.name === fieldName)
      output.push({
        id: fact.id,
        declarationId: fact.declarationId,
        methodName: method?.name ?? 'unknown',
        methodQualifiedName: method?.qualifiedName ?? 'unknown',
        ownerQualifiedName: owner?.qualifiedName ?? null,
        receiverExpression,
        fieldName,
        access,
        sourcePath: source.path,
        startLine: fact.range.startLine,
        endLine: fact.range.endLine,
        confidence: declaredHere ? 'declared-on-current-class' : 'syntax-only',
        evidence: 'tree-sitter-field-access',
      })
    }
  }
  return output
}
