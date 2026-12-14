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
      passed: Math.min(record.total, Math.max(0, record.passed)),
      failed: Math.max(1, record.total - Math.min(record.total, Math.max(0, record.passed))),
      message: marker,
      events: alreadyMarked ? record.events : [...record.events.slice(0, 149), { type: 'error', message: marker, at: finishedAt }],
    } as T
  })
  return { records: recovered, recoveredIds }
}

/** Keep partial evidence without retaining a terminal success event on an interrupted run. */
export function createInterruptedApiExecutionEvents(
  events: readonly unknown[],
  message: string,
  at: string,
): unknown[] {
  const partial = events.filter(event => !!event && typeof event === 'object'
    && !Array.isArray(event)
    && ['status', 'assertion', 'error'].includes(String((event as Record<string, unknown>).type)))
    .slice(0, 149)
  return [...partial, { type: 'error', message: message.slice(0, 2000), at }]
}


/** Share one startup recovery pass across concurrent plugin initializations in this Host process. */
export function createApiExecutionRecoveryOnce(recover: () => Promise<void>): () => Promise<void> {
  let pending: Promise<void> | undefined
  return () => {
    if (!pending) {
      pending = recover().catch(error => {
        pending = undefined
        throw error
      })
    }
    return pending
  }
}


/**
 * Re-read each candidate immediately before recovery so a terminal update that
 * landed after the initial scan is not overwritten by a stale snapshot.
 *
 * This narrows the read/write race but is not a cross-process compare-and-set:
 * the storage API currently exposes get/put, not an atomic conditional update.
 */
export async function persistAbandonedApiExecutionRecovery<T extends RecoverableApiExecutionRun>(
  candidateIds: readonly string[],
  get: (id: string) => T | undefined,
  put: (id: string, record: T) => Promise<unknown>,
  now: string,
): Promise<string[]> {
  const recoveredIds: string[] = []
  for (const id of candidateIds) {
    const current = get(id)
    if (current?.status !== 'running') continue
    const recovered = recoverAbandonedApiExecutions([current], now)
    const next = recovered.records[0]
    if (!next || !recovered.recoveredIds.includes(id)) continue
    await put(id, next)
    recoveredIds.push(id)
  }
  return recoveredIds
}


/** Only an unfinished durable record may transition to interrupted in an error path. */
export function shouldMarkApiExecutionInterrupted(record: { status: string } | undefined): boolean {
  return record?.status === 'running'
}
