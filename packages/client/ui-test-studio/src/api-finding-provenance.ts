/**
 * Resolve an API execution request back to its immutable workflow position.
 * Event-array offsets are not durable step identities.
 */
export function resolveApiWorkflowStepIndex(
  steps: readonly { readonly id: string }[],
  requestAssetId: string,
): number {
  return steps.findIndex(step => step.id === requestAssetId)
}
