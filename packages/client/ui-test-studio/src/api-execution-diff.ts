export interface ApiExecutionAssertionView {
  id: string
  passed: boolean
  actual?: unknown
  expected?: unknown
  message?: string
}
export interface ApiExecutionStepView {
  requestId: string
  stepId?: string
  passed: boolean
  actualStatus?: number
  durationMs?: number
  assertions: ApiExecutionAssertionView[]
}
export interface ApiExecutionEventLike {
  type?: unknown
  data?: unknown
}

/** Pair the failed source step with its single-step correction rerun. */
export function buildApiExecutionStepDiff(
  beforeEvents: readonly ApiExecutionEventLike[],
  afterEvents: readonly ApiExecutionEventLike[],
  sourceStepIndex: number,
  sourceStepId?: string,
): { before: ApiExecutionStepView; after: ApiExecutionStepView; assertions: Array<{ id: string; before?: ApiExecutionAssertionView; after?: ApiExecutionAssertionView; changed: boolean }> } | undefined {
  const read = (events: readonly ApiExecutionEventLike[]): ApiExecutionStepView[] => events.flatMap(event => {
    if (event.type !== 'assertion' || !event.data || typeof event.data !== 'object' || Array.isArray(event.data)) return []
    const data = event.data as Record<string, unknown>
    if (typeof data.requestId !== 'string') return []
    const assertions = Array.isArray(data.assertions) ? data.assertions.flatMap(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) return []
      const value = item as Record<string, unknown>
      if (typeof value.id !== 'string' || typeof value.passed !== 'boolean') return []
      return [{ id: value.id, passed: value.passed, ...(value.actual === undefined ? {} : { actual: value.actual }),
        ...(value.expected === undefined ? {} : { expected: value.expected }),
        ...(typeof value.message === 'string' ? { message: value.message } : {}) }]
    }) : []
    return [{ requestId: data.requestId, ...(typeof data.stepId === 'string' ? { stepId: data.stepId } : {}), passed: data.passed === true,
      ...(typeof data.actualStatus === 'number' ? { actualStatus: data.actualStatus } : {}),
      ...(typeof data.durationMs === 'number' ? { durationMs: data.durationMs } : {}), assertions }]
  })
  const sourceSteps = read(beforeEvents)
  let before: ApiExecutionStepView | undefined
  if (sourceStepId) {
    const matches = sourceSteps.filter(step => step.stepId === sourceStepId)
    if (matches.length !== 1) return undefined
    before = matches[0]
  } else {
    before = sourceSteps[sourceStepIndex]
  }
  const after = read(afterEvents)[0]
  if (!before || !after) return undefined
  const ids = [...new Set([...before.assertions.map(item => item.id), ...after.assertions.map(item => item.id)])]
  const assertions = ids.map(id => {
    const oldValue = before.assertions.find(item => item.id === id)
    const newValue = after.assertions.find(item => item.id === id)
    return { id, ...(oldValue ? { before: oldValue } : {}), ...(newValue ? { after: newValue } : {}),
      changed: !oldValue || !newValue || oldValue.passed !== newValue.passed
        || JSON.stringify(oldValue.actual) !== JSON.stringify(newValue.actual)
        || JSON.stringify(oldValue.expected) !== JSON.stringify(newValue.expected) }
  })
  return { before, after, assertions }
}
