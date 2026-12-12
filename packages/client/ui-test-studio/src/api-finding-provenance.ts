/**
 * Resolve an API execution request back to its immutable workflow position.
 * Event-array offsets are not durable step identities. Ambiguous duplicate IDs
 * fail closed instead of silently selecting the first occurrence.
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
    if (!('id' in step) || step.id !== requestAssetId) continue
    matches.push(index)
    if (matches.length > 1) return -1
  }
  return matches[0] ?? -1
}
