import type { JavaParsedSource } from './parser.js'
import type { JavaObjectInstanceFact } from './object-instance-flow.js'

export interface JavaFieldAccessFact {
  id: string
  declarationId: string
  methodName: string
  methodQualifiedName: string
  ownerQualifiedName: string | null
  receiverExpression: string
  receiverType?: string
  /** Static allocation-site key; this does not prove runtime object identity. */
  objectInstanceId?: string
  fieldName: string
  access: 'read' | 'write' | 'read-write'
  sourcePath: string
  startLine: number
  endLine: number
  confidence: 'syntax-only' | 'declared-on-current-class' | 'resolved-local-allocation-site'
  objectIdentity?: 'allocation-site-only'
  evidence: 'tree-sitter-field-access' | 'tree-sitter-implicit-field-identifier' | 'local-allocation-site-and-field-declaration'
}

/**
 * Extract field accesses and resolve simple local receivers only when a unique
 * constructor allocation site (or live simple local alias) and a unique matching
 * source type/field exist. Complex aliases, inheritance dispatch and runtime control flow remain unresolved.
 */
export function extractJavaFieldAccessFacts(
  sources: readonly JavaParsedSource[],
  instances: readonly JavaObjectInstanceFact[] = [],
): JavaFieldAccessFact[] {
  const output: JavaFieldAccessFact[] = []
  const allDeclarations = sources.flatMap(source => source.declarations)
  const typeKinds = ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration']
  const resolveType = (name: string, source: JavaParsedSource) => {
    const normalized = name.trim().replace(/<.*$/, '')
    const simpleName = normalized.split('.').pop()!
    const imported = source.imports.find(item => !item.isStatic && !item.isWildcard
      && item.name.endsWith('.' + simpleName))
    const candidates = allDeclarations.filter(item => typeKinds.includes(item.kind)
      && (item.qualifiedName === normalized
        || (imported !== undefined && item.qualifiedName === imported.name)
        || (!normalized.includes('.') && item.name === simpleName
          && (item.qualifiedName.startsWith((source.packageName ? source.packageName + '.' : '') )
            || allDeclarations.filter(candidate => typeKinds.includes(candidate.kind) && candidate.name === simpleName).length === 1))))
    return candidates.length === 1 ? candidates[0] : undefined
  }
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
      let implicitFieldOwner: string | undefined
      let implicitFieldIsInherited = false

      if (implicit) {
        const nestedInExplicitFieldAccess = facts.some(item =>
          item.kind === 'field-access'
          && item.declarationId === fact.declarationId
          && fact.range.startOffset >= item.range.startOffset
          && fact.range.endOffset <= item.range.endOffset)
        if (nestedInExplicitFieldAccess) continue

        fieldName = expression
        if (!/^[A-Za-z_$][\w$]*$/.test(fieldName)) continue
        const declaredHere = source.declarations.filter(item =>
          item.kind === 'fieldDeclaration' && item.ownerId === owner.id && item.name === fieldName)
        if (declaredHere.length > 1) continue
        if (declaredHere.length === 1) {
          implicitFieldOwner = owner.qualifiedName
        } else {
          let currentType = owner
          const visited = new Set<string>([owner.id])
          let inheritedField: (typeof allDeclarations)[number] | undefined
          let ambiguous = false
          while (currentType.superClass) {
            const parent = resolveType(currentType.superClass, source)
            if (!parent || visited.has(parent.id)) break
            visited.add(parent.id)
            const parentFields = allDeclarations.filter(item =>
              item.kind === 'fieldDeclaration' && item.ownerId === parent.id && item.name === fieldName)
            if (parentFields.length > 1) { ambiguous = true; break }
            if (parentFields.length === 1) {
              inheritedField = parentFields[0]
              break
            }
            currentType = parent
          }
          if (ambiguous || !inheritedField) continue
          const declaringType = allDeclarations.find(item => item.id === inheritedField!.ownerId)
          if (!declaringType) continue
          implicitFieldOwner = declaringType.qualifiedName
          implicitFieldIsInherited = true
        }
        if ((method.parameterNames ?? []).includes(fieldName)) continue

        const localDeclaration = facts.some(item => {
          if (item.declarationId !== fact.declarationId || item.kind !== 'variable-declaration') return false
          const leftHandSide = item.expression.split('=', 1)[0]?.trim() ?? ''
          return leftHandSide.match(/[A-Za-z_$][\w$]*$/)?.[0] === fieldName
        })
        if (localDeclaration) continue

        const isCallName = source.callSites.some(call =>
          call.nameRange !== undefined
          && call.name === fieldName
          && fact.range.startOffset === call.nameRange.startOffset
          && fact.range.endOffset === call.nameRange.endOffset)
        if (isCallName) continue
      } else {
        const split = expression.lastIndexOf('.')
        if (split <= 0 || split === expression.length - 1) continue
        receiverExpression = expression.slice(0, split).trim()
        fieldName = expression.slice(split + 1).trim()
        if (!/^[A-Za-z_$][\w$]*$/.test(fieldName)) continue
      }

      if (!implicit && receiverExpression === 'this') {
        const currentFields = source.declarations.filter(item =>
          item.kind === 'fieldDeclaration' && item.ownerId === owner.id && item.name === fieldName)
        if (currentFields.length > 1) continue
        if (currentFields.length === 0) {
          let currentType = owner
          const visited = new Set<string>([owner.id])
          let inheritedField: (typeof allDeclarations)[number] | undefined
          let ambiguous = false
          while (currentType.superClass) {
            const parent = resolveType(currentType.superClass, source)
            if (!parent || visited.has(parent.id)) break
            visited.add(parent.id)
            const parentFields = allDeclarations.filter(item =>
              item.kind === 'fieldDeclaration' && item.ownerId === parent.id && item.name === fieldName)
            if (parentFields.length > 1) { ambiguous = true; break }
            if (parentFields.length === 1) {
              inheritedField = parentFields[0]
              break
            }
            currentType = parent
          }
          if (ambiguous) continue
          if (inheritedField) {
            const declaringType = allDeclarations.find(item => item.id === inheritedField!.ownerId)
            if (!declaringType) continue
            implicitFieldOwner = declaringType.qualifiedName
            implicitFieldIsInherited = true
          }
        }
      }


      let access: JavaFieldAccessFact['access'] = 'read'
      for (const assignment of facts) {
        if (assignment.kind !== 'assignment' || assignment.declarationId !== fact.declarationId) continue
        const text = assignment.expression.trim().replace(/;$/, '').trim()
        const match = text.match(/^(.+?)\s*(\+=|-=|\*=|\/=|%=|&=|\|=|\^=|=)/)
        if (match?.[1]?.trim() === (implicit ? fieldName : expression)
          && assignment.range.startOffset <= fact.range.startOffset
          && fact.range.endOffset <= assignment.range.endOffset) {
          access = match[2] === '=' ? 'write' : 'read-write'
          break
        }
      }

      const declaredOnCurrentClass = (implicit && !implicitFieldIsInherited)
        || (receiverExpression === 'this' && source.declarations.some(item =>
          item.kind === 'fieldDeclaration' && item.ownerId === owner.id && item.name === fieldName))
      let resolvedOwner = owner.qualifiedName
      let receiverType: string | undefined
      let objectInstanceId: string | undefined
      let resolvedLocalObject = false

      if (!implicit && receiverExpression && receiverExpression !== 'this' && receiverExpression !== 'super') {
        const sameReceiverInstances = instances.filter(item =>
          item.sourcePath === source.path
          && item.declarationId === fact.declarationId
          && item.variableName === receiverExpression)
        const matchingInstances = sameReceiverInstances.filter(item =>
          item.startOffset <= fact.range.startOffset
          && fact.range.startOffset < item.endOffset)
        // A known alias outside its live interval has been invalidated by reassignment.
        if (sameReceiverInstances.length > 0 && matchingInstances.length === 0) continue
        if (matchingInstances.length === 1) {
          const instance = matchingInstances[0]!
          const simpleType = instance.allocatedType.split('<', 1)[0]!.split('.').pop()!
          const matchingTypes = allDeclarations.filter(item =>
            ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(item.kind)
            && (item.qualifiedName === instance.allocatedType
              || item.name === simpleType
              || item.qualifiedName.endsWith('.' + simpleType)))
          if (matchingTypes.length === 1) {
            const targetType = matchingTypes[0]!
            const targetField = allDeclarations.find(item =>
              item.kind === 'fieldDeclaration' && item.ownerId === targetType.id && item.name === fieldName)
            if (targetField) {
              receiverType = targetType.qualifiedName
              resolvedOwner = targetType.qualifiedName
              objectInstanceId = instance.creationCallSiteId
              resolvedLocalObject = true
            }
          }
        }
      }

      output.push({
        id: fact.id,
        declarationId: fact.declarationId,
        methodName: method.name,
        methodQualifiedName: method.qualifiedName,
        ownerQualifiedName: resolvedLocalObject ? resolvedOwner : (implicitFieldOwner ?? owner.qualifiedName),
        receiverExpression: implicit ? 'this (implicit)' : receiverExpression,
        ...(receiverType === undefined ? {} : { receiverType }),
        ...(objectInstanceId === undefined ? {} : { objectInstanceId, objectIdentity: 'allocation-site-only' as const }),
        fieldName,
        access,
        sourcePath: source.path,
        startLine: fact.range.startLine,
        endLine: fact.range.endLine,
        confidence: resolvedLocalObject ? 'resolved-local-allocation-site'
          : declaredOnCurrentClass ? 'declared-on-current-class' : 'syntax-only',
        evidence: resolvedLocalObject ? 'local-allocation-site-and-field-declaration'
          : implicit ? 'tree-sitter-implicit-field-identifier' : 'tree-sitter-field-access',
      })
    }
  }
  return output
}
