import { describe, expect, it } from 'vitest'
import { buildApiExecutionHistoryView, buildApiExecutionRunDiff } from '../src/api-execution-history.js'

describe('buildApiExecutionHistoryView', () => {
  it('preserves interrupted execution status and failure evidence', () => {
    const result = buildApiExecutionHistoryView({
      run: {
        id: 'api-interrupted', status: 'interrupted',
        startedAt: '2026-12-14T00:00:00.000Z',
        finishedAt: '2026-12-14T00:00:05.000Z',
        durationMs: 5000, total: 1, passed: 0, failed: 1,
        message: 'Execution aborted by caller',
      },
      events: [
        { type: 'assertion', data: { requestId: 'payment', passed: false, actualStatus: 0 } },
        { type: 'error', message: 'Execution aborted by caller' },
      ],
    })
    expect(result).toMatchObject({
      id: 'api-interrupted',
      status: 'interrupted',
      failed: 1,
      steps: [{ requestId: 'payment', passed: false }],
    })
  })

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

  it('consumes exact snapshots embedded in the Host history response envelope', () => {
    const payload = {
      run: { id: 'host-history-run', status: 'passed', projectId: 'project-1',
        apiWorkflowAssetId: 'workflow-1', apiWorkflowAssetVersion: 7 },
      events: [{ type: 'assertion', data: { requestId: 'request-1', stepId: 'step-1', passed: true, actualStatus: 200 } }],
      workflowSnapshot: {
        id: 'workflow-1', projectId: 'project-1', version: 7,
        steps: [{ id: 'request-1', stepId: 'step-1', method: 'POST', url: 'https://old.example.test/payments' }],
        requestAssetRefs: [{ id: 'request-1', version: 5 }],
      },
      requestAssetSnapshots: {
        'request-1': { version: 5, snapshot: {
          id: 'request-1', projectId: 'project-1', version: 5, name: 'Historical payment',
          request: { method: 'PATCH', url: 'https://revision-5.example.test/payments' },
        } },
      },
    }
    const result = buildApiExecutionHistoryView(payload)
    expect(result).toMatchObject({
      workflowRevisionStatus: 'available',
      steps: [{ assetVersion: 5, assetRevisionStatus: 'available', assetName: 'Historical payment',
        method: 'PATCH', url: 'https://revision-5.example.test/payments' }],
    })
  })

  it('does not require the client to fetch snapshots separately when Host marks revisions missing', () => {
    const payload = {
      run: { id: 'host-history-missing', status: 'failed', projectId: 'project-1',
        apiAssetId: 'request-1', apiAssetVersion: 5 },
      events: [{ type: 'assertion', data: { requestId: 'request-1', passed: false } }],
      requestAssetSnapshots: {},
    }
    expect(buildApiExecutionHistoryView(payload)?.steps).toMatchObject([
      { assetVersion: 5, assetRevisionStatus: 'missing' },
    ])
  })

  it('resolves repeated request asset snapshots by stable workflow step identity', () => {
    const result = buildApiExecutionHistoryView({
      run: { id: 'repeated-assets', status: 'passed', apiWorkflowAssetId: 'workflow-1' },
      events: [
        { type: 'assertion', data: { requestId: 'shared-request', stepId: 'first-use', passed: true } },
        { type: 'assertion', data: { requestId: 'shared-request', stepId: 'retry-use', passed: false } },
      ],
    }, {
      workflowSnapshot: {
        steps: [
          { id: 'shared-request', stepId: 'first-use', method: 'GET', url: 'https://example.test/first' },
          { id: 'shared-request', stepId: 'retry-use', method: 'POST', url: 'https://example.test/retry' },
        ],
        requestAssetRefs: [{ id: 'shared-request', version: 3 }],
      },
    });
    expect(result?.steps).toMatchObject([
      { stepId: 'first-use', method: 'GET', url: 'https://example.test/first', assetVersion: 3, assetRevisionStatus: 'missing' },
      { stepId: 'retry-use', method: 'POST', url: 'https://example.test/retry', assetVersion: 3, assetRevisionStatus: 'missing' },
    ]);
  });

  it('compares two complete executions by request step and assertion identity', () => {
    const before = buildApiExecutionHistoryView({ run: { id: 'before', status: 'failed' }, events: [
      { type: 'assertion', data: { requestId: 'login', passed: true, actualStatus: 200, assertions: [{ id: 'token', passed: true, actual: 'present' }] } },
      { type: 'assertion', data: { requestId: 'payment', passed: false, actualStatus: 500, assertions: [{ id: 'created', passed: false, actual: false, expected: true }] } },
    ] })
    const after = buildApiExecutionHistoryView({ run: { id: 'after', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'login', passed: true, actualStatus: 200, assertions: [{ id: 'token', passed: true, actual: 'present' }] } },
      { type: 'assertion', data: { requestId: 'payment', passed: true, actualStatus: 201, assertions: [{ id: 'created', passed: true, actual: true, expected: true }] } },
      { type: 'assertion', data: { requestId: 'receipt', passed: true, actualStatus: 200, assertions: [] } },
    ] })
    const diff = buildApiExecutionRunDiff(before, after)
    expect(diff).toMatchObject({
      beforeExecutionId: 'before', afterExecutionId: 'after',
      steps: [
        { requestId: 'login', statusChanged: false, assertions: [{ id: 'token', changed: false }] },
        { requestId: 'payment', statusChanged: true, assertions: [{ id: 'created', changed: true }] },
        { requestId: 'receipt', statusChanged: true, after: { passed: true } },
      ],
    })
    expect(diff?.steps[2]?.before).toBeUndefined()
    expect(buildApiExecutionRunDiff(undefined, after)).toBeUndefined()
  })

  it('keeps repeated executions of the same request as separate diff occurrences', () => {
    const before = buildApiExecutionHistoryView({ run: { id: 'repeat-before', status: 'failed' }, events: [
      { type: 'assertion', data: { requestId: 'refresh-token', passed: true, actualStatus: 200,
        assertions: [{ id: 'rotated', passed: true, actual: 'token-1' }] } },
      { type: 'assertion', data: { requestId: 'refresh-token', passed: false, actualStatus: 500,
        assertions: [{ id: 'rotated', passed: false, actual: 'expired' }] } },
    ] })
    const after = buildApiExecutionHistoryView({ run: { id: 'repeat-after', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'refresh-token', passed: true, actualStatus: 200,
        assertions: [{ id: 'rotated', passed: true, actual: 'token-2' }] } },
      { type: 'assertion', data: { requestId: 'refresh-token', passed: true, actualStatus: 200,
        assertions: [{ id: 'rotated', passed: true, actual: 'token-3' }] } },
    ] })

    expect(before?.steps.map(step => step.occurrence)).toEqual([1, 2])
    expect(after?.steps.map(step => step.occurrence)).toEqual([1, 2])
    const diff = buildApiExecutionRunDiff(before, after)
    expect(diff?.steps).toHaveLength(2)
    expect(diff?.steps).toMatchObject([
      { requestId: 'refresh-token', occurrence: 1, statusChanged: false,
        assertions: [{ id: 'rotated', changed: true }] },
      { requestId: 'refresh-token', occurrence: 2, statusChanged: true,
        assertions: [{ id: 'rotated', changed: true }] },
    ])
  })

  it('marks repeated request alignment ambiguous when an occurrence is missing', () => {
    const before = buildApiExecutionHistoryView({ run: { id: 'missing-before', status: 'failed' }, events: [
      { type: 'assertion', data: { requestId: 'poll', passed: true, assertions: [{ id: 'ready', passed: true, actual: 1 }] } },
      { type: 'assertion', data: { requestId: 'poll', passed: false, assertions: [{ id: 'ready', passed: false, actual: 2 }] } },
    ] })
    const after = buildApiExecutionHistoryView({ run: { id: 'missing-after', status: 'failed' }, events: [
      { type: 'assertion', data: { requestId: 'poll', passed: false, assertions: [{ id: 'ready', passed: false, actual: 2 }] } },
    ] })

    const diff = buildApiExecutionRunDiff(before, after)
    expect(diff?.steps).toMatchObject([
      { requestId: 'poll', occurrence: 1, alignmentAmbiguous: true, statusChanged: true, assertions: [] },
      { requestId: 'poll', occurrence: 2, alignmentAmbiguous: true, statusChanged: true, assertions: [] },
    ])
  })

  it('preserves repeated assertion IDs as separate occurrences in execution diffs', () => {
    const before = buildApiExecutionHistoryView({ run: { id: 'assertions-before', status: 'failed' }, events: [
      { type: 'assertion', data: { requestId: 'checkout', passed: false, assertions: [
        { id: 'same-check', passed: true, actual: { status: 200, body: { ok: true } }, expected: { ok: true, status: 200 } },
        { id: 'same-check', passed: false, actual: { status: 500 }, expected: { status: 200 } },
      ] } },
    ] })
    const after = buildApiExecutionHistoryView({ run: { id: 'assertions-after', status: 'failed' }, events: [
      { type: 'assertion', data: { requestId: 'checkout', passed: false, assertions: [
        { id: 'same-check', passed: true, actual: { body: { ok: true }, status: 200 }, expected: { status: 200, ok: true } },
        { id: 'same-check', passed: true, actual: { status: 200 }, expected: { status: 200 } },
      ] } },
    ] })

    expect(before?.steps[0]?.assertions.map(item => item.occurrence)).toEqual([1, 2])
    const diff = buildApiExecutionRunDiff(before, after)
    expect(diff?.steps[0]?.assertions).toMatchObject([
      { id: 'same-check', occurrence: 1, changed: false },
      { id: 'same-check', occurrence: 2, changed: true },
    ])
  })

  it('compares nested execution values structurally while preserving array order', () => {
    const before = buildApiExecutionHistoryView({ run: { id: 'shape-before', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'shape', passed: true, assertions: [
        { id: 'payload', passed: true, actual: { nested: { a: 1, b: 2 }, values: [1, 2] }, expected: { a: 1, b: 2 } },
      ] } },
    ] })
    const after = buildApiExecutionHistoryView({ run: { id: 'shape-after', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'shape', passed: true, assertions: [
        { id: 'payload', passed: true, actual: { values: [1, 2], nested: { b: 2, a: 1 } }, expected: { b: 2, a: 1 } },
      ] } },
    ] })
    expect(buildApiExecutionRunDiff(before, after)?.steps[0]?.assertions[0]?.changed).toBe(false)

    const reorderedArray = buildApiExecutionHistoryView({ run: { id: 'shape-array', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'shape', passed: true, assertions: [
        { id: 'payload', passed: true, actual: { values: [2, 1], nested: { a: 1, b: 2 } }, expected: { a: 1, b: 2 } },
      ] } },
    ] })
    expect(buildApiExecutionRunDiff(before, reorderedArray)?.steps[0]?.assertions[0]?.changed).toBe(true)
  })

  it('fails closed when workflow or request asset identities are duplicated', () => {
    const result = buildApiExecutionHistoryView({
      run: { id: 'run-ambiguous', status: 'failed', apiWorkflowAssetId: 'workflow-1' },
      events: [{ type: 'assertion', data: { requestId: 'charge', passed: false, assertions: [] } }],
    }, {
      workflowSnapshot: {
        steps: [
          { id: 'charge', method: 'POST', url: 'https://first.example.test/charge' },
          { id: 'charge', method: 'DELETE', url: 'https://second.example.test/charge' },
        ],
        requestAssetRefs: [{ id: 'charge', version: 1 }, { id: 'charge', version: 2 }],
      },
      requestAssetSnapshots: {
        charge: { version: 2, snapshot: { name: 'Ambiguous', request: { method: 'DELETE', url: 'https://second.example.test/charge' } } },
      },
    })

    expect(result?.steps[0]).toMatchObject({
      requestId: 'charge',
      assetRevisionStatus: 'not-recorded',
    })
    expect(result?.steps[0]?.assetId).toBeUndefined()
    expect(result?.steps[0]?.assetVersion).toBeUndefined()
    expect(result?.steps[0]?.assetName).toBeUndefined()
    expect(result?.steps[0]?.method).toBeUndefined()
    expect(result?.steps[0]?.url).toBeUndefined()
  })

  it('exposes persisted correction provenance without inferring it from comparison links', () => {
    const result = buildApiExecutionHistoryView({
      run: {
        id: 'run-correction', status: 'passed', startedAt: '', durationMs: 1,
        apiAssetId: 'request-correction', apiAssetVersion: 1,
        comparisonOfExecutionId: 'run-original',
        derivedFromFindingId: 'api-finding-00000000-0000-4000-8000-000000000001',
        derivedFromRequestAssetId: 'request-original',
        derivedFromRequestAssetVersion: 4,
      },
      events: [],
    })
    expect(result).toMatchObject({
      id: 'run-correction',
      comparisonOfExecutionId: 'run-original',
      derivedFromFindingId: 'api-finding-00000000-0000-4000-8000-000000000001',
      derivedFromRequestAssetId: 'request-original',
      derivedFromRequestAssetVersion: 4,
    })
    const legacy = buildApiExecutionHistoryView({
      run: { id: 'run-legacy', status: 'passed', startedAt: '', durationMs: 1, comparisonOfExecutionId: 'run-original' },
      events: [],
    })
    expect(legacy?.derivedFromFindingId).toBeUndefined()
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
  it('resolves standalone request snapshots from the execution record identity', () => {
    const result = buildApiExecutionHistoryView({
      run: { id: 'direct-run', status: 'passed', projectId: 'project-a', apiAssetId: 'single', apiAssetVersion: 7 },
      events: [{ type: 'assertion', data: { requestId: 'single', passed: true, assertions: [] } }],
    }, {
      requestAssetSnapshots: {
        single: { version: 7, snapshot: { id: 'single', projectId: 'project-a', version: 7,
          name: 'Pinned request', request: { method: 'POST', url: 'https://example.test/pinned' } } },
      },
    })
    expect(result?.steps[0]).toMatchObject({
      assetId: 'single', assetVersion: 7, assetRevisionStatus: 'available',
      assetName: 'Pinned request', method: 'POST', url: 'https://example.test/pinned',
    })
  })

  it('does not attach a direct asset revision to a mismatched event or snapshot identity', () => {
    const mismatchedEvent = buildApiExecutionHistoryView({
      run: { id: 'direct-mismatch', status: 'passed', projectId: 'project-a', apiAssetId: 'single', apiAssetVersion: 7 },
      events: [{ type: 'assertion', data: { requestId: 'other', passed: true, assertions: [] } }],
    }, { requestAssetSnapshots: { other: { version: 7, snapshot: { name: 'Wrong' } } } })
    expect(mismatchedEvent?.steps[0]).toMatchObject({ assetRevisionStatus: 'not-recorded' })
    expect(mismatchedEvent?.steps[0]?.assetId).toBeUndefined()

    const mismatchedSnapshot = buildApiExecutionHistoryView({
      run: { id: 'direct-snapshot-mismatch', status: 'passed', projectId: 'project-a', apiAssetId: 'single', apiAssetVersion: 7 },
      events: [{ type: 'assertion', data: { requestId: 'single', passed: true, assertions: [] } }],
    }, { requestAssetSnapshots: { single: { version: 7, snapshot: {
      id: 'another-request', projectId: 'project-a', version: 7, name: 'Wrong',
      request: { method: 'GET', url: 'https://example.test/wrong' },
    } } } })
    expect(mismatchedSnapshot?.steps[0]).toMatchObject({ assetId: 'single', assetVersion: 7, assetRevisionStatus: 'missing' })
    expect(mismatchedSnapshot?.steps[0]?.assetName).toBeUndefined()
    expect(mismatchedSnapshot?.steps[0]?.url).toBeUndefined()
  })

  it('does not infer a standalone request revision for workflow executions without a matching workflow ref', () => {
    const result = buildApiExecutionHistoryView({
      run: { id: 'workflow-run', status: 'passed', projectId: 'project-a',
        apiAssetId: 'single', apiAssetVersion: 7, apiWorkflowAssetId: 'workflow-a', apiWorkflowAssetVersion: 2 },
      events: [{ type: 'assertion', data: { requestId: 'single', passed: true, assertions: [] } }],
    }, { requestAssetSnapshots: { single: { version: 7, snapshot: { name: 'Do not infer' } } } })
    expect(result?.steps[0]).toMatchObject({ assetRevisionStatus: 'not-recorded' })
    expect(result?.steps[0]?.assetId).toBeUndefined()
  })

  it('compares legacy persisted views without occurrence fields by stable array order', () => {
    const before = buildApiExecutionHistoryView({ run: { id: 'legacy-before', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'legacy-a', passed: true, assertions: [
        { id: 'alpha', passed: true, actual: 1 }, { id: 'beta', passed: true, actual: 2 },
        { id: 'alpha', passed: false, actual: 3 },
      ] } },
      { type: 'assertion', data: { requestId: 'legacy-a', passed: false, assertions: [{ id: 'alpha', passed: false, actual: 4 }] } },
    ] })
    const after = buildApiExecutionHistoryView({ run: { id: 'legacy-after', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'legacy-a', passed: true, assertions: [
        { id: 'alpha', passed: true, actual: 1 }, { id: 'beta', passed: true, actual: 2 },
        { id: 'alpha', passed: true, actual: 3 },
      ] } },
      { type: 'assertion', data: { requestId: 'legacy-a', passed: false, assertions: [{ id: 'alpha', passed: false, actual: 4 }] } },
    ] })
    for (const view of [before, after]) {
      for (const step of view!.steps) {
        delete (step as unknown as { occurrence?: number }).occurrence
        for (const assertion of step.assertions) {
          delete (assertion as unknown as { occurrence?: number }).occurrence
        }
      }
    }

    const diff = buildApiExecutionRunDiff(before, after)
    expect(diff?.steps.map(step => step.occurrence)).toEqual([1, 2])
    expect(diff?.steps[0]?.assertions).toMatchObject([
      { id: 'alpha', occurrence: 1, changed: false },
      { id: 'beta', occurrence: 1, changed: false },
      { id: 'alpha', occurrence: 2, changed: true },
    ])
    expect(diff?.steps[1]?.assertions).toMatchObject([{ id: 'alpha', occurrence: 1, changed: false }])
  })

  it('repairs malformed occurrence values instead of dropping historical steps', () => {
    const before = buildApiExecutionHistoryView({ run: { id: 'malformed-before', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'same', passed: true, assertions: [{ id: 'check', passed: true, actual: 'a' }] } },
      { type: 'assertion', data: { requestId: 'same', passed: true, assertions: [{ id: 'check', passed: true, actual: 'b' }] } },
    ] })
    const after = buildApiExecutionHistoryView({ run: { id: 'malformed-after', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'same', passed: true, assertions: [{ id: 'check', passed: true, actual: 'a' }] } },
      { type: 'assertion', data: { requestId: 'same', passed: true, assertions: [{ id: 'check', passed: true, actual: 'b' }] } },
    ] })
    before!.steps[0]!.occurrence = 0
    before!.steps[1]!.occurrence = Number.NaN
    before!.steps[0]!.assertions[0]!.occurrence = -1
    after!.steps[0]!.occurrence = 99
    after!.steps[1]!.occurrence = 99
    after!.steps[0]!.assertions[0]!.occurrence = Number.POSITIVE_INFINITY

    const diff = buildApiExecutionRunDiff(before, after)
    expect(diff?.steps.map(step => step.occurrence)).toEqual([1, 2])
    expect(diff?.steps.map(step => step.assertions[0]?.occurrence)).toEqual([1, 1])
    expect(diff?.steps.every(step => step.assertions[0]?.changed === false)).toBe(true)
  })

  it('aligns reordered repeated request steps by stable workflow step ID', () => {
    const before = buildApiExecutionHistoryView({ run: { id: 'stable-before', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'poll', stepId: 'poll-primary', passed: true, actualStatus: 200,
        assertions: [{ id: 'ready', passed: true, actual: 'primary' }] } },
      { type: 'assertion', data: { requestId: 'poll', stepId: 'poll-secondary', passed: false, actualStatus: 503,
        assertions: [{ id: 'ready', passed: false, actual: 'secondary' }] } },
    ] })
    const after = buildApiExecutionHistoryView({ run: { id: 'stable-after', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'poll', stepId: 'poll-secondary', passed: false, actualStatus: 503,
        assertions: [{ id: 'ready', passed: false, actual: 'secondary' }] } },
      { type: 'assertion', data: { requestId: 'poll', stepId: 'poll-primary', passed: true, actualStatus: 200,
        assertions: [{ id: 'ready', passed: true, actual: 'primary' }] } },
    ] })

    const diff = buildApiExecutionRunDiff(before, after)
    expect(diff?.steps).toMatchObject([
      { occurrence: 1, before: { stepId: 'poll-primary' }, after: { stepId: 'poll-primary' }, statusChanged: false,
        assertions: [{ id: 'ready', changed: false }] },
      { occurrence: 2, before: { stepId: 'poll-secondary' }, after: { stepId: 'poll-secondary' }, statusChanged: false,
        assertions: [{ id: 'ready', changed: false }] },
    ])
  })

  it('reports added and removed repeated steps by stable ID without pairing the wrong occurrence', () => {
    const before = buildApiExecutionHistoryView({ run: { id: 'stable-remove-before', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'poll', stepId: 'poll-a', passed: true, assertions: [] } },
      { type: 'assertion', data: { requestId: 'poll', stepId: 'poll-b', passed: true, assertions: [] } },
    ] })
    const after = buildApiExecutionHistoryView({ run: { id: 'stable-remove-after', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'poll', stepId: 'poll-b', passed: true, assertions: [] } },
      { type: 'assertion', data: { requestId: 'poll', stepId: 'poll-c', passed: true, assertions: [] } },
    ] })

    const diff = buildApiExecutionRunDiff(before, after)
    expect(diff?.steps).toMatchObject([
      { before: { stepId: 'poll-a' }, after: undefined, statusChanged: true },
      { before: { stepId: 'poll-b' }, after: { stepId: 'poll-b' }, statusChanged: false },
      { before: undefined, after: { stepId: 'poll-c' }, statusChanged: true },
    ])
    expect(diff?.steps.every(step => !step.alignmentAmbiguous)).toBe(true)
  })

  it('fails closed when only one repeated-step history has stable identity metadata', () => {
    const before = buildApiExecutionHistoryView({ run: { id: 'partial-id-before', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'poll', stepId: 'poll-a', passed: true, assertions: [{ id: 'ready', passed: true }] } },
      { type: 'assertion', data: { requestId: 'poll', stepId: 'poll-b', passed: false, assertions: [{ id: 'ready', passed: false }] } },
    ] })
    const after = buildApiExecutionHistoryView({ run: { id: 'partial-id-after', status: 'passed' }, events: [
      { type: 'assertion', data: { requestId: 'poll', passed: true, assertions: [{ id: 'ready', passed: true }] } },
      { type: 'assertion', data: { requestId: 'poll', passed: false, assertions: [{ id: 'ready', passed: false }] } },
    ] })

    const diff = buildApiExecutionRunDiff(before, after)
    expect(diff?.steps).toMatchObject([
      { alignmentAmbiguous: true, statusChanged: true, assertions: [] },
      { alignmentAmbiguous: true, statusChanged: true, assertions: [] },
    ])
  })

})
