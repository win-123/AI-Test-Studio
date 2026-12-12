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


export interface JavaCallChainStep {
  nodeId: string
  name: string
  signature: string | null
  path: string
  callSite: string | null
  resolution: 'start' | 'resolved' | 'unresolved' | 'ambiguous'
}
export interface JavaCallChain {
  steps: JavaCallChainStep[]
  termination: 'entry' | 'leaf' | 'unresolved' | 'ambiguous' | 'cycle' | 'max-depth'
}
export interface JavaCallChainTrace {
  state: 'ok' | 'invalid-graph' | 'unknown-start'
  direction: 'callers' | 'callees'
  chains: JavaCallChain[]
  truncated: boolean
}

/** Enumerate bounded, source-located call paths without guessing unresolved targets. */
export function traceJavaCallGraph(
  graph: CoverageCallGraphInput,
  callSites: CoverageCallSite[],
  startNodeId: string,
  direction: 'callers' | 'callees',
  options: { maxDepth?: number; maxPaths?: number } = {},
): JavaCallChainTrace {
  const maxDepth = options.maxDepth ?? 12
  const maxPaths = options.maxPaths ?? 100
  const empty = (state: JavaCallChainTrace['state']): JavaCallChainTrace => ({ state, direction, chains: [], truncated: false })
  if (!Number.isSafeInteger(maxDepth) || maxDepth < 1 || !Number.isSafeInteger(maxPaths) || maxPaths < 1
    || !isValidCallGraph(graph, callSites)) return empty('invalid-graph')
  const nodes = new Map(graph.nodes.map(node => [node.id, node]))
  const sites = new Map(callSites.map(site => [site.id, site]))
  const start = nodes.get(startNodeId)
  if (!start) return empty('unknown-start')
  const chains: JavaCallChain[] = []
  let truncated = false
  const visit = (currentId: string, steps: JavaCallChainStep[], visited: Set<string>, depth: number): void => {
    if (chains.length >= maxPaths) { truncated = true; return }
    const related = direction === 'callees'
      ? graph.edges.filter(edge => edge.sourceId === currentId)
      : graph.edges.filter(edge => edge.resolution === 'resolved' && edge.targetId === currentId)
    if (related.length === 0) {
      chains.push({ steps, termination: direction === 'callers' ? 'entry' : 'leaf' })
      return
    }
    if (depth >= maxDepth) { chains.push({ steps, termination: 'max-depth' }); return }
    let extended = false
    for (const edge of related) {
      if (chains.length >= maxPaths) { truncated = true; break }
      const site = sites.get(edge.callSiteId)!
      const nextId = direction === 'callees' ? edge.targetId : edge.sourceId
      if (edge.resolution !== 'resolved') {
        if (direction === 'callees') {
          chains.push({ steps: [...steps, {
            nodeId: currentId, name: site.name, signature: null, path: site.path,
            callSite: `${site.path}:${site.range.startLine}`, resolution: edge.resolution,
          }], termination: edge.resolution })
          extended = true
        }
        continue
      }
      if (!nextId) continue
      const next = nodes.get(nextId)!
      const step: JavaCallChainStep = {
        nodeId: next.id, name: next.qualifiedName, signature: next.signature, path: next.path,
        callSite: `${site.path}:${site.range.startLine}`, resolution: 'resolved',
      }
      extended = true
      if (visited.has(nextId)) { chains.push({ steps: [...steps, step], termination: 'cycle' }); continue }
      const nextVisited = new Set(visited)
      nextVisited.add(nextId)
      visit(nextId, [...steps, step], nextVisited, depth + 1)
    }
    if (!extended) chains.push({ steps, termination: direction === 'callers' ? 'entry' : 'leaf' })
  }
  visit(start.id, [{
    nodeId: start.id, name: start.qualifiedName, signature: start.signature,
    path: start.path, callSite: null, resolution: 'start',
  }], new Set([start.id]), 0)
  return { state: 'ok', direction, chains, truncated }
}
