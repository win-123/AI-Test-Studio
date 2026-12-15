export interface ApiRequestAssetRevisionRecord {
  projectId: string
  assetId: string
  version: number
  snapshot: unknown
}

export type ApiRequestAssetRevisionResolution =
  | { status: 'available'; snapshot: Record<string, unknown> }
  | { status: 'missing' | 'ambiguous' | 'invalid' }

/** Resolve an exact immutable request-asset revision; never fall back to the mutable current asset. */
export function resolveApiRequestAssetRevision(
  revisions: readonly ApiRequestAssetRevisionRecord[],
  projectId: string,
  assetId: string,
  version: number,
): ApiRequestAssetRevisionResolution {
  if (!projectId || !assetId || !Number.isInteger(version) || version < 1) return { status: 'invalid' }
  const matches = revisions.filter(item => item.projectId === projectId && item.assetId === assetId && item.version === version)
  if (matches.length === 0) return { status: 'missing' }
  if (matches.length !== 1) return { status: 'ambiguous' }
  const match = matches[0]
  if (!match) return { status: 'missing' }
  const snapshot = match.snapshot
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) return { status: 'invalid' }
  const record = snapshot as Record<string, unknown>
  if (record.id !== assetId || record.projectId !== projectId || record.version !== version
    || !record.request || typeof record.request !== 'object' || Array.isArray(record.request)) return { status: 'invalid' }
  // Detach execution input from store-owned data so later writes cannot mutate this run's snapshot.
  return { status: 'available', snapshot: structuredClone(record) }
}
