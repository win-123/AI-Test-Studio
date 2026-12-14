export interface ApiRequestAssetRestoreSource {
  id: string
  projectId: string
  collectionId: string
  version: number
  name: string
  request: Record<string, unknown>
}

export interface ApiRequestAssetRestoreDraft {
  id: string
  collectionId: string
  projectId: string
  name: string
  request: Record<string, unknown>
  sourceType: 'manual'
  sourceMetadata: {
    restoredFromAssetId: string
    restoredFromVersion: number
  }
  version: 1
  createdAt: string
  updatedAt: string
}

/** Build a review-required, independently identified draft from one exact immutable revision. */
export function buildApiRequestAssetRestoreDraft(
  source: ApiRequestAssetRestoreSource,
  id: string,
  now: string,
): ApiRequestAssetRestoreDraft | undefined {
  if (!source.id || !source.projectId || !source.collectionId || !Number.isInteger(source.version) || source.version < 1
    || !id || id === source.id || !now || !source.request || typeof source.request !== 'object' || Array.isArray(source.request)) {
    return undefined
  }
  const request = {
    ...source.request,
    id,
    name: String(source.request.name ?? source.name) + '（历史恢复草稿）',
    reviewRequired: true,
  }
  return {
    id,
    collectionId: source.collectionId,
    projectId: source.projectId,
    name: request.name as string,
    request,
    sourceType: 'manual',
    sourceMetadata: { restoredFromAssetId: source.id, restoredFromVersion: source.version },
    version: 1,
    createdAt: now,
    updatedAt: now,
  }
}
