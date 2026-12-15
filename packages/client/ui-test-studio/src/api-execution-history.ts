export interface ApiExecutionHistoryAssertion {
  id: string
  occurrence: number
  passed: boolean
  actual?: unknown
  expected?: unknown
  message?: string
}
export interface ApiExecutionHistoryStep {
  index: number
  requestId: string
  occurrence: number
  stepId?: string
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
  derivedFromFindingId?: string
  derivedFromRequestAssetId?: string
  derivedFromRequestAssetVersion?: number
  steps: ApiExecutionHistoryStep[]
}
export interface ApiExecutionHistoryOptions {
  workflowSnapshot?: unknown
  requestAssetSnapshots?: Record<string, { version: number; snapshot?: unknown }>
}

/** Resolve persisted identities only when exactly one matching record exists. */
function findUniqueRecordById(values: unknown[], id: string): Record<string, unknown> | undefined {
  let match: Record<string, unknown> | undefined
  for (const value of values) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) continue
    const candidate = value as Record<string, unknown>
    if (candidate.id !== id) continue
    if (match) return undefined
    match = candidate
  }
  return match
}

function findUniqueWorkflowStep(values: unknown[], stepId: string | undefined, requestId: string): Record<string, unknown> | undefined {
  if (stepId) {
    let match: Record<string, unknown> | undefined
    for (const value of values) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const candidate = value as Record<string, unknown>
      if (candidate.stepId !== stepId || candidate.id !== requestId) continue
      if (match) return undefined
      match = candidate
    }
    if (match) return match
  }
  const legacyMatch = findUniqueRecordById(values, requestId)
  return stepId && typeof legacyMatch?.stepId === 'string' ? undefined : legacyMatch
}

/** Convert a persisted run and exact historical snapshots into a step-oriented view. */
export function buildApiExecutionHistoryView(value: unknown, options: ApiExecutionHistoryOptions = {}): ApiExecutionHistoryView | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const root = value as Record<string, unknown>
  const runValue = root.run && typeof root.run === 'object' && !Array.isArray(root.run)
    ? root.run as Record<string, unknown> : root
  const eventsValue = Array.isArray(root.events) ? root.events : runValue.events
  if (!Array.isArray(eventsValue)) return undefined
  const workflowSnapshotValue = options.workflowSnapshot ?? root.workflowSnapshot
  const workflowSnapshot = workflowSnapshotValue && typeof workflowSnapshotValue === 'object' && !Array.isArray(workflowSnapshotValue)
    ? workflowSnapshotValue as Record<string, unknown> : undefined
  const workflowSteps = Array.isArray(workflowSnapshot?.steps) ? workflowSnapshot.steps : []
  const assetRefs = Array.isArray(workflowSnapshot?.requestAssetRefs) ? workflowSnapshot.requestAssetRefs : []
  const workflowRevisionStatus = typeof runValue.apiWorkflowAssetId !== 'string'
    ? 'not-recorded' : workflowSnapshot ? 'available' : 'missing'
  const requestOccurrences = new Map<string, number>()
  const steps = eventsValue.flatMap(event => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) return []
    const item = event as Record<string, unknown>
    if (item.type !== 'assertion' || !item.data || typeof item.data !== 'object' || Array.isArray(item.data)) return []
    const data = item.data as Record<string, unknown>
    if (typeof data.requestId !== 'string' || !data.requestId) return []
    const occurrence = (requestOccurrences.get(data.requestId) ?? 0) + 1
    requestOccurrences.set(data.requestId, occurrence)
    const assertionOccurrences = new Map<string, number>()
    const assertions = Array.isArray(data.assertions) ? data.assertions.flatMap(assertion => {
      if (!assertion || typeof assertion !== 'object' || Array.isArray(assertion)) return []
      const candidate = assertion as Record<string, unknown>
      if (typeof candidate.id !== 'string' || typeof candidate.passed !== 'boolean') return []
      const assertionOccurrence = (assertionOccurrences.get(candidate.id) ?? 0) + 1
      assertionOccurrences.set(candidate.id, assertionOccurrence)
      return [{
        id: candidate.id,
        occurrence: assertionOccurrence,
        passed: candidate.passed,
        ...(Object.prototype.hasOwnProperty.call(candidate, 'actual') ? { actual: candidate.actual } : {}),
        ...(Object.prototype.hasOwnProperty.call(candidate, 'expected') ? { expected: candidate.expected } : {}),
        ...(typeof candidate.message === 'string' ? { message: candidate.message } : {}),
      }]
    }) : []
    // Duplicate persisted IDs are ambiguous; never silently bind history to the first entry.
    const workflowStep = findUniqueWorkflowStep(workflowSteps, typeof data.stepId === 'string' ? data.stepId : typeof data.workflowStepId === 'string' ? data.workflowStepId : undefined, data.requestId)
    const workflowAssetRef = findUniqueRecordById(assetRefs, data.requestId)
    // A standalone request execution has no workflow reference; use its persisted run identity.
    // Do not apply that fallback to workflow runs, where each step must resolve through its pinned ref.
    const directAssetRef = !workflowAssetRef && typeof runValue.apiWorkflowAssetId !== 'string'
      && runValue.apiAssetId === data.requestId && typeof runValue.apiAssetVersion === 'number' && Number.isInteger(runValue.apiAssetVersion)
      ? { id: runValue.apiAssetId, version: runValue.apiAssetVersion }
      : undefined
    const assetRef = workflowAssetRef ?? directAssetRef
    const snapshotMap = options.requestAssetSnapshots ?? (root.requestAssetSnapshots && typeof root.requestAssetSnapshots === 'object'
      && !Array.isArray(root.requestAssetSnapshots) ? root.requestAssetSnapshots as ApiExecutionHistoryOptions['requestAssetSnapshots'] : undefined)
    const snapshots = snapshotMap
    const storedAsset = snapshots && Object.prototype.hasOwnProperty.call(snapshots, data.requestId)
      ? snapshots[data.requestId] : undefined
    const assetVersion = typeof assetRef?.version === 'number' ? assetRef.version : undefined
    const candidateSnapshot = storedAsset && storedAsset.version === assetVersion && storedAsset.snapshot
      && typeof storedAsset.snapshot === 'object' && !Array.isArray(storedAsset.snapshot)
      ? storedAsset.snapshot as Record<string, unknown> : undefined
    const snapshotIdentityMatches = !!candidateSnapshot
      && (candidateSnapshot.id === undefined || candidateSnapshot.id === data.requestId)
      && (candidateSnapshot.version === undefined || candidateSnapshot.version === assetVersion)
      && (candidateSnapshot.projectId === undefined || candidateSnapshot.projectId === runValue.projectId)
    const assetRevisionStatus: ApiExecutionHistoryStep['assetRevisionStatus'] = !assetRef || assetVersion === undefined ? 'not-recorded'
      : snapshotIdentityMatches ? 'available' : 'missing'
    const snapshot = snapshotIdentityMatches ? candidateSnapshot : undefined
    const request = snapshot?.request && typeof snapshot.request === 'object' ? snapshot.request as Record<string, unknown> : undefined
    return [{
      index: 0,
      requestId: data.requestId,
      occurrence,
      ...(typeof data.stepId === 'string' && data.stepId ? { stepId: data.stepId }
        : typeof data.workflowStepId === 'string' && data.workflowStepId ? { stepId: data.workflowStepId } : {}),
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
    ...(typeof runValue.derivedFromFindingId === 'string' ? { derivedFromFindingId: runValue.derivedFromFindingId } : {}),
    ...(typeof runValue.derivedFromRequestAssetId === 'string' ? { derivedFromRequestAssetId: runValue.derivedFromRequestAssetId } : {}),
    ...(typeof runValue.derivedFromRequestAssetVersion === 'number' ? { derivedFromRequestAssetVersion: runValue.derivedFromRequestAssetVersion } : {}),
    steps,
  }
}

export interface ApiExecutionRunDiffAssertion {
  id: string
  occurrence: number
  before?: ApiExecutionHistoryAssertion
  after?: ApiExecutionHistoryAssertion
  changed: boolean
}
export interface ApiExecutionRunDiffStep {
  requestId: string
  occurrence: number
  before?: ApiExecutionHistoryStep
  after?: ApiExecutionHistoryStep
  statusChanged: boolean
  /** True when repeated request occurrences cannot be paired reliably across runs. */
  alignmentAmbiguous: boolean
  assertions: ApiExecutionRunDiffAssertion[]
}

/** Compare JSON-like execution values without depending on object property insertion order. */
function areExecutionValuesEqual(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right)
      && left.length === right.length
      && left.every((value, index) => areExecutionValuesEqual(value, right[index]))
  }
  const leftRecord = left as Record<string, unknown>
  const rightRecord = right as Record<string, unknown>
  const leftKeys = Object.keys(leftRecord).sort()
  const rightKeys = Object.keys(rightRecord).sort()
  return leftKeys.length === rightKeys.length
    && leftKeys.every((key, index) => key === rightKeys[index]
      && areExecutionValuesEqual(leftRecord[key], rightRecord[key]))
}

/** Align two immutable execution histories by request asset ID and compare each assertion. */
export function buildApiExecutionRunDiff(
  before: ApiExecutionHistoryView | undefined,
  after: ApiExecutionHistoryView | undefined,
): { beforeExecutionId: string; afterExecutionId: string; steps: ApiExecutionRunDiffStep[] } | undefined {
  if (!before || !after) return undefined
  // Normalize identities at the comparison boundary. Older persisted views may
  // not contain occurrence fields, and malformed values must not make steps vanish.
  const normalizeSteps = (view: ApiExecutionHistoryView): ApiExecutionHistoryStep[] => {
    const requestOccurrences = new Map<string, number>()
    return view.steps.map(step => {
      const occurrence = (requestOccurrences.get(step.requestId) ?? 0) + 1
      requestOccurrences.set(step.requestId, occurrence)
      const assertionOccurrences = new Map<string, number>()
      const assertions = step.assertions.map(assertion => {
        const assertionOccurrence = (assertionOccurrences.get(assertion.id) ?? 0) + 1
        assertionOccurrences.set(assertion.id, assertionOccurrence)
        return { ...assertion, occurrence: assertionOccurrence }
      })
      return { ...step, occurrence, assertions }
    })
  }
  const beforeSteps = normalizeSteps(before)
  const afterSteps = normalizeSteps(after)
  // A request asset may legitimately be executed more than once in one workflow.
  const requestIds = [...new Set([...beforeSteps, ...afterSteps].map(step => step.requestId))]
  const steps = requestIds.flatMap(requestId => {
    const oldOccurrences = beforeSteps.filter(step => step.requestId === requestId)
    const newOccurrences = afterSteps.filter(step => step.requestId === requestId)
    const hasUniqueStableIds = (items: ApiExecutionHistoryStep[]) => items.every(step => typeof step.stepId === 'string' && step.stepId.length > 0)
      && new Set(items.map(step => step.stepId)).size === items.length
    const canAlignByStableId = oldOccurrences.length > 0 && newOccurrences.length > 0
      && hasUniqueStableIds(oldOccurrences) && hasUniqueStableIds(newOccurrences)
    const hasAnyStableIds = [...oldOccurrences, ...newOccurrences].some(step => typeof step.stepId === 'string' && step.stepId.length > 0)
    const pairs: Array<{ oldStep?: ApiExecutionHistoryStep; newStep?: ApiExecutionHistoryStep }> = canAlignByStableId
      ? [
          ...oldOccurrences.map(oldStep => ({
            oldStep,
            ...(newOccurrences.find(candidate => candidate.stepId === oldStep.stepId)
              ? { newStep: newOccurrences.find(candidate => candidate.stepId === oldStep.stepId)! } : {}),
          })),
          ...newOccurrences.filter(newStep => !oldOccurrences.some(candidate => candidate.stepId === newStep.stepId))
            .map(newStep => ({ newStep })),
        ]
      : Array.from({ length: Math.max(oldOccurrences.length, newOccurrences.length) }, (_, index) => ({
          ...(oldOccurrences[index] ? { oldStep: oldOccurrences[index]! } : {}),
          ...(newOccurrences[index] ? { newStep: newOccurrences[index]! } : {}),
        }))
    const repeatedSteps = Math.max(oldOccurrences.length, newOccurrences.length) > 1
    const alignmentAmbiguous = repeatedSteps && !canAlignByStableId
      && (oldOccurrences.length !== newOccurrences.length || hasAnyStableIds)
    return pairs.map(({ oldStep, newStep }, offset) => {
      const occurrence = offset + 1
      const assertionKeys = [...new Set([
        ...(oldStep?.assertions ?? []).map(item => JSON.stringify([item.id, item.occurrence])),
        ...(newStep?.assertions ?? []).map(item => JSON.stringify([item.id, item.occurrence])),
      ])]
      const assertions = alignmentAmbiguous ? [] : assertionKeys.map(key => {
        const [id, assertionOccurrence] = JSON.parse(key) as [string, number]
        const oldAssertion = oldStep?.assertions.find(item => item.id === id && item.occurrence === assertionOccurrence)
        const newAssertion = newStep?.assertions.find(item => item.id === id && item.occurrence === assertionOccurrence)
        const changed = !oldAssertion || !newAssertion || oldAssertion.passed !== newAssertion.passed
          || !areExecutionValuesEqual(oldAssertion.actual, newAssertion.actual)
          || !areExecutionValuesEqual(oldAssertion.expected, newAssertion.expected)
        return { id, occurrence: assertionOccurrence, ...(oldAssertion ? { before: oldAssertion } : {}), ...(newAssertion ? { after: newAssertion } : {}), changed }
      })
      return { requestId, occurrence, ...(oldStep ? { before: oldStep } : {}), ...(newStep ? { after: newStep } : {}),
        statusChanged: alignmentAmbiguous || !oldStep || !newStep || oldStep.passed !== newStep.passed || oldStep.actualStatus !== newStep.actualStatus,
        alignmentAmbiguous, assertions }
    })
  })
  return { beforeExecutionId: before.id, afterExecutionId: after.id, steps }
}
