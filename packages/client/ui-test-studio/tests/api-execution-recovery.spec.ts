import { describe, expect, it } from 'vitest'
import { createApiExecutionRecoveryOnce, createInterruptedApiExecutionEvents, persistAbandonedApiExecutionRecovery, recoverAbandonedApiExecutions, shouldMarkApiExecutionInterrupted } from '../src/api-execution-recovery.js'

describe('recoverAbandonedApiExecutions', () => {
  it('marks only running records interrupted and preserves execution evidence', () => {
    const running = {
      id: 'api-running', status: 'running', startedAt: '2026-12-14T00:00:00.000Z',
      finishedAt: '2026-12-14T00:00:00.000Z', durationMs: 0, total: 3, passed: 1,
      failed: 0, message: 'Execution started', events: [{ type: 'assertion', data: { passed: true } }],
      projectId: 'project-a', apiAssetId: 'request-a', apiAssetVersion: 2,
    }
    const completed = { ...running, id: 'api-completed', status: 'passed' }
    const result = recoverAbandonedApiExecutions([running, completed], '2026-12-14T00:00:05.000Z')
    expect(result.recoveredIds).toEqual(['api-running'])
    expect(result.records[0]).toMatchObject({
      id: 'api-running', status: 'interrupted', durationMs: 5000, total: 3,
      passed: 1, failed: 2, projectId: 'project-a', apiAssetId: 'request-a', apiAssetVersion: 2,
      events: [
        { type: 'assertion', data: { passed: true } },
        { type: 'error', message: 'Execution did not reach a terminal state before the application stopped.' },
      ],
    })
    expect(result.records[1]).toBe(completed)
  })

  it('is idempotent and bounds the recovery event list', () => {
    const running = {
      id: 'api-running', status: 'running', startedAt: 'invalid', finishedAt: '',
      durationMs: 0, total: 1, passed: 0, failed: 0, message: '',
      events: Array.from({ length: 150 }, (_, index) => ({ type: 'status', index })),
    }
    const once = recoverAbandonedApiExecutions([running], '2026-12-14T00:00:05.000Z').records[0]!
    const twice = recoverAbandonedApiExecutions([once], '2026-12-14T00:00:10.000Z').records[0]!
    expect(once.status).toBe('interrupted')
    expect(once.durationMs).toBe(0)
    expect(once.events).toHaveLength(150)
    expect(twice).toBe(once)
  })
})



  it('clamps persisted pass counters to the planned total during recovery', () => {
    const running = {
      id: 'api-counter-drift', status: 'running', startedAt: '2026-12-14T00:00:00.000Z',
      finishedAt: '', durationMs: 0, total: 2, passed: 9, failed: 0, message: '',
      events: [],
    }
    const recovered = recoverAbandonedApiExecutions([running], '2026-12-14T00:00:03.000Z').records[0]!
    expect(recovered).toMatchObject({ total: 2, passed: 2, failed: 1, status: 'interrupted' })
    expect(recovered.passed).toBeLessThanOrEqual(recovered.total)
  })

  it('does not allow a negative pass counter to inflate failed counts', () => {
    const running = {
      id: 'api-negative-counter', status: 'running', startedAt: '2026-12-14T00:00:00.000Z',
      finishedAt: '', durationMs: 0, total: 3, passed: -4, failed: 0, message: '',
      events: [],
    }
    const recovered = recoverAbandonedApiExecutions([running], '2026-12-14T00:00:03.000Z').records[0]!
    expect(recovered).toMatchObject({ total: 3, passed: 0, failed: 3, status: 'interrupted' })
  })

describe('createInterruptedApiExecutionEvents', () => {
  it('does not preserve a terminal success event when final persistence fails', () => {
    const events = createInterruptedApiExecutionEvents([
      { type: 'status', status: 'running' },
      { type: 'assertion', data: { passed: true } },
      { type: 'finished', status: 'passed', data: { passed: 1, failed: 0 } },
    ], 'Unable to persist terminal execution record.', '2026-12-14T00:00:05.000Z')
    expect(events).toEqual([
      { type: 'status', status: 'running' },
      { type: 'assertion', data: { passed: true } },
      { type: 'error', message: 'Unable to persist terminal execution record.', at: '2026-12-14T00:00:05.000Z' },
    ])
  })

  it('caps partial evidence to fit the durable event schema', () => {
    const events = createInterruptedApiExecutionEvents(
      Array.from({ length: 200 }, (_, index) => ({ type: 'status', index })),
      'interrupted', '2026-12-14T00:00:05.000Z',
    )
    expect(events).toHaveLength(150)
    expect(events.at(-1)).toMatchObject({ type: 'error', message: 'interrupted' })
  })
})


describe('createApiExecutionRecoveryOnce', () => {
  it('shares one recovery pass across concurrent and later initializations', async () => {
    let calls = 0
    let release: (() => void) | undefined
    const once = createApiExecutionRecoveryOnce(() => {
      calls += 1
      return new Promise<void>(resolve => { release = resolve })
    })
    const first = once()
    const second = once()
    expect(calls).toBe(1)
    expect(second).toBe(first)
    release?.()
    await Promise.all([first, second])
    await once()
    expect(calls).toBe(1)
  })

  it('allows retry when the recovery pass fails', async () => {
    let calls = 0
    const once = createApiExecutionRecoveryOnce(async () => {
      calls += 1
      if (calls === 1) throw new Error('storage unavailable')
    })
    await expect(once()).rejects.toThrow('storage unavailable')
    await expect(once()).resolves.toBeUndefined()
    expect(calls).toBe(2)
  })
})


describe('shouldMarkApiExecutionInterrupted', () => {
  it('allows interruption only while the durable record is still running', () => {
    expect(shouldMarkApiExecutionInterrupted({ status: 'running' })).toBe(true)
    expect(shouldMarkApiExecutionInterrupted({ status: 'passed' })).toBe(false)
    expect(shouldMarkApiExecutionInterrupted({ status: 'failed' })).toBe(false)
    expect(shouldMarkApiExecutionInterrupted({ status: 'interrupted' })).toBe(false)
    expect(shouldMarkApiExecutionInterrupted(undefined)).toBe(false)
  })
})


describe('persistAbandonedApiExecutionRecovery', () => {
  const makeRun = (status: string) => ({
    id: 'run-1', status, startedAt: '2026-12-14T00:00:00.000Z',
    finishedAt: '', durationMs: 0, total: 2, passed: 1, failed: 0,
    message: 'Execution started', events: [] as unknown[],
  })

  it('re-reads and preserves a terminal record that changed after the initial scan', async () => {
    // The initial scan found this ID running, but execution completed before
    // the recovery writer got its turn.
    const current = makeRun('passed')
    const writes: unknown[] = []
    const recovered = await persistAbandonedApiExecutionRecovery(
      ['run-1'],
      id => id === current.id ? current : undefined,
      async (_id, record) => { writes.push(record) },
      '2026-12-14T00:00:05.000Z',
    )
    expect(recovered).toEqual([])
    expect(writes).toEqual([])
    expect(current.status).toBe('passed')
  })

  it('recovers a record that is still running at the re-read boundary', async () => {
    const current = makeRun('running')
    const writes: Array<typeof current> = []
    const recovered = await persistAbandonedApiExecutionRecovery(
      ['run-1'],
      id => id === current.id ? current : undefined,
      async (_id, record) => { writes.push(record) },
      '2026-12-14T00:00:05.000Z',
    )
    expect(recovered).toEqual(['run-1'])
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({ id: 'run-1', status: 'interrupted', passed: 1, failed: 1 })
  })
})
