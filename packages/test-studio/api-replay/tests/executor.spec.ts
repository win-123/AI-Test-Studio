import { describe, expect, it, vi } from 'vitest'
import type { ExecutionInput } from '@ai-test-studio/domain'
import type { ReplayRequest, ReplayResponse } from '../src/types.js'

const replayHttpStub = vi.hoisted(() => vi.fn(async (request: ReplayRequest): Promise<ReplayResponse> => ({
  requestId: request.id,
  url: request.url,
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'application/json' },
  bodyText: JSON.stringify({ ok: true }),
  durationMs: 1,
  passed: true,
})))

vi.mock('../src/replay.js', () => ({ replayHttpRequest: replayHttpStub }))

import { ApiReplayExecutor } from '../src/executor.js'

function input(options: Record<string, unknown>, inputs: Record<string, unknown> = {}): ExecutionInput {
  return {
    executionId: 'run-1', projectId: 'project-1', workspaceRoot: '/tmp', environment: {}, options,
    scenario: {
      id: 'scenario-1', projectId: 'project-1', requirementIds: [], title: 'workflow', description: '',
      scenarioType: 'api', tags: [], preconditions: [], steps: [], inputs, assertions: [], testDataRefs: [],
      assetRefs: [], version: 1, reviewStatus: 'approved', sourceRefs: [],
      createdAt: new Date(0).toISOString(), updatedAt: new Date(0).toISOString(),
    },
  }
}

describe('ApiReplayExecutor', () => {
  it('resolves secret references in environment variables inside Host before interpolation', async () => {
    const resolveSecret = vi.fn(async (reference: string, _input: ExecutionInput) => reference === 'token-id' ? 'secret-token-value' : '')
    const executor = new ApiReplayExecutor({
      getPolicy: async () => ({ allowedOrigins: [] }), resolveSecret,
    })
    const value = input({ apiRequests: [{ id: 'step-1', method: 'GET', url: 'https://example.com/items', headers: { authorization: 'Bearer ${apiToken}' } }] }, { apiToken: { $secret: 'token-id' } })
    const prepared = await executor.prepare(value, new AbortController().signal)
    const events = []
    for await (const event of executor.execute(prepared, new AbortController().signal)) events.push(event)
    expect(resolveSecret).toHaveBeenCalledWith('token-id', value)
    expect(events.some(event => JSON.stringify(event).includes('secret-token-value'))).toBe(false)
  })

  it('rejects unresolved and out-of-order variables during preflight without requesting network access', async () => {
    const executor = new ApiReplayExecutor({ getPolicy: async () => ({ allowedOrigins: [] }), resolveSecret: async () => 'unused' })
    const value = input({ apiRequests: [
      { id: 'profile', method: 'GET', url: 'https://example.com/profile/${token}' },
      { id: 'login', method: 'POST', url: 'https://example.com/login', extract: [{ name: 'token', path: '$.token' }] },
    ] })
    const validation = await executor.validate(value)
    expect(validation.valid).toBe(false)
    expect(validation.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'VARIABLE_NOT_YET_EXTRACTED', path: 'options.apiRequests[0]' }),
    ]))
  })

  it('reports the exact step when a response extraction fails', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } })))
    const executor = new ApiReplayExecutor({ getPolicy: async () => ({ allowedOrigins: ['https://example.com'] }), resolveSecret: async () => 'unused' })
    const value = input({ apiRequests: [
      { id: 'auth-step', method: 'GET', url: 'https://example.com/auth', extract: [{ name: 'token', path: '$.missing' }] },
    ] })
    const prepared = await executor.prepare(value, new AbortController().signal)
    const events = []
    for await (const event of executor.execute(prepared, new AbortController().signal)) events.push(event)
    expect(events.some(event => event.type === 'error' && event.message?.includes('Step 1 (auth-step)'))).toBe(true)
    expect(events.find(event => event.type === 'error')?.data).toMatchObject({
      requestId: 'auth-step', stepId: 'auth-step', stepIndex: 0, passed: false,
      failureKind: 'transport-or-evaluation', durationMs: expect.any(Number),
    })
    expect(events.find(event => event.type === 'error')?.data?.startedAt).toEqual(expect.any(String))
    expect(events.find(event => event.type === 'error')?.data?.completedAt).toEqual(expect.any(String))
    expect(events.find(event => event.type === 'finished')?.data).toMatchObject({
      total: 1, executed: 1, passed: 0, failed: 1, skipped: 0,
    })
    vi.unstubAllGlobals()
  })

  it('emits stable request identities in order for every workflow step', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', {
      status: 200, headers: { 'content-type': 'application/json' },
    })))
    const executor = new ApiReplayExecutor({
      getPolicy: async () => ({ allowedOrigins: ['https://example.com'] }),
      resolveSecret: async () => 'unused',
    })
    const value = input({ apiRequests: [
      { id: 'request-login', method: 'GET', url: 'https://example.com/login' },
      { id: 'request-payment', method: 'POST', url: 'https://example.com/payment' },
      { id: 'request-confirm', method: 'GET', url: 'https://example.com/confirm' },
    ] })
    const prepared = await executor.prepare(value, new AbortController().signal)
    const events = []
    for await (const event of executor.execute(prepared, new AbortController().signal)) events.push(event)
    expect(events.filter(event => event.type === 'assertion').map(event => event.data?.requestId))
      .toEqual(['request-login', 'request-payment', 'request-confirm'])
    expect(events.filter(event => event.type === 'assertion').map(event => event.data?.stepId))
      .toEqual(['request-login', 'request-payment', 'request-confirm'])
    expect(events.filter(event => event.type === 'progress').map(event => event.progress?.current))
      .toEqual([1, 2, 3])
    vi.unstubAllGlobals()
  })

  it('emits distinct step identities when replaying the same request asset twice', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{"ok":true}', {
      status: 200, headers: { 'content-type': 'application/json' },
    })))
    const executor = new ApiReplayExecutor({
      getPolicy: async () => ({ allowedOrigins: ['https://example.com'] }),
      resolveSecret: async () => 'unused',
    })
    const value = input({ apiRequests: [
      { id: 'shared-request', stepId: 'first-use', method: 'GET', url: 'https://example.com/resource' },
      { id: 'shared-request', stepId: 'retry-use', method: 'GET', url: 'https://example.com/resource' },
    ] })
    const prepared = await executor.prepare(value, new AbortController().signal)
    const events = []
    for await (const event of executor.execute(prepared, new AbortController().signal)) events.push(event)
    const assertions = events.filter(event => event.type === 'assertion')
    expect(assertions.map(event => event.data?.requestId)).toEqual(['shared-request', 'shared-request'])
    expect(assertions.map(event => event.data?.stepId)).toEqual(['first-use', 'retry-use'])
    vi.unstubAllGlobals()
  })

  it('rejects duplicate request identities before any network request', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const executor = new ApiReplayExecutor({
      getPolicy: async () => ({ allowedOrigins: ['https://example.com'] }),
      resolveSecret: async () => 'unused',
    })
    const value = input({ apiRequests: [
      { id: 'same-request', method: 'GET', url: 'https://example.com/first' },
      { id: 'same-request', method: 'GET', url: 'https://example.com/second' },
    ] })
    const validation = await executor.validate(value)
    expect(validation.valid).toBe(false)
    expect(validation.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ code: 'DUPLICATE_STEP_ID', stepIndex: 1 }),
    ]))
    expect(fetchMock).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })


  it('passes extracted response variables into the next request without exposing them in events', async () => {
    replayHttpStub.mockImplementation(async (request: ReplayRequest): Promise<ReplayResponse> => {
      if (request.url.endsWith('/login')) return {
        requestId: request.id, url: request.url, status: 200, statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        bodyText: JSON.stringify({ data: { token: 'runtime-token-123' } }), durationMs: 1, passed: true,
      }
      expect(request.url).toBe('https://example.com/profile')
      expect(request.headers?.authorization).toBe('Bearer runtime-token-123')
      return {
        requestId: request.id, url: request.url, status: 200, statusText: 'OK',
        headers: { 'content-type': 'application/json' },
        bodyText: JSON.stringify({ data: { id: 42 } }), durationMs: 1, passed: true,
      }
    })
    const executor = new ApiReplayExecutor({
      getPolicy: async () => ({ allowedOrigins: ['https://example.com'] }),
      resolveSecret: async () => 'unused',
    })
    const value = input({ apiRequests: [
      { id: 'login-request', stepId: 'login', method: 'POST', url: 'https://example.com/login', extract: [{ name: 'accessToken', path: '$.data.token' }] },
      { id: 'profile-request', stepId: 'profile', method: 'GET', url: 'https://example.com/profile', headers: { authorization: 'Bearer ${accessToken}' } },
    ] })
    const prepared = await executor.prepare(value, new AbortController().signal)
    const events = []
    for await (const event of executor.execute(prepared, new AbortController().signal)) events.push(event)
    expect(replayHttpStub).toHaveBeenCalledTimes(2)
    expect(events.filter(event => event.type === 'assertion').map(event => event.data?.stepId)).toEqual(['login', 'profile'])
    expect(events.some(event => JSON.stringify(event).includes('runtime-token-123'))).toBe(false)
    expect(events.find(event => event.type === 'finished')?.data).toMatchObject({
      total: 2, executed: 2, passed: 2, failed: 0, skipped: 0,
    })
    vi.unstubAllGlobals()
  })

  it('stops after a failed response assertion and reports later steps as skipped', async () => {
    replayHttpStub.mockImplementation(async (request: ReplayRequest): Promise<ReplayResponse> => ({
      requestId: request.id, url: request.url, status: 200, statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({ data: { ready: false } }), durationMs: 1, passed: true,
    }))
    const executor = new ApiReplayExecutor({
      getPolicy: async () => ({ allowedOrigins: ['https://example.com'] }),
      resolveSecret: async () => 'unused',
    })
    const value = input({ apiRequests: [
      {
        id: 'health-request', stepId: 'health-check', method: 'GET', url: 'https://example.com/health',
        assertions: [{ id: 'ready', source: 'json', path: '$.data.ready', operator: 'equals', expected: true }],
      },
      { id: 'payment-request', stepId: 'create-payment', method: 'POST', url: 'https://example.com/payments' },
      { id: 'receipt-request', stepId: 'read-receipt', method: 'GET', url: 'https://example.com/receipt' },
    ] })
    const prepared = await executor.prepare(value, new AbortController().signal)
    const events = []
    for await (const event of executor.execute(prepared, new AbortController().signal)) events.push(event)
    expect(replayHttpStub).toHaveBeenCalledTimes(1)
    expect(events.filter(event => event.type === 'assertion').map(event => event.data?.stepId)).toEqual(['health-check'])
    expect(events.find(event => event.type === 'finished')?.data).toMatchObject({
      total: 3, executed: 1, passed: 0, failed: 1, skipped: 2,
      skippedStepIds: [
        { stepId: 'create-payment', requestId: 'payment-request', stepIndex: 1 },
        { stepId: 'read-receipt', requestId: 'receipt-request', stepIndex: 2 },
      ],
    })
    expect(events.find(event => event.type === 'assertion')?.data).toMatchObject({
      stepIndex: 0, startedAt: expect.any(String), completedAt: expect.any(String),
      durationMs: expect.any(Number), transportDurationMs: 1, failureKind: 'assertion',
    })
    expect(events.find(event => event.type === 'finished')?.status).toBe('failed')
    replayHttpStub.mockReset()
  })

})
