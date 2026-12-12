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

export interface ApiFindingCorrectionDraftStep extends Record<string, unknown> {
  id: string
  method: string
  url: string
  headers: Record<string, unknown>
}

/** Resolve only the exact revisions pinned by a finding. */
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

function secretReference(value: unknown): string | undefined {
  return typeof value === 'string' ? /^\{\{secret:([a-z0-9-]+)\}\}$/.exec(value)?.[1] : undefined
}

/**
 * Rebuild the single-step rerun from the pinned workflow step, preserving
 * execution policy and workflow-only headers while overlaying the pinned
 * request's editable method, URL, headers and explicitly present text body.
 */
export function buildApiFindingCorrectionDraftStep(
  source: ApiFindingCorrectionSource,
  savedRequestAssetId: string,
): ApiFindingCorrectionDraftStep | undefined {
  const request = source.request
  if (!savedRequestAssetId || typeof request.method !== 'string' || typeof request.url !== 'string'
    || !Array.isArray(request.headers)) return undefined

  const original = source.workflowStep ?? {}
  const originalHeaders = original.headers && typeof original.headers === 'object' && !Array.isArray(original.headers)
    ? original.headers as Record<string, unknown> : {}
  const headers: Record<string, unknown> = { ...originalHeaders }
  for (const item of request.headers) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined
    const header = item as Record<string, unknown>
    if (typeof header.name !== 'string' || typeof header.value !== 'string') return undefined
    const headerName = header.name
    const existingName = Object.keys(headers).find(name => name.toLowerCase() === headerName.toLowerCase())
    if (existingName && existingName !== headerName) {
      headers[headerName] = headers[existingName]
      delete headers[existingName]
    }
    if (header.redacted === true) {
      const existing = existingName ? headers[existingName] : undefined
      const reference = secretReference(existing)
      if (reference) headers[headerName] = { $secret: reference }
      else if (existing && typeof existing === 'object' && !Array.isArray(existing)
        && typeof (existing as { $secret?: unknown }).$secret === 'string') headers[headerName] = existing
      continue
    }
    headers[headerName] = secretReference(header.value)
      ? { $secret: secretReference(header.value)! }
      : header.value
  }

  const step: Record<string, unknown> = {
    ...original,
    id: savedRequestAssetId,
    method: request.method,
    url: request.url,
    headers,
  }
  const body = request.body
  if (body && typeof body === 'object' && !Array.isArray(body)
    && typeof (body as { text?: unknown }).text === 'string') {
    step.body = (body as { text: string }).text
  }
  return step as ApiFindingCorrectionDraftStep
}
