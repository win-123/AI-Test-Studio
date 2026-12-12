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
