import { describe, expect, it } from 'vitest'
import type { JavaParsedSource } from '../src/parser.js'
import { traceJavaObjectInstanceFacts } from '../src/object-instance-flow.js'

const source: JavaParsedSource = {
  path: 'src/OrderController.java',
  parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
  packageName: 'com.acme',
  imports: [],
  declarations: [{
    id: 'controller-class', kind: 'classDeclaration', name: 'OrderController', ownerId: null,
    qualifiedName: 'com.acme.OrderController', signature: null, type: null, modifiers: [],
    annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
    range: { startOffset: 0, endOffset: 200, startLine: 1, endLine: 12 },
  }, {
    id: 'handle-method', kind: 'methodDeclaration', name: 'handle', ownerId: 'controller-class',
    qualifiedName: 'com.acme.OrderController.handle', signature: '()', type: 'void', parameterNames: [],
    modifiers: [], annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
    range: { startOffset: 20, endOffset: 180, startLine: 2, endLine: 10 },
  }],
  callSites: [{
    id: 'new-service', kind: 'objectCreationExpression', callerDeclarationId: 'handle-method',
    name: 'OrderService', receiver: null, argumentCount: 0,
    range: { startOffset: 80, endOffset: 103, startLine: 5, endLine: 5 },
  }],
  dataFlowFacts: [{
    id: 'service-declarator', declarationId: 'handle-method', kind: 'variable-declaration',
    syntaxType: 'variable_declarator', expression: 'service = new OrderService()', declaredType: 'OrderService',
    range: { startOffset: 55, endOffset: 104, startLine: 5, endLine: 5 },
  }],
  diagnostics: [],
}

describe('traceJavaObjectInstanceFacts', () => {
  it('binds a local variable to its contained constructor allocation site', () => {
    expect(traceJavaObjectInstanceFacts([source])).toEqual([{
      id: 'src/OrderController.java#object-instance:80:service',
      variableName: 'service',
      declaredType: 'OrderService',
      allocatedType: 'OrderService',
      creationCallSiteId: 'new-service',
      declarationId: 'handle-method',
      methodName: 'handle',
      sourcePath: 'src/OrderController.java',
      startLine: 5,
      endLine: 5,
      confidence: 'resolved-local-constructor-binding',
      evidence: 'typed-variable-declarator-contains-object-creation',
    }])
  })

  it('supports local var only when the initializer has one contained allocation', () => {
    const inferred = {
      ...source,
      dataFlowFacts: [{
        ...source.dataFlowFacts![0]!,
        expression: 'service = new OrderService()', declaredType: 'var',
      }],
    }
    expect(traceJavaObjectInstanceFacts([inferred])[0]).toMatchObject({
      variableName: 'service', declaredType: 'var', allocatedType: 'OrderService',
    })
  })

  it('rejects mismatched types, multiple allocations, and calls outside the declarator range', () => {
    const mismatch = {
      ...source,
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!, expression: 'OtherService service = new OrderService()' }],
    }
    const multiple = {
      ...source,
      callSites: [...source.callSites, {
        ...source.callSites[0]!, id: 'new-other', name: 'OrderService',
        range: { startOffset: 90, endOffset: 103, startLine: 5, endLine: 5 },
      }],
    }
    const outside = {
      ...source,
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!, range: { startOffset: 55, endOffset: 75, startLine: 5, endLine: 5 } }],
    }
    expect(traceJavaObjectInstanceFacts([mismatch])).toEqual([])
    expect(traceJavaObjectInstanceFacts([multiple])).toEqual([])
    expect(traceJavaObjectInstanceFacts([outside])).toEqual([])
  })
})
