/**
 * Resolve an execution event to its immutable workflow position.
 * A stable stepId distinguishes repeated uses of the same request asset;
 * legacy events fall back to the request asset ID and fail closed if duplicated.
 */
export function resolveApiWorkflowStepIndex(
  steps: readonly unknown[],
  requestAssetId: string,
  stepId?: string,
): number {
  if (stepId) {
    const stableMatches: number[] = []
    let hasStableIdentities = false
    for (let index = 0; index < steps.length; index += 1) {
      const step = steps[index]
      if (!step || typeof step !== 'object' || Array.isArray(step)) continue
      if ('stepId' in step && typeof step.stepId === 'string') {
        hasStableIdentities = true
        if (step.stepId === stepId && 'id' in step && step.id === requestAssetId) stableMatches.push(index)
      }
    }
    if (stableMatches.length > 1) return -1
    if (stableMatches.length === 1) return stableMatches[0]!
    // Legacy workflow snapshots have no stepId field; their request IDs were unique.
    if (hasStableIdentities) return -1
  }
  const assetMatches: number[] = []
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]
    if (!step || typeof step !== 'object' || Array.isArray(step)) continue
    if (!('id' in step) || step.id !== requestAssetId) continue
    assetMatches.push(index)
    if (assetMatches.length > 1) return -1
  }
  return assetMatches[0] ?? -1
}
