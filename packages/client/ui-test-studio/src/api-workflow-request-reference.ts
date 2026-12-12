export interface ApiWorkflowRequestAssetReference {
  id: string
  version: number
}

export type ApiWorkflowRequestReferenceResolution =
  | { status: 'available'; reference: ApiWorkflowRequestAssetReference }
  | { status: 'missing' | 'ambiguous' | 'invalid' }

/** Match a workflow step to exactly one immutable request-asset reference by identity. */
export function resolveApiWorkflowRequestReference(
  references: readonly unknown[],
  stepId: string,
): ApiWorkflowRequestReferenceResolution {
  if (!stepId) return { status: 'invalid' }
  const matches = references.filter(item =>
    !!item && typeof item === 'object' && !Array.isArray(item) && (item as Record<string, unknown>).id === stepId,
  ) as Array<Record<string, unknown>>
  if (matches.length === 0) return { status: 'missing' }
  if (matches.length !== 1) return { status: 'ambiguous' }
  const reference = matches[0]
  if (typeof reference.version !== 'number' || !Number.isInteger(reference.version) || reference.version < 1) {
    return { status: 'invalid' }
  }
  return { status: 'available', reference: { id: stepId, version: reference.version } }
}
