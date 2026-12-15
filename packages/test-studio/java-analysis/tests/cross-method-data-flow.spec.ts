import { describe, expect, it } from 'vitest'
import { traceJavaCrossMethodDataFlows } from '../src/cross-method-data-flow.js'
import type { JavaParameterFlow } from '../src/parameter-flow.js'
import type { JavaDataFlowRelation } from '../src/data-flow.js'

const flow: JavaParameterFlow = {
  confidence: 'resolved', edgeId: 'edge-controller-service', callSiteId: 'call-1',
  sourceDeclarationId: 'controller', targetDeclarationId: 'service',
  sourceQualifiedName: 'OrderController.create', targetQualifiedName: 'OrderService.create',
  sourcePath: 'OrderController.java', targetPath: 'OrderService.java',
  bindings: [{
    index: 0, parameterName: 'orderId', parameterType: 'String',
    argumentExpression: 'request.id()', argumentType: 'String', evidence: 'source-expression',
  }],
}
const relation: JavaDataFlowRelation = {
  id: 'fact-normalized', declarationId: 'service', kind: 'variable-initializer',
  targetIdentifier: 'normalized', sourceIdentifiers: ['orderId'],
  expression: 'orderId.trim()', sourcePath: 'OrderService.java',
  startLine: 18, endLine: 18, evidence: 'tree-sitter-syntax',
}

describe('traceJavaCrossMethodDataFlows', () => {
  it('bridges a resolved call argument to a target method local dependency', () => {
    expect(traceJavaCrossMethodDataFlows([flow], [relation])).toEqual([{
      id: 'edge-controller-service:0:fact-normalized',
      edgeId: 'edge-controller-service',
      caller: 'OrderController.create',
      callee: 'OrderService.create',
      parameterName: 'orderId',
      argumentExpression: 'request.id()',
      relationId: 'fact-normalized',
      relationKind: 'variable-initializer',
      targetIdentifier: 'normalized',
      sourceIdentifiers: ['orderId'],
      expression: 'orderId.trim()',
      sourcePath: 'OrderService.java',
      startLine: 18,
      endLine: 18,
      confidence: 'candidate',
      evidence: 'call-argument-and-target-method-syntax',
      limitation: 'parameter-shadowing-and-lexical-scope-unresolved',
    }])
  })

  it('preserves candidate confidence and never links unrelated methods or parameters', () => {
    const candidate = { ...flow, confidence: 'candidate' as const }
    const unrelated = { ...relation, declarationId: 'other-service' }
    const wrongParameter = { ...relation, sourceIdentifiers: ['customerId'] }
    expect(traceJavaCrossMethodDataFlows([candidate], [unrelated, wrongParameter])).toEqual([])
    expect(traceJavaCrossMethodDataFlows([candidate], [relation])[0]).toMatchObject({
      confidence: 'candidate', limitation: 'parameter-shadowing-and-lexical-scope-unresolved',
    })
  })
})
