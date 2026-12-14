export interface ApiRequestAssetDeleteCurrent {
  id: string
  projectId: string
  version: number
}

export type ApiRequestAssetDeleteResolution =
  | { status: 'available'; id: string }
  | { status: 'missing' | 'conflict' | 'referenced' | 'invalid' }

/** Guard deletion against stale clients while leaving immutable history untouched. */
export function resolveApiRequestAssetDeletion(
  current: ApiRequestAssetDeleteCurrent | undefined,
  projectId: string,
  assetId: string,
  expectedVersion: number,
  referencedByWorkflow: boolean,
): ApiRequestAssetDeleteResolution {
  if (!projectId || !assetId || !Number.isInteger(expectedVersion) || expectedVersion < 1) return { status: 'invalid' }
  if (!current || current.id !== assetId || current.projectId !== projectId) return { status: 'missing' }
  if (current.version !== expectedVersion) return { status: 'conflict' }
  if (referencedByWorkflow) return { status: 'referenced' }
  return { status: 'available', id: current.id }
}
