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
  const matches: number[] = []
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]
    if (!step || typeof step !== 'object' || Array.isArray(step)) continue
    if (stepId) {
      if (!('stepId' in step) || step.stepId !== stepId) continue
    } else {
      if (!('id' in step) || step.id !== requestAssetId) continue
    }
    matches.push(index)
    if (matches.length > 1) return -1
  }
  return matches[0] ?? -1
}
