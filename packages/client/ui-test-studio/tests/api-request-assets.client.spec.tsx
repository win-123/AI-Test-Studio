// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TestStudioPage } from '../src/client/TestStudioPage.tsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } })
}

it('persists a project API request collection and executes the exact saved asset revision', async () => {
  const project = { id: 'payments', name: 'Payments' }
  let assets: Array<{ id: string; version: number; request: unknown }> = []
  let savedAssetId = ''
  let savedAssetVersion = 0
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === '/api/test-studio/state') return jsonResponse({ projects: [project], environments: [], secrets: [], history: [] })
    if (url === '/api/test-studio/api-request-assets?projectId=payments&collectionId=api-payments') return jsonResponse({ assets })
    if (url.startsWith('/api/test-studio/api-request-assets?') && url.includes('assetId=')) return jsonResponse({ revisions: assets.map(item => ({ version: item.version, changedAt: '2026-12-12T00:00:00.000Z', snapshot: item.request })) })
    if (url === '/api/test-studio/api-request-assets' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { projectId: string; collectionId: string; sourceType: string; requests: Array<{ id: string }> }
      expect(body.projectId).toBe('payments')
      expect(body.collectionId).toBe('api-payments')
      expect(body.sourceType).toBe('manual')
      savedAssetId = body.requests[0]!.id
      assets = body.requests.map(request => ({ id: request.id, version: (assets.find(item => item.id === request.id)?.version ?? 0) + 1, request }))
      savedAssetVersion = assets[0]!.version
      return jsonResponse({ assets })
    }
    if (url === '/api/test-studio/workflow') {
      const body = JSON.parse(String(init?.body)) as { projectId: string; apiAssetId: string; apiAssetVersion: number }
      expect(body.projectId).toBe('payments')
      expect(body.apiAssetId).toBe(savedAssetId)
      expect(body.apiAssetVersion).toBe(2)
      expect(savedAssetVersion).toBe(2)
      return jsonResponse({ run: { id: 'api-run-1', status: 'passed', apiAssetId: body.apiAssetId, apiAssetVersion: body.apiAssetVersion } })
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<TestStudioPage />)
  fireEvent.click(screen.getByRole('button', { name: 'API 自动化' }))
  await screen.findByRole('option', { name: 'Payments' })
  fireEvent.change(screen.getByRole('combobox', { name: '关联测试项目' }), { target: { value: 'payments' } })
  fireEvent.click(screen.getByRole('button', { name: '新建请求' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '保存请求集合' })).toBeEnabled())
  // The new-request control creates a timestamped ID; persist the selected record and verify its revision is sent.
  fireEvent.click(screen.getByRole('button', { name: '保存请求集合' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/api-request-assets', expect.objectContaining({ method: 'POST' })))
  await waitFor(() => expect(screen.getByRole('button', { name: '执行请求并保存记录' })).toBeEnabled())
  fireEvent.change(screen.getByRole('textbox', { name: 'Request URL' }), { target: { value: 'https://api.example.test/payments' } })
  await waitFor(() => expect(screen.getByRole('button', { name: '执行请求并保存记录' })).toBeDisabled())
  fireEvent.click(screen.getByRole('button', { name: '保存请求集合' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '执行请求并保存记录' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '执行请求并保存记录' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/workflow', expect.objectContaining({ method: 'POST' })))
})

it('saves repeated uses of one request asset as distinct workflow steps', async () => {
  const project = { id: 'payments', name: 'Payments' }
  let requestAsset: { id: string; version: number; request: Record<string, unknown> } | undefined
  let workflowAsset: { id: string; name: string; version: number; steps: unknown[]; requestAssetRefs: Array<{id:string;version:number}> } | undefined
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === '/api/test-studio/state') return jsonResponse({ projects: [project], environments: [], secrets: [], history: [] })
    if (url === '/api/test-studio/api-request-assets?projectId=payments&collectionId=api-payments') return jsonResponse({ assets: requestAsset ? [{ ...requestAsset }] : [] })
    if (url.startsWith('/api/test-studio/api-request-assets?') && url.includes('assetId=')) return jsonResponse({ revisions: [] })
    if (url === '/api/test-studio/api-workflows?projectId=payments') return jsonResponse({ workflows: workflowAsset ? [workflowAsset] : [] })
    if (url.startsWith('/api/test-studio/api-workflows?') && url.includes('assetId=')) return jsonResponse({ revisions: [] })
    if (url === '/api/test-studio/api-request-assets' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { requests: Array<Record<string, unknown>> }
      const request = body.requests[0]!
      requestAsset = { id: String(request.id), version: (requestAsset?.version ?? 0) + 1, request }
      return jsonResponse({ assets: [{ ...requestAsset }] })
    }
    if (url === '/api/test-studio/api-workflows' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { projectId: string; name: string; steps: unknown[] }
      expect(body.projectId).toBe('payments')
      expect(body.steps).toHaveLength(2)
      expect(body.steps[0]).toMatchObject({ id: requestAsset!.id, stepId: expect.any(String) })
      expect(body.steps[1]).toMatchObject({ id: requestAsset!.id, stepId: expect.any(String) })
      expect((body.steps[0] as { stepId: string }).stepId).not.toBe((body.steps[1] as { stepId: string }).stepId)
      workflowAsset = { id: 'apiwf-payments', name: body.name, version: (workflowAsset?.version ?? 0) + 1, steps: body.steps, requestAssetRefs: [{ id: requestAsset!.id, version: requestAsset!.version }] }
      return jsonResponse({ workflow: workflowAsset })
    }
    if (url === '/api/test-studio/workflow') {
      const body = JSON.parse(String(init?.body)) as { projectId: string; apiWorkflowAssetId: string; apiWorkflowAssetVersion: number; steps: unknown[] }
      expect(body.projectId).toBe('payments')
      expect(body.apiWorkflowAssetId).toBe('apiwf-payments')
      expect(body.apiWorkflowAssetVersion).toBe(1)
      expect(body.steps).toEqual(workflowAsset?.steps)
      return jsonResponse({ run: { id: 'api-workflow-run-1', status: 'passed', message: '2/2 API requests passed', total: 2, passed: 2, failed: 0, durationMs: 42, apiWorkflowAssetId: body.apiWorkflowAssetId, apiWorkflowAssetVersion: body.apiWorkflowAssetVersion }, events: (body.steps as Array<{id:string;stepId:string}>).map(step => ({ type: 'assertion', data: { requestId: step.id, stepId: step.stepId, passed: true, actualStatus: 200, durationMs: 42, assertions: [{ id: 'status-200', passed: true, message: 'status equals 200', actual: 200, expected: 200 }], extractedVariableNames: ['accessToken'], responseHeaders: { 'content-type': 'application/json' }, responseBody: '{\"ok\":true}' } })) })
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<TestStudioPage />)
  fireEvent.click(screen.getByRole('button', { name: 'API 自动化' }))
  await screen.findByRole('option', { name: 'Payments' })
  fireEvent.change(screen.getByRole('combobox', { name: '关联测试项目' }), { target: { value: 'payments' } })
  fireEvent.click(screen.getByRole('button', { name: '新建请求' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '保存请求集合' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '保存请求集合' }))
  await waitFor(() => expect(requestAsset).toBeDefined())
  fireEvent.click(screen.getByRole('button', { name: '添加步骤' }))
  fireEvent.click(screen.getByRole('button', { name: '添加步骤' }))
  fireEvent.click(screen.getByRole('button', { name: '保存工作流版本' }))
  await waitFor(() => expect(workflowAsset?.version).toBe(1))
  await waitFor(() => expect(screen.getByRole('button', { name: '执行工作流（2 步）' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '执行工作流（2 步）' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/workflow', expect.objectContaining({ method: 'POST' })))
  expect(await screen.findByText(/2\/2 通过 · 42 ms/)).toBeTruthy()
  expect(screen.getByText(/status equals 200/)).toBeTruthy()
  expect(screen.getByText(/accessToken/)).toBeTruthy()
  expect(screen.getByText(/\{"ok":true\}/)).toBeTruthy()
})


it('visually reorders and removes API workflow steps before saving the exact snapshot', async () => {
  const project = { id: 'payments', name: 'Payments' }
  let assets: Array<{ id: string; version: number; request: Record<string, unknown> }> = []
  let savedSteps: unknown[] = []
  let runBody: Record<string, unknown> | undefined
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === '/api/test-studio/state') return jsonResponse({ projects: [project], environments: [], secrets: [], history: [] })
    if (url === '/api/test-studio/api-request-assets?projectId=payments&collectionId=api-payments') return jsonResponse({ assets })
    if (url.startsWith('/api/test-studio/api-request-assets?') && url.includes('assetId=')) return jsonResponse({ revisions: [] })
    if (url === '/api/test-studio/api-workflows?projectId=payments') return jsonResponse({ workflows: [] })
    if (url === '/api/test-studio/api-request-assets' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { requests: Array<Record<string, unknown>> }
      assets = body.requests.map(request => ({ id: String(request.id), version: 1, request }))
      return jsonResponse({ assets })
    }
    if (url === '/api/test-studio/api-workflows' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { steps: unknown[] }
      savedSteps = body.steps
      return jsonResponse({ workflow: { id: 'apiwf-visual', name: 'Visual workflow', version: 1, steps: body.steps, requestAssetRefs: assets.map(item => ({ id: item.id, version: item.version })) } })
    }
    if (url === '/api/test-studio/workflow') { runBody = JSON.parse(String(init?.body)) as Record<string, unknown>; return jsonResponse({ run: { id: 'visual-run', status: 'passed' } }) }
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<TestStudioPage />)
  fireEvent.click(screen.getByRole('button', { name: 'API 自动化' }))
  await screen.findByRole('option', { name: 'Payments' })
  fireEvent.change(screen.getByRole('combobox', { name: '关联测试项目' }), { target: { value: 'payments' } })
  fireEvent.click(screen.getByRole('button', { name: '新建请求' }))
  fireEvent.click(screen.getByRole('button', { name: '新建请求' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '保存请求集合' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '保存请求集合' }))
  await waitFor(() => expect(assets).toHaveLength(2))
  await waitFor(() => expect(screen.getAllByRole('button', { name: '下移' })).toHaveLength(2))
  const initialIds = assets.map(item => item.id)
  const assertionEditor = screen.getByRole('textbox', { name: '步骤 2 响应断言' })
  fireEvent.change(assertionEditor, { target: { value: '[{"id":"status-ok","source":"status","operator":"equals","expected":200}]' } })
  fireEvent.blur(assertionEditor)
  const extractionEditor = screen.getByRole('textbox', { name: '步骤 2 变量提取' })
  fireEvent.change(extractionEditor, { target: { value: '[{"name":"token","path":"$.data.token"}]' } })
  fireEvent.blur(extractionEditor)
  fireEvent.click(screen.getAllByRole('button', { name: '下移' })[0]!)
  fireEvent.click(screen.getAllByRole('button', { name: '移除步骤' })[1]!)
  await waitFor(() => expect(screen.getAllByRole('button', { name: '下移' })).toHaveLength(0))
  fireEvent.click(screen.getAllByRole('button', { name: '添加步骤' })[0]!)
  await waitFor(() => expect(screen.getAllByRole('button', { name: '下移' })).toHaveLength(2))
  fireEvent.click(screen.getByRole('button', { name: '保存工作流版本' }))
  await waitFor(() => expect(savedSteps).toHaveLength(2))
  expect((savedSteps[0] as {id:string}).id).toBe(initialIds[1])
  expect((savedSteps[1] as {id:string}).id).toBe(initialIds[0])
  expect((savedSteps[0] as {assertions:Array<{id:string}>}).assertions[0]?.id).toBe('status-ok')
  expect((savedSteps[0] as {extract:Array<{name:string}>}).extract[0]?.name).toBe('token')
  await waitFor(() => expect(screen.getByRole('button', { name: '执行工作流（2 步）' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '执行工作流（2 步）' }))
  await waitFor(() => expect(runBody).toBeDefined())
  expect(runBody?.apiWorkflowAssetId).toBe('apiwf-visual')
  expect(runBody?.apiWorkflowAssetVersion).toBe(1)
  expect(runBody?.steps).toEqual(savedSteps)
})


it('creates and updates a durable finding from a failed API workflow step', async () => {
  const project = { id: 'payments', name: 'Payments' }
  const request = { id: 'request-auth', name: 'Auth request', method: 'GET', url: 'https://api.example.test/auth', headers: [], body: { text: '' } }
  let finding: Record<string, unknown> | undefined
  let executionId = ''
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === '/api/test-studio/state') return jsonResponse({ projects: [project], environments: [], secrets: [], history: [] })
    if (url === '/api/test-studio/api-findings?projectId=payments') return jsonResponse({ findings: finding ? [finding] : [] })
    if (url === '/api/test-studio/history?id=api-run-failed') return jsonResponse({ run: { id: 'api-run-failed', status: 'failed', message: 'assertion failed', passed: 0, total: 1, failed: 1, durationMs: 20 } })
    if (url === '/api/test-studio/api-request-assets?projectId=payments&collectionId=api-payments') return jsonResponse({ assets: [{ id: request.id, version: 1, request }] })
    if (url.startsWith('/api/test-studio/api-request-assets?') && url.includes('assetId=')) return jsonResponse({ revisions: [] })
    if (url === '/api/test-studio/api-workflows?projectId=payments') return jsonResponse({ workflows: [{ id: 'apiwf-payments', name: 'Auth flow', version: 1, steps: [{ ...request, stepId: 'auth-primary', assertions: [{ id: 'status-ok', source: 'status', operator: 'equals', expected: 200 }] }], requestAssetRefs: [{ id: request.id, version: 1 }] }] })
    if (url.startsWith('/api/test-studio/api-workflows?') && url.includes('assetId=')) return jsonResponse({ revisions: [] })
    if (url === '/api/test-studio/workflow') return jsonResponse({ run: { id: 'api-run-failed', status: 'failed', message: 'status assertion failed', total: 1, passed: 0, failed: 1, durationMs: 23 }, events: [{ type: 'assertion', data: { requestId: request.id, stepId: 'auth-primary', passed: false, actualStatus: 500, durationMs: 23, assertions: [{ id: 'status-ok', passed: false, message: 'status equals 200', actual: 500, expected: 200 }] } }] })
    if (url === '/api/test-studio/api-findings' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { projectId: string; executionId: string; requestId: string; stepId?: string }
      expect(body).toEqual({ projectId: 'payments', executionId: 'api-run-failed', requestId: request.id, stepId: 'auth-primary' })
      executionId = body.executionId
      finding = { id: 'api-finding-1', title: 'API step failed', description: 'status equals 200', status: 'open', executionId, requestAssetId: request.id, requestAssetVersion: 1 }
      return jsonResponse({ finding }, 201)
    }
    if (url === '/api/test-studio/api-findings' && init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { id: string; status: string }
      finding = { ...finding, status: body.status }
      return jsonResponse({ finding })
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<TestStudioPage />)
  fireEvent.click(screen.getByRole('button', { name: 'API 自动化' }))
  await screen.findByRole('option', { name: 'Payments' })
  fireEvent.change(screen.getByRole('combobox', { name: '关联测试项目' }), { target: { value: 'payments' } })
  await screen.findByRole('option', { name: 'Auth flow · v1' })
  fireEvent.change(screen.getByRole('combobox', { name: '已保存 API 工作流' }), { target: { value: 'apiwf-payments' } })
  fireEvent.click(screen.getByRole('button', { name: '载入版本' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '执行工作流（1 步）' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '执行工作流（1 步）' }))
  const createButton = await screen.findByRole('button', { name: '将失败步骤转为问题记录' })
  fireEvent.click(createButton)
  expect(await screen.findByText(/API step failed · open/)).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: '标记已解决' }))
  expect(await screen.findByText(/API step failed · resolved/)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/api-findings', expect.objectContaining({ method: 'PATCH' }))
})


it('creates an immutable correction request from a failed finding and reruns its saved assertions', async () => {
  const project = { id: 'payments', name: 'Payments' }
  const request = { id: 'request-auth', name: 'Auth request', method: 'POST', url: 'https://api.example.test/auth', headers: [{ name: 'Authorization', value: '••••', redacted: true }, { name: 'content-type', value: 'application/json' }], body: { text: '{\"payment\":1}' } }
  const step = { id: request.id, method: request.method, url: request.url, headers: { Authorization: { $secret: 'api-token' }, 'content-type': 'application/json' }, body: request.body.text, expectedStatus: 201, extract: [{ name: 'authToken', path: '$.token' }], assertions: [{ id: 'status-ok', source: 'status', operator: 'equals', expected: 201 }] }
  let finding: Record<string, unknown> | undefined
  let correction: Record<string, unknown> | undefined
  let runCount = 0
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === '/api/test-studio/state') return jsonResponse({ projects: [project], environments: [], secrets: [], history: [] })
    if (url === '/api/test-studio/api-findings?projectId=payments') return jsonResponse({ findings: finding ? [finding] : [] })
    if (url === '/api/test-studio/api-request-assets?projectId=payments&collectionId=api-payments') return jsonResponse({ assets: [correction ?? { id: request.id, version: 1, request }] })
    if (url.startsWith('/api/test-studio/api-request-assets?') && url.includes('assetId=')) return jsonResponse({ revisions: [{ version: 1, snapshot: { request } }] })
    if (url === '/api/test-studio/api-workflows?projectId=payments') return jsonResponse({ workflows: [{ id: 'apiwf-payments', name: 'Auth flow', version: 1, steps: [step], requestAssetRefs: [{ id: request.id, version: 1 }] }] })
    if (url.startsWith('/api/test-studio/api-workflows?') && url.includes('assetId=')) return jsonResponse({ revisions: [{ version: 1, snapshot: { steps: [step] } }] })
    if (url === '/api/test-studio/api-findings' && init?.method === 'POST') {
      finding = { id: 'api-finding-00000000-0000-4000-8000-000000000001', title: 'Auth assertion failed', description: 'status equals 200', status: 'open', executionId: 'api-run-failed', requestAssetId: request.id, requestAssetVersion: 1, stepIndex: 0, apiWorkflowAssetId: 'apiwf-payments', apiWorkflowAssetVersion: 1 }
      return jsonResponse({ finding }, 201)
    }
    if (url === '/api/test-studio/api-request-assets' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { requests: Array<Record<string, unknown>> }
      const draft = body.requests[0]!
      expect(draft.derivedFromFindingId).toBe(finding?.id)
      expect(draft.derivedFromRequestAssetId).toBe(request.id)
      expect(draft.derivedFromRequestAssetVersion).toBe(1)
      expect(draft.id).not.toBe(request.id)
      correction = { id: String(draft.id), version: 1, request: draft }
      return jsonResponse({ assets: [correction] })
    }
    if (url === '/api/test-studio/workflow' && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { apiAssetId?: string; apiAssetVersion?: number; apiWorkflowAssetId?: string; comparisonOfExecutionId?: string; steps: Array<Record<string, unknown>> }
      runCount += 1
      if (runCount === 1) {
        expect(body.apiWorkflowAssetId).toBe('apiwf-payments')
        return jsonResponse({ run: { id: 'api-run-failed', status: 'failed', message: 'assertion failed', total: 1, passed: 0, failed: 1, durationMs: 20 }, events: [{ type: 'assertion', data: { requestId: request.id, passed: false, actualStatus: 500, durationMs: 20, assertions: [{ id: 'status-ok', passed: false, message: 'status equals 200', actual: 500, expected: 200 }] } }] })
      }
      expect(body.apiAssetId).toBe(correction?.id)
      expect(body.apiAssetVersion).toBe(1)
      expect(body.comparisonOfExecutionId).toBe('api-run-failed')
      expect(body.steps[0]?.id).toBe(correction?.id)
      expect(body.steps[0]?.assertions).toEqual(step.assertions)
      expect(body.steps[0]?.headers).toEqual({ Authorization: { $secret: 'api-token' } })
      expect(body.steps[0]?.body).toBe('{\"payment\":1}')
      expect(body.steps[0]?.expectedStatus).toBe(201)
      expect(body.steps[0]?.extract).toEqual([{ name: 'authToken', path: '$.token' }])
      return jsonResponse({ run: { id: 'api-run-fixed', status: 'passed', message: 'assertion passed', total: 1, passed: 1, failed: 0, durationMs: 14 }, events: [{ type: 'assertion', data: { requestId: correction?.id, passed: true, actualStatus: 200, durationMs: 14, assertions: [{ id: 'status-ok', passed: true, message: 'status equals 200', actual: 200, expected: 200 }] } }] })
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<TestStudioPage />)
  fireEvent.click(screen.getByRole('button', { name: 'API 自动化' }))
  await screen.findByRole('option', { name: 'Payments' })
  fireEvent.change(screen.getByRole('combobox', { name: '关联测试项目' }), { target: { value: 'payments' } })
  await screen.findByRole('option', { name: 'Auth flow · v1' })
  fireEvent.change(screen.getByRole('combobox', { name: '已保存 API 工作流' }), { target: { value: 'apiwf-payments' } })
  fireEvent.click(screen.getByRole('button', { name: '载入版本' }))
  await waitFor(() => expect(screen.getByRole('button', { name: '执行工作流（1 步）' })).toBeEnabled())
  fireEvent.click(screen.getByRole('button', { name: '执行工作流（1 步）' }))
  fireEvent.click(await screen.findByRole('button', { name: '将失败步骤转为问题记录' }))
  await screen.findByText(/Auth assertion failed · open/)
  fireEvent.click(screen.getByRole('button', { name: '生成修正草稿并回归' }))
  await waitFor(() => expect(runCount).toBe(2))
  expect(await screen.findByText(/1\/1 通过 · 14 ms/)).toBeTruthy()
  expect(correction?.id).not.toBe(request.id)
})


it('restores the exact finding request revision as a new independent draft without changing the source asset', async () => {
  const project = { id: 'payments', name: 'Payments' }
  const finding = { id: 'api-finding-00000000-0000-4000-8000-000000000001', title: 'Payment failed', description: 'status assertion failed', status: 'open' as const, executionId: 'run-old', requestAssetId: 'payment-create', requestAssetVersion: 4, stepIndex: 0 }
  const restored = { id: 'api-restore-00000000-0000-4000-8000-000000000002', version: 1, request: { id: 'api-restore-00000000-0000-4000-8000-000000000002', name: 'Create payment（历史恢复草稿）', method: 'POST', url: 'https://api.example.test/payments', headers: [], source: { format: 'har', entryIndex: 0 }, reviewRequired: true, warnings: [] } }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === '/api/test-studio/state') return jsonResponse({ projects: [project], environments: [], secrets: [], history: [] })
    if (url === '/api/test-studio/api-findings?projectId=payments') return jsonResponse({ findings: [finding] })
    if (url === '/api/test-studio/api-request-assets?projectId=payments&collectionId=api-payments') return jsonResponse({ assets: [] })
    if (url === '/api/test-studio/api-workflows?projectId=payments') return jsonResponse({ workflows: [] })
    if (url === '/api/test-studio/api-request-assets/restore' && init?.method === 'POST') {
      expect(JSON.parse(String(init.body))).toEqual({ projectId: 'payments', assetId: 'payment-create', version: 4 })
      return jsonResponse({ asset: restored, restoredFrom: { assetId: 'payment-create', version: 4 } }, 201)
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<TestStudioPage />)
  fireEvent.click(screen.getByRole('button', { name: 'API 自动化' }))
  await screen.findByRole('option', { name: 'Payments' })
  fireEvent.change(screen.getByRole('combobox', { name: '关联测试项目' }), { target: { value: 'payments' } })
  await screen.findByText(/Payment failed · open/)
  fireEvent.click(screen.getByRole('button', { name: '恢复原请求版本为独立草稿' }))
  await screen.findByText(/已从 payment-create v4 恢复为独立草稿/)
  expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/api-request-assets/restore', expect.objectContaining({ method: 'POST' }))
  expect(screen.getByText(/原始资产未修改/)).toBeTruthy()
})


it('restores a historical API workflow with ordered independent request drafts and pinned provenance', async () => {
  const project = { id: 'payments', name: 'Payments' }
  const oldWorkflow = { id: 'apiwf-old', name: 'Checkout', version: 3, steps: [
    { id: 'request-auth', method: 'POST', url: 'https://api.example.test/auth', headers: {}, body: '{"user":"demo"}' },
    { id: 'request-charge', method: 'POST', url: 'https://api.example.test/charge', headers: { Authorization: { $secret: 'token-1' } }, expectedStatus: 201 },
  ], requestAssetRefs: [{ id: 'request-auth', version: 2 }, { id: 'request-charge', version: 5 }] }
  const restoredRequests = [
    { id: 'api-restore-auth', version: 1, request: { id: 'api-restore-auth', name: 'Auth（工作流恢复草稿）', method: 'POST', url: 'https://api.example.test/auth', headers: [], body: { text: '{"user":"demo"}' } } },
    { id: 'api-restore-charge', version: 1, request: { id: 'api-restore-charge', name: 'Charge（工作流恢复草稿）', method: 'POST', url: 'https://api.example.test/charge', headers: [{ name: 'Authorization', value: '{{secret:token-1}}' }], expectedResponse: { status: 201 } } },
  ]
  const restoredWorkflow = { id: 'apiwf-restored', name: 'Checkout（历史恢复草稿）', version: 1, steps: [
    { ...oldWorkflow.steps[0], id: 'api-restore-auth' }, { ...oldWorkflow.steps[1], id: 'api-restore-charge' },
  ], requestAssetRefs: [{ id: 'api-restore-auth', version: 1 }, { id: 'api-restore-charge', version: 1 }] }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === '/api/test-studio/state') return jsonResponse({ projects: [project], environments: [], secrets: [], history: [] })
    if (url === '/api/test-studio/api-request-assets?projectId=payments&collectionId=api-payments') return jsonResponse({ assets: [] })
    if (url === '/api/test-studio/api-workflows?projectId=payments') return jsonResponse({ workflows: [oldWorkflow] })
    if (url === '/api/test-studio/api-workflows?projectId=payments&assetId=apiwf-old') return jsonResponse({ revisions: [{ version: 3, changedAt: '2026-12-12T00:00:00.000Z' }] })
    if (url === '/api/test-studio/api-workflows/restore' && init?.method === 'POST') {
      expect(JSON.parse(String(init.body))).toEqual({ projectId: 'payments', assetId: 'apiwf-old', version: 3 })
      return jsonResponse({ workflow: restoredWorkflow, requestAssets: restoredRequests, restoredFrom: { assetId: 'apiwf-old', version: 3 } }, 201)
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<TestStudioPage />)
  fireEvent.click(screen.getByRole('button', { name: 'API 自动化' }))
  await screen.findByRole('option', { name: 'Payments' })
  fireEvent.change(screen.getByRole('combobox', { name: '关联测试项目' }), { target: { value: 'payments' } })
  await screen.findByRole('option', { name: 'Checkout · v3' })
  fireEvent.change(screen.getByRole('combobox', { name: '已保存 API 工作流' }), { target: { value: 'apiwf-old' } })
  await screen.findByRole('option', { name: 'v3' })
  fireEvent.change(screen.getByRole('combobox', { name: '恢复历史工作流版本' }), { target: { value: '3' } })
  fireEvent.click(screen.getByRole('button', { name: '恢复为独立工作流草稿' }))
  await screen.findByText(/2 个步骤按原顺序保留，2 个请求版本已复制并重新绑定/)
  expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/api-workflows/restore', expect.objectContaining({ method: 'POST' }))
  expect(screen.getByRole('textbox', { name: '工作流名称' })).toHaveValue('Checkout（历史恢复草稿）')
  expect(screen.getByRole('textbox', { name: '高级工作流 JSON' })).toBeTruthy()
})


it('surfaces a missing pinned request revision when historical workflow restoration is rejected', async () => {
  const project = { id: 'payments', name: 'Payments' }
  const workflow = { id: 'apiwf-orphaned', name: 'Orphaned flow', version: 2, steps: [{ id: 'request-gone', method: 'GET', url: 'https://api.example.test/gone' }], requestAssetRefs: [{ id: 'request-gone', version: 7 }] }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === '/api/test-studio/state') return jsonResponse({ projects: [project], environments: [], secrets: [], history: [] })
    if (url === '/api/test-studio/api-request-assets?projectId=payments&collectionId=api-payments') return jsonResponse({ assets: [] })
    if (url === '/api/test-studio/api-workflows?projectId=payments') return jsonResponse({ workflows: [workflow] })
    if (url === '/api/test-studio/api-workflows?projectId=payments&assetId=apiwf-orphaned') return jsonResponse({ revisions: [{ version: 2, changedAt: '2026-12-12T00:00:00.000Z' }] })
    if (url === '/api/test-studio/api-workflows/restore' && init?.method === 'POST') return jsonResponse({ error: 'Missing historical request asset request-gone v7; workflow restoration was not created.' }, 409)
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<TestStudioPage />)
  fireEvent.click(screen.getByRole('button', { name: 'API 自动化' }))
  await screen.findByRole('option', { name: 'Payments' })
  fireEvent.change(screen.getByRole('combobox', { name: '关联测试项目' }), { target: { value: 'payments' } })
  await screen.findByRole('option', { name: 'Orphaned flow · v2' })
  fireEvent.change(screen.getByRole('combobox', { name: '已保存 API 工作流' }), { target: { value: 'apiwf-orphaned' } })
  await screen.findByRole('option', { name: 'v2' })
  fireEvent.change(screen.getByRole('combobox', { name: '恢复历史工作流版本' }), { target: { value: '2' } })
  fireEvent.click(screen.getByRole('button', { name: '恢复为独立工作流草稿' }))
  await screen.findByText(/Missing historical request asset request-gone v7/)
  expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/api-workflows/restore', expect.objectContaining({ method: 'POST' }))
})
