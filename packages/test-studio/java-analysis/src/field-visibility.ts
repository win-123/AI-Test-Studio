import type { JavaParsedSource } from './parser.js'
import type { JavaFieldAccessFact } from './field-access-flow.js'

export type JavaFieldVisibilityDiagnosticReason =
  | 'inaccessible-field'
  | 'unresolved-owner'
  | 'unresolved-protected-receiver'

export interface JavaFieldVisibilityDiagnostic {
  id: string
  sourcePath: string
  fieldName: string
  fieldDeclarationId: string
  accessingTypeQualifiedName: string
  declaringTypeQualifiedName: string
  reason: JavaFieldVisibilityDiagnosticReason
  confidence: 'candidate' | 'unresolved'
}

/**
 * Checks visibility only for accesses whose field declaration identity is already
 * established. It never upgrades syntax-only field-name matches into declarations.
 * Missing/ambiguous name lookup remains the responsibility of the field resolver.
 */
export function analyzeJavaFieldAccessVisibilityDiagnostics(
  sources: readonly JavaParsedSource[],
  accesses: readonly JavaFieldAccessFact[],
): JavaFieldVisibilityDiagnostic[] {
  const declarations = sources.flatMap(source => source.declarations)
  const types = declarations.filter(item =>
    ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(item.kind))
  const sourceByTypeId = new Map(sources.flatMap(source =>
    source.declarations.filter(item =>
      ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(item.kind))
      .map(item => [item.id, source] as const)))
  const byQualifiedName = (name: string | undefined) => name
    ? types.filter(item => item.qualifiedName === name) : []
  const isSubtype = (childId: string, parentId: string): boolean => {
    const visited = new Set<string>()
    let current = types.find(item => item.id === childId)
    while (current?.superClass) {
      const source = sourceByTypeId.get(current.id)
      if (!source) return false
      const normalized = current.superClass.trim().replace(/<.*$/, '').replace(/\\[\\]$/, '')
      const simple = normalized.split('.').pop()!
      const candidates = normalized.includes('.')
        ? byQualifiedName(normalized)
        : (() => {
            const explicit = source.imports.filter(item =>
              !item.isStatic && !item.isWildcard && item.name.split('.').pop() === simple)
            if (explicit.length) return types.filter(item => explicit.some(entry => entry.name === item.qualifiedName))
            const samePackage = byQualifiedName((source.packageName ? source.packageName + '.' : '') + simple)
            if (samePackage.length) return samePackage
            const wildcard = source.imports.filter(item => !item.isStatic && item.isWildcard)
              .map(item => item.name.replace(/\\.\\*$/, ''))
            const imported = types.filter(item => wildcard.some(pkg => item.qualifiedName === pkg + '.' + simple))
            return imported.length ? imported : types.filter(item => item.name === simple)
          })()
      if (candidates.length !== 1 || visited.has(candidates[0]!.id)) return false
      const parent = candidates[0]!
      if (parent.id === parentId) return true
      visited.add(parent.id)
      current = parent
    }
    return false
  }

  const output: JavaFieldVisibilityDiagnostic[] = []
  for (const access of accesses) {
    if (!access.fieldDeclarationId) continue
    const source = sources.find(item => item.path === access.sourcePath)
    const method = source?.declarations.find(item => item.id === access.declarationId)
    const accessingType = method?.ownerId
      ? source?.declarations.find(item => item.id === method.ownerId) : undefined
    const field = declarations.find(item =>
      item.kind === 'fieldDeclaration' && item.id === access.fieldDeclarationId)
    const declaringType = field?.ownerId
      ? declarations.find(item => item.id === field.ownerId) : undefined
    if (!accessingType || !declaringType || !field) continue

    const modifiers = field.modifiers ?? []
    const samePackage = (source?.packageName ?? '') ===
      (sourceByTypeId.get(declaringType.id)?.packageName ?? '')
    const isPrivate = modifiers.includes('private')
    const isProtected = modifiers.includes('protected')
    const isPublic = modifiers.includes('public')
    let allowed = isPublic || (!isPrivate && !isProtected && samePackage)
    if (isPrivate) allowed = accessingType.id === declaringType.id
    if (isProtected) {
      allowed = samePackage || isSubtype(accessingType.id, declaringType.id)
      if (allowed && !samePackage && access.receiverExpression !== 'this'
        && access.receiverExpression !== 'this (implicit)' && access.receiverExpression !== 'super') {
        if (!access.receiverType) {
          output.push({
            id: access.id + ':visibility:' + field.id,
            sourcePath: access.sourcePath, fieldName: access.fieldName,
            fieldDeclarationId: field.id,
            accessingTypeQualifiedName: accessingType.qualifiedName,
            declaringTypeQualifiedName: declaringType.qualifiedName,
            reason: 'unresolved-protected-receiver', confidence: 'unresolved',
          })
          continue
        }
        const receiverTypes = byQualifiedName(access.receiverType)
        if (receiverTypes.length !== 1) {
          output.push({
            id: access.id + ':visibility:' + field.id,
            sourcePath: access.sourcePath, fieldName: access.fieldName,
            fieldDeclarationId: field.id,
            accessingTypeQualifiedName: accessingType.qualifiedName,
            declaringTypeQualifiedName: declaringType.qualifiedName,
            reason: 'unresolved-protected-receiver', confidence: 'unresolved',
          })
          continue
        }
        allowed = isSubtype(receiverTypes[0]!.id, accessingType.id)
      }
    }
    if (!allowed) output.push({
      id: access.id + ':visibility:' + field.id,
      sourcePath: access.sourcePath, fieldName: access.fieldName,
      fieldDeclarationId: field.id,
      accessingTypeQualifiedName: accessingType.qualifiedName,
      declaringTypeQualifiedName: declaringType.qualifiedName,
      reason: 'inaccessible-field', confidence: 'candidate',
    })
  }
  return output
}
