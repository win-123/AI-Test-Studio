export interface ApiFindingProvenanceInput {
  finding: { executionId: string; requestAssetId: string; requestAssetVersion: number; stepIndex: number; apiWorkflowAssetId?: string; apiWorkflowAssetVersion?: number }
  requestRevisions: Array<{ version: number; snapshot?: { name?: string; request?: unknown } }>
  workflowRevisions: Array<{ version: number; snapshot?: { name?: string; steps?: unknown[]; requestAssetRefs?: Array<{ id: string; version: number }> } }>
  execution?: { run?: { id?: string }; events?: Array<{ type?: string; data?: { requestId?: string; [key: string]: unknown } }> }
}
export interface ApiFindingProvenanceView {
  requestRevision: ApiFindingProvenanceInput['requestRevisions'][number] | null
  workflowRevision: ApiFindingProvenanceInput['workflowRevisions'][number] | null
  workflowStep: unknown | null
  executionEvent: ApiFindingProvenanceInput['execution'] extends infer T ? T extends { events?: (infer E)[] } ? E | null : null : null
  requestRevisionMissing: boolean
  workflowRevisionMissing: boolean
  executionMissing: boolean
}
export function resolveApiFindingProvenance(input: ApiFindingProvenanceInput): ApiFindingProvenanceView {
  const requestRevision = input.requestRevisions.find(item => item.version === input.finding.requestAssetVersion) ?? null
  const workflowRevision = input.finding.apiWorkflowAssetId && input.finding.apiWorkflowAssetVersion !== undefined
    ? input.workflowRevisions.find(item => item.version === input.finding.apiWorkflowAssetVersion) ?? null : null
  const workflowStep = workflowRevision?.snapshot?.steps?.[input.finding.stepIndex] ?? null
  const requestId = workflowStep && typeof workflowStep === 'object' && 'id' in workflowStep
    ? String((workflowStep as { id: unknown }).id) : undefined
  const executionEvent = requestId
    ? input.execution?.events?.find(event => event.type === 'assertion' && event.data?.requestId === requestId) ?? null
    : input.execution?.events?.filter(event => event.type === 'assertion')[input.finding.stepIndex] ?? null
  return {
    requestRevision, workflowRevision, workflowStep, executionEvent,
    requestRevisionMissing: !requestRevision,
    workflowRevisionMissing: Boolean(input.finding.apiWorkflowAssetId && input.finding.apiWorkflowAssetVersion !== undefined && !workflowRevision),
    executionMissing: !input.execution?.run,
  }
}
