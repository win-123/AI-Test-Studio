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

export interface JavaFieldAccessResolutionDiagnostic {
  id: string
  sourcePath: string
  typeQualifiedName: string
  superTypeName: string
  reason: 'missing-superclass' | 'ambiguous-superclass' | 'cyclic-superclass'
  confidence: 'candidate'
}

/**
 * Reports inheritance edges that cannot be safely resolved. This is a static
 * source-set diagnostic; it does not attempt classpath or runtime resolution.
 */
export function analyzeJavaFieldAccessResolutionDiagnostics(
  sources: readonly JavaParsedSource[],
): JavaFieldAccessResolutionDiagnostic[] {
  const declarations = sources.flatMap(source => source.declarations)
  const typeKinds = ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration']
  const types = declarations.filter(item => typeKinds.includes(item.kind))
  const sourceByTypeId = new Map(sources.flatMap(source =>
    source.declarations.filter(item => typeKinds.includes(item.kind)).map(item => [item.id, source] as const)))
  const resolveType = (name: string, source: JavaParsedSource) => {
    const normalized = name.trim().replace(/<.*$/, '').replace(/\\[\\]$/, '')
    const simple = normalized.split('.').pop()!
    if (normalized.includes('.')) {
      const exact = types.filter(item => item.qualifiedName === normalized)
      return exact.length === 1 ? exact[0] : undefined
    }
    const explicit = source.imports.filter(item => !item.isStatic && !item.isWildcard
      && item.name.split('.').pop() === simple)
    if (explicit.length) {
      const imported = new Set(explicit.map(item => item.name))
      const matches = types.filter(item => imported.has(item.qualifiedName))
      return imported.size === 1 && matches.length === 1 ? matches[0] : undefined
    }
    const samePackage = types.filter(item =>
      item.qualifiedName === (source.packageName ? source.packageName + '.' : '') + simple)
    if (samePackage.length) return samePackage.length === 1 ? samePackage[0] : undefined
    const wildcard = source.imports.filter(item => !item.isStatic && item.isWildcard)
      .map(item => item.name.replace(/\\.\\*$/, ''))
    const onDemand = types.filter(item => wildcard.some(pkg => item.qualifiedName === pkg + '.' + simple))
    if (onDemand.length) return onDemand.length === 1 ? onDemand[0] : undefined
    const globallyUnique = types.filter(item => item.name === simple)
    return globallyUnique.length === 1 ? globallyUnique[0] : undefined
  }
  const output: JavaFieldAccessResolutionDiagnostic[] = []
  for (const source of sources) {
    for (const type of source.declarations.filter(item => typeKinds.includes(item.kind))) {
      const visited = new Set<string>([type.id])
      let current = type
      while (current.superClass) {
        const currentSource = sourceByTypeId.get(current.id) ?? source
        const parentMatches = (() => {
          const name = current.superClass!.trim().replace(/<.*$/, '').replace(/\\[\\]$/, '')
          const simple = name.split('.').pop()!
          if (name.includes('.')) return types.filter(item => item.qualifiedName === name)
          const explicit = currentSource.imports.filter(item => !item.isStatic && !item.isWildcard
            && item.name.split('.').pop() === simple)
          if (explicit.length) {
            const imported = new Set(explicit.map(item => item.name))
            return types.filter(item => imported.has(item.qualifiedName))
          }
          const samePackage = types.filter(item =>
            item.qualifiedName === (currentSource.packageName ? currentSource.packageName + '.' : '') + simple)
          if (samePackage.length) return samePackage
          const wildcard = currentSource.imports.filter(item => !item.isStatic && item.isWildcard)
            .map(item => item.name.replace(/\\.\\*$/, ''))
          const onDemand = types.filter(item => wildcard.some(pkg => item.qualifiedName === pkg + '.' + simple))
          return onDemand.length ? onDemand : types.filter(item => item.name === simple)
        })()
        const reason = parentMatches.length === 0 ? 'missing-superclass'
          : parentMatches.length > 1 ? 'ambiguous-superclass' : undefined
        if (reason) {
          output.push({ id: type.id + ':super:' + current.id, sourcePath: currentSource.path,
            typeQualifiedName: type.qualifiedName, superTypeName: current.superClass,
            reason, confidence: 'candidate' })
          break
        }
        const parent = parentMatches[0]!
        if (visited.has(parent.id)) {
          output.push({ id: type.id + ':cycle:' + parent.id, sourcePath: currentSource.path,
            typeQualifiedName: type.qualifiedName, superTypeName: current.superClass,
            reason: 'cyclic-superclass', confidence: 'candidate' })
          break
        }
        visited.add(parent.id)
        current = parent
      }
    }
  }
  return output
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
    const normalized = name.trim().replace(/<.*$/, '').replace(/\[\]$/, '')
    const simpleName = normalized.split('.').pop()!
    const types = allDeclarations.filter(item => typeKinds.includes(item.kind))
    if (normalized.includes('.')) {
      const exact = types.filter(item => item.qualifiedName === normalized)
      return exact.length === 1 ? exact[0] : undefined
    }

    // Java name lookup precedence: explicit single-type import, same package,
    // then on-demand imports. Do not let an unrelated package win by basename.
    const explicitImports = source.imports.filter(item =>
      !item.isStatic && !item.isWildcard && item.name.split('.').pop() === simpleName)
    if (explicitImports.length > 0) {
      const names = new Set(explicitImports.map(item => item.name))
      const matches = types.filter(item => names.has(item.qualifiedName))
      return names.size === 1 && matches.length === 1 ? matches[0] : undefined
    }

    if (source.packageName) {
      const samePackage = types.filter(item =>
        item.qualifiedName === source.packageName + '.' + simpleName)
      if (samePackage.length > 0) return samePackage.length === 1 ? samePackage[0] : undefined
    }

    const wildcardPackages = source.imports
      .filter(item => !item.isStatic && item.isWildcard)
      .map(item => item.name.replace(/\.\*$/, ''))
    if (wildcardPackages.length > 0) {
      const imported = types.filter(item => wildcardPackages.some(pkg =>
        item.qualifiedName === pkg + '.' + simpleName))
      if (imported.length > 0) return imported.length === 1 ? imported[0] : undefined
    }

    const globallyUnique = types.filter(item => item.name === simpleName)
    return globallyUnique.length === 1 ? globallyUnique[0] : undefined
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

      if (!implicit && receiverExpression === 'super') {
        let parent = owner.superClass ? resolveType(owner.superClass, source) : undefined
        const visited = new Set<string>([owner.id])
        let resolvedSuperField: (typeof allDeclarations)[number] | undefined
        let ambiguousSuperField = false
        while (parent && !visited.has(parent.id)) {
          visited.add(parent.id)
          const fields = allDeclarations.filter(item =>
            item.kind === 'fieldDeclaration' && item.ownerId === parent!.id && item.name === fieldName)
          if (fields.length > 1) { ambiguousSuperField = true; break }
          if (fields.length === 1) { resolvedSuperField = fields[0]; break }
          parent = parent.superClass ? resolveType(parent.superClass, source) : undefined
        }
        if (ambiguousSuperField || !resolvedSuperField) continue
        const declaringType = allDeclarations.find(item => item.id === resolvedSuperField!.ownerId)
        if (!declaringType) continue
        implicitFieldOwner = declaringType.qualifiedName
        implicitFieldIsInherited = true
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
          const targetType = resolveType(instance.allocatedType, source)
          if (targetType) {
            let currentType = targetType
            const visited = new Set<string>()
            let targetField: (typeof allDeclarations)[number] | undefined
            let ambiguous = false
            while (!visited.has(currentType.id)) {
              visited.add(currentType.id)
              const fields = allDeclarations.filter(item =>
                item.kind === 'fieldDeclaration' && item.ownerId === currentType.id && item.name === fieldName)
              if (fields.length > 1) { ambiguous = true; break }
              if (fields.length === 1) {
                targetField = fields[0]
                break
              }
              if (!currentType.superClass) break
              const parent = resolveType(currentType.superClass, source)
              if (!parent) break
              currentType = parent
            }
            if (targetField && !ambiguous) {
              const declaringType = allDeclarations.find(item => item.id === targetField!.ownerId)
              if (declaringType) {
                receiverType = targetType.qualifiedName
                resolvedOwner = declaringType.qualifiedName
                objectInstanceId = instance.creationCallSiteId
                resolvedLocalObject = true
              }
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
