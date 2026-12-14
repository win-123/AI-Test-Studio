export interface RecoverableApiExecutionRun {
  id: string
  status: string
  startedAt: string
  finishedAt: string
  durationMs: number
  total: number
  passed: number
  failed: number
  message: string
  events: unknown[]
  [key: string]: unknown
}

export interface ApiExecutionRecoveryResult<T extends RecoverableApiExecutionRun> {
  records: T[]
  recoveredIds: string[]
}

/** Mark persisted executions left running by a previous Host process as interrupted. */
export function recoverAbandonedApiExecutions<T extends RecoverableApiExecutionRun>(
  records: readonly T[],
  now: string,
): ApiExecutionRecoveryResult<T> {
  const finishedAt = Number.isFinite(Date.parse(now)) ? now : new Date().toISOString()
  const finishedMs = Date.parse(finishedAt)
  const recoveredIds: string[] = []
  const recovered = records.map(record => {
    if (record.status !== 'running') return record
    const startedMs = Date.parse(record.startedAt)
    const durationMs = Number.isFinite(startedMs) ? Math.max(0, finishedMs - startedMs) : 0
    const marker = 'Execution did not reach a terminal state before the application stopped.'
    const alreadyMarked = record.events.some(event => !!event && typeof event === 'object'
      && (event as Record<string, unknown>).type === 'error'
      && (event as Record<string, unknown>).message === marker)
    recoveredIds.push(record.id)
    return {
      ...record,
      status: 'interrupted',
      finishedAt,
      durationMs,
      failed: Math.max(1, record.total - Math.min(record.total, record.passed)),
      message: marker,
      events: alreadyMarked ? record.events : [...record.events.slice(0, 149), { type: 'error', message: marker, at: finishedAt }],
    } as T
  })
  return { records: recovered, recoveredIds }
}
