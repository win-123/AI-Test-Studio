import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

const browserHarness = vi.hoisted(() => {
  let rejectWait: ((error: Error) => void) | undefined
  const page = {
    setDefaultTimeout: vi.fn(),
    waitForTimeout: vi.fn(() => new Promise<void>((_resolve, reject) => { rejectWait = reject })),
  }
  const context = {
    route: vi.fn(),
    routeWebSocket: vi.fn(),
    newPage: vi.fn(async () => page),
    close: vi.fn(async () => undefined),
  }
  const browser = {
    newContext: vi.fn(async () => context),
    close: vi.fn(async () => {
      rejectWait?.(new DOMException('Execution cancelled.', 'AbortError'))
    }),
  }
  return { page, context, browser }
})

vi.mock('playwright', () => ({
  chromium: {
    launch: vi.fn(async () => browserHarness.browser),
  },
}))

import { executeUiAutomationAsset } from '../src/ui-automation-executor.js'
import type { UiAutomationAsset } from '../src/ui-automation.js'

describe('Playwright cancellation evidence', () => {
  afterEach(() => vi.clearAllMocks())

  it('records cancellation as a cancelled step, not a failed step, and always emits a terminal summary', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'ai-test-studio-ui-cancel-'))
    const controller = new AbortController()
    const asset = {
      id: 'uiav-cancel-test',
      assetId: 'uia-cancel-test',
      projectId: 'project-cancel-test',
      scenarioId: 'scenario-cancel-test',
      scenarioVersion: 1,
      name: 'Cancellation test',
      version: 1,
      reviewStatus: 'approved',
      source: 'manual',
      steps: [{ id: 'wait-for-page', kind: 'wait', title: 'Wait for page', timeoutMs: 60_000 }],
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    } as UiAutomationAsset

    const execution = executeUiAutomationAsset(asset, {
      runId: 'uir-00000000-0000-4000-8000-000000000001',
      workspaceRoot,
      allowedOrigins: ['https://example.test'],
      signal: controller.signal,
    })
    await vi.waitFor(() => expect(browserHarness.page.waitForTimeout).toHaveBeenCalledTimes(1))
    controller.abort()
    const result = await execution

    expect(result.status).toBe('cancelled')
    expect(result.passed).toBe(0)
    expect(result.failed).toBe(0)
    expect(result.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'step_cancelled', stepId: 'wait-for-page', index: 0, startedAt: expect.any(String), completedAt: expect.any(String), durationMs: expect.any(Number) }),
      expect.objectContaining({ type: 'run_finished', status: 'cancelled', total: 1, passed: 0, failed: 0, cancelled: true, evidenceCount: 0 }),
    ]))
    expect(result.events.some(event => event.type === 'step_failed')).toBe(false)
    await rm(workspaceRoot, { recursive: true, force: true })
  })
})
