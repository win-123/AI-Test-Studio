// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { TestStudioPage } from '../src/client/TestStudioPage.tsx'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

it('authorizes a Desktop workspace and displays Java call-site source locations from the Host result', async () => {
  const project = { id: 'payments', name: 'Payments', workspacePath: '/work/payments' }
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(input)
    if (url === '/api/test-studio/state') return jsonResponse({ projects: [] })
    if (url === '/api/test-studio/projects') return jsonResponse({ projects: [project] })
    if (url === '/api/test-studio/projects/java-coverage?projectId=payments') return jsonResponse({ reports: [] })
    if (url === '/api/test-studio/projects/java-coverage') {
      expect(init?.method).toBe('POST')
      const body = JSON.parse(String(init?.body)) as { projectId: string; xml: string }
      expect(body.projectId).toBe('payments')
      expect(body.xml).toContain('<report name="payments-runtime">')
      return jsonResponse({ report: {
        id: 'coverage-1', projectId: 'payments', reportName: 'payments-runtime',
        importedAt: '2026-12-11T00:00:00.000Z',
        report: {
          totals: {
            lines: { missed: 1, covered: 1, total: 2, percentage: 50 },
            branches: { missed: 0, covered: 0, total: 0, percentage: null },
            instructions: { missed: 2, covered: 3, total: 5, percentage: 60 },
            methods: { missed: 1, covered: 1, total: 2, percentage: 50 },
            classes: { missed: 0, covered: 1, total: 1, percentage: 100 },
          },
          packages: [],
          uncovered: {
            methods: [{ className: 'com/example/PaymentService', methodName: 'refund', descriptor: '()V' }],
            lines: [{ className: 'com/example/PaymentService', sourceFile: 'PaymentService.java', line: 30 }],
            branches: [],
          },
        },
      } })
    }
    if (url === '/api/test-studio/projects/workspace') {
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({ projectId: 'payments', workspacePath: '/work/payments' })
      return jsonResponse({ project })
    }
    if (url === '/api/test-studio/projects/java-analysis') {
      expect(init?.method).toBe('POST')
      expect(JSON.parse(String(init?.body))).toEqual({
        projectId: 'payments',
        paths: ['src/main/java/PaymentService.java', 'src/main/java/PaymentController.java'],
      })
      return jsonResponse({
        projectId: 'payments',
        parser: { id: 'tree-sitter-java', grammarVersion: '1' },
        files: [{
          path: 'src/main/java/PaymentService.java',
          packageName: 'com.example',
          declarations: [{
            id: 'decl-run', kind: 'methodDeclaration', name: 'run',
            qualifiedName: 'com.example.PaymentService.run', signature: 'run()',
            range: { startLine: 12, endLine: 15 }, annotations: [],
          }],
          callSites: [{
            id: 'call-charge', kind: 'methodInvocation', name: 'charge', receiver: null,
            range: { startLine: 13, endLine: 13 },
          }],
          diagnostics: [],
        }],
        diagnostics: [],
        totalBytes: 128,
        callGraph: {
          nodes: [{
            id: 'decl-run', path: 'src/main/java/PaymentService.java', kind: 'methodDeclaration',
            name: 'run', qualifiedName: 'com.example.PaymentService.run', signature: 'run()',
          }],
          edges: [{
            id: 'call-charge', callSiteId: 'call-charge', sourceId: 'decl-run', targetId: null,
            resolution: 'unresolved', reason: 'external-or-dynamic-receiver',
          }],
          resolvedCount: 0, unresolvedCount: 1, ambiguousCount: 0,
        },
      })
    }
    throw new Error(`Unexpected request: ${url}`)
  })
  vi.stubGlobal('fetch', fetchMock)
  Object.defineProperty(window, '__DSH_DIRECTORY_PICKER__', {
    configurable: true,
    value: { pick: vi.fn(async () => '/work/payments') },
  })

  render(<TestStudioPage {...({} as never)} />)
  fireEvent.click(screen.getByRole('button', { name: 'Java 白盒' }))

  await screen.findByRole('option', { name: 'Payments' })
  fireEvent.click(screen.getByRole('button', { name: '选择 / 重新授权工作区' }))
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
    '/api/test-studio/projects/workspace', expect.any(Object),
  ))
  expect(await screen.findByText('工作区已由 Desktop 原生目录选择器授权。')).toBeTruthy()

  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'src/main/java/PaymentService.java\nsrc/main/java/PaymentController.java' },
  })
  fireEvent.click(screen.getByRole('button', { name: '分析源码并生成调用图' }))

  expect(await screen.findByText('com.example.PaymentService.run')).toBeTruthy()
  expect(screen.getByText(/src\/main\/java\/PaymentService\.java:13/)).toBeTruthy()
  expect(screen.getByText(/external-or-dynamic-receiver/)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/projects/java-analysis', expect.any(Object))

  const jacocoFile = new File(['<report name="payments-runtime"></report>'], 'jacoco.xml', { type: 'application/xml' })
  fireEvent.change(screen.getByLabelText('导入 JaCoCo XML（最大 20 MiB）'), { target: { files: [jacocoFile] } })
  expect(await screen.findByText('50.0%')).toBeTruthy()
  expect(screen.getByText(/com\.example\.PaymentService · refund/)).toBeTruthy()
  expect(fetchMock).toHaveBeenCalledWith('/api/test-studio/projects/java-coverage', expect.any(Object))
})
