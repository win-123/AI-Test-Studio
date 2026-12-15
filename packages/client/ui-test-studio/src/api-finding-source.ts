import { resolveApiWorkflowStepIndex } from './api-finding-provenance.js'

interface ApiFindingRunIdentity {
  projectId?: string | undefined
  apiAssetId?: string | undefined
  apiAssetVersion?: number | undefined
  apiWorkflowAssetId?: string | undefined
  apiWorkflowAssetVersion?: number | undefined
}
interface ApiFindingWorkflowSnapshot {
  id: string
  projectId: string
  version: number
  steps: readonly unknown[]
  requestAssetRefs: readonly { id: string; version: number }[]
}
export interface ApiFindingSource {
  requestAssetId: string
  requestAssetVersion: number
  stepIndex: number
  stepId?: string
  apiWorkflowAssetId?: string
  apiWorkflowAssetVersion?: number
}

/** Resolve immutable finding provenance from the persisted run and pinned workflow revision. */
export function resolveApiFindingSource(
  run: ApiFindingRunIdentity,
  projectId: string,
  requestAssetId: string,
  eventStepId: string | undefined,
  workflow?: ApiFindingWorkflowSnapshot,
): ApiFindingSource | undefined {
  if (run.projectId !== projectId || !requestAssetId) return undefined
  if (run.apiWorkflowAssetId && run.apiWorkflowAssetVersion) {
    if (!workflow || workflow.id !== run.apiWorkflowAssetId || workflow.projectId !== projectId
      || workflow.version !== run.apiWorkflowAssetVersion) return undefined
    const stepIndex = resolveApiWorkflowStepIndex(workflow.steps, requestAssetId, eventStepId)
    if (stepIndex < 0) return undefined
    const requestAssetVersion = workflow.requestAssetRefs.find(ref => ref.id === requestAssetId)?.version
    if (!Number.isInteger(requestAssetVersion) || !requestAssetVersion || requestAssetVersion < 1) return undefined
    return {
      requestAssetId, requestAssetVersion, stepIndex,
      ...(eventStepId ? { stepId: eventStepId } : {}),
      apiWorkflowAssetId: workflow.id, apiWorkflowAssetVersion: workflow.version,
    }
  }
  if (run.apiAssetId !== requestAssetId || !Number.isInteger(run.apiAssetVersion)
    || !run.apiAssetVersion || run.apiAssetVersion < 1) return undefined
  return {
    requestAssetId, requestAssetVersion: run.apiAssetVersion, stepIndex: 0,
    ...(eventStepId ? { stepId: eventStepId } : {}),
  }
}
