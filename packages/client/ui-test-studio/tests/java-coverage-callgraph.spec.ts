import { describe, expect, it } from 'vitest'
import { correlateJavaCoverageWithCallGraph } from '../src/java-coverage-callgraph.js'
import type { JavaCoverageMappingEntry } from '../src/java-coverage-mapping.js'

function mapping(id: string, missed: number, covered: number, status: JavaCoverageMappingEntry['status'] = 'matched'): JavaCoverageMappingEntry {
  return {
    id, className: 'com.example.Payments', methodName: id, descriptor: '()V', firstLine: 10,
    status, reason: 'fixture', declaration: status === 'matched'
      ? { id, kind: 'methodDeclaration', name: id, ownerId: 'type', qualifiedName: `com.example.Payments.${id}`, signature: `${id}()`, range: { startLine: 10, endLine: 30 } }
      : null,
    candidates: [], methodCounter: { missed, covered, total: missed + covered, percentage: missed + covered ? covered / (missed + covered) * 100 : null },
  }
}
const graph = {
  nodes: [
    { id: 'controller', path: 'Controller.java', qualifiedName: 'Controller.refund', signature: 'refund()' },
    { id: 'service', path: 'Service.java', qualifiedName: 'com.example.Payments.service', signature: 'service()' },
    { id: 'isolated', path: 'Service.java', qualifiedName: 'com.example.Payments.isolated', signature: 'isolated()' },
  ],
  edges: [
    { id: 'edge-refund', sourceId: 'controller', callSiteId: 'call-refund', targetId: 'service', resolution: 'resolved' as const },
    { id: 'edge-external', sourceId: 'service', callSiteId: 'call-external', targetId: null, resolution: 'unresolved' as const },
  ],
}
const sites = [
  { id: 'call-refund', name: 'refund', path: 'Controller.java', range: { startLine: 18, endLine: 18 } },
  { id: 'call-external', name: 'notify', path: 'Service.java', range: { startLine: 24, endLine: 24 } },
]

describe('JaCoCo and static call graph correlation', () => {
  it('joins an uncovered method to its incoming caller and outgoing unresolved call site', () => {
    const [row] = correlateJavaCoverageWithCallGraph([mapping('service', 1, 0)], graph, sites)
    expect(row).toMatchObject({
      coverageState: 'uncovered', graphState: 'connected',
      callers: [{ name: 'Controller.refund', callSite: 'Controller.java:18' }],
      callees: [{ name: 'notify', callSite: 'Service.java:24', resolution: 'unresolved' }],
    })
  })

  it('fails closed when node, edge, or call-site identifiers are duplicated', () => {
    const duplicateNodeGraph = {
      nodes: [...graph.nodes, { ...graph.nodes[0]! }],
      edges: graph.edges,
    }
    const duplicateEdgeGraph = {
      nodes: graph.nodes,
      edges: [...graph.edges, { ...graph.edges[0]! }],
    }
    const duplicateSites = [...sites, { ...sites[0]! }]
    for (const [invalidGraph, invalidSites] of [
      [duplicateNodeGraph, sites],
      [duplicateEdgeGraph, sites],
      [graph, duplicateSites],
    ] as const) {
      const [row] = correlateJavaCoverageWithCallGraph([mapping('service', 1, 0)], invalidGraph, invalidSites)
      expect(row).toMatchObject({ coverageState: 'uncovered', graphState: 'unmatched', callers: [], callees: [] })
    }
  })

  it('fails closed for dangling graph references and invalid resolution targets', () => {
    const invalidGraphs = [
      { ...graph, edges: [{ ...graph.edges[0]!, sourceId: 'missing-node' }, graph.edges[1]!] },
      { ...graph, edges: [{ ...graph.edges[0]!, callSiteId: 'missing-call-site' }, graph.edges[1]!] },
      { ...graph, edges: [{ ...graph.edges[0]!, targetId: 'missing-target' }, graph.edges[1]!] },
      { ...graph, edges: [graph.edges[0]!, { ...graph.edges[1]!, targetId: 'service' }] },
    ]
    for (const invalidGraph of invalidGraphs) {
      const [row] = correlateJavaCoverageWithCallGraph([mapping('service', 1, 0)], invalidGraph, sites)
      expect(row).toMatchObject({ coverageState: 'uncovered', graphState: 'unmatched', callers: [], callees: [] })
    }
  })

  it('rejects malformed call-site ranges instead of displaying invalid locations', () => {
    const invalidSites = [
      { ...sites[0]!, range: { startLine: 0, endLine: 18 } },
      { ...sites[0]!, range: { startLine: 20, endLine: 18 } },
      { ...sites[0]!, range: { startLine: Number.NaN, endLine: 18 } },
    ]
    for (const invalidSite of invalidSites) {
      const [row] = correlateJavaCoverageWithCallGraph([mapping('service', 1, 0)], graph, [invalidSite, sites[1]!])
      expect(row).toMatchObject({ coverageState: 'uncovered', graphState: 'unmatched', callers: [], callees: [] })
    }
  })

  it('requires graph node identity to match the mapped source declaration', () => {
    const invalidGraphs = [
      { ...graph, nodes: graph.nodes.map(node => node.id === 'service'
        ? { ...node, qualifiedName: 'com.example.Payments.other' } : node) },
      { ...graph, nodes: graph.nodes.map(node => node.id === 'service'
        ? { ...node, signature: 'service(String)' } : node) },
    ]
    for (const invalidGraph of invalidGraphs) {
      const [row] = correlateJavaCoverageWithCallGraph([mapping('service', 1, 0)], invalidGraph, sites)
      expect(row).toMatchObject({ graphState: 'unmatched', callers: [], callees: [] })
    }
  })

  it('requires call-site paths and ranges to belong to the source declaration', () => {
    const wrongPathSites = sites.map(site => site.id === 'call-external'
      ? { ...site, path: 'Other.java' } : site)
    const outsideRangeSites = sites.map(site => site.id === 'call-external'
      ? { ...site, range: { startLine: 31, endLine: 31 } } : site)
    for (const invalidSites of [wrongPathSites, outsideRangeSites]) {
      const [row] = correlateJavaCoverageWithCallGraph([mapping('service', 1, 0)], graph, invalidSites)
      expect(row).toMatchObject({ graphState: 'unmatched', callers: [], callees: [] })
    }
  })

  it('keeps methods with no graph edges as entry or isolated methods', () => {
    const [row] = correlateJavaCoverageWithCallGraph([mapping('isolated', 1, 0)], graph, sites)
    expect(row).toMatchObject({ coverageState: 'uncovered', graphState: 'entry-or-isolated', callers: [], callees: [] })
  })

  it('does not guess graph nodes for ambiguous or unmatched source mappings', () => {
    const [row] = correlateJavaCoverageWithCallGraph([mapping('overloaded', 1, 0, 'ambiguous')], graph, sites)
    expect(row).toMatchObject({ graphState: 'unmatched', callers: [], callees: [] })
  })

  it('keeps absent runtime counters unknown instead of manufacturing coverage', () => {
    const item = { ...mapping('service', 0, 0), methodCounter: null }
    const [row] = correlateJavaCoverageWithCallGraph([item], graph, sites)
    expect(row?.coverageState).toBe('unknown')
  })

  it('treats inconsistent or invalid counters as unknown instead of deriving coverage', () => {
    const inconsistent = mapping('service', 1, 0)
    inconsistent.methodCounter = { missed: 1, covered: 0, total: 3, percentage: 0 }
    const negative = mapping('isolated', 1, 0)
    negative.methodCounter = { missed: -1, covered: 2, total: 1, percentage: 200 }
    const mismatchedPercentage = mapping('service', 0, 1)
    mismatchedPercentage.methodCounter = { missed: 0, covered: 1, total: 1, percentage: 0 }
    const rows = correlateJavaCoverageWithCallGraph([inconsistent, negative, mismatchedPercentage], graph, sites)
    expect(rows.map(row => row.coverageState)).toEqual(['unknown', 'unknown', 'unknown'])
  })

  it('traces caller chains to an entry and callee chains to unresolved leaves', async () => {
    const { traceJavaCallGraph } = await import('../src/java-coverage-callgraph.js')
    const extendedGraph = {
      nodes: [...graph.nodes, { id: 'api', path: 'Api.java', qualifiedName: 'Api.refund', signature: 'refund()' }],
      edges: [...graph.edges, { id: 'edge-api', sourceId: 'api', callSiteId: 'call-api', targetId: 'controller', resolution: 'resolved' as const }],
    }
    const extendedSites = [...sites, { id: 'call-api', name: 'refund', path: 'Api.java', range: { startLine: 12, endLine: 12 } }]
    expect(traceJavaCallGraph(extendedGraph, extendedSites, 'service', 'callers')).toMatchObject({
      state: 'ok', chains: [{ termination: 'entry', steps: [
        { nodeId: 'service', resolution: 'start' }, { nodeId: 'controller' }, { nodeId: 'api' },
      ] }],
    })
    expect(traceJavaCallGraph(extendedGraph, extendedSites, 'service', 'callees')).toMatchObject({
      state: 'ok', chains: [{ termination: 'unresolved', steps: [
        { nodeId: 'service', resolution: 'start' }, { name: 'notify', resolution: 'unresolved' },
      ] }],
    })
  })

  it('bounds traversal and reports cycles, depth limits, and path truncation', async () => {
    const { traceJavaCallGraph } = await import('../src/java-coverage-callgraph.js')
    const cycleGraph = {
      nodes: [...graph.nodes, { id: 'api', path: 'Api.java', qualifiedName: 'Api.refund', signature: 'refund()' }],
      edges: [
        ...graph.edges,
        { id: 'edge-api', sourceId: 'api', callSiteId: 'call-api', targetId: 'controller', resolution: 'resolved' as const },
        { id: 'edge-cycle', sourceId: 'controller', callSiteId: 'call-cycle', targetId: 'api', resolution: 'resolved' as const },
      ],
    }
    const cycleSites = [...sites,
      { id: 'call-api', name: 'refund', path: 'Api.java', range: { startLine: 12, endLine: 12 } },
      { id: 'call-cycle', name: 'again', path: 'Controller.java', range: { startLine: 19, endLine: 19 } },
    ]
    expect(traceJavaCallGraph(cycleGraph, cycleSites, 'api', 'callees').chains.some(x => x.termination === 'cycle')).toBe(true)
    expect(traceJavaCallGraph(cycleGraph, cycleSites, 'api', 'callees', { maxDepth: 1 }).chains.some(x => x.termination === 'max-depth')).toBe(true)
    expect(traceJavaCallGraph(cycleGraph, cycleSites, 'api', 'callees', { maxPaths: 1 }).truncated).toBe(true)
  })

  it('rejects invalid graphs and unknown starting declarations', async () => {
    const { traceJavaCallGraph } = await import('../src/java-coverage-callgraph.js')
    expect(traceJavaCallGraph({ ...graph, edges: [{ ...graph.edges[0]!, sourceId: 'missing' }] }, sites, 'service', 'callees').state).toBe('invalid-graph')
    expect(traceJavaCallGraph(graph, sites, 'missing', 'callees').state).toBe('unknown-start')
    expect(traceJavaCallGraph(graph, sites, 'service', 'callees', { maxDepth: 0 }).state).toBe('invalid-graph')
  })

})
