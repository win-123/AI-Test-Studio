import { randomUUID } from 'node:crypto'
import { access, mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { chromium } from 'playwright'
import type { Locator, Page } from 'playwright'
import type { UiAutomationAsset, UiAutomationStep } from './ui-automation.js'

export const UI_AUTOMATION_EXECUTOR_ID = 'playwright' as const
export const UI_AUTOMATION_EXECUTOR_VERSION = '1.61.1'

export interface UiAutomationExecutorOptions {
  workspaceRoot: string
  allowedOrigins: string[]
  allowHttp?: boolean
  signal: AbortSignal
  resolveSecret?: (reference: string) => Promise<string>
  onEvent?: (event: Record<string, unknown>) => void
}

export interface UiAutomationExecutionResult {
  id: string
  status: 'passed' | 'failed' | 'cancelled' | 'error'
  startedAt: string
  finishedAt: string
  durationMs: number
  total: number
  passed: number
  failed: number
  message: string
  evidence: Array<{ kind: 'screenshot' | 'trace' | 'log'; path: string; createdAt: string }>
  events: Record<string, unknown>[]
}

export async function getUiAutomationBrowserStatus(): Promise<{ available: boolean; message: string }> {
  try {
    await access(chromium.executablePath())
    return { available: true, message: '本地 Chromium 已就绪。' }
  } catch {
    return { available: false, message: '尚未安装 Chromium。请在 AI-Test-Studio 项目根目录运行：pnpm --filter @deepseek-ai/dsh-client-ui-test-studio exec playwright install chromium' }
  }
}

let activeExecutions = 0
const MAX_CONCURRENT_EXECUTIONS = 2
const DEFAULT_STEP_TIMEOUT_MS = 15_000
const MAX_EXECUTION_TIMEOUT_MS = 10 * 60_000

/** Exact-origin allowlist check shared by navigation and every page request. */
export function isAllowedUiAutomationUrl(value: string, allowedOrigins: string[], allowHttp = false): boolean {
  try {
    const url = new URL(value)
    const protocol = url.protocol === 'wss:' ? 'https:' : url.protocol === 'ws:' ? 'http:' : url.protocol
    if (protocol !== 'https:' && !(allowHttp && protocol === 'http:')) return false
    if (url.username || url.password) return false
    const requestOrigin = protocol + '//' + url.host
    const allowed = new Set(allowedOrigins.flatMap(origin => {
      try {
        const parsed = new URL(origin)
        return (parsed.protocol === 'https:' || (allowHttp && parsed.protocol === 'http:'))
          && !parsed.username && !parsed.password && parsed.pathname === '/' && !parsed.search && !parsed.hash
          ? [parsed.origin] : []
      } catch { return [] }
    }))
    return allowed.has(requestOrigin)
  } catch { return false }
}

function safeMessage(error: unknown, redactions: string[] = []): string {
  const message = error instanceof Error ? error.message : 'UI automation step failed.'
  const withoutSecrets = redactions.reduce((current, secret) => secret.length >= 3 ? current.split(secret).join('[REDACTED]') : current, message)
  return withoutSecrets
    .replace(/https?:\/\/[^\s?]+\?[^\s]*/g, match => match.split('?')[0] + '?[REDACTED]')
    .slice(0, 1200)
}

async function createArtifactDirectory(workspaceRoot: string, runId: string): Promise<{ root: string; directory: string }> {
  const root = await realpath(workspaceRoot)
  const directory = resolve(root, '.ai-test-studio', 'artifacts', 'ui', runId)
  await mkdir(directory, { recursive: true })
  const actual = await realpath(directory)
  const relativePath = relative(root, actual)
  if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) {
    throw new Error('UI automation artifact directory escaped the selected workspace.')
  }
  return { root, directory: actual }
}

function relativeArtifactPath(root: string, filePath: string): string {
  const path = relative(root, filePath)
  if (!path || path.startsWith('..') || isAbsolute(path)) throw new Error('Evidence path escaped the selected workspace.')
  return path.split(sep).join('/')
}

function getLocator(page: Page, step: UiAutomationStep): Locator {
  if (!step.locator) throw new Error('This UI automation step requires a locator.')
  const { strategy, value, role, exact } = step.locator
  switch (strategy) {
    case 'role':
      if (!role) throw new Error('Role locators require an explicit role.')
      return page.getByRole(role as Parameters<Page['getByRole']>[0], { name: value, exact })
    case 'label': return page.getByLabel(value, { exact })
    case 'placeholder': return page.getByPlaceholder(value, { exact })
    case 'text': return page.getByText(value, { exact })
    case 'test_id': return page.getByTestId(value)
    case 'css': return page.locator(value)
  }
}

export function matchesUiAutomationUrlPattern(url: string, pattern: string): boolean {
  let textIndex = 0
  let patternIndex = 0
  let lastStar = -1
  let lastMatch = 0
  while (textIndex < url.length) {
    const token = pattern[patternIndex]
    if (token === url[textIndex]) {
      textIndex += 1
      patternIndex += 1
    } else if (token === '*') {
      lastStar = patternIndex
      lastMatch = textIndex
      patternIndex += 1
    } else if (lastStar >= 0) {
      patternIndex = lastStar + 1
      lastMatch += 1
      textIndex = lastMatch
    } else {
      return false
    }
  }
  while (pattern[patternIndex] === '*') patternIndex += 1
  return patternIndex === pattern.length
}

async function assertStep(page: Page, step: UiAutomationStep, timeoutMs: number): Promise<void> {
  const assertion = step.assertion
  if (!assertion) throw new Error('Assert steps require an assertion definition.')
  if (assertion.operator === 'url_matches') {
    if (!assertion.expected || !matchesUiAutomationUrlPattern(page.url(), assertion.expected)) {
      throw new Error(assertion.message || 'Current URL did not match the expected pattern.')
    }
    return
  }
  const locator = getLocator(page, step)
  const expected = assertion.expected ?? ''
  switch (assertion.operator) {
    case 'visible':
      await locator.waitFor({ state: 'visible', timeout: timeoutMs })
      return
    case 'hidden':
      await locator.waitFor({ state: 'hidden', timeout: timeoutMs })
      return
    case 'enabled':
      await locator.waitFor({ state: 'visible', timeout: timeoutMs })
      if (!await locator.isEnabled()) throw new Error(assertion.message || 'Expected element to be enabled.')
      return
    case 'disabled':
      await locator.waitFor({ state: 'visible', timeout: timeoutMs })
      if (await locator.isEnabled()) throw new Error(assertion.message || 'Expected element to be disabled.')
      return
    case 'text_equals':
      await locator.waitFor({ state: 'visible', timeout: timeoutMs })
      if ((await locator.textContent() ?? '').trim() !== expected) throw new Error(assertion.message || 'Element text did not equal the expected value.')
      return
    case 'text_contains':
      await locator.waitFor({ state: 'visible', timeout: timeoutMs })
      if (!(await locator.textContent() ?? '').includes(expected)) throw new Error(assertion.message || 'Element text did not contain the expected value.')
      return
    case 'value_equals':
      if (await locator.inputValue() !== expected) throw new Error(assertion.message || 'Element value did not equal the expected value.')
      return
  }
}

/**
 * Deterministic local Playwright executor. It runs only in the Host process,
 * rejects every request outside the explicit origin allowlist, and writes
 * evidence beneath the selected workspace.
 */
export async function executeUiAutomationAsset(
  asset: UiAutomationAsset,
  options: UiAutomationExecutorOptions,
): Promise<UiAutomationExecutionResult> {
  if (activeExecutions >= MAX_CONCURRENT_EXECUTIONS) throw new Error('Too many UI automation runs are active. Try again shortly.')
  if (asset.steps.length < 1 || asset.steps.length > 500) throw new Error('UI automation asset must contain 1–500 steps.')
  if (!options.allowedOrigins.length) throw new Error('UI automation is disabled: configure AI_TEST_STUDIO_ALLOWED_ORIGINS in the Desktop Host environment.')
  activeExecutions += 1
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(MAX_EXECUTION_TIMEOUT_MS)])

  const id = 'uir-' + randomUUID()
  const startedAt = new Date().toISOString()
  const started = Date.now()
  const events: Record<string, unknown>[] = []
  const evidence: UiAutomationExecutionResult['evidence'] = []
  const secretValues: string[] = []
  let passed = 0
  let failed = 0
  let status: UiAutomationExecutionResult['status'] = 'passed'
  let message = 'All UI automation steps passed.'
  let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined

  const emit = (event: Record<string, unknown>) => {
    if (events.length < 200) events.push(event)
    try { options.onEvent?.(event) } catch { /* Observers must not break browser execution. */ }
  }

  try {
    if (signal.aborted) throw new DOMException('Execution cancelled.', 'AbortError')
    const { root, directory } = await createArtifactDirectory(options.workspaceRoot, id)
    browser = await chromium.launch({ headless: true, timeout: 30_000 })
    const context = await browser.newContext({
      acceptDownloads: false,
      serviceWorkers: 'block',
      ignoreHTTPSErrors: false,
      viewport: { width: 1440, height: 900 },
    })
    const page = await context.newPage()
    const timeout = Math.min(MAX_EXECUTION_TIMEOUT_MS, Math.max(1_000, ...asset.steps.map(step => step.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS)))
    page.setDefaultTimeout(Math.min(timeout, MAX_EXECUTION_TIMEOUT_MS))
    await context.route('**/*', async route => {
      if (isAllowedUiAutomationUrl(route.request().url(), options.allowedOrigins, options.allowHttp)) {
        await route.continue()
      } else {
        await route.abort('blockedbyclient')
      }
    })
    await context.routeWebSocket('**/*', socket => {
      if (isAllowedUiAutomationUrl(socket.url(), options.allowedOrigins, options.allowHttp)) {
        socket.connectToServer()
      } else {
        socket.close({ code: 1008, reason: 'WebSocket origin is not allowed.' })
      }
    })
    const closeOnAbort = () => { void browser?.close().catch(() => undefined) }
    signal.addEventListener('abort', closeOnAbort, { once: true })
    const mask = page.locator('input[type="password"], input[autocomplete="current-password"], input[autocomplete="new-password"], input[autocomplete="one-time-code"], input[autocomplete="cc-number"], input[autocomplete="cc-csc"], input[name*="password" i], input[name*="token" i], input[name*="secret" i], [aria-label*="password" i], [aria-label*="token" i], [aria-label*="secret" i], [placeholder*="password" i], [placeholder*="token" i], [placeholder*="secret" i], [aria-label*="密码" i], [aria-label*="验证码" i], [aria-label*="令牌" i], [aria-label*="密钥" i], [placeholder*="密码" i], [placeholder*="验证码" i], [placeholder*="令牌" i], [placeholder*="密钥" i], [data-sensitive], [data-private], [data-secret]')

    try {
      for (let index = 0; index < asset.steps.length; index += 1) {
        if (signal.aborted) throw new DOMException('Execution cancelled.', 'AbortError')
        const step = asset.steps[index]
        const stepStarted = Date.now()
        const stepTimeout = step.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS
        emit({ type: 'step_started', stepId: step.id, kind: step.kind, index })
        try {
          switch (step.kind) {
            case 'navigate':
              if (!step.url || !isAllowedUiAutomationUrl(step.url, options.allowedOrigins, options.allowHttp)) {
                throw new Error('Navigation URL is not in the explicit origin allowlist.')
              }
              await page.goto(step.url, { waitUntil: 'domcontentloaded', timeout: stepTimeout })
              break
            case 'click': await getLocator(page, step).click({ timeout: stepTimeout }); break
            case 'fill': {
              const value = step.secretRef
                ? await options.resolveSecret?.(step.secretRef)
                : step.value ?? ''
              if (value === undefined) throw new Error('A secure secret resolver is required for this fill step.')
              if (step.secretRef) secretValues.push(value)
              await getLocator(page, step).fill(value, { timeout: stepTimeout })
              break
            }
            case 'select': await getLocator(page, step).selectOption(step.value ?? '', { timeout: stepTimeout }); break
            case 'check': await getLocator(page, step).check({ timeout: stepTimeout }); break
            case 'uncheck': await getLocator(page, step).uncheck({ timeout: stepTimeout }); break
            case 'wait': await page.waitForTimeout(Math.min(stepTimeout, 120_000)); break
            case 'assert': await assertStep(page, step, stepTimeout); break
            case 'screenshot': {
              const filePath = resolve(directory, `step-${index + 1}.png`)
              await page.screenshot({ path: filePath, fullPage: true, animations: 'disabled', mask: [mask] })
              evidence.push({ kind: 'screenshot', path: relativeArtifactPath(root, filePath), createdAt: new Date().toISOString() })
              break
            }
          }
          passed += 1
          emit({ type: 'step_passed', stepId: step.id, kind: step.kind, durationMs: Date.now() - stepStarted })
        } catch (error) {
          failed += 1
          status = signal.aborted || (error instanceof Error && error.name === 'AbortError') ? 'cancelled' : 'failed'
          message = safeMessage(error, secretValues)
          emit({ type: 'step_failed', stepId: step.id, kind: step.kind, durationMs: Date.now() - stepStarted, message })
          try {
            const filePath = resolve(directory, 'failure.png')
            await page.screenshot({ path: filePath, fullPage: true, animations: 'disabled', mask: [mask], timeout: 5_000 })
            evidence.push({ kind: 'screenshot', path: relativeArtifactPath(root, filePath), createdAt: new Date().toISOString() })
          } catch { /* A failed browser must not hide the original step failure. */ }
          break
        }
      }
    } finally {
      signal.removeEventListener('abort', closeOnAbort)
      await context.close().catch(() => undefined)
    }
  } catch (error) {
    status = signal.aborted || (error instanceof Error && error.name === 'AbortError') ? 'cancelled' : 'error'
    message = safeMessage(error, secretValues)
    emit({ type: status, message })
  } finally {
    await browser?.close().catch(() => undefined)
    activeExecutions = Math.max(0, activeExecutions - 1)
  }

  const finishedAt = new Date().toISOString()
  return {
    id, status, startedAt, finishedAt, durationMs: Date.now() - started,
    total: asset.steps.length, passed, failed, message, evidence, events,
  }
}
