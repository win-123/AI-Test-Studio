import type { JavaParsedSource } from './parser.js'
import { extractJavaFieldAccessFacts, type JavaFieldAccessFact } from './field-access-flow.js'
import { analyzeJavaFieldAccessVisibilityDiagnostics } from './field-visibility.js'

export type JavaFieldNameDiagnosticReason =
  | 'missing-field'
  | 'ambiguous-field'
  | 'inaccessible-field'
  | 'unresolved-protected-receiver'
  | 'unresolved-owner'
  | 'unresolved-inheritance'

export interface JavaFieldNameDiagnostic {
  id: string
  sourcePath: string
  declarationId: string
  /** Exact parser fact that produced this diagnostic, when available. */
  accessId?: string
  startOffset?: number
  endOffset?: number
  fieldName: string
  receiverExpression: string
  reason: JavaFieldNameDiagnosticReason
  confidence: 'candidate' | 'unresolved'
  candidateFieldDeclarationIds: string[]
}

/**
 * Resolves explicit this/super field names against the selected source set.
 * Name lookup stops at the first declaring type (field hiding); visibility is
 * evaluated separately so an inaccessible declaration is not mistaken for
 * an absent field. This intentionally does not infer arbitrary receiver types.
 */
export function analyzeJavaFieldNameDiagnostics(
  sources: readonly JavaParsedSource[],
): JavaFieldNameDiagnostic[] {
  const declarations = sources.flatMap(source => source.declarations)
  const typeKinds = ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration']
  const types = declarations.filter(item => typeKinds.includes(item.kind))
  const sourceByTypeId = new Map(sources.flatMap(source =>
    source.declarations.filter(item => typeKinds.includes(item.kind)).map(item => [item.id, source] as const)))
  const resolveType = (name: string, source: JavaParsedSource) => {
    const normalized = name.trim().replace(/<.*$/, '').replace(/\\[\\]$/, '')
    const simple = normalized.split('.').pop()!
    if (normalized.includes('.')) {
      const matches = types.filter(item => item.qualifiedName === normalized)
      return matches.length === 1 ? matches[0] : undefined
    }
    const explicit = source.imports.filter(item =>
      !item.isStatic && !item.isWildcard && item.name.split('.').pop() === simple)
    if (explicit.length) {
      const names = new Set(explicit.map(item => item.name))
      const matches = types.filter(item => names.has(item.qualifiedName))
      return names.size === 1 && matches.length === 1 ? matches[0] : undefined
    }
    const samePackage = types.filter(item =>
      item.qualifiedName === (source.packageName ? source.packageName + '.' : '') + simple)
    if (samePackage.length) return samePackage.length === 1 ? samePackage[0] : undefined
    const wildcard = source.imports.filter(item => !item.isStatic && item.isWildcard)
      .map(item => item.name.replace(/\\.\\*$/, ''))
    const imported = types.filter(item => wildcard.some(pkg => item.qualifiedName === pkg + '.' + simple))
    if (imported.length) return imported.length === 1 ? imported[0] : undefined
    const global = types.filter(item => item.name === simple)
    return global.length === 1 ? global[0] : undefined
  }

  const diagnostics: JavaFieldNameDiagnostic[] = []
  const emit = (source: JavaParsedSource, declarationId: string, name: string, receiver: string,
    reason: JavaFieldNameDiagnosticReason, candidates: string[] = [], confidence: 'candidate' | 'unresolved' = 'candidate',
    access?: { id: string; startOffset: number; endOffset: number }) => {
    diagnostics.push({
      id: declarationId + ':' + receiver + ':' + name + ':' + reason + ':' + (access?.id ?? 'unknown'),
      sourcePath: source.path, declarationId,
      ...(access ? { accessId: access.id, startOffset: access.startOffset, endOffset: access.endOffset } : {}),
      fieldName: name,
      receiverExpression: receiver, reason, confidence,
      candidateFieldDeclarationIds: candidates.sort(),
    })
  }

  for (const source of sources) {
    const declarationsById = new Map(source.declarations.map(item => [item.id, item]))
    for (const fact of source.dataFlowFacts ?? []) {
      if (fact.kind !== 'field-access' || !fact.declarationId) continue
      const method = declarationsById.get(fact.declarationId)
      const owner = method?.ownerId ? declarationsById.get(method.ownerId) : undefined
      if (!owner) {
        emit(source, fact.declarationId, fact.expression.split('.').pop() ?? fact.expression,
          fact.expression.includes('.') ? fact.expression.slice(0, fact.expression.lastIndexOf('.')) : 'this',
          'unresolved-owner', [], 'unresolved', { id: fact.id, startOffset: fact.range.startOffset, endOffset: fact.range.endOffset })
        continue
      }
      const expression = fact.expression.trim()
      const split = expression.lastIndexOf('.')
      if (split <= 0) continue
      const receiver = expression.slice(0, split).trim()
      const fieldName = expression.slice(split + 1).trim()
      if (!/^[A-Za-z_$][\\w$]*$/.test(fieldName) || !['this', 'super'].includes(receiver)) continue

      let current = owner
      if (receiver === 'super') {
        if (!owner.superClass) {
          emit(source, fact.declarationId, fieldName, receiver, 'missing-field', [], 'candidate', { id: fact.id, startOffset: fact.range.startOffset, endOffset: fact.range.endOffset })
          continue
        }
        const parentSource = sourceByTypeId.get(owner.id) ?? source
        const parent = resolveType(owner.superClass, parentSource)
        if (!parent) {
          emit(source, fact.declarationId, fieldName, receiver, 'unresolved-inheritance', [], 'unresolved', { id: fact.id, startOffset: fact.range.startOffset, endOffset: fact.range.endOffset })
          continue
        }
        current = parent
      }

      const visited = new Set<string>()
      let found = false
      while (current && !visited.has(current.id)) {
        visited.add(current.id)
        const fields = declarations.filter(item =>
          item.kind === 'fieldDeclaration' && item.ownerId === current.id && item.name === fieldName)
        if (fields.length > 1) {
          emit(source, fact.declarationId, fieldName, receiver, 'ambiguous-field', fields.map(item => item.id), 'candidate', { id: fact.id, startOffset: fact.range.startOffset, endOffset: fact.range.endOffset })
          found = true
          break
        }
        if (fields.length === 1) {
          found = true
          break
        }
        if (!current.superClass) break
        const currentSource = sourceByTypeId.get(current.id) ?? source
        const parent = resolveType(current.superClass, currentSource)
        if (!parent) {
          emit(source, fact.declarationId, fieldName, receiver, 'unresolved-inheritance', [], 'unresolved', { id: fact.id, startOffset: fact.range.startOffset, endOffset: fact.range.endOffset })
          found = true
          break
        }
        current = parent
      }
      if (!found) emit(source, fact.declarationId, fieldName, receiver, 'missing-field', [], 'candidate', { id: fact.id, startOffset: fact.range.startOffset, endOffset: fact.range.endOffset })
    }
  }

  // Reuse declaration-identity-aware visibility checks for resolved accesses.
  const accesses = extractJavaFieldAccessFacts(sources)
  const visibility = analyzeJavaFieldAccessVisibilityDiagnostics(sources, accesses)
  for (const item of visibility) {
    if (item.reason !== 'inaccessible-field' && item.reason !== 'unresolved-protected-receiver') continue
    const accessId = item.id.split(':visibility:')[0]
    const access = accesses.find(candidate => candidate.id === accessId
      && candidate.fieldDeclarationId === item.fieldDeclarationId
      && candidate.sourcePath === item.sourcePath && candidate.fieldName === item.fieldName)
    if (!access) continue
    const parsedSource = sources.find(source => source.path === item.sourcePath)!
    const fact = (parsedSource.dataFlowFacts ?? []).find(candidate => candidate.id === access.id)
    emit(parsedSource, access.declarationId, item.fieldName, access.receiverExpression,
      item.reason, [item.fieldDeclarationId], item.confidence,
      fact ? { id: fact.id, startOffset: fact.range.startOffset, endOffset: fact.range.endOffset } : undefined)
  }
  return diagnostics
}
