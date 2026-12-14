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
  evidence: 'tree-sitter-field-access' | 'tree-sitter-implicit-field-identifier'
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
      if (!fact.declarationId) continue
      const method = declarations.get(fact.declarationId)
      const owner = method?.ownerId ? declarations.get(method.ownerId) : undefined
      if (!method || !owner) continue

      const implicit = fact.kind === 'identifier-candidate' && fact.syntaxType === 'identifier'
      if (fact.kind !== 'field-access' && !implicit) continue
      const expression = fact.expression.trim()
      let receiverExpression = ''
      let fieldName = ''
      if (implicit) {
        const nestedInExplicitFieldAccess = facts.some(item => item.kind === 'field-access'
          && item.declarationId === fact.declarationId
          && fact.range.startOffset >= item.range.startOffset
          && fact.range.endOffset <= item.range.endOffset)
        if (nestedInExplicitFieldAccess) continue
        fieldName = expression
        if (!/^[A-Za-z_$][\w$]*$/.test(fieldName)) continue
        const declaredHere = source.declarations.some(item =>
          item.kind === 'fieldDeclaration' && item.ownerId === owner.id && item.name === fieldName)
        if (!declaredHere) continue

        // A name declared as a parameter or any local in this method is shadowed.
        if ((method.parameterNames ?? []).includes(fieldName)) continue
        const localDeclaration = facts.some(item => {
          if (item.declarationId !== fact.declarationId || item.kind !== 'variable-declaration') return false
          const leftHandSide = item.expression.split('=', 1)[0]?.trim() ?? ''
          return leftHandSide.match(/[A-Za-z_$][\\w$]*$/)?.[0] === fieldName
        })
        if (localDeclaration) continue

        // Avoid treating an invocation's method-name identifier as a field read.
        const isInvocationName = source.callSites.some(call =>
          call.kind === 'methodInvocation'
          && call.name === fieldName
          && fact.range.startOffset >= call.range.startOffset
          && fact.range.endOffset <= call.range.endOffset
          && fact.range.startOffset >= call.range.endOffset - call.name.length - 2)
        if (isInvocationName) continue
      } else {
        const split = expression.lastIndexOf('.')
        if (split <= 0 || split === expression.length - 1) continue
        receiverExpression = expression.slice(0, split).trim()
        fieldName = expression.slice(split + 1).trim()
        if (!/^[A-Za-z_$][\w$]*$/.test(fieldName)) continue
      }

      let access: JavaFieldAccessFact['access'] = 'read'
      for (const assignment of facts) {
        if (assignment.kind !== 'assignment' || assignment.declarationId !== fact.declarationId) continue
        const text = assignment.expression.trim().replace(/;$/, '').trim()
        const target = implicit ? fieldName : expression
        const escaped = target.replace(/[.*+?^\u0024{}()|[\]\\]/g, '\\$&')
          && new RegExp('(?:^|[,;]\\s*)' + fieldName.replace(/[.*+?^\u0024{}()|[\]\\]/g, '\\$&') + '\\s*=').test(item.expression))
        if (match) {
          access = match[1] === '=' ? 'write' : 'read-write'
          break
        }
      }

      const declaredHere = implicit
        || (receiverExpression === 'this' && source.declarations.some(item =>
          item.kind === 'fieldDeclaration' && item.ownerId === owner.id && item.name === fieldName))
      output.push({
        id: fact.id,
        declarationId: fact.declarationId,
        methodName: method.name,
        methodQualifiedName: method.qualifiedName,
        ownerQualifiedName: owner.qualifiedName,
        receiverExpression: implicit ? 'this (implicit)' : receiverExpression,
        fieldName,
        access,
        sourcePath: source.path,
        startLine: fact.range.startLine,
        endLine: fact.range.endLine,
        confidence: declaredHere ? 'declared-on-current-class' : 'syntax-only',
        evidence: implicit ? 'tree-sitter-implicit-field-identifier' : 'tree-sitter-field-access',
      })
    }
  return output
}
