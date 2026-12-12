export interface ApiFindingCorrectionReference {
  requestAssetId: string
  requestAssetVersion: number
  stepIndex: number
  stepId?: string
  apiWorkflowAssetId?: string
  apiWorkflowAssetVersion?: number
}

export interface ApiFindingCorrectionRevision {
  version: number
  snapshot?: unknown
}

export interface ApiFindingCorrectionSource {
  request: Record<string, unknown>
  workflowStep?: Record<string, unknown>
}

/**
 * Resolve only the exact revisions pinned by a finding. Missing or partial
 * workflow provenance is an error, never an invitation to use the current asset.
 */
export function resolveApiFindingCorrectionSource(
  finding: ApiFindingCorrectionReference,
  requestRevision: ApiFindingCorrectionRevision | undefined,
  workflowRevision?: ApiFindingCorrectionRevision,
): ApiFindingCorrectionSource | undefined {
  if (!Number.isInteger(finding.requestAssetVersion) || finding.requestAssetVersion < 1
    || requestRevision?.version !== finding.requestAssetVersion
    || !requestRevision.snapshot || typeof requestRevision.snapshot !== 'object'
    || Array.isArray(requestRevision.snapshot)) return undefined

  const requestSnapshot = requestRevision.snapshot as Record<string, unknown>
  const request = requestSnapshot.request
  if (!request || typeof request !== 'object' || Array.isArray(request)) return undefined

  const hasWorkflowIdentity = finding.apiWorkflowAssetId !== undefined
    || finding.apiWorkflowAssetVersion !== undefined
  if (!hasWorkflowIdentity) return { request: request as Record<string, unknown> }
  if (typeof finding.apiWorkflowAssetId !== 'string' || !finding.apiWorkflowAssetId
    || !Number.isInteger(finding.apiWorkflowAssetVersion) || !finding.apiWorkflowAssetVersion
    || finding.apiWorkflowAssetVersion < 1 || !Number.isInteger(finding.stepIndex) || finding.stepIndex < 0
    || workflowRevision?.version !== finding.apiWorkflowAssetVersion
    || !workflowRevision.snapshot || typeof workflowRevision.snapshot !== 'object'
    || Array.isArray(workflowRevision.snapshot)) return undefined

  const workflowSnapshot = workflowRevision.snapshot as Record<string, unknown>
  if (workflowSnapshot.id !== finding.apiWorkflowAssetId
    || workflowSnapshot.version !== finding.apiWorkflowAssetVersion
    || !Array.isArray(workflowSnapshot.steps)) return undefined
  const step = workflowSnapshot.steps[finding.stepIndex]
  if (!step || typeof step !== 'object' || Array.isArray(step)) return undefined
  const workflowStep = step as Record<string, unknown>
  if (workflowStep.id !== finding.requestAssetId
    || (finding.stepId && workflowStep.stepId !== finding.stepId)) return undefined
  return { request: request as Record<string, unknown>, workflowStep }
}
