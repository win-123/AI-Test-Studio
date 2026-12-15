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
  startOffset: number
  endOffset: number
  startLine: number
  endLine: number
  bindingKind: 'allocation' | 'alias' | 'parameter'
  confidence: 'resolved-local-constructor-binding' | 'resolved-local-alias-binding' | 'resolved-cross-method-parameter-binding'
  evidence: 'typed-variable-declarator-contains-object-creation' | 'same-method-simple-identifier-assignment' | 'resolved-call-argument-and-formal-parameter-type'
}

/**
 * Extract allocation sites and time-bounded local variable bindings.
 * Alias bindings are accepted only for simple identifier-to-identifier assignments
 * whose source variable has a live, previously established binding in the same method.
 * Any other assignment invalidates the target variable's previous binding.
 */
export function traceJavaObjectInstanceFacts(
  sources: readonly JavaParsedSource[],
): JavaObjectInstanceFact[] {
  const result: JavaObjectInstanceFact[] = []
  const typeKinds = ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration']
  const allTypes = sources.flatMap(item => item.declarations.filter(declaration => typeKinds.includes(declaration.kind)))
  const sourceByTypeId = new Map(sources.flatMap(item => item.declarations
    .filter(declaration => typeKinds.includes(declaration.kind)).map(declaration => [declaration.id, item] as const)))
  const isTypeAccessible = (type: typeof allTypes[number], source: JavaParsedSource): boolean => {
    const declaringSource = sourceByTypeId.get(type.id)
    if (!declaringSource) return false
    // Top-level package-private types are visible only inside their package.
    if (!type.ownerId) {
      return type.modifiers.includes('public') || declaringSource.packageName === source.packageName
    }
    const modifiers = new Set(type.modifiers)
    // Private member types require enclosing/nest access information that this
    // resolver does not currently model. Protected cross-package access also
    // depends on the accessing subclass context, so neither is inferred here.
    if (modifiers.has('private')) return false
    if (!modifiers.has('public') && declaringSource.packageName !== source.packageName) return false

    // A visible member type cannot be reached through an inaccessible enclosing
    // type. Check every enclosing member type and the top-level owner as well.
    const owner = allTypes.find(item => item.id === type.ownerId)
    if (!owner) return false
    if (owner.ownerId) return isTypeAccessible(owner, source)
    const ownerSource = sourceByTypeId.get(owner.id)
    return Boolean(ownerSource && (owner.modifiers.includes('public')
      || ownerSource.packageName === source.packageName))
  }
  const resolveType = (name: string, source: JavaParsedSource) => {
    const accessibleTypes = allTypes.filter(item => isTypeAccessible(item, source))
    const rawName = name.trim().replace(/\s+/g, '')
    // This resolver proves class/interface identity only. Array and varargs
    // types are not interchangeable with their component class types.
    if (rawName.endsWith('[]') || rawName.endsWith('...')) return undefined
    let depth = 0
    let erased = ''
    for (const character of rawName) {
      if (character === '<') { depth++; continue }
      if (character === '>') { depth = Math.max(0, depth - 1); continue }
      if (depth === 0) erased += character
    }
    const normalized = erased
    const simple = normalized.split('.').pop()!
    if (normalized.includes('.')) {
      const qualifiedCandidates = new Set([normalized,
        ...(source.packageName ? [source.packageName + '.' + normalized] : []),
        ...source.imports.filter(item => !item.isStatic && !item.isWildcard
          && item.name === normalized)
          .map(item => item.name),
      ])
      const exact = accessibleTypes.filter(item => qualifiedCandidates.has(item.qualifiedName))
      return exact.length === 1 ? exact[0] : undefined
    }
    const explicit = source.imports.filter(item => !item.isStatic && !item.isWildcard
      && item.name.split('.').pop() === simple)
    if (explicit.length) {
      const names = new Set(explicit.map(item => item.name))
      const matches = accessibleTypes.filter(item => names.has(item.qualifiedName))
      return names.size === 1 && matches.length === 1 ? matches[0] : undefined
    }
    if (source.packageName) {
      const samePackage = accessibleTypes.filter(item => item.qualifiedName === source.packageName + '.' + simple)
      if (samePackage.length) return samePackage.length === 1 ? samePackage[0] : undefined
    }
    const wildcardPackages = source.imports.filter(item => !item.isStatic && item.isWildcard)
      .map(item => item.name.replace('.*', ''))
    const imported = accessibleTypes.filter(item => wildcardPackages.some(pkg => item.qualifiedName === pkg + '.' + simple))
    if (imported.length) return imported.length === 1 ? imported[0] : undefined
    // A globally unique simple name is not enough in Java: a type in another
    // package is not visible without an applicable import or same-package match.
    return undefined
  }
  const isKnownAssignable = (allocatedName: string, declaredName: string, source: JavaParsedSource) => {
    const allocated = resolveType(allocatedName, source)
    const declared = resolveType(declaredName, source)
    if (!allocated || !declared) return false
    const pending = [allocated]
    const visited = new Set<string>()
    while (pending.length > 0) {
      const current = pending.shift()!
      if (current.id === declared.id) return true
      if (visited.has(current.id)) continue
      visited.add(current.id)
      const currentSource = sourceByTypeId.get(current.id) ?? source
      const relatedNames = [...(current.superClass ? [current.superClass] : []), ...(current.interfaces ?? [])]
      for (const relatedName of relatedNames) {
        const related = resolveType(relatedName, currentSource)
        // An unresolved edge cannot prove assignability. Other independently
        // resolved edges may still establish the requested target type.
        if (related && !visited.has(related.id)) pending.push(related)
      }
    }
    return false
  }
  for (const source of sources) {
    const declarations = new Map(source.declarations.map(item => [item.id, item]))
    for (const fact of source.dataFlowFacts ?? []) {
      if (fact.kind !== 'variable-declaration' || !fact.declarationId || !fact.declaredType) continue
      const method = declarations.get(fact.declarationId)
      if (!method) continue
      const text = fact.expression.trim().replace(/;$/, '').trim()
      const left = text.split('=', 1)[0]?.trim() ?? ''
      const variableName = left.match(/^[A-Za-z_$][\w$]*$/)?.[0]
      const declaredType = fact.declaredType.trim().replace(/\s+/g, ' ')
      if (!variableName || !text.includes('=')) continue

      const creations = source.callSites.filter(call =>
        call.kind === 'objectCreationExpression'
        && call.callerDeclarationId === fact.declarationId
        && call.range.startOffset >= fact.range.startOffset
        && call.range.endOffset <= fact.range.endOffset)
      if (creations.length !== 1) continue
      const creation = creations[0]!
      const allocatedType = creation.name.replace(/\s+/g, '')
      const normalizedDeclared = declaredType.replace(/\s+/g, '')
      if (normalizedDeclared !== 'var' && normalizedDeclared !== allocatedType
        && !isKnownAssignable(allocatedType, declaredType, source)) continue
      // `var` has an inferred compile-time type; do not propagate the literal token
      // into later receiver resolution as though it were a Java type name.
      const effectiveDeclaredType = normalizedDeclared === 'var' ? allocatedType : declaredType

      result.push({
        id: source.path + '#object-instance:' + creation.range.startOffset + ':' + variableName,
        variableName,
        declaredType: effectiveDeclaredType,
        allocatedType,
        creationCallSiteId: creation.id,
        declarationId: fact.declarationId,
        methodName: method.name,
        sourcePath: source.path,
        startOffset: fact.range.startOffset,
        endOffset: fact.range.endOffset,
        startLine: fact.range.startLine,
        endLine: fact.range.endLine,
        bindingKind: 'allocation',
        confidence: 'resolved-local-constructor-binding',
        evidence: 'typed-variable-declarator-contains-object-creation',
      })
    }
  }

  const bindings: JavaObjectInstanceFact[] = []
  for (const source of sources) {
    const methodIds = new Map(source.declarations.map(item => [item.id, item]))
    const methodFacts = new Map<string, NonNullable<JavaParsedSource['dataFlowFacts']>>()
    for (const fact of source.dataFlowFacts ?? []) {
      if (!fact.declarationId) continue
      const list = methodFacts.get(fact.declarationId) ?? []
      list.push(fact)
      methodFacts.set(fact.declarationId, list)
    }
    for (const [methodId, facts] of methodFacts) {
      const method = methodIds.get(methodId)
      if (!method) continue
      const allocations = result.filter(item => item.sourcePath === source.path && item.declarationId === methodId)
      const events = facts.flatMap(fact => {
        if (fact.kind !== 'variable-declaration' && fact.kind !== 'assignment') return []
        const text = fact.expression.trim().replace(/;$/, '').trim()
        const match = text.match(/^([A-Za-z_$][\w$]*)\s*=\s*([\s\S]+)$/)
        return match ? [{ fact, target: match[1]!, rhs: match[2]!.trim() }] : []
      }).sort((a, b) => a.fact.range.startOffset - b.fact.range.startOffset)

      // The parser currently emits method-level data-flow facts without lexical
      // scope identities. If a local name is declared more than once in a method,
      // it may be a nested-block shadow; do not merge those distinct lifetimes into
      // the single name-keyed environment used below.
      const declarationCounts = new Map<string, number>()
      for (const event of events) {
        if (event.fact.kind === 'variable-declaration') {
          declarationCounts.set(event.target, (declarationCounts.get(event.target) ?? 0) + 1)
        }
      }
      const shadowedVariables = new Set([...declarationCounts]
        .filter(([, count]) => count > 1).map(([name]) => name))
      const live = new Map<string, JavaObjectInstanceFact>()
      const history: JavaObjectInstanceFact[] = []
      for (const event of events) {
        if (shadowedVariables.has(event.target)) {
          live.delete(event.target)
          continue
        }
        const allocation = allocations.find(item => item.startOffset === event.fact.range.startOffset
          && item.variableName === event.target)
        let next: JavaObjectInstanceFact | undefined
        if (allocation) {
          next = allocation
        } else if (/^[A-Za-z_$][\w$]*$/.test(event.rhs)) {
          const sourceBinding = live.get(event.rhs)
          const declaredType = event.fact.declaredType?.trim().replace(/\s+/g, '')
          // Assignment compatibility is determined by the source expression's
          // compile-time type, not the object's runtime allocation type. A base-typed
          // reference cannot be assigned to a child-typed local merely because its
          // original allocation happened to use that child implementation.
          if (sourceBinding && (!declaredType || declaredType === 'var'
            || declaredType === sourceBinding.declaredType
            || isKnownAssignable(sourceBinding.declaredType, declaredType, source))) {
            next = {
              ...sourceBinding,
              id: source.path + '#object-alias:' + event.fact.range.startOffset + ':' + event.target,
              variableName: event.target,
              declaredType: !event.fact.declaredType || event.fact.declaredType.trim() === 'var'
                ? sourceBinding.declaredType : event.fact.declaredType.trim(),
              startOffset: event.fact.range.startOffset,
              endOffset: event.fact.range.endOffset,
              startLine: event.fact.range.startLine,
              endLine: event.fact.range.endLine,
              bindingKind: 'alias',
              confidence: 'resolved-local-alias-binding',
              evidence: 'same-method-simple-identifier-assignment',
            }
          }
        }
        live.delete(event.target)
        if (next) {
          live.set(event.target, next)
          history.push(next)
        }
      }

      for (let i = 0; i < history.length; i++) {
        const current = history[i]!
        const nextWrite = events.find(event =>
          event.target === current.variableName && event.fact.range.startOffset > current.startOffset)
        bindings.push({
          ...current,
          endOffset: nextWrite?.fact.range.startOffset ?? Number.MAX_SAFE_INTEGER,
        })
      }
    }
  }
  return bindings
}
