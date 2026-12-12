import { describe, expect, it } from 'vitest'
import { resolveApiFindingProvenance } from '../src/api-finding-provenance-view.js'

const finding = { executionId: 'run-1', requestAssetId: 'req-1', requestAssetVersion: 2, stepIndex: 1, apiWorkflowAssetId: 'wf-1', apiWorkflowAssetVersion: 3 }

describe('resolveApiFindingProvenance', () => {
  it('resolves the exact request and workflow snapshots and aligns the execution event by step identity', () => {
    const view = resolveApiFindingProvenance({
      finding,
      requestRevisions: [{ version: 1, snapshot: { name: 'old' } }, { version: 2, snapshot: { name: 'payment request' } }],
      workflowRevisions: [{ version: 3, snapshot: { name: 'payments', steps: [{ id: 'auth' }, { id: 'charge' }] } }],
      execution: { run: { id: 'run-1' }, events: [{ type: 'assertion', data: { requestId: 'auth' } }, { type: 'assertion', data: { requestId: 'charge', passed: false } }] },
    })
    expect(view.requestRevision?.snapshot?.name).toBe('payment request')
    expect(view.workflowStep).toEqual({ id: 'charge' })
    expect(view.executionEvent?.data?.requestId).toBe('charge')
    expect(view.requestRevisionMissing).toBe(false)
    expect(view.workflowRevisionMissing).toBe(false)
    expect(view.executionMissing).toBe(false)
  })

  it('reports missing historical snapshots and execution without substituting current assets', () => {
    const view = resolveApiFindingProvenance({ finding, requestRevisions: [{ version: 4 }], workflowRevisions: [], execution: undefined })
    expect(view.requestRevisionMissing).toBe(true)
    expect(view.workflowRevisionMissing).toBe(true)
    expect(view.executionMissing).toBe(true)
    expect(view.requestRevision).toBeNull()
    expect(view.workflowRevision).toBeNull()
  })
})
