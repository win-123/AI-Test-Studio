import type { JavaCoverageMappingEntry } from './java-coverage-mapping.js'

export interface CoverageCallGraphNode {
  id: string
  path: string
  qualifiedName: string
  signature: string | null
}
export interface CoverageCallGraphEdge {
  id: string
  sourceId: string
  callSiteId: string
  targetId: string | null
  resolution: 'resolved' | 'unresolved' | 'ambiguous'
}
export interface CoverageCallSite {
  id: string
  name: string
  range: { startLine: number; endLine: number }
  path: string
}
export interface CoverageCallGraphInput {
  nodes: CoverageCallGraphNode[]
  edges: CoverageCallGraphEdge[]
}
export interface CorrelatedCoverageMethod extends JavaCoverageMappingEntry {
  coverageState: 'uncovered' | 'partial' | 'covered' | 'unknown'
  callers: Array<{ name: string; signature: string | null; callSite: string }>
  callees: Array<{ name: string; signature: string | null; callSite: string; resolution: string }>
  graphState: 'connected' | 'entry-or-isolated' | 'unmatched'
}

/** Join runtime method evidence to the conservative static graph by source declaration ID. */
export function correlateJavaCoverageWithCallGraph(
  mappings: JavaCoverageMappingEntry[],
  graph: CoverageCallGraphInput,
  callSites: CoverageCallSite[],
): CorrelatedCoverageMethod[] {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const sites = new Map(callSites.map(site => [site.id, site]))
  return mappings.map(mapping => {
    const counter = mapping.methodCounter
    const validCounter = counter !== null
      && Number.isSafeInteger(counter.missed) && counter.missed >= 0
      && Number.isSafeInteger(counter.covered) && counter.covered >= 0
      && Number.isSafeInteger(counter.total) && counter.total > 0
      && counter.missed + counter.covered === counter.total
      && (counter.percentage === null
        || (Number.isFinite(counter.percentage) && counter.percentage >= 0 && counter.percentage <= 100))
    const coverageState: CorrelatedCoverageMethod['coverageState'] = !validCounter
      ? 'unknown'
      : counter.missed === counter.total ? 'uncovered'
        : counter.missed > 0 ? 'partial'
          : 'covered'
    const declarationId = mapping.status === 'matched' ? mapping.declaration?.id : undefined
    if (!declarationId || !nodes.has(declarationId)) {
      return { ...mapping, coverageState, callers: [], callees: [], graphState: 'unmatched' }
    }
    const incoming = graph.edges.filter(edge => edge.targetId === declarationId && edge.resolution === 'resolved')
    const outgoing = graph.edges.filter(edge => edge.sourceId === declarationId)
    const callers = incoming.flatMap(edge => {
      const node = nodes.get(edge.sourceId)
      const site = sites.get(edge.callSiteId)
      return node ? [{ name: node.qualifiedName, signature: node.signature,
        callSite: site ? `${site.path}:${site.range.startLine}` : '调用位置不可用' }] : []
    })
    const callees = outgoing.flatMap(edge => {
      const target = edge.targetId ? nodes.get(edge.targetId) : undefined
      const site = sites.get(edge.callSiteId)
      return [{
        name: target?.qualifiedName ?? site?.name ?? '未解析目标',
        signature: target?.signature ?? null,
        callSite: site ? `${site.path}:${site.range.startLine}` : '调用位置不可用',
        resolution: edge.resolution,
      }]
    })
    return {
      ...mapping, coverageState, callers, callees,
      graphState: callers.length || callees.length ? 'connected' : 'entry-or-isolated',
    }
  })
}
