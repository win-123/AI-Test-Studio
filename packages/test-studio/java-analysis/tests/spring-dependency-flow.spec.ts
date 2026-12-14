import { describe, expect, it } from 'vitest'
import type { JavaParsedSource } from '../src/parser.js'
import { extractJavaSpringDependencyFacts } from '../src/spring-dependency-flow.js'

const source: JavaParsedSource = {
  path: 'src/com/acme/OrderController.java',
  parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
  packageName: 'com.acme',
  imports: [],
  declarations: [
    {
      id: 'controller', kind: 'classDeclaration', name: 'OrderController', ownerId: null,
      qualifiedName: 'com.acme.OrderController', signature: null, type: null, modifiers: [],
      annotations: ['RestController'], annotationSources: ['@RestController'],
      isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 0, endOffset: 180, startLine: 1, endLine: 12 },
    },
    {
      id: 'service', kind: 'interfaceDeclaration', name: 'OrderService', ownerId: null,
      qualifiedName: 'com.acme.OrderService', signature: null, type: null, modifiers: [],
      annotations: [], isStatic: false, isAbstract: true, isDefault: false, isVarargs: false,
      range: { startOffset: 190, endOffset: 240, startLine: 14, endLine: 16 },
    },
    {
      id: 'service-impl', kind: 'classDeclaration', name: 'DefaultOrderService', ownerId: null,
      qualifiedName: 'com.acme.DefaultOrderService', signature: null, type: null, modifiers: [],
      annotations: ['Service'], annotationSources: ['@Service'], interfaces: ['OrderService'],
      isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 250, endOffset: 330, startLine: 18, endLine: 23 },
    },
    {
      id: 'repository', kind: 'classDeclaration', name: 'OrderRepository', ownerId: null,
      qualifiedName: 'com.acme.OrderRepository', signature: null, type: null, modifiers: [],
      annotations: ['Repository'], annotationSources: ['@Repository'],
      isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 340, endOffset: 400, startLine: 25, endLine: 29 },
    },
    {
      id: 'service-field', kind: 'fieldDeclaration', name: 'orderService', ownerId: 'controller',
      qualifiedName: 'com.acme.OrderController.orderService', signature: null, type: 'OrderService',
      modifiers: ['private'], annotations: ['Autowired'], annotationSources: ['@Autowired'],
      isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 30, endOffset: 60, startLine: 4, endLine: 4 },
    },
    {
      id: 'repository-field', kind: 'fieldDeclaration', name: 'repository', ownerId: 'service-impl',
      qualifiedName: 'com.acme.DefaultOrderService.repository', signature: null, type: 'OrderRepository',
      modifiers: ['private'], annotations: ['Resource'], annotationSources: ['@Resource(name = "repository")'],
      isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 270, endOffset: 300, startLine: 20, endLine: 20 },
    },
    {
      id: 'constructor', kind: 'constructorDeclaration', name: 'DefaultOrderService', ownerId: 'service-impl',
      qualifiedName: 'com.acme.DefaultOrderService.DefaultOrderService', signature: '(OrderRepository)',
      type: null, parameterNames: ['repository'], parameterTypes: ['OrderRepository'],
      modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false, isDefault: false,
      isVarargs: false, range: { startOffset: 305, endOffset: 330, startLine: 21, endLine: 22 },
    },
  ],
  callSites: [], diagnostics: [],
}

describe('extractJavaSpringDependencyFacts', () => {
  it('resolves @Autowired and @Resource dependencies and reports interface implementations', () => {
    const facts = extractJavaSpringDependencyFacts([source])
    expect(facts).toHaveLength(3)
    expect(facts.find(item => item.dependencyName === 'orderService')).toMatchObject({
      ownerQualifiedName: 'com.acme.OrderController',
      dependencyType: 'OrderService',
      injectionKind: 'field',
      resolution: 'resolved',
      targetTypeQualifiedName: 'com.acme.OrderService',
      implementationDeclarationIds: ['service-impl'],
      evidence: 'field-type-and-injection-annotation',
    })
    expect(facts.find(item => item.dependencyName === 'repository')).toMatchObject({
      injectionKind: 'resource',
      injectionAnnotation: 'Resource',
      resolution: 'resolved',
      targetTypeQualifiedName: 'com.acme.OrderRepository',
    })
  })

  it('recognizes implicit single-constructor injection only for Spring components', () => {
    const facts = extractJavaSpringDependencyFacts([source])
    expect(facts.find(item => item.injectionKind === 'constructor')).toMatchObject({
      dependencyName: 'repository',
      injectionAnnotation: 'single-constructor',
      evidence: 'single-spring-component-constructor',
      targetTypeQualifiedName: 'com.acme.OrderRepository',
    })
  })

  it('does not guess ambiguous or missing dependency types', () => {
    const ambiguous = {
      ...source,
      imports: [{ name: 'com.acme.*', isStatic: false, isWildcard: true, range: { startOffset: 0, endOffset: 1, startLine: 1, endLine: 1 } }, { name: 'com.other.*', isStatic: false, isWildcard: true, range: { startOffset: 1, endOffset: 2, startLine: 1, endLine: 1 } }],
      declarations: [...source.declarations, {
        ...source.declarations.find(item => item.id === 'service')!,
        id: 'service-duplicate', qualifiedName: 'com.other.OrderService',
      }],
    }
    const facts = extractJavaSpringDependencyFacts([ambiguous])
    expect(facts.find(item => item.dependencyName === 'orderService')).toMatchObject({
      resolution: 'ambiguous',
    })
  })

  it('does not treat an unannotated field as an injected dependency', () => {
    const unannotated = {
      ...source,
      declarations: source.declarations.map(item => item.id === 'service-field'
        ? { ...item, annotations: [], annotationSources: [] } : item),
    }
    expect(extractJavaSpringDependencyFacts([unannotated]).some(item => item.dependencyName === 'orderService')).toBe(false)
  })
})
