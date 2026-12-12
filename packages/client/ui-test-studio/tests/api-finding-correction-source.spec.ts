import { describe, expect, it } from 'vitest'
import { buildApiFindingCorrectionDraftStep, resolveApiFindingCorrectionSource } from '../src/api-finding-correction-source.js'

describe('resolveApiFindingCorrectionSource', () => {
  const finding = {
    requestAssetId: 'shared-request',
    requestAssetVersion: 4,
    stepIndex: 1,
    stepId: 'retry-attempt',
    apiWorkflowAssetId: 'checkout-flow',
    apiWorkflowAssetVersion: 7,
  }
  const requestRevision = {
    version: 4,
    snapshot: {
      name: 'Checkout request',
      request: {
        id: 'shared-request',
        method: 'POST',
        url: 'https://example.test/checkout-v4',
        headers: [
          { name: 'Authorization', value: '{{secret:credential-42}}', redacted: false },
          { name: 'X-Trace', value: 'trace-v4', redacted: false },
        ],
        body: { text: '{"attempt":"original"}' },
      },
    },
  }
  const workflowRevision = {
    version: 7,
    snapshot: {
      id: 'checkout-flow',
      version: 7,
      steps: [
        { id: 'shared-request', stepId: 'first-attempt', timeoutMs: 1000, assertions: [{ id: 'first', expected: 201 }] },
        {
          id: 'shared-request',
          stepId: 'retry-attempt',
          timeoutMs: 9000,
          retries: 2,
          assertions: [{ id: 'retry-status', expected: 202 }],
          headers: { Authorization: { $secret: 'credential-42' }, 'X-Workflow': 'retry-only' },
        },
      ],
    },
  }

  it('restores the exact second repeated step and pinned request revision', () => {
    expect(resolveApiFindingCorrectionSource(finding, requestRevision, workflowRevision)).toEqual({
      request: requestRevision.snapshot.request,
      workflowStep: workflowRevision.snapshot.steps[1],
    })
    expect(resolveApiFindingCorrectionSource(finding, requestRevision, workflowRevision)?.workflowStep)
      .not.toEqual(workflowRevision.snapshot.steps[0])
  })

  it('fails closed when either pinned revision is missing, stale, or malformed', () => {
    expect(resolveApiFindingCorrectionSource(finding, undefined, workflowRevision)).toBeUndefined()
    expect(resolveApiFindingCorrectionSource(finding, { ...requestRevision, version: 5 }, workflowRevision)).toBeUndefined()
    expect(resolveApiFindingCorrectionSource(finding, requestRevision, { ...workflowRevision, version: 8 })).toBeUndefined()
    expect(resolveApiFindingCorrectionSource(finding, requestRevision, {
      ...workflowRevision, snapshot: { ...workflowRevision.snapshot, version: 8 },
    })).toBeUndefined()
    expect(resolveApiFindingCorrectionSource(finding, requestRevision, {
      ...workflowRevision, snapshot: { ...workflowRevision.snapshot, steps: [] },
    })).toBeUndefined()
  })

  it('rejects a step index or stable step ID that points at another occurrence', () => {
    expect(resolveApiFindingCorrectionSource({ ...finding, stepIndex: 0 }, requestRevision, workflowRevision)).toBeUndefined()
    expect(resolveApiFindingCorrectionSource({ ...finding, stepId: 'first-attempt' }, requestRevision, workflowRevision)).toBeUndefined()
    expect(resolveApiFindingCorrectionSource({ ...finding, stepIndex: 2 }, requestRevision, workflowRevision)).toBeUndefined()
  })

  it('rejects partial workflow provenance instead of treating the finding as standalone', () => {
    expect(resolveApiFindingCorrectionSource({
      ...finding, apiWorkflowAssetVersion: undefined,
    }, requestRevision, workflowRevision)).toBeUndefined()
    expect(resolveApiFindingCorrectionSource({
      ...finding, apiWorkflowAssetId: undefined,
    }, requestRevision, workflowRevision)).toBeUndefined()
  })

  it('keeps opaque credential references and does not mutate historical source snapshots', () => {
    const beforeRequest = structuredClone(requestRevision)
    const beforeWorkflow = structuredClone(workflowRevision)
    const result = resolveApiFindingCorrectionSource(finding, requestRevision, workflowRevision)
    expect(result?.request.headers).toEqual(requestRevision.snapshot.request.headers)
    expect(result?.workflowStep?.headers).toEqual(workflowRevision.snapshot.steps[1].headers)
    expect(JSON.stringify(result)).not.toContain('resolved-secret-value')
    expect(requestRevision).toEqual(beforeRequest)
    expect(workflowRevision).toEqual(beforeWorkflow)
  })

  it('supports standalone findings only when no workflow identity was recorded', () => {
    expect(resolveApiFindingCorrectionSource({
      requestAssetId: 'shared-request', requestAssetVersion: 4, stepIndex: 0,
    }, requestRevision)).toEqual({ request: requestRevision.snapshot.request })
  })
})


describe('buildApiFindingCorrectionDraftStep', () => {
  it('preserves execution policy while matching the saved request asset exactly', () => {
    const source = {
      request: {
        method: 'PATCH',
        url: 'https://example.test/v4',
        headers: [{ name: 'X-Request', value: 'request-v4' }],
        body: { text: '' },
        expectedResponse: { status: 204 },
      },
      workflowStep: {
        id: 'old-asset',
        stepId: 'retry-attempt',
        timeoutMs: 9000,
        retries: 2,
        retryDelayMs: 250,
        assertions: [{ id: 'status', expected: 204 }],
        extract: [{ name: 'token', expression: '$.token' }],
        headers: { 'X-Workflow': 'workflow-only', 'X-Request': 'old-value' },
        body: '{"old":"workflow-body"}',
        expectedStatus: 500,
      },
    }
    const step = buildApiFindingCorrectionDraftStep(source, 'new-draft-asset')
    expect(step).toEqual({
      id: 'new-draft-asset',
      stepId: 'retry-attempt',
      method: 'PATCH',
      url: 'https://example.test/v4',
      timeoutMs: 9000,
      retries: 2,
      retryDelayMs: 250,
      assertions: [{ id: 'status', expected: 204 }],
      extract: [{ name: 'token', expression: '$.token' }],
      headers: { 'X-Request': 'request-v4' },
      expectedStatus: 204,
    })
  })

  it('omits an unpinned body instead of replaying stale workflow content', () => {
    const step = buildApiFindingCorrectionDraftStep({
      request: { method: 'GET', url: 'https://example.test', headers: [] },
      workflowStep: { id: 'asset', body: '{"preserve":true}', timeoutMs: 3000 },
    }, 'draft')
    expect(step?.body).toBeUndefined()
    expect(step?.timeoutMs).toBe(3000)
  })

  it('retains opaque secret references and redacted workflow credentials without exposing resolved values', () => {
    const step = buildApiFindingCorrectionDraftStep({
      request: {
        method: 'POST', url: 'https://example.test',
        headers: [
          { name: 'Authorization', value: '{{secret:credential-42}}', redacted: false },
          { name: 'X-Redacted', value: '********', redacted: true },
        ],
      },
      workflowStep: {
        id: 'asset',
        headers: {
          Authorization: { $secret: 'credential-42' },
          'X-Redacted': '{{secret:credential-77}}',
          'X-Workflow': 'keep-me',
        },
      },
    }, 'draft')
    expect(step?.headers).toEqual({
      Authorization: { $secret: 'credential-42' },
      'X-Redacted': { $secret: 'credential-77' },
    })
    expect(JSON.stringify(step)).not.toContain('resolved-secret')
  })

  it('fails closed when a redacted request header has no pinned opaque credential reference', () => {
    expect(buildApiFindingCorrectionDraftStep({
      request: {
        method: 'GET', url: 'https://example.test',
        headers: [{ name: 'Authorization', value: '********', redacted: true }],
      },
      workflowStep: { id: 'asset', headers: {} },
    }, 'draft')).toBeUndefined()
  })

  it('fails closed on malformed request header data', () => {
    expect(buildApiFindingCorrectionDraftStep({
      request: { method: 'POST', url: 'https://example.test', headers: [{ name: 'X-Bad' }] },
    }, 'draft')).toBeUndefined()
  })
})
