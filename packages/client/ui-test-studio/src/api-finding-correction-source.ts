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
  const headers: Record<string, unknown> = {}
  for (const item of request.headers) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return undefined
    const header = item as Record<string, unknown>
    if (typeof header.name !== 'string' || typeof header.value !== 'string') return undefined
    if (header.redacted === true) {
      // The request revision redacts the value. Recover only an opaque secret
      // reference from the pinned workflow step, never a resolved credential.
      const originalName = Object.keys(originalHeaders).find(name => name.toLowerCase() === header.name!.toString().toLowerCase())
      const originalValue = originalName ? originalHeaders[originalName] : undefined
      const reference = secretReference(originalValue)
      const objectReference = originalValue && typeof originalValue === 'object' && !Array.isArray(originalValue)
        && typeof (originalValue as { $secret?: unknown }).$secret === 'string'
        ? (originalValue as { $secret: string }).$secret : undefined
      if (reference) headers[header.name] = { $secret: reference }
      else if (objectReference && /^[a-z0-9-]{1,80}$/.test(objectReference)) headers[header.name] = { $secret: objectReference }
      else return undefined
      continue
    }
    const reference = secretReference(header.value)
    headers[header.name] = reference ? { $secret: reference } : header.value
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
    && typeof (body as { text?: unknown }).text === 'string'
    && (body as { text: string }).text.length > 0) {
    step.body = (body as { text: string }).text
  } else {
    delete step.body
  }
  const expectedResponse = request.expectedResponse
  if (expectedResponse && typeof expectedResponse === 'object' && !Array.isArray(expectedResponse)
    && typeof (expectedResponse as { status?: unknown }).status === 'number'
    && (expectedResponse as { status: number }).status > 0) {
    step.expectedStatus = (expectedResponse as { status: number }).status
  } else {
    delete step.expectedStatus
  }
  return step as ApiFindingCorrectionDraftStep
}
