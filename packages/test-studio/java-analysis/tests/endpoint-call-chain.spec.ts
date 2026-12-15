import { describe, expect, it } from 'vitest'
import type { JavaCallGraph, JavaCallGraphNode } from '../src/call-graph.js'
import type { JavaEndpointMapping } from '../src/endpoints.js'
import { traceJavaEndpointCallChains } from '../src/endpoint-call-chain.js'

const node = (id: string, name: string): JavaCallGraphNode => ({
  id, path: `src/${name}.java`, kind: 'methodDeclaration', name,
  qualifiedName: `com.acme.${name}`, signature: '()',
})

const endpoint: JavaEndpointMapping = {
  id: 'endpoint-get-order', httpMethod: 'GET', path: '/orders',
  qualifiedName: 'com.acme.OrderController.get', declarationId: 'controller-get',
  sourcePath: 'src/OrderController.java', startLine: 12, endLine: 16,
  evidence: ['@GetMapping("/orders")'],
}

function graph(): JavaCallGraph {
  return {
    nodes: [
      node('controller-get', 'OrderController.get'),
      node('order-service', 'OrderService.load'),
      node('repository', 'OrderRepository.find'),
    ],
    edges: [
      { id: 'e1', sourceId: 'controller-get', callSiteId: 'c1', targetId: 'order-service', resolution: 'resolved', reason: 'cross-file-type-match' },
      { id: 'e2', sourceId: 'order-service', callSiteId: 'c2', targetId: 'repository', resolution: 'resolved', reason: 'cross-file-type-match' },
      { id: 'e3', sourceId: 'order-service', callSiteId: 'c3', targetId: null, resolution: 'unresolved', reason: 'external-or-dynamic-receiver' },
      { id: 'e4', sourceId: 'repository', callSiteId: 'c4', targetId: 'controller-get', resolution: 'resolved', reason: 'same-type-match' },
    ],
    resolvedCount: 3, unresolvedCount: 1, ambiguousCount: 0,
  }
}

describe('traceJavaEndpointCallChains', () => {
  it('traces the reachable controller, service and repository methods without looping', () => {
    const [trace] = traceJavaEndpointCallChains([endpoint], graph())
    expect(trace?.root?.id).toBe('controller-get')
    expect(trace?.nodes.map(item => item.id)).toEqual(['controller-get', 'order-service', 'repository'])
    expect(trace?.edges.map(item => item.id)).toEqual(['e1', 'e2', 'e4'])
    expect(trace?.unresolvedEdges).toEqual([expect.objectContaining({ id: 'e3' })])
  })

  it('does not treat unresolved or ambiguous calls as reachable methods', () => {
    const value = graph()
    value.edges = [
      { id: 'unresolved', sourceId: 'controller-get', callSiteId: 'c1', targetId: null, resolution: 'unresolved', reason: 'no-local-target' },
      { id: 'ambiguous', sourceId: 'controller-get', callSiteId: 'c2', targetId: null, resolution: 'ambiguous', reason: 'multiple-overloads' },
    ]
    const [trace] = traceJavaEndpointCallChains([endpoint], value)
    expect(trace?.nodes.map(item => item.id)).toEqual(['controller-get'])
    expect(trace?.edges).toEqual([])
    expect(trace?.unresolvedEdges.map(item => item.id)).toEqual(['unresolved', 'ambiguous'])
  })

  it('reports unresolved calls and partial runtime dispatch without claiming complete coverage', () => {
    const value = graph()
    value.edges = [
      { id: 'partial-dispatch', sourceId: 'controller-get', callSiteId: 'c1',
        targetId: 'order-service', resolution: 'resolved', reason: 'cross-file-type-match',
        dispatchScope: 'selected-sources', dispatchComplete: false,
        dispatchTargetIds: ['order-service', 'order-service-impl'] },
      { id: 'unknown', sourceId: 'order-service', callSiteId: 'c2',
        targetId: null, resolution: 'unresolved', reason: 'external-or-dynamic-receiver' },
    ]
    const [trace] = traceJavaEndpointCallChains([endpoint], value)
    expect(trace).toMatchObject({
      hasUnresolvedCalls: true,
      hasPartialDispatch: true,
      sourceScope: 'selected-sources',
    })
  })

  it('returns an empty trace when the endpoint declaration is absent from the graph', () => {
    const [trace] = traceJavaEndpointCallChains([{ ...endpoint, declarationId: 'missing' }], graph())
    expect(trace).toEqual({
      endpointId: endpoint.id, root: null, nodes: [], edges: [], unresolvedEdges: [],
      hasUnresolvedCalls: false, hasPartialDispatch: false, sourceScope: 'selected-sources',
    })
  })
})
