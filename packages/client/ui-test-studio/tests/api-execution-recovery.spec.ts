import { describe, expect, it } from 'vitest'
import { recoverAbandonedApiExecutions } from '../src/api-execution-recovery.js'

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
