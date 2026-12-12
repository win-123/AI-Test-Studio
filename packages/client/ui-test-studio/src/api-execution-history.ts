export interface ApiExecutionHistoryAssertion {
  id: string
  passed: boolean
  actual?: unknown
  expected?: unknown
  message?: string
}
export interface ApiExecutionHistoryStep {
  index: number
  requestId: string
  passed: boolean
  actualStatus?: number
  durationMs?: number
  assertions: ApiExecutionHistoryAssertion[]
  assetId?: string
  assetVersion?: number
  assetRevisionStatus: 'available' | 'missing' | 'not-recorded'
  assetName?: string
  method?: string
  url?: string
}
export interface ApiExecutionHistoryView {
  id: string
  status: string
  startedAt: string
  durationMs: number
  projectId?: string
  apiAssetId?: string
  apiAssetVersion?: number
  apiWorkflowAssetId?: string
  apiWorkflowAssetVersion?: number
  workflowRevisionStatus: 'available' | 'missing' | 'not-recorded'
  comparisonOfExecutionId?: string
  steps: ApiExecutionHistoryStep[]
}
export interface ApiExecutionHistoryOptions {
  workflowSnapshot?: unknown
  requestAssetSnapshots?: Record<string, { version: number; snapshot?: unknown }>
}

/** Convert a persisted run and exact historical snapshots into a step-oriented view. */
export function buildApiExecutionHistoryView(value: unknown, options: ApiExecutionHistoryOptions = {}): ApiExecutionHistoryView | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const root = value as Record<string, unknown>
  const runValue = root.run && typeof root.run === 'object' && !Array.isArray(root.run)
    ? root.run as Record<string, unknown> : root
  const eventsValue = Array.isArray(root.events) ? root.events : runValue.events
  if (!Array.isArray(eventsValue)) return undefined
  const workflowSnapshot = options.workflowSnapshot && typeof options.workflowSnapshot === 'object' && !Array.isArray(options.workflowSnapshot)
    ? options.workflowSnapshot as Record<string, unknown> : undefined
  const workflowSteps = Array.isArray(workflowSnapshot?.steps) ? workflowSnapshot.steps : []
  const assetRefs = Array.isArray(workflowSnapshot?.requestAssetRefs) ? workflowSnapshot.requestAssetRefs : []
  const workflowRevisionStatus = typeof runValue.apiWorkflowAssetId !== 'string'
    ? 'not-recorded' : workflowSnapshot ? 'available' : 'missing'
  const steps = eventsValue.flatMap(event => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) return []
    const item = event as Record<string, unknown>
    if (item.type !== 'assertion' || !item.data || typeof item.data !== 'object' || Array.isArray(item.data)) return []
    const data = item.data as Record<string, unknown>
    if (typeof data.requestId !== 'string' || !data.requestId) return []
    const assertions = Array.isArray(data.assertions) ? data.assertions.flatMap(assertion => {
      if (!assertion || typeof assertion !== 'object' || Array.isArray(assertion)) return []
      const candidate = assertion as Record<string, unknown>
      if (typeof candidate.id !== 'string' || typeof candidate.passed !== 'boolean') return []
      return [{
        id: candidate.id,
        passed: candidate.passed,
        ...(Object.prototype.hasOwnProperty.call(candidate, 'actual') ? { actual: candidate.actual } : {}),
        ...(Object.prototype.hasOwnProperty.call(candidate, 'expected') ? { expected: candidate.expected } : {}),
        ...(typeof candidate.message === 'string' ? { message: candidate.message } : {}),
      }]
    }) : []
    const workflowStep = workflowSteps.find(candidate => !!candidate && typeof candidate === 'object'
      && !Array.isArray(candidate) && (candidate as Record<string, unknown>).id === data.requestId) as Record<string, unknown> | undefined
    const assetRef = assetRefs.find(candidate => !!candidate && typeof candidate === 'object'
      && !Array.isArray(candidate) && (candidate as Record<string, unknown>).id === data.requestId) as Record<string, unknown> | undefined
    const storedAsset = options.requestAssetSnapshots?.[data.requestId]
    const assetVersion = typeof assetRef?.version === 'number' ? assetRef.version : undefined
    const assetRevisionStatus = !assetRef || assetVersion === undefined ? 'not-recorded'
      : storedAsset?.version === assetVersion && storedAsset.snapshot ? 'available' : 'missing'
    const snapshot = storedAsset?.version === assetVersion && storedAsset.snapshot && typeof storedAsset.snapshot === 'object'
      ? storedAsset.snapshot as Record<string, unknown> : undefined
    const request = snapshot?.request && typeof snapshot.request === 'object' ? snapshot.request as Record<string, unknown> : undefined
    return [{
      index: 0,
      requestId: data.requestId,
      passed: data.passed === true,
      ...(typeof data.actualStatus === 'number' ? { actualStatus: data.actualStatus } : {}),
      ...(typeof data.durationMs === 'number' ? { durationMs: data.durationMs } : {}),
      assertions,
      ...(assetRef ? { assetId: data.requestId } : {}),
      ...(assetVersion !== undefined ? { assetVersion } : {}),
      assetRevisionStatus,
      ...(typeof snapshot?.name === 'string' ? { assetName: snapshot.name } : {}),
      ...(typeof request?.method === 'string' ? { method: request.method } : typeof workflowStep?.method === 'string' ? { method: workflowStep.method } : {}),
      ...(typeof request?.url === 'string' ? { url: request.url } : typeof workflowStep?.url === 'string' ? { url: workflowStep.url } : {}),
    }]
  }).map((step, index) => ({ ...step, index }))
  if (typeof runValue.id !== 'string' || typeof runValue.status !== 'string') return undefined
  return {
    id: runValue.id,
    status: runValue.status,
    startedAt: typeof runValue.startedAt === 'string' ? runValue.startedAt : '',
    durationMs: typeof runValue.durationMs === 'number' ? runValue.durationMs : 0,
    ...(typeof runValue.projectId === 'string' ? { projectId: runValue.projectId } : {}),
    ...(typeof runValue.apiAssetId === 'string' ? { apiAssetId: runValue.apiAssetId } : {}),
    ...(typeof runValue.apiAssetVersion === 'number' ? { apiAssetVersion: runValue.apiAssetVersion } : {}),
    ...(typeof runValue.apiWorkflowAssetId === 'string' ? { apiWorkflowAssetId: runValue.apiWorkflowAssetId } : {}),
    ...(typeof runValue.apiWorkflowAssetVersion === 'number' ? { apiWorkflowAssetVersion: runValue.apiWorkflowAssetVersion } : {}),
    workflowRevisionStatus,
    ...(typeof runValue.comparisonOfExecutionId === 'string' ? { comparisonOfExecutionId: runValue.comparisonOfExecutionId } : {}),
    steps,
  }
}
