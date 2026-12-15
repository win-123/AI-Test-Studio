import { describe, expect, it } from 'vitest'
import { resolveApiFindingSource } from '../src/api-finding-source.js'

describe('resolveApiFindingSource', () => {
  const run = {
    projectId: 'payments',
    apiWorkflowAssetId: 'checkout-flow',
    apiWorkflowAssetVersion: 7,
  }
  const workflow = {
    id: 'checkout-flow',
    projectId: 'payments',
    version: 7,
    steps: [
      { id: 'shared-request', stepId: 'initial-attempt' },
      { id: 'shared-request', stepId: 'retry-attempt' },
    ],
    requestAssetRefs: [{ id: 'shared-request', version: 4 }],
  }

  it('pins the second repeated request occurrence to its exact workflow and request revisions', () => {
    expect(resolveApiFindingSource(run, 'payments', 'shared-request', 'retry-attempt', workflow)).toEqual({
      requestAssetId: 'shared-request',
      requestAssetVersion: 4,
      stepIndex: 1,
      stepId: 'retry-attempt',
      apiWorkflowAssetId: 'checkout-flow',
      apiWorkflowAssetVersion: 7,
    })
  })

  it('rejects a stale workflow version instead of falling back to the mutable current asset', () => {
    expect(resolveApiFindingSource(run, 'payments', 'shared-request', 'retry-attempt', {
      ...workflow, version: 8,
    })).toBeUndefined()
  })

  it('rejects mismatched step IDs and missing pinned request revisions', () => {
    expect(resolveApiFindingSource(run, 'payments', 'shared-request', 'unknown-attempt', workflow)).toBeUndefined()
    expect(resolveApiFindingSource(run, 'payments', 'shared-request', 'retry-attempt', {
      ...workflow, requestAssetRefs: [],
    })).toBeUndefined()
  })

  it('supports standalone request executions while preserving their pinned request version', () => {
    expect(resolveApiFindingSource({
      projectId: 'payments', apiAssetId: 'shared-request', apiAssetVersion: 9,
    }, 'payments', 'shared-request', undefined)).toEqual({
      requestAssetId: 'shared-request', requestAssetVersion: 9, stepIndex: 0,
    })
  })

  it('rejects cross-project and mismatched request provenance', () => {
    expect(resolveApiFindingSource(run, 'other-project', 'shared-request', 'retry-attempt', workflow)).toBeUndefined()
    expect(resolveApiFindingSource(run, 'payments', 'other-request', 'retry-attempt', workflow)).toBeUndefined()
  })
})
