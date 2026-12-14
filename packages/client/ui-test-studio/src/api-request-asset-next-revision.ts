export interface ApiRequestAssetHistoryRevision {
  projectId: string
  assetId: string
  version: number
  snapshot: unknown
}

export interface ApiRequestAssetCurrentRevision {
  id: string
  projectId: string
  collectionId: string
  version: number
  createdAt: string
}

export type ApiRequestAssetNextRevision =
  | { status: 'available'; version: number; createdAt?: string }
  | { status: 'missing' | 'ambiguous' | 'invalid' | 'conflict' }

/** Continue request-asset versioning from immutable history after current-record deletion. */
export function resolveNextApiRequestAssetRevision(
  current: ApiRequestAssetCurrentRevision | undefined,
  revisions: readonly ApiRequestAssetHistoryRevision[],
  projectId: string,
  assetId: string,
  collectionId: string,
  expectedVersion?: number,
): ApiRequestAssetNextRevision {
  if (!projectId || !assetId || !collectionId) return { status: 'invalid' }
  // Asset IDs are global keys in the current-asset table; historical reuse in
  // another project must not silently create a second ownership lineage.
  if (revisions.some(item => item.assetId === assetId && item.projectId !== projectId)) return { status: 'invalid' }
  if (expectedVersion !== undefined && (!Number.isInteger(expectedVersion) || expectedVersion < 0)) return { status: 'invalid' }
  const matching = revisions.filter(item => item.projectId === projectId && item.assetId === assetId)
  const versions = new Set<number>()
  for (const item of matching) {
    if (!Number.isInteger(item.version) || item.version < 1) return { status: 'invalid' }
    if (versions.has(item.version)) return { status: 'ambiguous' }
    versions.add(item.version)
    if (!item.snapshot || typeof item.snapshot !== 'object' || Array.isArray(item.snapshot)) return { status: 'invalid' }
    const snapshot = item.snapshot as Record<string, unknown>
    if (snapshot.id !== assetId || snapshot.projectId !== projectId || snapshot.collectionId !== collectionId
      || snapshot.version !== item.version || !snapshot.request || typeof snapshot.request !== 'object'
      || Array.isArray(snapshot.request)) return { status: 'invalid' }
  }
  const latest = matching.reduce<ApiRequestAssetHistoryRevision | undefined>(
    (selected, item) => !selected || item.version > selected.version ? item : selected,
    undefined,
  )
  if (expectedVersion !== undefined && expectedVersion !== (current?.version ?? 0)) return { status: 'conflict' }
  if (current) {
    if (current.id !== assetId || current.projectId !== projectId || current.collectionId !== collectionId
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
