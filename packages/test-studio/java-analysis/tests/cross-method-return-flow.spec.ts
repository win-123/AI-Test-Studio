import { describe, expect, it } from 'vitest'
import { traceJavaCrossMethodReturnFlows } from '../src/cross-method-return-flow.js'
import type { JavaCallSite } from '../src/parser.js'
import type { JavaDataFlowRelation } from '../src/data-flow.js'
import type { JavaParameterFlow } from '../src/parameter-flow.js'

const call: JavaCallSite = {
  id: 'call-load', kind: 'methodInvocation', callerDeclarationId: 'controller',
  name: 'load', receiver: 'service', argumentCount: 1,
  argumentExpressions: ['request.id()'],
  range: { startOffset: 30, endOffset: 48, startLine: 8, endLine: 8 },
}
const flow: JavaParameterFlow = {
  confidence: 'resolved', edgeId: 'edge-load', callSiteId: call.id,
  sourceDeclarationId: 'controller', targetDeclarationId: 'service-load',
  sourceQualifiedName: 'OrderController.get', targetQualifiedName: 'OrderService.load',
  sourcePath: 'OrderController.java', targetPath: 'OrderService.java',
  bindings: [],
}
const relations: JavaDataFlowRelation[] = [
  {
    id: 'caller-assignment', declarationId: 'controller', kind: 'variable-initializer',
    targetIdentifier: 'order', sourceIdentifiers: ['service', 'request'],
    expression: 'service.load(request.id())', sourcePath: 'OrderController.java',
    startLine: 8, endLine: 8, evidence: 'tree-sitter-syntax',
  },
  {
    id: 'callee-return', declarationId: 'service-load', kind: 'return-value',
    targetIdentifier: null, sourceIdentifiers: ['repository', 'id'],
    expression: 'repository.findById(id)', sourcePath: 'OrderService.java',
    startLine: 21, endLine: 21, evidence: 'tree-sitter-syntax',
  },
]

describe('traceJavaCrossMethodReturnFlows', () => {
  it('connects a callee return expression to the caller receiving variable', () => {
    expect(traceJavaCrossMethodReturnFlows([flow], [call], relations)).toEqual([{
      id: 'edge-load:caller-assignment:callee-return',
      edgeId: 'edge-load',
      callSiteId: 'call-load',
      caller: 'OrderController.get',
      callee: 'OrderService.load',
      receiverVariable: 'order',
      callExpression: 'service.load(request.id())',
      returnedExpression: 'repository.findById(id)',
      returnedIdentifiers: ['repository', 'id'],
      callerPath: 'OrderController.java',
      callerLine: 8,
      calleePath: 'OrderService.java',
      calleeLine: 21,
      confidence: 'resolved',
      evidence: 'enclosing-assignment-and-callee-return-syntax',
    }])
  })

  it('does not connect unrelated assignments or unresolved target declarations', () => {
    const unrelated = { ...relations[0]!, startLine: 1, endLine: 1 }
    expect(traceJavaCrossMethodReturnFlows([flow], [call], [unrelated, relations[1]!])).toEqual([])
    expect(traceJavaCrossMethodReturnFlows([], [call], relations)).toEqual([])
  })

  it('does not associate a return with an assignment containing multiple same-name calls', () => {
    const multipleCalls = {
      ...relations[0]!,
      expression: 'service.load(request.id()) + cache.load(request.id())',
    }
    expect(traceJavaCrossMethodReturnFlows([flow], [call], [multipleCalls, relations[1]!])).toEqual([])
  })

  it('does not match a method name that only appears as part of a longer identifier', () => {
    const longerName = { ...relations[0]!, expression: 'service.preload(request.id())' }
    expect(traceJavaCrossMethodReturnFlows([flow], [call], [longerName, relations[1]!])).toEqual([])
  })

  it('preserves candidate confidence without upgrading it to resolved', () => {
    const candidate = { ...flow, confidence: 'candidate' as const }
    expect(traceJavaCrossMethodReturnFlows([candidate], [call], relations)[0]?.confidence).toBe('candidate')
  })
})
