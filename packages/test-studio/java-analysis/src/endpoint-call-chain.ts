import type { JavaCallGraph, JavaCallGraphEdge, JavaCallGraphNode } from './call-graph.js'
import type { JavaEndpointMapping } from './endpoints.js'

export interface JavaEndpointCallChain {
  endpointId: string
  root: JavaCallGraphNode | null
  nodes: JavaCallGraphNode[]
  edges: JavaCallGraphEdge[]
  unresolvedEdges: JavaCallGraphEdge[]
}

/**
 * Correlates Spring endpoints with the selected-source call graph.
 * Traversal follows resolved edges only; unresolved and ambiguous calls remain
 * explicit evidence and are never treated as reachable implementation methods.
 */
export function traceJavaEndpointCallChains(
  endpoints: readonly JavaEndpointMapping[],
  graph: JavaCallGraph,
): JavaEndpointCallChain[] {
  const nodesById = new Map(graph.nodes.map(node => [node.id, node]))
  const outgoing = new Map<string, JavaCallGraphEdge[]>()
  for (const edge of graph.edges) {
    const edges = outgoing.get(edge.sourceId) ?? []
    edges.push(edge)
    outgoing.set(edge.sourceId, edges)
  }

  return endpoints.map(endpoint => {
    const root = nodesById.get(endpoint.declarationId) ?? null
    if (!root) {
      return { endpointId: endpoint.id, root: null, nodes: [], edges: [], unresolvedEdges: [] }
    }

    const visited = new Set<string>([root.id])
    const queue = [root.id]
    const reachableNodes: JavaCallGraphNode[] = [root]
    const reachableEdges: JavaCallGraphEdge[] = []
    const unresolvedEdges: JavaCallGraphEdge[] = []

    for (let cursor = 0; cursor < queue.length; cursor += 1) {
      const sourceId = queue[cursor]
      if (!sourceId) continue
      for (const edge of outgoing.get(sourceId) ?? []) {
        if (edge.resolution !== 'resolved' || !edge.targetId) {
          unresolvedEdges.push(edge)
          continue
        }
        reachableEdges.push(edge)
        if (visited.has(edge.targetId)) continue
        const target = nodesById.get(edge.targetId)
        if (!target) continue
        visited.add(target.id)
        reachableNodes.push(target)
        queue.push(target.id)
      }
    }

    return {
      endpointId: endpoint.id,
      root,
      nodes: reachableNodes,
      edges: reachableEdges,
      unresolvedEdges,
    }
  })
}
