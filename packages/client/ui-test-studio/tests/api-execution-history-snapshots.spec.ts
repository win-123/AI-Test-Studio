import { describe, expect, it } from 'vitest'
import { resolveApiExecutionHistorySnapshots, sanitizeApiExecutionHistorySnapshot } from '../src/api-execution-history-snapshots.js'

const workflow = { id: 'wf-1', projectId: 'p-1', version: 4, requestAssetRefs: [{ id: 'req-1', version: 2 }] }
const request = { id: 'req-1', projectId: 'p-1', version: 2, name: 'Pinned', request: { method: 'GET', url: 'https://example.test/pinned?access_token=url-secret' } }
const workflows = [{ projectId: 'p-1', assetId: 'wf-1', version: 4, snapshot: workflow }]
const requests = [{ projectId: 'p-1', assetId: 'req-1', version: 2, snapshot: request }]

describe('resolveApiExecutionHistorySnapshots', () => {
  it('redacts credential fields and known secret values from execution snapshots', () => {
    const sanitized = sanitizeApiExecutionHistorySnapshot({
      id: 'req-1',
      headers: { Authorization: 'Bearer top-secret', 'X-Api-Key': 'top-secret' },
      body: { password: 'hidden', note: 'value=top-secret' },
    }, ['top-secret'])
    expect(sanitized).toEqual({
      id: 'req-1',
      headers: { Authorization: '[REDACTED]', 'X-Api-Key': '[REDACTED]' },
      body: { password: '[REDACTED]', note: 'value=[REDACTED]' },
    })
  })
  it('redacts credential query parameters embedded in snapshot URLs', () => {
    const sanitized = sanitizeApiExecutionHistorySnapshot({
      request: { url: 'https://example.test/path?token=private&keep=yes' },
    })
    expect(sanitized).toEqual({
      request: { url: 'https://example.test/path?token=[REDACTED]&keep=yes' },
    })
  })

  it('rejects oversized or non-serializable execution snapshots', () => {
    expect(sanitizeApiExecutionHistorySnapshot({ body: 'x'.repeat(512 * 1024) })).toBeUndefined()
    const circular: { self?: unknown } = {}
    circular.self = circular
    expect(sanitizeApiExecutionHistorySnapshot(circular)).toBeUndefined()
  })

  it('resolves the exact workflow and every pinned request revision', () => {
    expect(resolveApiExecutionHistorySnapshots({ projectId: 'p-1', apiWorkflowAssetId: 'wf-1', apiWorkflowAssetVersion: 4 }, workflows, requests))
      .toMatchObject({ status: 'available', workflowSnapshot: workflow, requestAssetSnapshots: { 'req-1': { version: 2, snapshot: request } } })
  })
  it('resolves embedded execution snapshots after source asset history is unavailable', () => {
    const run = { projectId: 'p-1', apiWorkflowAssetId: 'wf-1', apiWorkflowAssetVersion: 4 }
    const result = resolveApiExecutionHistorySnapshots(run, [
      { projectId: 'p-1', assetId: 'wf-1', version: 4, snapshot: workflow },
    ], [
      { projectId: 'p-1', assetId: 'req-1', version: 2, snapshot: request },
    ])
    expect(result).toMatchObject({
      status: 'available',
      workflowSnapshot: workflow,
      requestAssetSnapshots: { 'req-1': { version: 2, snapshot: request } },
    })
  })
  it('rejects embedded request snapshots that do not match the workflow pin', () => {
    const mismatched = { ...request, version: 3 }
    expect(resolveApiExecutionHistorySnapshots(
      { projectId: 'p-1', apiWorkflowAssetId: 'wf-1', apiWorkflowAssetVersion: 4 },
      [{ projectId: 'p-1', assetId: 'wf-1', version: 4, snapshot: workflow }],
      [{ projectId: 'p-1', assetId: 'req-1', version: 2, snapshot: mismatched }],
    ).status).toBe('invalid')
  })

  it('keeps scenario-only execution history available without API asset references', () => {
    expect(resolveApiExecutionHistorySnapshots({ projectId: 'p-1' }, [], []))
      .toEqual({ status: 'available', requestAssetSnapshots: {} })
    expect(resolveApiExecutionHistorySnapshots({}, [], []))
      .toEqual({ status: 'available', requestAssetSnapshots: {} })
  })
  it('rejects a workflow snapshot whose embedded identity differs from its history record', () => {
    expect(resolveApiExecutionHistorySnapshots(
      { projectId: 'p-1', apiWorkflowAssetId: 'wf-1', apiWorkflowAssetVersion: 4 },
      [{ ...workflows[0], snapshot: { ...workflow, version: 3 } }], requests,
    ).status).toBe('invalid')
  })
  it('resolves direct request executions without a workflow', () => {
    expect(resolveApiExecutionHistorySnapshots({ projectId: 'p-1', apiAssetId: 'req-1', apiAssetVersion: 2 }, [], requests))
      .toMatchObject({ status: 'available', requestAssetSnapshots: { 'req-1': { version: 2, snapshot: request } } })
  })
  it('rejects a direct API execution whose asset revision was not pinned', () => {
    expect(resolveApiExecutionHistorySnapshots({ projectId: 'p-1', apiAssetId: 'req-1' }, [], requests).status).toBe('invalid')
    expect(resolveApiExecutionHistorySnapshots({ projectId: 'p-1', apiAssetId: 'req-1', apiAssetVersion: 0 }, [], requests).status).toBe('invalid')
  })
  it('fails closed for missing or duplicate workflow revisions', () => {
    expect(resolveApiExecutionHistorySnapshots({ projectId: 'p-1', apiWorkflowAssetId: 'wf-1', apiWorkflowAssetVersion: 3 }, workflows, requests).status).toBe('missing')
    expect(resolveApiExecutionHistorySnapshots({ projectId: 'p-1', apiWorkflowAssetId: 'wf-1', apiWorkflowAssetVersion: 4 }, [...workflows, ...workflows], requests).status).toBe('ambiguous')
  })
  it('fails closed for missing, duplicate, cross-project, and mismatched request snapshots', () => {
    const run = { projectId: 'p-1', apiWorkflowAssetId: 'wf-1', apiWorkflowAssetVersion: 4 }
    expect(resolveApiExecutionHistorySnapshots(run, workflows, []).status).toBe('missing')
    expect(resolveApiExecutionHistorySnapshots(run, workflows, [...requests, ...requests]).status).toBe('ambiguous')
    expect(resolveApiExecutionHistorySnapshots(run, workflows, [{ ...requests[0], projectId: 'p-2' }]).status).toBe('missing')
    expect(resolveApiExecutionHistorySnapshots(run, workflows, [{ ...requests[0], snapshot: { ...request, version: 8 } }]).status).toBe('invalid')
  })
  it('rejects mixed versions of the same asset in one workflow', () => {
    const mixed = { ...workflow, requestAssetRefs: [{ id: 'req-1', version: 2 }, { id: 'req-1', version: 3 }] }
    expect(resolveApiExecutionHistorySnapshots({ projectId: 'p-1', apiWorkflowAssetId: 'wf-1', apiWorkflowAssetVersion: 4 },
      [{ ...workflows[0], snapshot: mixed }], requests).status).toBe('ambiguous')
  })
  it('returns detached immutable snapshots', () => {
    const mutable = structuredClone(request)
    const result = resolveApiExecutionHistorySnapshots({ projectId: 'p-1', apiAssetId: 'req-1', apiAssetVersion: 2 }, [],
      [{ ...requests[0], snapshot: mutable }])
    mutable.name = 'Changed'
    expect(result.status).toBe('available')
    if (result.status === 'available') expect((result.requestAssetSnapshots['req-1'].snapshot as typeof request).name).toBe('Pinned')
  })
})
