export interface ApiWorkflowRevisionHistoryRecord {
  projectId: string
  assetId: string
  version: number
  snapshot: unknown
}

export interface ApiWorkflowCurrentRevision {
  id: string
  projectId: string
  version: number
  createdAt: string
}

export type ApiWorkflowNextRevision =
  | { status: 'available'; version: number; createdAt?: string }
  | { status: 'missing' | 'ambiguous' | 'invalid' | 'conflict' }

/**
 * Keep workflow revision numbers monotonic when the mutable current asset has
 * been deleted but its immutable history is intentionally retained.
 */
export function resolveNextApiWorkflowRevision(
  current: ApiWorkflowCurrentRevision | undefined,
  revisions: readonly ApiWorkflowRevisionHistoryRecord[],
  projectId: string,
  assetId: string,
  expectedVersion: number,
): ApiWorkflowNextRevision {
  if (!projectId || !assetId || !Number.isInteger(expectedVersion) || expectedVersion < 0) return { status: 'invalid' }
  if (current ? current.version !== expectedVersion : expectedVersion !== 0) return { status: 'conflict' }
  const matching = revisions.filter(item => item.projectId === projectId && item.assetId === assetId)
  if (matching.some(item => !Number.isInteger(item.version) || item.version < 1)) return { status: 'invalid' }
  const versions = new Set<number>()
  for (const item of matching) {
    if (versions.has(item.version)) return { status: 'ambiguous' }
    versions.add(item.version)
    if (!item.snapshot || typeof item.snapshot !== 'object' || Array.isArray(item.snapshot)) return { status: 'invalid' }
    const snapshot = item.snapshot as Record<string, unknown>
    if (snapshot.id !== assetId || snapshot.projectId !== projectId || snapshot.version !== item.version) {
      return { status: 'invalid' }
    }
  }
  const latest = matching.reduce<ApiWorkflowRevisionHistoryRecord | undefined>(
    (selected, item) => !selected || item.version > selected.version ? item : selected,
    undefined,
  )
  if (current) {
    if (current.id !== assetId || current.projectId !== projectId
      || !Number.isInteger(current.version) || current.version < 1 || typeof current.createdAt !== 'string') {
      return { status: 'invalid' }
    }
    if (!latest || latest.version !== current.version) return { status: 'missing' }
    return { status: 'available', version: current.version + 1, createdAt: current.createdAt }
  }
  if (!latest) return { status: 'available', version: 1 }
  const snapshot = latest.snapshot as Record<string, unknown>
  return {
    status: 'available',
    version: latest.version + 1,
    ...(typeof snapshot.createdAt === 'string' ? { createdAt: snapshot.createdAt } : {}),
  }
}
