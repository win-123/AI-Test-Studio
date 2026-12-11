import type { JavaTestGapRecommendation, JavaTestScenario } from './java-test-gap-recommendations.js'
import type { JavaParsedSource } from '../../../test-studio/java-analysis/src/parser.js'
import { extractJavaConstructorFixtureEvidence, extractJavaInjectionFixtureEvidence } from './java-test-fixture-evidence.js'

export interface JavaConstructorFixtureEvidence {
  recommendationId: string
  targetClass: string
  verified: boolean
  descriptor: string
  parameters: Array<{ name: string; javaType: string; role: 'dependency' | 'value'; mockable?: boolean; qualifier?: string }>
}

export interface JavaInjectionFixtureEvidence {
  recommendationId: string
  targetClass: string
  verified: boolean
  noArgConstructorDescriptor: string
  injectionPoints: Array<{
    kind: 'field' | 'setter'
    name: string
    javaType: string
    accessible: boolean
    mockable: boolean
    setterDescriptor?: string
  }>
}

export interface GeneratedJavaTestDraft {
  recommendationId: string
  target: string
  methodDescriptor: string
  invocation: { receiver: string; methodName: string; arguments: Array<{ name: string; javaType: string; placeholder: string }> }
  fileName: string
  source: string
  scenarioIds: string[]
  status: 'draft-needs-review'
  warnings: string[]
  fixtureStatus: 'constructor-generated' | 'injection-generated' | 'manual-setup-required'
}


interface DescriptorMethod {
  parameters: string[]
  returnType: string
}

function descriptorType(descriptor: string, allowVoid = false): { type: string; next: number } | null {
  let index = 0
  let dimensions = ''
  while (descriptor[index] === '[') { dimensions += '[]'; index += 1 }
  const token = descriptor[index]
  const primitives: Record<string, string> = { Z: 'boolean', B: 'byte', C: 'char', S: 'short', I: 'int', J: 'long', F: 'float', D: 'double', V: 'void' }
  if (token === 'L') {
    const end = descriptor.indexOf(';', index)
    if (end <= index + 1) return null
    const name = descriptor.slice(index + 1, end)
    if (!/^[A-Za-z_$][\w$]*(?:\/[A-Za-z_$][\w$]*)*$/.test(name)) return null
    return { type: name.replaceAll('/', '.') + dimensions, next: end + 1 }
  }
  if (token && primitives[token] && (token !== 'V' || allowVoid && dimensions === '')) {
    return { type: primitives[token] + dimensions, next: index + 1 }
  }
  return null
}

function parseMethodDescriptor(descriptor: string): DescriptorMethod | null {
  if (!descriptor.startsWith('(')) return null
  const parameters: string[] = []
  let index = 1
  while (index < descriptor.length && descriptor[index] !== ')') {
    const parsed = descriptorType(descriptor.slice(index))
    if (!parsed) return null
    parameters.push(parsed.type)
    index += parsed.next
  }
  if (descriptor[index] !== ')') return null
  const result = descriptorType(descriptor.slice(index + 1), true)
  if (!result || index + 1 + result.next !== descriptor.length) return null
  return { parameters, returnType: result.type }
}

function placeholderFor(javaType: string): string {
  const base = javaType.replace(/\\[\\]$/, '')
  if (javaType.endsWith('[]')) return 'null'
  if (base === 'boolean') return 'false'
  if (base === 'char') return "'\\\\0'"
  if (['byte', 'short', 'int'].includes(base)) return '0'
  if (base === 'long') return '0L'
  if (base === 'float') return '0.0f'
  if (base === 'double') return '0.0d'
  return 'null'
}

const JAVA_KEYWORDS = new Set([
  'abstract', 'assert', 'boolean', 'break', 'byte', 'case', 'catch', 'char', 'class',
  'const', 'continue', 'default', 'do', 'double', 'else', 'enum', 'extends', 'final',
  'finally', 'float', 'for', 'goto', 'if', 'implements', 'import', 'instanceof', 'int',
  'interface', 'long', 'native', 'new', 'package', 'private', 'protected', 'public',
  'return', 'short', 'static', 'strictfp', 'super', 'switch', 'synchronized', 'this',
  'throw', 'throws', 'transient', 'try', 'void', 'volatile', 'while', 'true', 'false', 'null', '_',
])

function isJavaIdentifier(value: string): boolean {
  return /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(value) && !JAVA_KEYWORDS.has(value)
}

function javaIdentifier(value: string, fallback: string): string {
  const normalized = value.replace(/[^A-Za-z0-9_$]/g, '_')
  const safe = /^[A-Za-z_$]/.test(normalized) ? normalized : `_${normalized}`
  return JAVA_KEYWORDS.has(safe) ? safe + 'Generated' : safe || fallback
}

interface JavaTargetParts {
  packageName: string | null
  className: string
  methodName: string
  ownerName: string
  canInstantiateDirectly: boolean
}

function splitTarget(target: string): JavaTargetParts | null {
  const qualified = target.trim()
  const lastDot = qualified.lastIndexOf('.')
  const ownerName = lastDot >= 0 ? qualified.slice(0, lastDot) : qualified
  const methodName = lastDot >= 0 ? qualified.slice(lastDot + 1) : 'targetMethod'
  const ownerDot = ownerName.lastIndexOf('.')
  const packageName = ownerDot >= 0 ? ownerName.slice(0, ownerDot) : null
  const className = ownerDot >= 0 ? ownerName.slice(ownerDot + 1) : ownerName
  if (!methodName || !className.split('.').every(isJavaIdentifier)
    || (packageName !== null && !packageName.split('.').every(isJavaIdentifier))) return null
  return { packageName, className, methodName, ownerName, canInstantiateDirectly: true }
}

function resolveTarget(target: string, parsedSources: JavaParsedSource[]): JavaTargetParts | null {
  const fallback = splitTarget(target)
  if (!fallback || parsedSources.length === 0) return fallback
  const declarations = parsedSources.flatMap(source => source.diagnostics.length === 0
    ? source.declarations.filter(item => ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(item.kind))
      .map(item => ({ source, declaration: item }))
    : [])
  const matches = declarations.filter(({ declaration }) => declaration.qualifiedName === fallback.ownerName)
  if (matches.length !== 1) return null
  const match = matches[0]!
  const byId = new Map(match.source.declarations.map(item => [item.id, item]))
  const names: string[] = []
  let canInstantiateDirectly = true
  let current: typeof match.declaration | JavaParsedSource['declarations'][number] | undefined = match.declaration
  const visited = new Set<string>()
  while (current) {
    if (visited.has(current.id)) return null
    visited.add(current.id)
    if (['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(current.kind)) {
      names.unshift(current.name)
      if (current.ownerId !== null && current.modifiers.includes('private')) return null
      if (current.kind === 'interfaceDeclaration' || current.kind === 'annotationDeclaration'
        || current.kind === 'enumDeclaration' || current.isAbstract
        || (current.ownerId !== null && current.kind === 'classDeclaration' && !current.modifiers.includes('static'))) {
        canInstantiateDirectly = false
      }
    }
    current = current.ownerId ? byId.get(current.ownerId) : undefined
  }
  if (names.length === 0 || !names.every(isJavaIdentifier)
    || (match.source.packageName !== null && !match.source.packageName.split('.').every(isJavaIdentifier))) return null
  return {
    packageName: match.source.packageName,
    className: names.join('.'),
    methodName: fallback.methodName,
    ownerName: match.declaration.qualifiedName,
    canInstantiateDirectly,
  }
}

function normalizeJavaType(value: string): string {
  return value.replaceAll('$', '.').replaceAll('/', '.').replace(/\s+/g, '').replace(/\.\.\.$/, '[]')
}

function resolveParsedMethod(
  recommendation: JavaTestGapRecommendation,
  target: JavaTargetParts,
  parsedSources: JavaParsedSource[],
): JavaParsedSource['declarations'][number] | null {
  const descriptor = parseMethodDescriptor(recommendation.methodDescriptor)
  if (!descriptor) return null
  const owners = parsedSources.flatMap(source => source.diagnostics.length === 0
    ? source.declarations.filter(item => item.qualifiedName === target.ownerName
      && ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(item.kind))
      .map(item => ({ source, declaration: item }))
    : [])
  if (owners.length !== 1) return null
  const { source, declaration } = owners[0]!
  const matchesDescriptor = (method: JavaParsedSource['declarations'][number]): boolean => {
    if (!method.signature || method.type === null) return false
    const open = method.signature.indexOf('(')
    const close = method.signature.lastIndexOf(')')
    if (open < 0 || close !== method.signature.length - 1) return false
    const raw = method.signature.slice(open + 1, close)
    const parameterTypes = raw === '' ? [] : raw.split(',').map(normalizeJavaType)
    return parameterTypes.length === descriptor.parameters.length
      && parameterTypes.every((type, index) => type === normalizeJavaType(descriptor.parameters[index]!))
      && normalizeJavaType(method.type) === normalizeJavaType(descriptor.returnType)
  }
  const typeDeclarations = parsedSources.flatMap(parsed => parsed.diagnostics.length === 0
    ? parsed.declarations.filter(item => ['classDeclaration', 'interfaceDeclaration', 'enumDeclaration', 'recordDeclaration'].includes(item.kind))
      .map(item => ({ source: parsed, declaration: item }))
    : [])
  const findRelatedType = (name: string, from: JavaParsedSource): { source: JavaParsedSource; declaration: JavaParsedSource['declarations'][number] } | null => {
    const normalized = normalizeJavaType(name).replace(/\[\]$/, '')
    const imported = from.imports.filter(item => !item.isStatic && !item.isWildcard && item.name.endsWith('.' + normalized))
    const candidates = typeDeclarations.filter(item => item.declaration.qualifiedName === normalized
      || item.declaration.qualifiedName === (from.packageName ? from.packageName + '.' + normalized : normalized)
      || imported.some(entry => entry.name === item.declaration.qualifiedName))
    return candidates.length === 1 ? candidates[0]! : null
  }
  const isSubInterface = (candidateId: string | null, ancestorId: string | null, visited = new Set<string>()): boolean => {
    if (!candidateId || !ancestorId || candidateId === ancestorId || visited.size >= 128 || visited.has(candidateId)) return false
    visited.add(candidateId)
    const candidate = typeDeclarations.filter(item => item.declaration.id === candidateId)
    if (candidate.length !== 1 || candidate[0]!.declaration.kind !== 'interfaceDeclaration') return false
    const parentNames = candidate[0]!.declaration.interfaces ?? candidate[0]!.declaration.superTypes ?? []
    for (const parentName of parentNames) {
      const parent = findRelatedType(parentName, candidate[0]!.source)
      if (parent?.declaration.id === ancestorId
        || (parent && isSubInterface(parent.declaration.id, ancestorId, new Set(visited)))) return true
    }
    return false
  }
  const matchesInHierarchy = (
    ownerSource: JavaParsedSource,
    owner: JavaParsedSource['declarations'][number],
    visited: Set<string>,
  ): JavaParsedSource['declarations'][number] | null => {
    if (visited.size >= 128 || visited.has(owner.id)) return null
    visited.add(owner.id)
    const direct = ownerSource.declarations.filter(item => item.ownerId === owner.id
      && item.kind === 'methodDeclaration' && item.name === recommendation.methodName
      && matchesDescriptor(item))
    if (direct.length > 1) return null
    if (direct.length === 1) {
      const method = direct[0]!
      return method.modifiers.includes('private') ? null : method
    }
    const superName = owner.kind === 'interfaceDeclaration' ? undefined : owner.superClass ?? owner.superTypes?.[0]
    if (superName) {
      const parent = findRelatedType(superName, ownerSource)
      if (parent) {
        const inherited = matchesInHierarchy(parent.source, parent.declaration, visited)
        if (inherited && !inherited.modifiers.includes('private')) {
          const visibility = inherited.modifiers
          const samePackage = parent.source.packageName === source.packageName
          if (visibility.includes('public') || (samePackage && !visibility.includes('private'))
            || (samePackage && visibility.includes('protected'))) return inherited
        }
      }
    }
    if (owner.kind === 'classDeclaration' || owner.kind === 'recordDeclaration'
      || owner.kind === 'interfaceDeclaration') {
      const interfaceNames = owner.interfaces ?? owner.superTypes?.slice(
        owner.kind === 'interfaceDeclaration' ? 0 : superName ? 1 : 0,
      ) ?? []
      const interfaceMethods: JavaParsedSource['declarations'][number][] = []
      for (const interfaceName of interfaceNames) {
        const parent = findRelatedType(interfaceName, ownerSource)
        if (!parent || parent.declaration.kind !== 'interfaceDeclaration') continue
        const method = matchesInHierarchy(parent.source, parent.declaration, new Set(visited))
        // Keep abstract redeclarations as well: a more-specific abstract declaration
        // suppresses an inherited default from one of its parent interfaces.
        if (method && !method.isStatic && !method.modifiers.includes('private')) interfaceMethods.push(method)
      }
      const defaults = interfaceMethods.filter(method => method.isDefault)
      const mostSpecific = defaults.filter(candidate => !interfaceMethods.some(other =>
        other !== candidate && isSubInterface(other.ownerId, candidate.ownerId),
      ))
      if (mostSpecific.length === 1) return mostSpecific[0]!
      if (mostSpecific.length > 1) return null
    }
    return null
  }
  return matchesInHierarchy(source, declaration, new Set())
}

function scenarioMethodName(scenario: JavaTestScenario): string {
  const suffix = scenario.kind === 'unit' ? 'unitBehavior'
    : scenario.kind === 'integration' ? 'integrationPath' : 'dependencyContract'
  return `shouldReview_${javaIdentifier(suffix, 'scenario')}_${javaIdentifier(scenario.id.split(':').at(-1) ?? 'draft', 'draft')}`
}

function commentLines(values: string[]): string[] {
  return values.flatMap(value => value.split(/\r?\n/).map(line => `    // ${line.replace(/\*\//g, '* /')}`))
}

/**
 * Produce compile-shaped JUnit 5 review drafts. Assertions and fixtures remain
 * TODOs until business contracts and concrete constructors are known.
 */
export function generateJavaJUnitTestDrafts(
  recommendations: JavaTestGapRecommendation[],
  fixtures: JavaConstructorFixtureEvidence[] = [],
  injectionFixtures: JavaInjectionFixtureEvidence[] = [],
  parsedSources: JavaParsedSource[] = [],
): GeneratedJavaTestDraft[] {
  return recommendations.flatMap(recommendation => {
    if (!recommendation.id || !recommendation.target || !recommendation.methodName || !recommendation.methodDescriptor
      || !Array.isArray(recommendation.testScenarios) || recommendation.testScenarios.length === 0) return []
    const targetParts = resolveTarget(recommendation.target, parsedSources)
    if (!targetParts) return []
    const { packageName, className, methodName } = targetParts
    const safeClass = className.split('.').map(part => javaIdentifier(part, 'Target')).join('.')
    const testClassOwner = className.split('.').at(-1) ?? className
    const safeMethod = javaIdentifier(recommendation.methodName || methodName, 'targetMethod')
    const parsedMethod = parseMethodDescriptor(recommendation.methodDescriptor)
    if (!parsedMethod) return []
    const parsedDeclaration = parsedSources.length === 0 ? null : resolveParsedMethod(recommendation, targetParts, parsedSources)
    const invocationVerified = parsedSources.length === 0 || parsedDeclaration !== null
    const invocationReceiver = parsedDeclaration?.isStatic ? safeClass : 'target'
    const invocation = {
      receiver: invocationReceiver, methodName: safeMethod,
      arguments: parsedMethod.parameters.map((javaType, index) => ({ name: `arg${index}`, javaType, placeholder: placeholderFor(javaType) })),
    }
    const testClassName = `${javaIdentifier(testClassOwner, 'Target')}${safeMethod[0]!.toUpperCase()}${safeMethod.slice(1)}GeneratedTest`
    const candidates = fixtures.filter(item => item.recommendationId === recommendation.id)
    const fixture = candidates.length === 1 ? candidates[0] : undefined
    const expectedOwner = (packageName ? packageName + '.' : '') + className.replaceAll('.', '.')
    const constructor = targetParts.canInstantiateDirectly && fixture?.verified && fixture.targetClass === expectedOwner
      ? parseMethodDescriptor(fixture.descriptor) : null
    const validFixture = Boolean(fixture && constructor && constructor.returnType === 'void'
      && constructor.parameters.length === fixture.parameters.length
      && new Set(fixture.parameters.map(parameter => parameter.name)).size === fixture.parameters.length
      && constructor.parameters.every((type, index) => {
        const parameter = fixture.parameters[index]
        if (!parameter || type !== parameter.javaType || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(parameter.name)) return false
        if (parameter.role === 'dependency') {
          return parameter.mockable === true && !/^(boolean|byte|char|short|int|long|float|double|void)(\\[\\])?$/.test(type)
        }
        return parameter.role === 'value'
      }))
    const injectionCandidates = injectionFixtures.filter(item => item.recommendationId === recommendation.id)
    const injectionFixture = injectionCandidates.length === 1 ? injectionCandidates[0] : undefined
    const noArg = targetParts.canInstantiateDirectly && injectionFixture?.verified && injectionFixture.targetClass === expectedOwner
      ? parseMethodDescriptor(injectionFixture.noArgConstructorDescriptor) : null
    const validInjection = Boolean(!validFixture && injectionFixture && noArg && noArg.returnType === 'void'
      && noArg.parameters.length === 0 && injectionFixture.injectionPoints.length > 0
      && injectionFixture.injectionPoints.every(point => {
        if (!point.accessible || !point.mockable || !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(point.name)
          || !/^[A-Za-z_$][A-Za-z0-9_$]*(?:\\.[A-Za-z_$][A-Za-z0-9_$]*)*(?:\\[\\])?$/.test(point.javaType)) return false
        if (point.kind === 'field') return true
        if (point.kind !== 'setter' || !point.setterDescriptor) return false
        const setter = parseMethodDescriptor(point.setterDescriptor)
        return Boolean(setter && setter.returnType === 'void' && setter.parameters.length === 1
          && setter.parameters[0] === point.javaType)
      }))
    const fixtureLines: string[] = []
    if (validFixture && fixture) {
      const args = fixture.parameters.map(parameter => parameter.role === 'dependency'
        ? `${javaIdentifier(parameter.name, 'dependency')}Mock` : placeholderFor(parameter.javaType))
      const dependencyMocks = fixture.parameters.filter(parameter => parameter.role === 'dependency').map(parameter =>
        `        ${parameter.javaType} ${javaIdentifier(parameter.name, 'dependency')}Mock = org.mockito.Mockito.mock(${parameter.javaType}.class);${parameter.qualifier && /^[A-Za-z0-9_.:-]{1,128}$/.test(parameter.qualifier) ? ` // qualifier: ${parameter.qualifier}` : ''}`)
      fixtureLines.push('    @org.junit.jupiter.api.BeforeEach', '    void setUp() {',
        ...dependencyMocks,
        `        target = new ${safeClass}(${args.join(', ')});`, '    }', '')
    } else if (validInjection && injectionFixture) {
      const mockByType = new Map<string, string>()
      const usedMockNames = new Set<string>()
      const mockDeclarations: string[] = []
      for (const point of injectionFixture.injectionPoints) {
        if (mockByType.has(point.javaType)) continue
        const baseName = javaIdentifier(point.name, 'dependency') + 'Mock'
        let variable = baseName
        let suffix = 2
        while (usedMockNames.has(variable)) {
          variable = baseName + suffix
          suffix += 1
        }
        usedMockNames.add(variable)
        mockByType.set(point.javaType, variable)
        mockDeclarations.push(`        ${point.javaType} ${variable} = org.mockito.Mockito.mock(${point.javaType}.class);`)
      }
      fixtureLines.push('    @org.junit.jupiter.api.BeforeEach', '    void setUp() {',
        `        target = new ${safeClass}();`,
        ...mockDeclarations,
        ...injectionFixture.injectionPoints.map(point => {
          const mock = mockByType.get(point.javaType)
          return point.kind === 'field'
            ? `        target.${point.name} = ${mock};`
            : `        target.${point.name}(${mock});`
        }),
        '    }', '')
    }
    const lines = [
      ...(packageName ? [`package ${packageName};`, ''] : []),
      'import org.junit.jupiter.api.Test;',
      ...((validFixture || validInjection) ? ['import org.junit.jupiter.api.BeforeEach;', 'import org.mockito.Mockito;'] : []),
      '',
      '/**',
      ' * Generated review draft. Complete fixtures and assertions from confirmed contracts before execution.',
      ` * Target: ${recommendation.target.replace(/\*\//g, '* /')}`,
      ` * Recommendation: ${recommendation.id.replace(/\*\//g, '* /')}`,
      ' */',
      `class ${testClassName} {`,
      `    private ${safeClass} target;`,
      ...fixtureLines,
    ]
    for (const scenario of recommendation.testScenarios) {
      lines.push(
        ...commentLines([
          `Scenario: ${scenario.title}`,
          `Scenario ID: ${scenario.id}`,
          `Preconditions: ${scenario.preconditions.join(' | ')}`,
          `Inputs: ${scenario.inputs.join(' | ')}`,
          `Expected result [${scenario.expectedResults.status}]: ${scenario.expectedResults.description}`,
          `Evidence: ${scenario.evidenceRefs.join(' | ')}`,
          ...scenario.verificationPoints.map(point => `Verify: ${point}`),
        ]),
        '    @Test',
        `    void ${scenarioMethodName(scenario)}() {`,
        ...((validFixture || validInjection) ? [] : ['        // TODO: Arrange the target and its confirmed dependencies.']),
        ...invocation.arguments.map(argument => `        ${argument.javaType} ${argument.name} = ${argument.placeholder};`),
        `        // Verified JVM descriptor: ${recommendation.methodDescriptor}`,
        ...(!invocationVerified ? ['        // TODO: Confirm the target method declaration and overload before adding an invocation.']
          : invocationReceiver !== 'target' ? [`        ${invocationReceiver}.${safeMethod}(${invocation.arguments.map(argument => argument.name).join(', ')});`]
          : (validFixture || validInjection) ? [`        target.${safeMethod}(${invocation.arguments.map(argument => argument.name).join(', ')});`]
          : ['        // TODO: Initialize target using a confirmed constructor or dependency-injection fixture.',
            '        // Invocation is guarded until the generated fixture initializes target.',
            `        if (target != null) { target.${safeMethod}(${invocation.arguments.map(argument => argument.name).join(', ')}); }`,
          ]),
        '        // TODO: Add assertions only after expected behavior is confirmed.',
      )
      if (scenario.kind === 'dependency-contract') {
        lines.push('        // TODO Mockito: add @Mock fields and stubbing after dependency types and contracts are resolved.')
      } else if (scenario.kind === 'integration') {
        lines.push('        // TODO: Build the entry-point fixture and verify observable response/state.')
      } else {
        lines.push('        // TODO: Add direct unit assertions for return value, state changes, and documented exceptions.')
      }
      lines.push('    }', '')
    }
    lines.push('}')
    return [{
      recommendationId: recommendation.id,
      target: recommendation.target,
      methodDescriptor: recommendation.methodDescriptor,
      invocation,
      fileName: `${testClassName}.java`,
      source: lines.join('\n'),
      scenarioIds: recommendation.testScenarios.map(scenario => scenario.id),
      status: 'draft-needs-review' as const,
      fixtureStatus: validFixture ? 'constructor-generated' as const : validInjection ? 'injection-generated' as const : 'manual-setup-required' as const,
      warnings: [
        ...(!invocationVerified ? ['Target method declaration, accessibility, or JVM descriptor could not be uniquely verified; invocation omitted.'] : []),
        validFixture ? 'Constructor fixture generated from verified descriptor and parameter evidence; review dependency behavior.' : validInjection ? 'Field/setter injection fixture generated from verified access and type evidence; review dependency behavior.' : 'Target construction remains a TODO because unique verified constructor or injection evidence was not supplied.',
        'Expected results are not asserted until a business or interface contract is supplied.',
      ],
    }]
  })
}

/**
 * End-to-end bridge: derive safe injection fixtures from parser declarations,
 * then feed the same conservative JUnit generator. Ambiguous targets remain TODOs.
 */
export function generateJavaJUnitTestDraftsFromParsedSources(
  recommendations: JavaTestGapRecommendation[],
  parsedSources: JavaParsedSource[],
): GeneratedJavaTestDraft[] {
  const constructorFixtures = recommendations.flatMap(recommendation => {
    if (!recommendation.id || !recommendation.target) return []
    const target = resolveTarget(recommendation.target, parsedSources)
    if (!target) return []
    const targetClass = target.ownerName
    return extractJavaConstructorFixtureEvidence(recommendation.id, parsedSources, targetClass)
  })
  const injectionFixtures = recommendations.flatMap(recommendation => {
    if (!recommendation.id || !recommendation.target) return []
    const target = resolveTarget(recommendation.target, parsedSources)
    if (!target) return []
    const targetClass = target.ownerName
    return extractJavaInjectionFixtureEvidence(recommendation.id, parsedSources, targetClass)
  })
  return generateJavaJUnitTestDrafts(recommendations, constructorFixtures, injectionFixtures, parsedSources)
}
