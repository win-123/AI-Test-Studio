import { createServer } from 'node:http'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { executeUiAutomationAsset, startUiAutomationRecording, stopUiAutomationRecording } from '../src/ui-automation-executor.js'
import type { UiAutomationAsset } from '../src/ui-automation.js'

const enabled = process.env.TEST_UI_AUTOMATION_BROWSER === '1'
const servers: Array<ReturnType<typeof createServer>> = []
const workspaces: string[] = []
const recordingIds: string[] = []

async function startServer(handler: (url: URL, response: import('node:http').ServerResponse) => void): Promise<string> {
  const server = createServer((request, response) => {
    handler(new URL(request.url ?? '/', 'http://127.0.0.1'), response)
  })
  servers.push(server)
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Local fixture server did not bind a TCP port.')
  return `http://127.0.0.1:${address.port}`
}

function asset(steps: UiAutomationAsset['steps']): UiAutomationAsset {
  const now = new Date().toISOString()
  return {
    assetId: 'ui-fixture-asset', id: 'ui-fixture-asset-v1', projectId: 'project-fixture',
    scenarioId: 'scenario-fixture', scenarioVersion: 1, name: 'Local fixture sign-in',
    version: 1, reviewStatus: 'approved', source: 'manual', steps, createdAt: now, updatedAt: now,
  }
}

afterEach(async () => {
  await Promise.all(recordingIds.splice(0).map(id => stopUiAutomationRecording(id).catch(() => undefined)))
  await Promise.all(servers.splice(0).map(server => new Promise<void>(resolve => server.close(() => resolve()))))
  await Promise.all(workspaces.splice(0).map(path => rm(path, { recursive: true, force: true })))
})

describe('visible browser action recorder', () => {
  it.skipIf(!enabled)('captures semantic actions without recording password values', async () => {
    const origin = await startServer((_url, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<!doctype html><html><body>
        <form><label>Email <input type="email" aria-label="Email"></label>
        <label>Password <input type="password" aria-label="Password"></label>
        <label>验证码 <input type="text" name="verification"></label>
        <button type="button">Sign in</button></form></body></html>`)
    })
    const session = await startUiAutomationRecording({
      allowedOrigins: [origin], allowHttp: true, allowPrivateNetwork: true, startUrl: origin + '/login',
      headless: true, captureTextValues: false,
    })
    recordingIds.push(session.recordingId)
    await session.page.getByLabel('Email').fill('person@example.test')
    await session.page.getByLabel('Password').fill('never-persist-this-password')
    await session.page.getByLabel('验证码').fill('654321')
    await session.page.getByRole('button', { name: 'Sign in' }).click()
    await session.page.waitForTimeout(100)
    const result = await stopUiAutomationRecording(session.recordingId)
    recordingIds.splice(recordingIds.indexOf(session.recordingId), 1)
    expect(result.steps.map(step => step.kind)).toEqual(['navigate', 'fill', 'click', 'screenshot'])
    expect(result.steps.find(step => step.kind === 'fill')).toMatchObject({ value: '' })
    expect(JSON.stringify(result.steps)).not.toContain('never-persist-this-password')
    expect(JSON.stringify(result.steps)).not.toContain('Password')
    expect(JSON.stringify(result.steps)).not.toContain('654321')
    expect(JSON.stringify(result.steps)).not.toContain('验证码')
  })
})

describe('local Playwright executor integration', () => {
  it.skipIf(!enabled)('executes a local sign-in fixture and writes masked screenshot evidence', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'ai-test-studio-ui-'))
    workspaces.push(workspaceRoot)
    const origin = await startServer((_url, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end(`<!doctype html><html><body>
        <form><label>Email <input type="email" aria-label="Email"></label>
        <label>Password <input type="password" aria-label="Password"></label>
        <button type="button" onclick="document.querySelector('#result').textContent='Welcome'">Sign in</button></form>
        <h1 id="result"></h1></body></html>`)
    })
    const steps: UiAutomationAsset['steps'] = [
      { id: 'navigate', kind: 'navigate', title: 'Open fixture', url: origin + '/login' },
      { id: 'email', kind: 'fill', title: 'Fill email', locator: { strategy: 'label', value: 'Email' }, value: 'tester@example.test' },
      { id: 'password', kind: 'fill', title: 'Fill password', locator: { strategy: 'label', value: 'Password' }, secretRef: 's-fixture' },
      { id: 'submit', kind: 'click', title: 'Submit sign-in', locator: { strategy: 'role', role: 'button', value: 'Sign in' } },
      { id: 'assert', kind: 'assert', title: 'Verify result', locator: { strategy: 'css', value: '#result' }, assertion: { operator: 'text_equals', expected: 'Welcome' } },
      { id: 'screenshot', kind: 'screenshot', title: 'Capture result' },
    ]
    const result = await executeUiAutomationAsset(asset(steps), {
      workspaceRoot, allowedOrigins: [origin], allowHttp: true, allowPrivateNetwork: true, captureTrace: true, resolveSecret: async reference => reference === 's-fixture' ? 'fixture-only-secret' : Promise.reject(new Error('Unknown fixture secret.')), signal: new AbortController().signal,
    })
    expect(result.status).toBe('passed')
    expect(result.passed).toBe(6)
    expect(result.failed).toBe(0)
    expect(result.evidence.filter(item => item.kind === 'screenshot')).toHaveLength(1)
    expect(result.evidence.some(item => item.kind === 'trace')).toBe(false)
    expect(result.events).toContainEqual({ type: 'trace_omitted', reason: 'secret_reference_present' })
    const screenshotEvidence = result.evidence.find(item => item.kind === 'screenshot')!
    expect(screenshotEvidence.path).toContain('.ai-test-studio/artifacts/ui/')
    const screenshot = await readFile(join(workspaceRoot, screenshotEvidence.path))
    expect(screenshot.byteLength).toBeGreaterThan(0)
    const traceEvidence = result.evidence.find(item => item.kind === 'trace')!
    const trace = await readFile(join(workspaceRoot, traceEvidence.path))
    expect(trace.subarray(0, 2).toString()).toBe('PK')
  })

  it.skipIf(!enabled)('keeps trace capture available when no secret references are used', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'ai-test-studio-ui-trace-'))
    workspaces.push(workspaceRoot)
    const origin = await startServer((_url, response) => {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
      response.end('<!doctype html><html><body><h1>Trace-safe fixture</h1></body></html>')
    })
    const result = await executeUiAutomationAsset(asset([
      { id: 'navigate', kind: 'navigate', title: 'Open fixture', url: origin + '/trace' },
    ]), {
      workspaceRoot, allowedOrigins: [origin], allowHttp: true, allowPrivateNetwork: true,
      captureTrace: true, signal: new AbortController().signal,
    })
    expect(result.status).toBe('passed')
    expect(result.evidence.some(item => item.kind === 'trace')).toBe(true)
    expect(result.events.some(event => event.type === 'trace_omitted')).toBe(false)
  })

  it.skipIf(!enabled)('blocks a redirect to an origin outside the allowlist', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'ai-test-studio-ui-redirect-'))
    workspaces.push(workspaceRoot)
    const outside = await startServer((_url, response) => {
      response.writeHead(200, { 'content-type': 'text/html' })
      response.end('<h1>outside origin</h1>')
    })
    const origin = await startServer((_url, response) => {
      response.writeHead(302, { location: outside })
      response.end()
    })
    const result = await executeUiAutomationAsset(asset([
      { id: 'redirect', kind: 'navigate', title: 'Attempt external redirect', url: origin + '/redirect' },
    ]), {
      workspaceRoot, allowedOrigins: [origin], allowHttp: true, allowPrivateNetwork: true, signal: new AbortController().signal,
    })
    expect(result.status).toBe('failed')
    expect(result.failed).toBe(1)
  })
})
