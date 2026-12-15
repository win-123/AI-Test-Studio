import { randomUUID } from 'node:crypto'
import { lookup } from 'node:dns/promises'
import { isIP } from 'node:net'
import { access, mkdir, realpath } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { chromium } from 'playwright'
import type { Locator, Page } from 'playwright'
import type { UiAutomationAsset, UiAutomationStep } from './ui-automation.js'

export const UI_AUTOMATION_EXECUTOR_ID = 'playwright' as const
export const UI_AUTOMATION_EXECUTOR_VERSION = '1.61.1'

export interface UiAutomationExecutorOptions {
  /** Caller-generated identifier so a separate Host request can cancel this run. */
  runId?: string
  workspaceRoot: string
  allowedOrigins: string[]
  allowHttp?: boolean
  allowPrivateNetwork?: boolean
  signal: AbortSignal
  resolveSecret?: (reference: string) => Promise<string>
  captureTrace?: boolean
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

export function isPrivateUiAutomationIpAddress(address: string): boolean {
  const version = isIP(address)
  if (version === 4) {
    const octets = address.split('.').map(Number)
    if (octets.length !== 4 || octets.some(value => !Number.isInteger(value) || value < 0 || value > 255)) return true
    const value = (((octets[0]! * 256 + octets[1]!) * 256 + octets[2]!) * 256 + octets[3]!) >>> 0
    const inRange = (network: string, prefix: number) => {
      const parts = network.split('.').map(Number)
      const base = (((parts[0]! * 256 + parts[1]!) * 256 + parts[2]!) * 256 + parts[3]!) >>> 0
      const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0
      return (value & mask) === (base & mask)
    }
    return [
      ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
      ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
      ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24],
      ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
    ].some(([network, prefix]) => inRange(String(network), Number(prefix)))
  }
  if (version === 6) {
    const normalized = address.toLowerCase().split('%')[0] ?? ''
    if (normalized.startsWith('::ffff:')) {
      const mapped = normalized.slice('::ffff:'.length)
      if (isIP(mapped) === 4) return isPrivateUiAutomationIpAddress(mapped)
      const groups = mapped.split(':')
      if (groups.length === 2 && groups.every(group => /^[0-9a-f]{1,4}$/.test(group))) {
        const high = Number.parseInt(groups[0]!, 16)
        const low = Number.parseInt(groups[1]!, 16)
        const ipv4 = [high >> 8, high & 255, low >> 8, low & 255].join('.')
        return isPrivateUiAutomationIpAddress(ipv4)
      }
      return true
    }
    if (normalized === '::' || normalized === '::1' || normalized.startsWith('fc') || normalized.startsWith('fd')
      || /^fe[89ab]/.test(normalized) || normalized.startsWith('ff') || normalized.startsWith('2002:')
      || normalized.startsWith('2001:db8:')) return true
    const firstGroup = Number.parseInt(normalized.split(':')[0] || '0', 16)
    if (!Number.isFinite(firstGroup) || firstGroup < 0x2000 || firstGroup > 0x3fff) return true
    const groups = normalized.split(':')
    if (firstGroup === 0x2001) {
      const secondGroup = Number.parseInt(groups[1] || '0', 16)
      if (secondGroup <= 0x01ff) return true
    }
    return false
  }
  return true
}

/**
 * Checks the exact allowlist and resolves DNS before a browser request is
 * continued. This blocks common private/reserved-address SSRF paths by default.
 * The browser performs its own DNS resolution, so deployments must still use
 * an OS/network egress firewall when DNS rebinding is in the threat model.
 */
export async function isAllowedUiAutomationRequestUrl(
  value: string,
  allowedOrigins: string[],
  allowHttp = false,
  allowPrivateNetwork = false,
): Promise<boolean> {
  if (!isAllowedUiAutomationUrl(value, allowedOrigins, allowHttp)) return false
  let hostname: string
  try { hostname = new URL(value).hostname.replace(/^\[|\]$/g, '') } catch { return false }
  if (isIP(hostname)) return allowPrivateNetwork || !isPrivateUiAutomationIpAddress(hostname)
  if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) {
    return allowPrivateNetwork
  }
  try {
    const records = await lookup(hostname, { all: true, verbatim: true })
    return records.length > 0 && (allowPrivateNetwork || records.every(record => !isPrivateUiAutomationIpAddress(record.address)))
  } catch {
    return false
  }
}

function safeMessage(error: unknown, redactions: string[] = []): string {
  const message = error instanceof Error ? error.message : 'UI automation step failed.'
  const withoutSecrets = redactions.reduce((current, secret) => secret ? current.split(secret).join('[REDACTED]') : current, message)
  return withoutSecrets
    .replace(/(https?:\/\/[^\s?#]+)[?#][^\s]*/g, '$1?[REDACTED]')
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
      return page.getByRole(role as Parameters<Page['getByRole']>[0], { name: value, ...(exact !== undefined ? { exact } : {}) })
    case 'label': return page.getByLabel(value, exact !== undefined ? { exact } : {})
    case 'placeholder': return page.getByPlaceholder(value, exact !== undefined ? { exact } : {})
    case 'text': return page.getByText(value, exact !== undefined ? { exact } : {})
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


export interface UiAutomationRecordingOptions {
  allowedOrigins: string[]
  allowHttp?: boolean
  allowPrivateNetwork?: boolean
  startUrl: string
  headless?: boolean
  captureTextValues?: boolean
  onStopped?: (recordingId: string) => void
}

interface RecordedUiAction {
  kind: 'click' | 'fill' | 'select' | 'check' | 'uncheck'
  locator: { strategy: 'role' | 'label' | 'placeholder' | 'test_id' | 'css'; value: string; role?: string; exact?: boolean }
  value?: string
  sensitive?: boolean
}

interface ActiveUiRecording {
  browser: Awaited<ReturnType<typeof chromium.launch>>
  page: Page
  startedAt: number
  actions: Array<RecordedUiAction | { kind: 'navigate'; url: string }>
  warnings: string[]
  allowedOrigins: string[]
  allowHttp: boolean
  allowPrivateNetwork: boolean
  onStopped?: (recordingId: string) => void
  timer?: ReturnType<typeof setTimeout>
}

const activeRecordings = new Map<string, ActiveUiRecording>()
const MAX_ACTIVE_RECORDINGS = 1
const MAX_RECORDING_DURATION_MS = 15 * 60_000
const MAX_RECORDED_ACTIONS = 500

export function sanitizeRecordedUiUrl(value: string): string {
  try {
    const url = new URL(value)
    url.search = ''
    url.hash = ''
    return url.toString()
  } catch { return '' }
}

/**
 * Opens a visible local Chromium window and records semantic browser actions.
 * Text values are excluded by default; sensitive fields are never captured.
 */
export async function startUiAutomationRecording(options: UiAutomationRecordingOptions): Promise<{ recordingId: string; startedAt: string; page: Page }> {
  if (activeRecordings.size >= MAX_ACTIVE_RECORDINGS) throw new Error('A UI recording session is already active.')
  if (!isAllowedUiAutomationUrl(options.startUrl, options.allowedOrigins, options.allowHttp)) {
    throw new Error('Recording start URL is not in the explicit origin allowlist.')
  }
  const browser = await chromium.launch({ headless: options.headless ?? false, timeout: 30_000 })
  let recordingId: string | undefined
  try {
    const context = await browser.newContext({ acceptDownloads: false, serviceWorkers: 'block', ignoreHTTPSErrors: false })
    const page = await context.newPage()
    recordingId = 'uirc-' + randomUUID()
    const safeStartUrl = sanitizeRecordedUiUrl(options.startUrl)
    const session: ActiveUiRecording = {
      browser, page, startedAt: Date.now(),
      actions: [{ kind: 'navigate', url: safeStartUrl }],
      warnings: safeStartUrl !== options.startUrl ? ['录制的 URL 已移除查询参数和片段；如测试需要这些参数，请在步骤编辑器中手动补充。'] : [],
      allowedOrigins: options.allowedOrigins, allowHttp: options.allowHttp ?? false, allowPrivateNetwork: options.allowPrivateNetwork ?? false,
      ...(options.onStopped ? { onStopped: options.onStopped } : {}),
    }
    activeRecordings.set(recordingId, session)
    await context.route('**/*', async route => {
      if (await isAllowedUiAutomationRequestUrl(route.request().url(), session.allowedOrigins, session.allowHttp, session.allowPrivateNetwork)) await route.continue()
      else await route.abort('blockedbyclient')
    })
    await context.routeWebSocket('**/*', async socket => {
      if (await isAllowedUiAutomationRequestUrl(socket.url(), session.allowedOrigins, session.allowHttp, session.allowPrivateNetwork)) await socket.connectToServer()
      else socket.close({ code: 1008, reason: 'WebSocket origin is not allowed.' })
    })
    page.on('framenavigated', frame => {
      if (frame !== page.mainFrame()) return
      const url = frame.url()
      if (!url || !isAllowedUiAutomationUrl(url, session.allowedOrigins, session.allowHttp)) return
      const safeUrl = sanitizeRecordedUiUrl(url)
      if (!safeUrl) return
      if (safeUrl !== url && !session.warnings.some(item => item.includes('查询参数和片段'))) session.warnings.push('录制的 URL 已移除查询参数和片段；如测试需要这些参数，请在步骤编辑器中手动补充。')
      const previous = session.actions.at(-1)
      if (previous?.kind === 'navigate' && previous.url === safeUrl) return
      if (session.actions.length < MAX_RECORDED_ACTIONS) session.actions.push({ kind: 'navigate', url: safeUrl })
    })
    await page.exposeBinding('__dshRecordUiAction', (_source, payload: unknown) => {
      if (session.actions.length >= MAX_RECORDED_ACTIONS) return
      if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return
      const value = payload as Record<string, unknown>
      if (!['click', 'fill', 'select', 'check', 'uncheck'].includes(String(value.kind))) return
      const locator = value.locator
      if (!locator || typeof locator !== 'object' || Array.isArray(locator)) return
      const item = locator as Record<string, unknown>
      if (typeof item.strategy !== 'string' || typeof item.value !== 'string' || !item.value || item.value.length > 2048) return
      const strategy = item.strategy
      if (!['role', 'label', 'placeholder', 'test_id', 'css'].includes(strategy)) return
      const action: RecordedUiAction = {
        kind: value.kind as RecordedUiAction['kind'],
        locator: {
          strategy: strategy as RecordedUiAction['locator']['strategy'],
          value: item.value,
          ...(typeof item.role === 'string' ? { role: item.role.slice(0, 80) } : {}),
          ...(typeof item.exact === 'boolean' ? { exact: item.exact } : {}),
        },
      }
      if (action.kind === 'fill' || action.kind === 'select') {
        if (value.sensitive === true) {
          action.sensitive = true
          session.warnings.push('检测到密码、验证码或其他敏感字段：已跳过该字段的值，请在编辑器中绑定 secretRef。')
        } else if (options.captureTextValues === true && typeof value.value === 'string') {
          action.value = value.value.slice(0, 16_384)
        } else {
          action.value = ''
        }
      }
      session.actions.push(action)
    })
    await page.addInitScript((captureValues: boolean) => {
      const identify = (element: Element): Record<string, unknown> | null => {
        const el = element as HTMLInputElement
        const type = (el.getAttribute('type') || '').toLowerCase()
        const metadata = [type, el.name, el.id, el.labels?.[0]?.textContent, el.getAttribute('autocomplete'), el.getAttribute('aria-label'), el.getAttribute('placeholder')].join(' ')
        const sensitive = /password|one-time-code|otp|token|secret|authorization|verification|authcode|card|cvv|security code|密码|口令|验证码|动态码|令牌|密钥|安全码/i.test(metadata)
        if (sensitive) return { sensitive: true, locator: { strategy: 'label', value: el.labels?.[0]?.textContent?.trim() || el.getAttribute('aria-label') || el.name || el.id || 'Sensitive field' } }
        const testId = el.getAttribute('data-testid')
        if (testId) return { locator: { strategy: 'test_id', value: testId } }
        const label = el.labels?.[0]?.textContent?.trim()
        if (label) return { locator: { strategy: 'label', value: label } }
        const placeholder = el.getAttribute('placeholder')
        if (placeholder) return { locator: { strategy: 'placeholder', value: placeholder } }
        const aria = el.getAttribute('aria-label')
        if (aria) return { locator: { strategy: 'role', role: el.tagName === 'TEXTAREA' ? 'textbox' : el.type === 'checkbox' ? 'checkbox' : 'textbox', value: aria } }
        if (el.id && /^[a-zA-Z][\w-]{0,63}$/.test(el.id)) return { locator: { strategy: 'css', value: '#' + CSS.escape(el.id) } }
        return null
      }
      const send = (kind: string, target: Element, value?: string) => {
        const found = identify(target)
        if (!found || !found.locator) return
        const detail = found as { sensitive?: boolean; locator: Record<string, unknown> }
        void (window as unknown as { __dshRecordUiAction?: (payload: unknown) => Promise<void> }).__dshRecordUiAction?.({
          kind, locator: detail.locator, sensitive: detail.sensitive === true,
          ...(captureValues && value !== undefined && detail.sensitive !== true ? { value } : {}),
        })
      }
      document.addEventListener('click', event => {
        const target = (event.target as Element | null)?.closest('button,a,[role="button"],input[type="submit"],input[type="button"]')
        if (target) {
          const testId = target.getAttribute('data-testid')
          const label = target.getAttribute('aria-label') || target.textContent?.trim()
          const role = target.tagName === 'A' ? 'link' : 'button'
          if (testId) send('click', target)
          else if (label) void (window as unknown as { __dshRecordUiAction?: (payload: unknown) => Promise<void> }).__dshRecordUiAction?.({ kind: 'click', locator: { strategy: 'role', role, value: label.slice(0, 200), exact: true } })
        }
      }, true)
      document.addEventListener('change', event => {
        const target = event.target as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | null
        if (!target) return
        if (target instanceof HTMLSelectElement) send('select', target, target.value)
        else if (target instanceof HTMLInputElement && (target.type === 'checkbox' || target.type === 'radio')) send(target.checked ? 'check' : 'uncheck', target)
        else if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) send('fill', target, target.value)
      }, true)
    }, options.captureTextValues === true)
    await page.goto(options.startUrl, { waitUntil: 'domcontentloaded', timeout: 30_000 })
    const timer = setTimeout(() => { void stopUiAutomationRecording(recordingId!).catch(() => undefined) }, MAX_RECORDING_DURATION_MS)
    session.timer = timer
    browser.on('disconnected', () => {
      if (!activeRecordings.has(recordingId!)) return
      activeRecordings.delete(recordingId!)
      if (session.timer) clearTimeout(session.timer)
      session.onStopped?.(recordingId!)
    })
    return { recordingId, startedAt: new Date(session.startedAt).toISOString(), page }
  } catch (error) {
    if (recordingId) {
      const session = activeRecordings.get(recordingId)
      if (session?.timer) clearTimeout(session.timer)
      activeRecordings.delete(recordingId)
    }
    await browser.close().catch(() => undefined)
    throw error
  }
}


export function buildRecordedUiAutomationSteps(actions: Array<RecordedUiAction | { kind: 'navigate'; url: string }>): UiAutomationStep[] {
  const steps: UiAutomationStep[] = []
  let index = 0
  for (const action of actions) {
    if ('sensitive' in action && action.sensitive) continue
    index += 1
    if (action.kind === 'navigate') {
      steps.push({ id: 'record-' + index, kind: 'navigate', title: '打开页面', url: action.url })
    } else if (action.kind === 'click') {
      steps.push({ id: 'record-' + index, kind: 'click', title: '点击元素', locator: action.locator })
    } else if (action.kind === 'check' || action.kind === 'uncheck') {
      steps.push({ id: 'record-' + index, kind: action.kind, title: action.kind === 'check' ? '勾选选项' : '取消勾选', locator: action.locator })
    } else {
      steps.push({ id: 'record-' + index, kind: action.kind, title: action.kind === 'fill' ? '填写字段' : '选择选项', locator: action.locator, value: action.value ?? '' })
    }
  }
  steps.push({ id: 'record-' + (index + 1), kind: 'screenshot', title: '录制结束截图' })
  return steps
}

export async function stopUiAutomationRecording(recordingId: string): Promise<{ steps: UiAutomationStep[]; warnings: string[]; durationMs: number }> {
  const session = activeRecordings.get(recordingId)
  if (!session) throw new Error('UI recording session was not found or has already stopped.')
  activeRecordings.delete(recordingId)
  if (session.timer) clearTimeout(session.timer)
  session.onStopped?.(recordingId)
  try {
    const steps = buildRecordedUiAutomationSteps(session.actions)
    return { steps, warnings: [...new Set(session.warnings)], durationMs: Date.now() - session.startedAt }
  } finally {
    await session.browser.close().catch(() => undefined)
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
  if (options.runId !== undefined && !/^uir-[a-f0-9-]{36}$/.test(options.runId)) throw new Error('UI automation run id is invalid.')
  if (activeExecutions >= MAX_CONCURRENT_EXECUTIONS) throw new Error('Too many UI automation runs are active. Try again shortly.')
  if (asset.steps.length < 1 || asset.steps.length > 500) throw new Error('UI automation asset must contain 1–500 steps.')
  if (!options.allowedOrigins.length) throw new Error('UI automation is disabled: configure AI_TEST_STUDIO_ALLOWED_ORIGINS in the Desktop Host environment.')
  activeExecutions += 1
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(MAX_EXECUTION_TIMEOUT_MS)])

  const id = options.runId ?? 'uir-' + randomUUID()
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
  let traceStarted = false
  const containsSecretSteps = asset.steps.some(step => Boolean(step.secretRef))

  const emit = (event: Record<string, unknown>, terminal = false) => {
    // Reserve one slot for the terminal summary so long (up to 500-step) runs
    // never lose their final status when the evidence event cap is reached.
    if (events.length < (terminal ? 200 : 199)) events.push(event)
    else if (terminal) { events.pop(); events.push(event) }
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
    if (options.captureTrace === true && !containsSecretSteps) {
      await context.tracing.start({ screenshots: false, snapshots: false, sources: false })
      traceStarted = true
    } else if (options.captureTrace === true && containsSecretSteps) {
      emit({ type: 'trace_omitted', reason: 'secret_reference_present' })
    }
    const page = await context.newPage()
    const timeout = Math.min(MAX_EXECUTION_TIMEOUT_MS, Math.max(1_000, ...asset.steps.map(step => step.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS)))
    page.setDefaultTimeout(Math.min(timeout, MAX_EXECUTION_TIMEOUT_MS))
    await context.route('**/*', async route => {
      if (await isAllowedUiAutomationRequestUrl(route.request().url(), options.allowedOrigins, options.allowHttp, options.allowPrivateNetwork)) {
        await route.continue()
      } else {
        await route.abort('blockedbyclient')
      }
    })
    await context.routeWebSocket('**/*', async socket => {
      if (await isAllowedUiAutomationRequestUrl(socket.url(), options.allowedOrigins, options.allowHttp, options.allowPrivateNetwork)) {
        socket.connectToServer()
      } else {
        socket.close({ code: 1008, reason: 'WebSocket origin is not allowed.' })
      }
    })
    const closeOnAbort = () => { void browser?.close().catch(() => undefined) }
    signal.addEventListener('abort', closeOnAbort, { once: true })
    const mask = page.locator('input[type="password"], input[autocomplete="current-password"], input[autocomplete="new-password"], input[autocomplete="one-time-code"], input[autocomplete="cc-number"], input[autocomplete="cc-csc"], input[name*="password" i], input[name*="token" i], input[name*="secret" i], input[name*="otp" i], input[name*="verification" i], input[name*="authcode" i], input[name*="cvv" i], [aria-label*="password" i], [aria-label*="token" i], [aria-label*="secret" i], [aria-label*="otp" i], [aria-label*="verification" i], [aria-label*="cvv" i], [placeholder*="password" i], [placeholder*="token" i], [placeholder*="secret" i], [placeholder*="otp" i], [placeholder*="verification" i], [placeholder*="cvv" i], [aria-label*="密码" i], [aria-label*="验证码" i], [aria-label*="动态码" i], [aria-label*="口令" i], [aria-label*="令牌" i], [aria-label*="密钥" i], [aria-label*="安全码" i], [placeholder*="密码" i], [placeholder*="验证码" i], [placeholder*="动态码" i], [placeholder*="口令" i], [placeholder*="令牌" i], [placeholder*="密钥" i], [placeholder*="安全码" i], [data-sensitive], [data-private], [data-secret]')
    const secretMasks = asset.steps.flatMap(step => step.secretRef && step.locator ? [getLocator(page, step)] : [])
    // Some OTP / verification inputs expose sensitivity only through their visible
    // wrapping label, not through input attributes. Mask those labels and any
    // nested editable controls as well as the attribute-based selector above.
    const sensitiveLabels = page.locator('label').filter({
      hasText: /password|passcode|one[- ]?time|otp|verification|token|secret|api[_ -]?key|cvv|card number|security code|密码|口令|验证码|动态码|令牌|密钥|安全码/i,
    })
    const sensitiveLabelMask = sensitiveLabels
    const sensitiveLabelControlsMask = sensitiveLabels.locator('input, textarea, [contenteditable="true"]')
    const screenshotMasks = [mask, sensitiveLabelMask, sensitiveLabelControlsMask, ...secretMasks]

    try {
      for (let index = 0; index < asset.steps.length; index += 1) {
        if (signal.aborted) throw new DOMException('Execution cancelled.', 'AbortError')
        const step = asset.steps[index]
        if (!step) throw new Error(`UI automation step is missing at index ${index}.`)
        const stepStarted = Date.now()
        const stepStartedAt = new Date(stepStarted).toISOString()
        const stepTimeout = step.timeoutMs ?? DEFAULT_STEP_TIMEOUT_MS
        emit({ type: 'step_started', stepId: step.id, kind: step.kind, index, startedAt: stepStartedAt })
        try {
          switch (step.kind) {
            case 'navigate':
              if (!step.url || !isAllowedUiAutomationUrl(step.url, options.allowedOrigins, options.allowHttp)) {
                throw new Error('Navigation URL is not in the explicit origin allowlist.')
              }
              await page.goto(step.url, { waitUntil: 'domcontentloaded', timeout: stepTimeout })
              if (!isAllowedUiAutomationUrl(page.url(), options.allowedOrigins, options.allowHttp)) {
                throw new Error('Navigation ended outside the explicit origin allowlist.')
              }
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
              await page.screenshot({ path: filePath, fullPage: true, animations: 'disabled', mask: screenshotMasks })
              evidence.push({ kind: 'screenshot', path: relativeArtifactPath(root, filePath), createdAt: new Date().toISOString() })
              break
            }
          }
          passed += 1
          const completedAt = new Date().toISOString()
          emit({ type: 'step_passed', stepId: step.id, kind: step.kind, index, startedAt: stepStartedAt, completedAt, durationMs: Date.now() - stepStarted })
        } catch (error) {
          const cancelled = signal.aborted || (error instanceof Error && error.name === 'AbortError')
          status = cancelled ? 'cancelled' : 'failed'
          if (!cancelled) failed += 1
          message = safeMessage(error, secretValues)
          const completedAt = new Date().toISOString()
          emit({ type: cancelled ? 'step_cancelled' : 'step_failed', stepId: step.id, kind: step.kind, index, startedAt: stepStartedAt, completedAt, durationMs: Date.now() - stepStarted, message })
          if (!cancelled) {
            try {
              const filePath = resolve(directory, 'failure.png')
              await page.screenshot({ path: filePath, fullPage: true, animations: 'disabled', mask: screenshotMasks, timeout: 5_000 })
              evidence.push({ kind: 'screenshot', path: relativeArtifactPath(root, filePath), createdAt: new Date().toISOString() })
            } catch { /* A failed browser must not hide the original step failure. */ }
          }
          break
        }
      }
    } finally {
      signal.removeEventListener('abort', closeOnAbort)
      if (traceStarted) {
        try {
          const tracePath = resolve(directory, 'trace.zip')
          await context.tracing.stop({ path: tracePath })
          evidence.push({ kind: 'trace', path: relativeArtifactPath(root, tracePath), createdAt: new Date().toISOString() })
        } catch { /* Trace capture is best-effort and must not mask the test result. */ }
        traceStarted = false
      }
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
  emit({ type: 'run_finished', status, startedAt, finishedAt, durationMs: Date.now() - started, total: asset.steps.length, passed, failed, cancelled: status === 'cancelled', evidenceCount: evidence.length, message }, true)
  return {
    id, status, startedAt, finishedAt, durationMs: Date.now() - started,
    total: asset.steps.length, passed, failed, message, evidence, events,
  }
}
