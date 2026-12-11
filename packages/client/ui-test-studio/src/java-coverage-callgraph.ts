import { isValidJavaCoverageCounter } from './java-coverage-counter.js'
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

function hasUniqueIds(items: Array<{ id: string }>): boolean {
  const ids = new Set<string>()
  for (const item of items) {
    if (!item || typeof item.id !== 'string' || item.id.trim() === '' || ids.has(item.id)) return false
    ids.add(item.id)
  }
  return true
}

function isValidCallGraph(graph: CoverageCallGraphInput, callSites: CoverageCallSite[]): boolean {
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges) || !Array.isArray(callSites)) return false
  if (!hasUniqueIds(graph.nodes) || !hasUniqueIds(graph.edges) || !hasUniqueIds(callSites)) return false
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const sites = new Map(callSites.map(site => [site.id, site]))
  for (const node of graph.nodes) {
    if (typeof node.path !== 'string' || !node.path.trim()
      || typeof node.qualifiedName !== 'string' || !node.qualifiedName.trim()
      || (node.signature !== null && typeof node.signature !== 'string')) return false
  }
  for (const site of callSites) {
    if (typeof site.name !== 'string' || !site.name.trim()
      || typeof site.path !== 'string' || !site.path.trim()
      || !Number.isSafeInteger(site.range?.startLine) || site.range.startLine < 1
      || !Number.isSafeInteger(site.range?.endLine) || site.range.endLine < site.range.startLine) return false
  }
  for (const edge of graph.edges) {
    const source = nodes.get(edge.sourceId)
    const site = sites.get(edge.callSiteId)
    if (!source || !site || site.path !== source.path) return false
    if (edge.resolution === 'resolved') {
      if (!edge.targetId || !nodes.has(edge.targetId)) return false
    } else if (edge.resolution === 'unresolved' || edge.resolution === 'ambiguous') {
      if (edge.targetId !== null) return false
    } else return false
  }
  return true
}

/** Join runtime method evidence to the conservative static graph by source declaration ID. */
export function correlateJavaCoverageWithCallGraph(
  mappings: JavaCoverageMappingEntry[],
  graph: CoverageCallGraphInput,
  callSites: CoverageCallSite[],
): CorrelatedCoverageMethod[] {
  const graphValid = isValidCallGraph(graph, callSites)
  const nodes = new Map((graphValid ? graph.nodes : []).map(node => [node.id, node]))
  const sites = new Map((graphValid ? callSites : []).map(site => [site.id, site]))
  return mappings.map(mapping => {
    const counter = mapping.methodCounter
    const validCounter = isValidJavaCoverageCounter(counter)
    const coverageState: CorrelatedCoverageMethod['coverageState'] = !validCounter
      ? 'unknown'
      : counter.missed === counter.total ? 'uncovered'
        : counter.missed > 0 ? 'partial'
          : 'covered'
    const declarationId = mapping.status === 'matched' ? mapping.declaration?.id : undefined
    const declaration = mapping.status === 'matched' ? mapping.declaration : null
    const declarationNode = declarationId ? nodes.get(declarationId) : undefined
    const declarationMatchesNode = Boolean(declaration && declarationNode
      && declaration.qualifiedName === declarationNode.qualifiedName
      && declaration.signature === declarationNode.signature
      && declaration.range.startLine >= 1
      && declaration.range.endLine >= declaration.range.startLine)
    const outgoingSitesFitDeclaration = declarationId
      ? graph.edges.filter(edge => edge.sourceId === declarationId).every(edge => {
        const site = sites.get(edge.callSiteId)
        return Boolean(site && site.range.startLine >= declaration!.range.startLine
          && site.range.endLine <= declaration!.range.endLine)
      })
      : false
    if (!graphValid || !declarationId || !declarationMatchesNode || !outgoingSitesFitDeclaration) {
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
