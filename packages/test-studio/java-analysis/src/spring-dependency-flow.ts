import type { JavaDeclaration, JavaParsedSource } from './parser.js'

export type JavaSpringInjectionKind = 'field' | 'constructor' | 'resource'

export interface JavaSpringDependencyFact {
  id: string
  ownerDeclarationId: string
  ownerQualifiedName: string
  dependencyName: string
  dependencyType: string
  injectionKind: JavaSpringInjectionKind
  injectionAnnotation: string
  sourcePath: string
  startLine: number
  endLine: number
  resolution: 'resolved' | 'ambiguous' | 'unresolved'
  targetTypeDeclarationId?: string
  targetTypeQualifiedName?: string
  implementationDeclarationIds: string[]
  evidence: string
  qualifierName?: string
  beanCandidateDeclarationIds: string[]
  selectedBeanDeclarationId?: string
  beanResolution: 'resolved' | 'ambiguous' | 'unresolved'
}

/** Extract explicit Spring/Jakarta/JSR injection evidence; no naming-convention guessing. */
export function extractJavaSpringDependencyFacts(
  sources: readonly JavaParsedSource[],
): JavaSpringDependencyFact[] {
  const types = sources.flatMap(source => source.declarations.filter(item =>
    ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(item.kind)))
  const output: JavaSpringDependencyFact[] = []
  const decapitalize = (value: string): string => value.length ? value[0]!.toLowerCase() + value.slice(1) : value
  const annotationValue = (values: string[], name: string): string | undefined => {
    const annotation = values.find(value => annotationName(value) === name)
    if (!annotation) return undefined
    const match = annotation.match(/(?:name|value)?\s*=\s*["']([^"']+)["']|^@?[\w.]+\s*\(\s*["']([^"']+)["']\s*\)/)
    return match?.[1] ?? match?.[2]
  }
  const annotationName = (value: string): string =>
    value.trim().replace(/^@/, '').split(/[ (]/, 1)[0]!.split('.').at(-1)!
  const normalize = (value: string): string =>
    value.replace(/<.*>$/, '').replace(/\[\]$/, '').replace(/\s+/g, '').trim()
  const resolveType = (source: JavaParsedSource, type: string): JavaDeclaration[] => {
    const normalized = normalize(type)
    const simple = normalized.split('.').at(-1)!
    const explicit = source.imports.filter(item => !item.isStatic && !item.isWildcard && item.name.endsWith('.' + simple))
    const wildcard = source.imports.filter(item => !item.isStatic && item.isWildcard)
    return types.filter(candidate => {
      if (normalized.includes('.')) return candidate.qualifiedName === normalized
      if (candidate.name !== simple) return false
      if (candidate.qualifiedName === (source.packageName ? source.packageName + '.' : '') + simple) return true
      if (explicit.some(item => item.name === candidate.qualifiedName)) return true
      return wildcard.some(item => {
        const importedPackage = item.name.slice(0, -2)
        const candidatePrefix = importedPackage + '.'
        return candidate.qualifiedName.startsWith(candidatePrefix)
          && !candidate.qualifiedName.slice(candidatePrefix.length).includes('.')
      })
    })
  }
  const beanDefinitions = sources.flatMap(source => source.declarations.flatMap(declaration => {
    const annotations = declaration.annotationSources ?? []
    if (declaration.kind === 'classDeclaration'
      && annotations.some(value => ['Component', 'Service', 'Controller', 'RestController', 'Repository', 'Configuration'].includes(annotationName(value)))) {
      const explicitName = annotations.map(value => annotationValue([value], annotationName(value))).find(Boolean)
      return [{ id: declaration.id, name: explicitName ?? decapitalize(declaration.name), type: declaration.qualifiedName,
        primary: annotations.some(value => annotationName(value) === 'Primary') }]
    }
    if (declaration.kind === 'methodDeclaration' && declaration.type
      && annotations.some(value => annotationName(value) === 'Bean')) {
      const owner = source.declarations.find(item => item.id === declaration.ownerId)
      if (!owner || !(owner.annotationSources ?? []).some(value => annotationName(value) === 'Configuration')) return []
      const beanAnnotation = annotations.find(value => annotationName(value) === 'Bean')
      const explicitNames = beanAnnotation?.match(/(?:name|value)\s*=\s*\{?([^}]+)\}?/)
      const firstName = explicitNames?.[1]?.match(/["']([^"']+)["']/)?.[1]
        ?? beanAnnotation?.match(/^@?[\\w.]+\\s*\\(\\s*["']([^"']+)["']/)?.[1]
      const returnTypes = resolveType(source, declaration.type)
      const returnType = returnTypes.length === 1 ? returnTypes[0]!.qualifiedName : declaration.type
      return [{ id: declaration.id, name: firstName ?? declaration.name, type: returnType,
        primary: annotations.some(value => annotationName(value) === 'Primary') }]
    }
    return []
  }))

  const emit = (
    source: JavaParsedSource, owner: JavaDeclaration, name: string, type: string,
    kind: JavaSpringInjectionKind, annotation: string, startLine: number, endLine: number, qualifierName?: string,
  ): void => {
    const candidates = resolveType(source, type)
    const unique = new Map(candidates.map(item => [item.id, item]))
    const target = unique.size === 1 ? [...unique.values()][0] : undefined
    const implementations = target && target.kind === 'interfaceDeclaration'
      ? types.filter(item => item.interfaces?.some(value => {
        const implemented = normalize(value)
        return implemented === target.qualifiedName
          || (!implemented.includes('.') && item.qualifiedName.startsWith(target.qualifiedName.slice(0, target.qualifiedName.lastIndexOf('.') + 1))
            && implemented === target.name)
      }))
      : []
    const beanCandidates = beanDefinitions.filter(bean => {
      const beanType = normalize(bean.type)
      const beanSimple = beanType.split('.').at(-1)
      const typeMatches = target
        ? beanType === target.qualifiedName || beanSimple === target.name
          || implementations.some(item => item.qualifiedName === beanType || item.name === beanSimple)
        : false
      return typeMatches && (!qualifierName || bean.name === qualifierName)
    })
    const primaryCandidates = beanCandidates.filter(bean => bean.primary)
    const effectiveCandidates = qualifierName ? beanCandidates
      : primaryCandidates.length === 1 ? primaryCandidates : beanCandidates
    const selectedBean = effectiveCandidates.length === 1 ? effectiveCandidates[0] : undefined
    output.push({
      id: source.path + '#spring-dependency:' + owner.id + ':' + kind + ':' + name,
      ownerDeclarationId: owner.id,
      ownerQualifiedName: owner.qualifiedName,
      dependencyName: name,
      dependencyType: type,
      injectionKind: kind,
      injectionAnnotation: annotation,
      sourcePath: source.path,
      startLine,
      endLine,
      resolution: unique.size === 1 ? 'resolved' : unique.size > 1 ? 'ambiguous' : 'unresolved',
      ...(target ? { targetTypeDeclarationId: target.id, targetTypeQualifiedName: target.qualifiedName } : {}),
      implementationDeclarationIds: implementations.map(item => item.id),
      ...(qualifierName ? { qualifierName } : {}),
      beanCandidateDeclarationIds: effectiveCandidates.map(bean => bean.id),
      ...(selectedBean ? { selectedBeanDeclarationId: selectedBean.id } : {}),
      beanResolution: selectedBean ? 'resolved' : effectiveCandidates.length > 1 ? 'ambiguous' : 'unresolved',
      evidence: kind === 'constructor'
        ? annotation === 'single-constructor' ? 'single-spring-component-constructor' : 'constructor-parameter-type-and-injection-annotation'
        : 'field-type-and-injection-annotation',
    })
  }

  for (const source of sources) {
    const byId = new Map(source.declarations.map(item => [item.id, item]))
    for (const declaration of source.declarations) {
      if (declaration.kind === 'fieldDeclaration' && declaration.ownerId) {
        const owner = byId.get(declaration.ownerId)
        if (!owner) continue
        const annotations = (declaration.annotationSources ?? []).map(annotationName)
        const injection = annotations.find(name => ['Autowired', 'Resource', 'Inject'].includes(name))
        if (!injection || !declaration.type) continue
        const qualifierName = annotationValue(declaration.annotationSources ?? [], 'Qualifier')
          ?? (injection === 'Resource' ? annotationValue(declaration.annotationSources ?? [], 'Resource') ?? declaration.name : undefined)
        emit(source, owner, declaration.name, declaration.type,
          injection === 'Resource' ? 'resource' : 'field', injection,
          declaration.range.startLine, declaration.range.endLine, qualifierName)
      }
      if (declaration.kind !== 'constructorDeclaration' || !declaration.ownerId) continue
      const owner = byId.get(declaration.ownerId)
      if (!owner) continue
      const annotations = (declaration.annotationSources ?? []).map(annotationName)
      const ownerAnnotations = (owner.annotationSources ?? []).map(annotationName)
      const injection = annotations.find(name => ['Autowired', 'Inject'].includes(name))
        ?? ((source.declarations.filter(item => item.kind === 'constructorDeclaration' && item.ownerId === owner.id).length === 1
          && ownerAnnotations.some(name => ['Component', 'Service', 'Controller', 'RestController', 'Repository'].includes(name)))
          ? 'single-constructor' : undefined)
      if (!injection) continue
      const names = declaration.parameterNames ?? []
      const parameterTypes = declaration.parameterTypes ?? []
      for (let index = 0; index < Math.min(names.length, parameterTypes.length); index += 1) {
        const qualifierName = annotationValue(declaration.parameterAnnotations?.[index] ?? [], 'Qualifier')
        emit(source, owner, names[index]!, parameterTypes[index]!, 'constructor', injection,
          declaration.range.startLine, declaration.range.endLine, qualifierName)
      }
    }
  }
  return output
}
