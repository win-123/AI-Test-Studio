import { describe, expect, it } from 'vitest'
import { buildApiExecutionHistoryView } from '../src/api-execution-history.js'

describe('buildApiExecutionHistoryView', () => {
  it('shows persisted workflow and request revisions with step assertion evidence', () => {
    const result = buildApiExecutionHistoryView({
      run: { id: 'run-1', status: 'failed', startedAt: '2026-12-12T00:00:00.000Z', durationMs: 42,
        projectId: 'project-1', apiWorkflowAssetId: 'workflow-1', apiWorkflowAssetVersion: 3,
        apiAssetId: 'request-1', apiAssetVersion: 2, comparisonOfExecutionId: 'run-0' },
      events: [
        { type: 'log', data: { requestId: 'login' } },
        { type: 'assertion', data: { requestId: 'login', passed: true, actualStatus: 200, durationMs: 12,
          assertions: [{ id: 'status', passed: true, actual: 200, expected: 200 }] } },
        { type: 'assertion', data: { requestId: 'payment', passed: false, actualStatus: 500, durationMs: 30,
          assertions: [{ id: 'created', passed: false, actual: false, expected: true, message: 'must create' }] } },
      ],
    })
    expect(result).toMatchObject({
      id: 'run-1', status: 'failed', apiWorkflowAssetVersion: 3, apiAssetVersion: 2,
      comparisonOfExecutionId: 'run-0',
      steps: [
        { index: 0, requestId: 'login', passed: true, actualStatus: 200, assertions: [{ id: 'status', passed: true }] },
        { index: 1, requestId: 'payment', passed: false, actualStatus: 500, assertions: [{ id: 'created', passed: false, message: 'must create' }] },
      ],
    })
  })

  it('does not invent missing versions or accept malformed events', () => {
    const result = buildApiExecutionHistoryView({
      run: { id: 'run-2', status: 'passed', startedAt: '', durationMs: 0 },
      events: [{ type: 'assertion', data: { requestId: 'step-1', passed: true, assertions: [{ id: 'ok', passed: true }] } },
        { type: 'assertion', data: { requestId: 3, passed: true } }, null],
    })
    expect(result?.apiAssetVersion).toBeUndefined()
    expect(result?.apiWorkflowAssetVersion).toBeUndefined()
    expect(result?.steps).toHaveLength(1)
    expect(buildApiExecutionHistoryView({ run: { id: 'bad' }, events: [] })).toBeUndefined()
  })
})
