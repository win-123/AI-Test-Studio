import { describe, expect, it } from 'vitest'
import { buildApiExecutionHistoryView } from '../src/api-execution-history.js'

describe('buildApiExecutionHistoryView', () => {
  it('restores exact request asset snapshots for each workflow step', () => {
    const result = buildApiExecutionHistoryView({
      run: { id: 'run-1', status: 'failed', startedAt: '2026-12-12T00:00:00.000Z', durationMs: 42,
        projectId: 'project-1', apiWorkflowAssetId: 'workflow-1', apiWorkflowAssetVersion: 3,
        comparisonOfExecutionId: 'run-0' },
      events: [
        { type: 'log', data: { requestId: 'login' } },
        { type: 'assertion', data: { requestId: 'login', passed: true, actualStatus: 200, durationMs: 12,
          assertions: [{ id: 'status', passed: true, actual: 200, expected: 200 }] } },
        { type: 'assertion', data: { requestId: 'payment', passed: false, actualStatus: 500, durationMs: 30,
          assertions: [{ id: 'created', passed: false, actual: false, expected: true, message: 'must create' }] } },
      ],
    }, {
      workflowSnapshot: { steps: [{ id: 'login', method: 'POST', url: 'https://example.test/login' }, { id: 'payment' }],
        requestAssetRefs: [{ id: 'login', version: 2 }, { id: 'payment', version: 4 }] },
      requestAssetSnapshots: {
        login: { version: 2, snapshot: { name: 'Login', request: { method: 'POST', url: 'https://example.test/login' } } },
      },
    })
    expect(result).toMatchObject({
      id: 'run-1', status: 'failed', apiWorkflowAssetVersion: 3, workflowRevisionStatus: 'available',
      comparisonOfExecutionId: 'run-0',
      steps: [
        { index: 0, requestId: 'login', passed: true, actualStatus: 200, assetVersion: 2, assetRevisionStatus: 'available', assetName: 'Login', method: 'POST', url: 'https://example.test/login', assertions: [{ id: 'status', passed: true }] },
        { index: 1, requestId: 'payment', passed: false, actualStatus: 500, assetVersion: 4, assetRevisionStatus: 'missing', assertions: [{ id: 'created', passed: false, message: 'must create' }] },
      ],
    })
  })

  it('uses a direct single-request version and does not invent missing versions', () => {
    const result = buildApiExecutionHistoryView({
      run: { id: 'run-2', status: 'passed', startedAt: '', durationMs: 0, apiAssetId: 'single', apiAssetVersion: 7 },
      events: [{ type: 'assertion', data: { requestId: 'single', passed: true, assertions: [{ id: 'ok', passed: true }] } },
        { type: 'assertion', data: { requestId: 3, passed: true } }, null],
    }, { requestAssetSnapshots: { single: { version: 7, snapshot: { name: 'Single', request: { method: 'GET', url: 'https://example.test' } } } } })
    expect(result?.steps[0]).toMatchObject({ assetVersion: 7, assetRevisionStatus: 'available', assetName: 'Single' })
    expect(result?.apiWorkflowAssetVersion).toBeUndefined()
    expect(buildApiExecutionHistoryView({ run: { id: 'bad' }, events: [] })).toBeUndefined()
  })
})
