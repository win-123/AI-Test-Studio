import { describe, expect, it } from 'vitest'
import type { JavaParameterFlow } from '../src/parameter-flow.js'
import type { JavaParsedSource } from '../src/parser.js'
import type { JavaObjectInstanceFact } from '../src/object-instance-flow.js'
import { traceJavaCrossMethodObjectFlows } from '../src/cross-method-object-flow.js'

const source: JavaParsedSource = {
  path: 'src/OrderController.java',
  parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
  packageName: 'com.acme',
  imports: [],
  declarations: [
    {
      id: 'controller', kind: 'methodDeclaration', name: 'update',
      ownerId: 'controller-type', qualifiedName: 'com.acme.OrderController.update',
      signature: 'update()', type: 'void', parameterNames: [], parameterTypes: [],
      modifiers: [], annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 },
    },
    {
      id: 'service', kind: 'methodDeclaration', name: 'update',
      ownerId: 'service-type', qualifiedName: 'com.acme.OrderService.update',
      signature: 'update(OrderService)', type: 'void', parameterNames: ['service'],
      parameterTypes: ['OrderService'], modifiers: [], annotations: [], isStatic: false, isAbstract: false,
      isDefault: false, isVarargs: false,
      range: { startOffset: 120, endOffset: 220, startLine: 10, endLine: 18 },
    },
    {
      id: 'repository', kind: 'methodDeclaration', name: 'save',
      ownerId: 'repository-type', qualifiedName: 'com.acme.OrderRepository.save',
      signature: 'save(OrderService)', type: 'void', parameterNames: ['entity'],
      parameterTypes: ['OrderService'], modifiers: [], annotations: [], isStatic: false, isAbstract: false,
      isDefault: false, isVarargs: false,
      range: { startOffset: 240, endOffset: 300, startLine: 20, endLine: 24 },
    },
  ],
  callSites: [
    {
      id: 'call-service', kind: 'methodInvocation', callerDeclarationId: 'controller',
      name: 'update', receiver: 'service', argumentCount: 1, argumentTypes: ['OrderService'],
      argumentExpressions: ['service'], range: { startOffset: 50, endOffset: 70, startLine: 5, endLine: 5 },
    },
    {
      id: 'call-repository', kind: 'methodInvocation', callerDeclarationId: 'service',
      name: 'save', receiver: 'repository', argumentCount: 1, argumentTypes: ['OrderService'],
      argumentExpressions: ['service'], range: { startOffset: 170, endOffset: 190, startLine: 14, endLine: 14 },
    },
  ],
  diagnostics: [],
}

const instance: JavaObjectInstanceFact = {
  id: 'allocation-service', variableName: 'service', declaredType: 'OrderService',
  allocatedType: 'OrderService', creationCallSiteId: 'new-order-service',
  declarationId: 'controller', methodName: 'update', sourcePath: source.path,
  startOffset: 20, endOffset: 80, startLine: 3, endLine: 6,
  bindingKind: 'allocation', confidence: 'resolved-local-constructor-binding',
  evidence: 'typed-variable-declarator-contains-object-creation',
}

function flow(
  edgeId: string, callSiteId: string, sourceDeclarationId: string, targetDeclarationId: string,
  sourceQualifiedName: string, targetQualifiedName: string, sourcePath = source.path,
): JavaParameterFlow {
  return {
    confidence: 'resolved', edgeId, callSiteId, sourceDeclarationId, targetDeclarationId,
    sourceQualifiedName, targetQualifiedName, sourcePath, targetPath: source.path,
    bindings: [{
      index: 0, parameterName: targetDeclarationId === 'service' ? 'service' : 'entity',
      parameterType: 'OrderService', argumentExpression: 'service', argumentType: 'OrderService',
      evidence: 'source-expression',
    }],
  }
}

describe('traceJavaCrossMethodObjectFlows', () => {
  it('propagates one allocation identity through Controller → Service → Repository parameters', () => {
    const facts = traceJavaCrossMethodObjectFlows([source], [
      flow('edge-service', 'call-service', 'controller', 'service', 'OrderController.update', 'OrderService.update'),
      flow('edge-repository', 'call-repository', 'service', 'repository', 'OrderService.update', 'OrderRepository.save'),
    ], [instance])

    expect(facts).toHaveLength(2)
    expect(facts.map(item => ({
      variableName: item.variableName,
      declarationId: item.declarationId,
      bindingKind: item.bindingKind,
      creationCallSiteId: item.creationCallSiteId,
    }))).toEqual([
      { variableName: 'service', declarationId: 'service', bindingKind: 'parameter', creationCallSiteId: 'new-order-service' },
      { variableName: 'entity', declarationId: 'repository', bindingKind: 'parameter', creationCallSiteId: 'new-order-service' },
    ])
  })

  it('does not propagate candidate calls, complex expressions, or mismatched parameter types', () => {
    const candidate = { ...flow('edge-service', 'call-service', 'controller', 'service', 'a', 'b'), confidence: 'candidate' as const }
    const complex = {
      ...flow('edge-service', 'call-service', 'controller', 'service', 'a', 'b'),
      bindings: [{ ...flow('edge-service', 'call-service', 'controller', 'service', 'a', 'b').bindings[0]!, argumentExpression: 'service.copy()' }],
    }
    const mismatch = {
      ...flow('edge-service', 'call-service', 'controller', 'service', 'a', 'b'),
      bindings: [{ ...flow('edge-service', 'call-service', 'controller', 'service', 'a', 'b').bindings[0]!, parameterType: 'AuditService' }],
    }
    expect(traceJavaCrossMethodObjectFlows([source], [candidate, complex, mismatch], [instance])).toEqual([])
  })

  it('does not use a future allocation or guess between qualified type names', () => {
    const future = { ...instance, startOffset: 60, endOffset: 90 }
    const qualifiedMismatch = {
      ...flow('edge-service', 'call-service', 'controller', 'service', 'a', 'b'),
      bindings: [{
        ...flow('edge-service', 'call-service', 'controller', 'service', 'a', 'b').bindings[0]!,
        parameterType: 'com.other.OrderService',
      }],
    }
    expect(traceJavaCrossMethodObjectFlows([source], [
      flow('edge-service', 'call-service', 'controller', 'service', 'a', 'b'),
    ], [future])).toEqual([])
    expect(traceJavaCrossMethodObjectFlows([source], [qualifiedMismatch], [instance])).toEqual([])
  })

  it('does not assign an identity when multiple caller allocations can reach the same parameter', () => {
    const second = { ...instance, id: 'allocation-service-2', creationCallSiteId: 'new-order-service-2' }
    expect(traceJavaCrossMethodObjectFlows([source], [
      flow('edge-service', 'call-service', 'controller', 'service', 'a', 'b'),
    ], [instance, second])).toEqual([])
  })
})
