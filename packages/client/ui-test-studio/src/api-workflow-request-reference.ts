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
  if (!reference) return { status: 'missing' }
  if (typeof reference.version !== 'number' || !Number.isInteger(reference.version) || reference.version < 1) {
    return { status: 'invalid' }
  }
  return { status: 'available', reference: { id: stepId, version: reference.version } }
}


/** Build the workflow's unique pinned request references in first-step order. */
export function buildApiWorkflowRequestAssetReferences(
  steps: readonly { id: string }[],
  versionForId: (id: string) => number,
): ApiWorkflowRequestAssetReference[] {
  const versions = new Map<string, number>()
  for (const step of steps) {
    if (!step.id) throw new Error('Workflow steps must reference a request asset id.')
    const version = versionForId(step.id)
    if (!Number.isInteger(version) || version < 1) throw new Error('Workflow request asset versions must be positive integers.')
    const existing = versions.get(step.id)
    if (existing !== undefined && existing !== version) {
      throw new Error('A workflow cannot pin multiple versions of the same request asset.')
    }
    versions.set(step.id, version)
  }
  return [...versions].map(([id, version]) => ({ id, version }))
}


export type ApiWorkflowRequestReferenceSetResolution =
  | { status: 'available'; references: ApiWorkflowRequestAssetReference[] }
  | { status: 'missing' | 'ambiguous' | 'invalid' }

/** Validate that every step has one pinned revision and that no stored reference is orphaned. */
export function resolveApiWorkflowRequestReferencesForSteps(
  references: readonly unknown[],
  steps: readonly { id: string }[],
): ApiWorkflowRequestReferenceSetResolution {
  if (steps.length === 0 || references.length === 0) return { status: 'invalid' }
  const resolved = new Map<string, ApiWorkflowRequestAssetReference>()
  for (const step of steps) {
    const result = resolveApiWorkflowRequestReference(references, step.id)
    if (result.status !== 'available') return result
    resolved.set(step.id, result.reference)
  }
  if (resolved.size !== references.length) return { status: 'invalid' }
  return { status: 'available', references: [...resolved.values()] }
}
