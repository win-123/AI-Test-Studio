import { describe, expect, it } from 'vitest'
import type { JavaDeclaration, JavaParsedSource } from '../src/parser.js'
import { extractJavaSpringEndpoints } from '../src/endpoints.js'

function declaration(
  id: string,
  kind: JavaDeclaration['kind'],
  name: string,
  ownerId: string | null,
  qualifiedName: string,
  annotationSources: string[] = [],
): JavaDeclaration {
  return {
    id, kind, name, ownerId, qualifiedName, signature: null, type: null,
    modifiers: ['public'], annotations: annotationSources.map(value => value.replace(/^@/, '').split(/[.(\s]/, 1)[0] ?? ''),
    annotationSources, isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
    range: { startOffset: 0, endOffset: 20, startLine: 4, endLine: 8 },
  }
}

function source(declarations: JavaDeclaration[]): JavaParsedSource {
  return {
    path: 'src/main/java/com/acme/OrderController.java',
    parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
    packageName: 'com.acme', imports: [], declarations, callSites: [], diagnostics: [],
  }
}

describe('extractJavaSpringEndpoints', () => {
  it('combines class and method paths and retains declaration evidence', () => {
    const controller = declaration('type-1', 'classDeclaration', 'OrderController', null,
      'com.acme.OrderController', ['@RequestMapping("/api/v1")'])
    const method = declaration('method-1', 'methodDeclaration', 'getOrder', 'type-1',
      'com.acme.OrderController.getOrder', ['@GetMapping(path = {"/orders/{id}", "/order/{id}"})'])
    const endpoints = extractJavaSpringEndpoints(source([controller, method]))
    expect(endpoints.map(item => [item.httpMethod, item.path])).toEqual([
      ['GET', '/api/v1/orders/{id}'],
      ['GET', '/api/v1/order/{id}'],
    ])
    expect(endpoints[0]).toMatchObject({
      declarationId: 'method-1',
      qualifiedName: 'com.acme.OrderController.getOrder',
      sourcePath: 'src/main/java/com/acme/OrderController.java',
      startLine: 4,
      evidence: ['@RequestMapping("/api/v1")', '@GetMapping(path = {"/orders/{id}", "/order/{id}"})'],
    })
  })

  it('supports fully qualified RequestMapping annotations and multiple HTTP methods', () => {
    const controller = declaration('type-1', 'classDeclaration', 'OrderController', null,
      'com.acme.OrderController')
    const method = declaration('method-1', 'methodDeclaration', 'save', 'type-1',
      'com.acme.OrderController.save',
      ['@org.springframework.web.bind.annotation.RequestMapping(value="/orders", method={RequestMethod.POST, RequestMethod.PUT})'])
    expect(extractJavaSpringEndpoints(source([controller, method])).map(item => [item.httpMethod, item.path]))
      .toEqual([['POST', '/orders'], ['PUT', '/orders']])
  })

  it('does not invent routes for non-mapping annotations or declarations without a class owner', () => {
    const service = declaration('type-1', 'classDeclaration', 'OrderService', null,
      'com.acme.OrderService', ['@Service'])
    const method = declaration('method-1', 'methodDeclaration', 'save', 'type-1',
      'com.acme.OrderService.save', ['@Transactional'])
    const orphan = declaration('method-2', 'methodDeclaration', 'get', null,
      'com.acme.Orphan.get', ['@GetMapping("/orphan")'])
    expect(extractJavaSpringEndpoints(source([service, method, orphan]))).toEqual([])
  })

  it('keeps RequestMapping without an explicit HTTP method as ANY', () => {
    const controller = declaration('type-1', 'classDeclaration', 'HealthController', null,
      'com.acme.HealthController')
    const method = declaration('method-1', 'methodDeclaration', 'health', 'type-1',
      'com.acme.HealthController.health', ['@RequestMapping("/health")'])
    expect(extractJavaSpringEndpoints(source([controller, method])).map(item => [item.httpMethod, item.path]))
      .toEqual([['ANY', '/health']])
  })

  it('intersects class-level and method-level HTTP method constraints', () => {
    const controller = declaration('type-1', 'classDeclaration', 'ReadController', null,
      'com.acme.ReadController', ['@RequestMapping(method = RequestMethod.GET)'])
    const read = declaration('method-1', 'methodDeclaration', 'read', 'type-1',
      'com.acme.ReadController.read', ['@RequestMapping("/items")'])
    const write = declaration('method-2', 'methodDeclaration', 'write', 'type-1',
      'com.acme.ReadController.write', ['@PostMapping("/items")'])
    const endpoints = extractJavaSpringEndpoints(source([controller, read, write]))
    expect(endpoints.map(item => [item.qualifiedName, item.httpMethod, item.path]))
      .toEqual([['com.acme.ReadController.read', 'GET', '/items']])
  })

})
