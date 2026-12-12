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
  comparisonOfExecutionId?: string
  steps: ApiExecutionHistoryStep[]
}

/** Convert a persisted run or the history endpoint response into a safe, step-oriented view. */
export function buildApiExecutionHistoryView(value: unknown): ApiExecutionHistoryView | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const root = value as Record<string, unknown>
  const runValue = root.run && typeof root.run === 'object' && !Array.isArray(root.run)
    ? root.run as Record<string, unknown> : root
  const eventsValue = Array.isArray(root.events) ? root.events : runValue.events
  if (!Array.isArray(eventsValue)) return undefined
  const steps = eventsValue.flatMap((event, index) => {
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
    return [{
      index: steps.length,
      requestId: data.requestId,
      passed: data.passed === true,
      ...(typeof data.actualStatus === 'number' ? { actualStatus: data.actualStatus } : {}),
      ...(typeof data.durationMs === 'number' ? { durationMs: data.durationMs } : {}),
      assertions,
    }]
  })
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
    ...(typeof runValue.comparisonOfExecutionId === 'string' ? { comparisonOfExecutionId: runValue.comparisonOfExecutionId } : {}),
    steps,
  }
}
