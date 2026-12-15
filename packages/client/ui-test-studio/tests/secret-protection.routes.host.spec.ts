import { constants as fsConstants } from 'node:fs'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage, { storageBackendServiceKey } from '@deepseek-ai/dsh-storage'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply as applyTestStudio } from '../src/index.js'
import { apiTestStudioDomain } from '../src/domain-store.js'

const { replayHttpRequestMock } = vi.hoisted(() => ({
  replayHttpRequestMock: vi.fn(),
}))

const { uiAutomationExecutionMock } = vi.hoisted(() => ({
  uiAutomationExecutionMock: vi.fn(),
}))

vi.mock('../src/ui-automation-executor.js', async importOriginal => ({
  ...await importOriginal<typeof import('../src/ui-automation-executor.js')>(),
  executeUiAutomationAsset: uiAutomationExecutionMock,
}))

vi.mock('@ai-test-studio/api-replay', async importOriginal => ({
  ...await importOriginal<typeof import('@ai-test-studio/api-replay')>(),
  replayHttpRequest: replayHttpRequestMock,
  ApiReplayExecutor: class {
    constructor(private readonly options: {
      resolveSecret(reference: string, input: unknown): Promise<string>
    }) {}
    validate() { return Promise.resolve({ valid: true, issues: [] }) }
    prepare(input: unknown) { return Promise.resolve(input) }
    async *execute(input: { executionId: string }) {
      const secret = await this.options.resolveSecret('workflow-secret', input)
      yield {
        executionId: input.executionId, sequence: 0, timestamp: new Date(0).toISOString(),
        type: 'assertion', message: 'API response received',
        data: { responseBody: JSON.stringify({ echoed: secret }), responseHeaders: { 'x-echoed-credential': secret } },
      }
      yield {
        executionId: input.executionId, sequence: 1, timestamp: new Date(0).toISOString(),
        type: 'finished', status: 'passed', message: `Completed with ${secret}`,
        data: { total: 1, passed: 1, failed: 0 },
      }
    }
  },
}))

interface CredentialRecord {
  readonly kind: 'api-key'
  readonly key: string
}

const contexts: Context[] = []
const roots: string[] = []
const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function mountedRoutes(storageRoot?: string) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)

  const root = storageRoot ?? await mkdtemp(join(tmpdir(), 'ai-test-studio-route-race-'))
  if (!storageRoot) roots.push(root)
  const backend = new JsonStorageBackend(root)
  const unregisterBackend = ctx.storage.backend.register('json', backend)
  const unregisterBackendService = ctx.provide(storageBackendServiceKey('json'), backend)
  const domains = new DomainFacility(ctx, { backend: 'json' })
  const unmountDomain = ctx.storage.mount('domain', domains)
  const unregisterDomain = ctx.provide('storageDomain', domains)

  const records = new Map<string, CredentialRecord>()
  let failCredentialReads = false
  const credentials = {
    readRecord: async (key: string) => {
      if (failCredentialReads) throw new Error('credential vault unavailable')
      return records.get(key)
    },
    modifyRecord: async (key: string, mutate: (current: CredentialRecord | undefined) => Promise<CredentialRecord | undefined>) => {
      const next = await mutate(records.get(key))
      if (next === undefined) records.delete(key)
      else records.set(key, next)
    },
  }
  const unregisterCredentials = ctx.provide('credentials', credentials as never)
  const unregisterAgents = ctx.provide('agents', {} as never)

  const connectionFiber = ctx.plugin(pluginCtx => {
    new ConnectionAuthentication(pluginCtx)
    new HostConnectionService(pluginCtx, [])
  })
  await connectionFiber.await()
  const connection = ctx.connection as HostConnectionService

  const studioFiber = ctx.plugin({
    name: 'ai-test-studio-route-race-test',
    inject: ['connection', 'credentials', 'storageDomain', 'agents'],
    apply: applyTestStudio,
  })
  await studioFiber.await()

  let stopped = false
  const shutdown = async () => {
    if (stopped) return
    stopped = true
    await studioFiber.dispose()
    await connectionFiber.dispose()
    unmountDomain()
    unregisterDomain()
    await domains.closeAll()
    unregisterBackend()
    unregisterBackendService()
    await backend.close()
    unregisterCredentials()
    unregisterAgents()
  }
  cleanups.push(shutdown)

  const shared = connection.createSharedFetchHandler('/api')
  async function call(path: string, body?: unknown, method = 'POST'): Promise<Response> {
    return shared.fetch(new Request(`http://host${path}`, {
      method,
      ...(body === undefined ? {} : {
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    }), connection.browserPeer)
  }
  return {
    call,
    workspaceRoot: root,
    shutdown,
    async seedUiAutomationRun(id: string, value: unknown) {
      const domain = await domains.open(apiTestStudioDomain)
      await domain.table('ui_automation_runs').put(id, value as never)
    },
    async seedApiExecution(id: string, value: unknown) {
      const domain = await domains.open(apiTestStudioDomain)
      await domain.table('executions').put(id, value as never)
    },
    failCredentialReads(value: boolean) { failCredentialReads = value },
  }
}


async function createProjectAndApprovedUiScenario(call: (path: string, body?: unknown, method?: string) => Promise<Response>) {
  const project = await call('/api/test-studio/projects', { id: 'secret-race-project', name: 'Secret race project' })
  expect(project.status).toBe(200)
  const scenario = await call('/api/test-studio/scenarios', {
    id: 'secret-race-ui-scenario',
    projectId: 'secret-race-project',
    title: 'Secret race UI scenario',
    scenarioType: 'ui',
    steps: [{ id: 'open-page', kind: 'navigate', title: 'Open page', target: 'https://example.test' }],
  })
  expect(scenario.status).toBe(200)
  const reviewed = await call('/api/test-studio/scenarios/review', {
    id: 'secret-race-ui-scenario',
    expectedVersion: 1,
    reviewStatus: 'approved',
  })
  expect(reviewed.status).toBe(200)
}

describe('Secret-reference mutation HTTP routes', () => {
  it('keeps the unified report center available when one project UI run record is corrupt', async () => {
    const host = await mountedRoutes()
    const { call, seedUiAutomationRun } = host
    expect((await call('/api/test-studio/projects', { id: 'report-corrupt-project', name: 'Report project' })).status).toBe(200)
    expect((await call('/api/test-studio/projects', { id: 'report-other-project', name: 'Other project' })).status).toBe(200)
    await seedUiAutomationRun('broken-report-run', {
      id: 'broken-report-run',
      projectId: 'report-corrupt-project',
      status: 'passed',
      startedAt: new Date().toISOString(),
      // Deliberately omit the required run fields to model a damaged persisted record.
    })
    await seedUiAutomationRun('other-broken-report-run', {
      id: 'other-broken-report-run',
      projectId: 'report-other-project',
      status: 'failed',
    })

    const response = await call('/api/test-studio/reports?projectId=report-corrupt-project', undefined, 'GET')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      reports: [],
      skippedCorruptUiRuns: 1,
      availableCategories: ['ui', 'api', 'performance'],
    })
  })

  it('isolates corrupt API and performance records and paginates the unified report list', async () => {
    const host = await mountedRoutes()
    const { call, workspaceRoot, seedApiExecution } = host
    const workspace = join(workspaceRoot, 'report-workspace')
    await mkdir(workspace, { recursive: true })
    expect((await call('/api/test-studio/projects', { id: 'report-mixed-project', name: 'Mixed report project' })).status).toBe(200)
    expect((await call('/api/test-studio/projects/workspace', { projectId: 'report-mixed-project', workspacePath: workspace })).status).toBe(200)
    await seedApiExecution('broken-api-report-run', {
      id: 'broken-api-report-run',
      projectId: 'report-mixed-project',
      status: 'passed',
    })
    const performanceDirectory = join(workspace, '.ai-test-studio', 'artifacts', 'performance', 'report-run-00000001')
    await mkdir(performanceDirectory, { recursive: true })
    await writeFile(join(performanceDirectory, 'report.json'), JSON.stringify({
      schemaVersion: 1,
      projectId: 'report-mixed-project',
      run: { id: 'broken-performance-run', status: 'passed', startedAt: new Date().toISOString() },
    }), 'utf8')

    const response = await call('/api/test-studio/reports?projectId=report-mixed-project&offset=0&limit=1', undefined, 'GET')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      reports: [],
      total: 0,
      offset: 0,
      limit: 1,
      hasMore: false,
      skippedCorruptApiRuns: 1,
      skippedCorruptPerformanceReports: 1,
    })
    expect((await call('/api/test-studio/reports?projectId=report-mixed-project&offset=-1', undefined, 'GET')).status).toBe(400)
    expect((await call('/api/test-studio/reports?projectId=report-mixed-project&limit=101', undefined, 'GET')).status).toBe(400)
  })

  it('restores UI automation history, immutable snapshot and evidence after Host restart', async () => {
    const firstHost = await mountedRoutes()
    const { call, workspaceRoot } = firstHost
    const workspace = join(workspaceRoot, 'workspace')
    await mkdir(workspace, { recursive: true })
    const runId = 'uir-11111111-1111-4111-8111-111111111111'
    const startedAt = new Date().toISOString()
    const evidencePath = `.ai-test-studio/artifacts/ui/${runId}/step-1.png`
    const screenshot = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])
    const previousOrigins = process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
    process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = 'https://restart.example.test'

    try {
      expect((await call('/api/test-studio/projects', { id: 'restart-project', name: 'Restart project' })).status).toBe(200)
      expect((await call('/api/test-studio/projects/workspace', { projectId: 'restart-project', workspacePath: workspace })).status).toBe(200)
      expect((await call('/api/test-studio/scenarios', {
        id: 'restart-scenario', projectId: 'restart-project', title: 'Restart scenario',
        scenarioType: 'ui', steps: [{ id: 'open-page', kind: 'navigate', title: 'Open page', target: 'https://restart.example.test/' }],
      })).status).toBe(200)
      expect((await call('/api/test-studio/scenarios/review', {
        id: 'restart-scenario', expectedVersion: 1, reviewStatus: 'approved',
      })).status).toBe(200)
      const asset = await call('/api/test-studio/ui-automation/assets', {
        assetId: 'restart-asset', projectId: 'restart-project', scenarioId: 'restart-scenario',
        name: 'Restart snapshot', steps: [{ id: 'open-page', kind: 'navigate', title: 'Original step', target: 'https://restart.example.test/' }],
      })
      expect(asset.status).toBe(200)
      const review = await call('/api/test-studio/ui-automation/assets/review', {
        assetId: 'restart-asset', expectedVersion: 1, reviewStatus: 'approved',
      })
      expect(review.status).toBe(200)
      const reviewed = await review.json() as { asset: { id: string } }

      uiAutomationExecutionMock.mockImplementationOnce(async (_asset, options) => {
        const directory = join(options.workspaceRoot, '.ai-test-studio', 'artifacts', 'ui', runId)
        await mkdir(directory, { recursive: true })
        await writeFile(join(directory, 'step-1.png'), screenshot)
        return {
          id: runId, status: 'passed', startedAt, finishedAt: startedAt, durationMs: 7,
          total: 1, passed: 1, failed: 0, message: 'Restart persistence test passed',
          evidence: [{ kind: 'screenshot', path: evidencePath, createdAt: startedAt }],
          events: [{ type: 'step_passed', stepId: 'open-page', message: 'Original step completed' }],
        }
      })
      const execution = await call('/api/test-studio/ui-automation/execute', {
        assetRevisionId: reviewed.asset.id, runId,
      })
      expect(execution.status).toBe(200)
      expect((await execution.json() as { run: { assetSnapshot: { steps: Array<{ title: string }> } } }).run.assetSnapshot.steps[0].title).toBe('Original step')

      const storageRoot = firstHost.workspaceRoot
      await firstHost.shutdown()

      const restartedHost = await mountedRoutes(storageRoot)
      const history = await restartedHost.call('/api/test-studio/ui-automation/runs?projectId=restart-project', undefined, 'GET')
      expect(history.status).toBe(200)
      const historyBody = await history.json() as { runs: Array<{ id: string; assetVersion: number; assetSnapshot: { name: string; steps: Array<{ title: string }> } }>; skippedCorruptRecords: number }
      expect(historyBody.skippedCorruptRecords).toBe(0)
      expect(historyBody.runs).toHaveLength(1)
      expect(historyBody.runs[0]).toMatchObject({
        id: runId, assetVersion: 1,
        assetSnapshot: { name: 'Restart snapshot', steps: [{ title: 'Original step' }] },
      })

      const detail = await restartedHost.call(`/api/test-studio/ui-automation/runs/item?id=${runId}`, undefined, 'GET')
      expect(detail.status).toBe(200)
      expect((await detail.json() as { run: { assetRevisionId: string; events: Array<{ message: string }> } }).run).toMatchObject({
        assetRevisionId: reviewed.asset.id,
        events: [{ message: 'Original step completed' }],
      })

      const evidence = await restartedHost.call(`/api/test-studio/ui-automation/evidence?runId=${runId}&path=${encodeURIComponent(evidencePath)}`, undefined, 'GET')
      if (fsConstants.O_NOFOLLOW === undefined) {
        expect(evidence.status).toBe(501)
      } else {
        expect(evidence.status).toBe(200)
        expect([...new Uint8Array(await evidence.arrayBuffer())]).toEqual([...screenshot])
      }
    } finally {
      uiAutomationExecutionMock.mockReset()
      if (previousOrigins === undefined) delete process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
      else process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = previousOrigins
    }
  })

  it('redacts UI automation execution results and run history when a secret is resolved', async () => {
    const { call, workspaceRoot } = await mountedRoutes()
    const previousOrigins = process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
    process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = 'https://ui.example.test'
    const secretValue = 'ui-automation-history-secret-sentinel'
    const runId = 'ui-secret-run-1'
    const now = new Date().toISOString()
    uiAutomationExecutionMock.mockImplementationOnce(async (_asset, options) => {
      const resolved = await options.resolveSecret('ui-password')
      const artifactDirectory = join(options.workspaceRoot, '.ai-test-studio', 'artifacts', 'ui', runId)
      await mkdir(artifactDirectory, { recursive: true })
      const screenshotPath = join(artifactDirectory, 'step-1.png')
      const invalidScreenshotPath = join(artifactDirectory, 'invalid.png')
      const oversizedScreenshotPath = join(artifactDirectory, 'oversized.png')
      const symlinkPath = join(artifactDirectory, 'outside.png')
      const outsideRoot = await mkdtemp(join(tmpdir(), 'ai-test-studio-outside-evidence-'))
      roots.push(outsideRoot)
      const outsidePath = join(outsideRoot, 'outside.png')
      const screenshotBytes = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0])
      await writeFile(screenshotPath, screenshotBytes)
      await writeFile(invalidScreenshotPath, 'not a PNG image')
      await writeFile(oversizedScreenshotPath, Buffer.alloc(5 * 1024 * 1024 + 1, 0))
      await writeFile(outsidePath, screenshotBytes)
      await symlink(outsidePath, symlinkPath)
      return {
        id: runId, status: 'passed', startedAt: now, finishedAt: now, durationMs: 3,
        total: 1, passed: 1, failed: 0, message: `Completed with ${resolved}`,
        evidence: [
          { kind: 'screenshot', path: `.ai-test-studio/artifacts/ui/${runId}/step-1.png`, createdAt: now },
          { kind: 'screenshot', path: `.ai-test-studio/artifacts/ui/${runId}/invalid.png`, createdAt: now },
          { kind: 'screenshot', path: `.ai-test-studio/artifacts/ui/${runId}/oversized.png`, createdAt: now },
          { kind: 'screenshot', path: `.ai-test-studio/artifacts/ui/${runId}/outside.png`, createdAt: now },
        ],
        events: [{ type: 'step', message: `Filled ${resolved}`, data: { value: resolved } }],
      }
    })

    try {
      const project = await call('/api/test-studio/projects', { id: 'ui-secret-project', name: 'UI Secret project' })
      expect(project.status).toBe(200)
      const workspace = await call('/api/test-studio/projects/workspace', {
        projectId: 'ui-secret-project', workspacePath: workspaceRoot,
      })
      expect(workspace.status).toBe(200)
      const scenario = await call('/api/test-studio/scenarios', {
        id: 'ui-secret-scenario', projectId: 'ui-secret-project', title: 'Sign in',
        scenarioType: 'ui', steps: [{ id: 'open', kind: 'navigate', title: 'Open', target: 'https://ui.example.test/' }],
      })
      expect(scenario.status).toBe(200)
      const reviewedScenario = await call('/api/test-studio/scenarios/review', {
        id: 'ui-secret-scenario', expectedVersion: 1, reviewStatus: 'approved',
      })
      expect(reviewedScenario.status).toBe(200)
      const createdSecret = await call('/api/test-studio/secrets', {
        id: 'ui-password', name: 'UI password', value: secretValue,
      })
      expect(createdSecret.status).toBe(200)
      const assetResponse = await call('/api/test-studio/ui-automation/assets', {
        assetId: 'ui-secret-asset', projectId: 'ui-secret-project', scenarioId: 'ui-secret-scenario',
        name: 'Secret sign in', steps: [{
          id: 'fill-password', kind: 'fill', title: 'Fill password',
          locator: { strategy: 'label', value: 'Password' }, secretRef: 'ui-password',
        }],
      })
      expect(assetResponse.status).toBe(200)
      const reviewAsset = await call('/api/test-studio/ui-automation/assets/review', {
        assetId: 'ui-secret-asset', expectedVersion: 1, reviewStatus: 'approved',
      })
      expect(reviewAsset.status).toBe(200)
      const reviewed = await reviewAsset.json() as { asset: { id: string } }

      const executed = await call('/api/test-studio/ui-automation/execute', {
        assetRevisionId: reviewed.asset.id,
      })
      expect(executed.status).toBe(200)
      const immediate = await executed.text()
      expect(immediate).not.toContain(secretValue)
      expect(immediate).toContain('[REDACTED]')

      const history = await call('/api/test-studio/ui-automation/runs?projectId=ui-secret-project', undefined, 'GET')
      expect(history.status).toBe(200)
      const historyText = await history.text()
      expect(historyText).not.toContain(secretValue)
      expect(historyText).toContain('[REDACTED]')
      expect(JSON.parse(historyText).runs[0]).toMatchObject({ assetRevisionId: 'ui-secret-asset-v1', assetVersion: 1, assetSnapshot: { name: 'Secret sign in' } })

      const detail = await call(`/api/test-studio/ui-automation/runs/item?id=${runId}`, undefined, 'GET')
      expect(detail.status).toBe(200)
      const detailText = await detail.text()
      expect(detailText).not.toContain(secretValue)
      expect(detailText).toContain('[REDACTED]')

      const evidencePath = `.ai-test-studio/artifacts/ui/${runId}/step-1.png`
      const evidence = await call(`/api/test-studio/ui-automation/evidence?runId=${runId}&path=${encodeURIComponent(evidencePath)}`, undefined, 'GET')
      if (fsConstants.O_NOFOLLOW === undefined) {
        expect(evidence.status).toBe(501)
        expect(await evidence.text()).toContain('cannot safely open files without following symlinks')
      } else {
        expect(evidence.status).toBe(200)
        expect(evidence.headers.get('content-type')).toBe('image/png')
        expect([...new Uint8Array(await evidence.arrayBuffer())]).toEqual([137, 80, 78, 71, 13, 10, 26, 10, 0])
      }

      const unregistered = await call(`/api/test-studio/ui-automation/evidence?runId=${runId}&path=${encodeURIComponent('.ai-test-studio/artifacts/ui/' + runId + '/not-registered.png')}`, undefined, 'GET')
      expect(unregistered.status).toBe(404)
      const escapedPath = `.ai-test-studio/artifacts/ui/${runId}/outside.png`
      const escaped = await call(`/api/test-studio/ui-automation/evidence?runId=${runId}&path=${encodeURIComponent(escapedPath)}`, undefined, 'GET')
      expect(escaped.status).toBe(403)

      const invalidPath = `.ai-test-studio/artifacts/ui/${runId}/invalid.png`
      const invalid = await call(`/api/test-studio/ui-automation/evidence?runId=${runId}&path=${encodeURIComponent(invalidPath)}`, undefined, 'GET')
      if (fsConstants.O_NOFOLLOW === undefined) {
        expect(invalid.status).toBe(501)
        expect(await invalid.text()).toContain('cannot safely open files without following symlinks')
      } else {
        expect(invalid.status).toBe(415)
        expect(await invalid.text()).toContain('Evidence file content does not match its declared type.')
      }

      const oversizedPath = `.ai-test-studio/artifacts/ui/${runId}/oversized.png`
      const oversized = await call(`/api/test-studio/ui-automation/evidence?runId=${runId}&path=${encodeURIComponent(oversizedPath)}`, undefined, 'GET')
      expect(oversized.status).toBe(fsConstants.O_NOFOLLOW === undefined ? 501 : 413)
    } finally {
      uiAutomationExecutionMock.mockReset()
      if (previousOrigins === undefined) delete process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
      else process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = previousOrigins
    }
  })

  it('fails closed on UI automation run history when the credential vault is unavailable', async () => {
    const { call, failCredentialReads } = await mountedRoutes()
    const project = await call('/api/test-studio/projects', { id: 'ui-vault-failure-project', name: 'UI Vault failure project' })
    expect(project.status).toBe(200)
    const secretValue = 'ui-history-vault-failure-sentinel'
    const created = await call('/api/test-studio/secrets', {
      id: 'ui-vault-failure-secret', name: 'UI history credential', value: secretValue,
    })
    expect(created.status).toBe(200)
    failCredentialReads(true)
    const response = await call('/api/test-studio/ui-automation/runs?projectId=ui-vault-failure-project', undefined, 'GET')
    expect(response.status).toBe(500)
    const body = await response.text()
    expect(body).not.toContain(secretValue)
    expect(body).not.toContain('credential vault unavailable')
    expect(body).toContain('Unable to read UI automation run history.')
  })

  it('redacts API workflow events in the response and persisted history', async () => {
    const { call } = await mountedRoutes()
    const previousOrigins = process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
    process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = 'https://api.example.test'
    const secretValue = 'workflow-history-secret-sentinel'

    try {
      const created = await call('/api/test-studio/secrets', {
        id: 'workflow-secret',
        name: 'Workflow history credential',
        value: secretValue,
      })
      expect(created.status).toBe(200)

      const response = await call('/api/test-studio/workflow', {
        name: 'Secret workflow',
        steps: [{
          id: 'workflow-step',
          method: 'GET',
          url: 'https://api.example.test/echo',
          headers: { authorization: { $secret: 'workflow-secret' } },
        }],
      })
      expect(response.status).toBe(200)
      const result = await response.json() as {
        run: { id: string; message: string }
        events: unknown[]
      }
      const immediate = JSON.stringify({ run: result.run, events: result.events })
      expect(immediate).not.toContain(secretValue)
      expect(immediate).toContain('[REDACTED]')

      const history = await call(`/api/test-studio/history?id=${encodeURIComponent(result.run.id)}`, undefined, 'GET')
      expect(history.status).toBe(200)
      const historical = await history.text()
      expect(historical).not.toContain(secretValue)
      expect(historical).toContain('[REDACTED]')
    } finally {
      if (previousOrigins === undefined) delete process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
      else process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = previousOrigins
    }
  })

  it('redacts a resolved secret from the real API replay route response headers and body', async () => {
    const { call } = await mountedRoutes()
    const previousOrigins = process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
    process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = 'https://api.example.test'
    const secretValue = 'replay-response-secret-sentinel'
    replayHttpRequestMock.mockResolvedValueOnce({
      requestId: 'secret-replay-run',
      url: 'https://api.example.test/echo',
      status: 200,
      statusText: 'OK',
      headers: { 'x-echoed-credential': secretValue },
      bodyText: JSON.stringify({ echoed: secretValue }),
      durationMs: 1,
      passed: true,
    })

    try {
      const created = await call('/api/test-studio/secrets', {
        id: 'replay-response-secret',
        name: 'Replay response credential',
        value: secretValue,
      })
      expect(created.status).toBe(200)

      const response = await call('/api/test-studio/replay', {
        id: 'secret-replay-run',
        method: 'GET',
        url: 'https://api.example.test/echo',
        headers: { authorization: { $secret: 'replay-response-secret' } },
      })
      expect(response.status).toBe(200)
      const body = await response.text()
      expect(body).not.toContain(secretValue)
      expect(body).toContain('[REDACTED]')
      expect(replayHttpRequestMock).toHaveBeenCalledWith(
        expect.objectContaining({ headers: { authorization: secretValue } }),
        expect.objectContaining({ allowedOrigins: ['https://api.example.test'] }),
        expect.any(AbortSignal),
      )
    } finally {
      replayHttpRequestMock.mockReset()
      if (previousOrigins === undefined) delete process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
      else process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = previousOrigins
    }
  })

  it('redacts a resolved secret from API replay error responses', async () => {
    const { call } = await mountedRoutes()
    const previousOrigins = process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
    process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = 'https://api.example.test'
    const secretValue = 'replay-error-secret-sentinel'
    replayHttpRequestMock.mockRejectedValueOnce(new Error(`remote service echoed ${secretValue}`))

    try {
      const created = await call('/api/test-studio/secrets', {
        id: 'replay-error-secret',
        name: 'Replay error credential',
        value: secretValue,
      })
      expect(created.status).toBe(200)

      const response = await call('/api/test-studio/replay', {
        id: 'secret-replay-error',
        method: 'GET',
        url: 'https://api.example.test/echo',
        headers: { authorization: { $secret: 'replay-error-secret' } },
      })
      expect(response.status).toBe(422)
      const body = await response.text()
      expect(body).not.toContain(secretValue)
      expect(body).toContain('[REDACTED]')
    } finally {
      replayHttpRequestMock.mockReset()
      if (previousOrigins === undefined) delete process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
      else process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = previousOrigins
    }
  })

  it('fails closed on report history when the credential vault cannot verify stored secrets', async () => {
    const { call, failCredentialReads } = await mountedRoutes()
    const project = await call('/api/test-studio/projects', {
      id: 'secret-vault-failure-project',
      name: 'Secret vault failure project',
    })
    expect(project.status).toBe(200)

    const secretValue = 'must-never-appear-in-report-response'
    const created = await call('/api/test-studio/secrets', {
      id: 'secret-vault-failure-token',
      name: 'Report credential',
      value: secretValue,
    })
    expect(created.status).toBe(200)
    expect(JSON.stringify(await created.json())).not.toContain(secretValue)

    failCredentialReads(true)
    const response = await call('/api/test-studio/reports?projectId=secret-vault-failure-project', undefined, 'GET')
    expect(response.status).toBe(422)
    const body = await response.text()
    expect(body).toContain('Unable to safely redact historical execution data.')
    expect(body).not.toContain(secretValue)
    expect(body).not.toContain('credential vault unavailable')
  })

  it('serializes concurrent environment saves and secret deletion through the real Host routes', async () => {
    const { call } = await mountedRoutes()

    for (let index = 0; index < 12; index += 1) {
      const id = `secret-race-${index}`
      const created = await call('/api/test-studio/secrets', {
        id,
        name: 'Race test credential',
        value: `private-value-${index}`,
      })
      expect(created.status).toBe(200)

      const [saved, deleted] = await Promise.all([
        call('/api/test-studio/environments', {
          id: `environment-race-${index}`,
          name: 'Concurrent environment',
          baseUrl: 'https://example.test',
          variables: { authorization: { $secret: id } },
        }),
        call('/api/test-studio/secrets/delete', { id }),
      ])

      const outcomes = [saved.status, deleted.status]
      expect(
        (outcomes[0] === 200 && outcomes[1] === 409)
        || (outcomes[0] === 422 && outcomes[1] === 200),
      ).toBe(true)

      const state = await call('/api/test-studio/state', undefined, 'GET')
      expect(state.status).toBe(200)
      const snapshot = await state.json() as {
        environments: Array<{ id: string; variables: Record<string, unknown> }>
        secrets: Array<{ id: string }>
      }
      const environment = snapshot.environments.find(item => item.id === `environment-race-${index}`)
      const secretExists = snapshot.secrets.some(item => item.id === id)
      const environmentReferencesSecret = environment?.variables.authorization !== undefined
      expect(environmentReferencesSecret).toBe(secretExists)
    }
  })

  it('serializes concurrent scenario saves and secret deletion through the real Host routes', async () => {
    const { call } = await mountedRoutes()
    const project = await call('/api/test-studio/projects', { id: 'scenario-secret-race-project', name: 'Scenario secret race project' })
    expect(project.status).toBe(200)

    let savedScenarioCount = 0
    for (let index = 0; index < 12; index += 1) {
      const id = `scenario-secret-race-${index}`
      const created = await call('/api/test-studio/secrets', {
        id,
        name: 'Scenario race credential',
        value: `scenario-private-value-${index}`,
      })
      expect(created.status).toBe(200)

      const [saved, deleted] = await Promise.all([
        call('/api/test-studio/scenarios', {
          id: `scenario-race-${index}`,
          projectId: 'scenario-secret-race-project',
          title: 'Concurrent scenario',
          scenarioType: 'api',
          inputs: { authorization: { $secret: id } },
        }),
        call('/api/test-studio/secrets/delete', { id }),
      ])

      expect(
        (saved.status === 200 && deleted.status === 409)
        || (saved.status === 422 && deleted.status === 200),
      ).toBe(true)

      if (saved.status === 200) savedScenarioCount += 1
      const state = await call('/api/test-studio/state', undefined, 'GET')
      expect(state.status).toBe(200)
      const snapshot = await state.json() as { scenarioCount: number; secrets: Array<{ id: string }> }
      expect(snapshot.scenarioCount).toBe(savedScenarioCount)
      const secretExists = snapshot.secrets.some(item => item.id === id)
      expect(saved.status === 200).toBe(secretExists)
    }
  })

  it('serializes concurrent UI automation asset saves and secret deletion through the real Host routes', async () => {
    const { call } = await mountedRoutes()
    await createProjectAndApprovedUiScenario(call)

    for (let index = 0; index < 12; index += 1) {
      const id = `ui-asset-secret-race-${index}`
      const created = await call('/api/test-studio/secrets', {
        id,
        name: 'UI asset race credential',
        value: `ui-private-value-${index}`,
      })
      expect(created.status).toBe(200)

      const [saved, deleted] = await Promise.all([
        call('/api/test-studio/ui-automation/assets', {
          assetId: `ui-race-asset-${index}`,
          projectId: 'secret-race-project',
          scenarioId: 'secret-race-ui-scenario',
          name: 'Concurrent secret asset',
          steps: [{
            id: 'fill-password',
            kind: 'fill',
            title: 'Fill password',
            locator: { strategy: 'label', value: 'Password' },
            secretRef: id,
          }],
        }),
        call('/api/test-studio/secrets/delete', { id }),
      ])

      expect(
        (saved.status === 200 && deleted.status === 409)
        || (saved.status === 422 && deleted.status === 200),
      ).toBe(true)

      const assets = await call('/api/test-studio/ui-automation/assets?projectId=secret-race-project&scenarioId=secret-race-ui-scenario', undefined, 'GET')
      expect(assets.status).toBe(200)
      const snapshot = await assets.json() as { assets: Array<{ assetId: string; steps: Array<{ secretRef?: string }> }> }
      const asset = snapshot.assets.find(item => item.assetId === `ui-race-asset-${index}`)
      const secretExistsResponse = await call('/api/test-studio/state', undefined, 'GET')
      expect(secretExistsResponse.status).toBe(200)
      const state = await secretExistsResponse.json() as { secrets: Array<{ id: string }> }
      const secretExists = state.secrets.some(item => item.id === id)
      expect(asset?.steps.some(step => step.secretRef === id) ?? false).toBe(secretExists)
    }
  })

  it('cancels an active UI automation run only from its owning project and persists the cancelled terminal record', async () => {
    const { call, workspaceRoot } = await mountedRoutes()
    const previousOrigins = process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
    process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = 'https://ui.example.test'
    const runId = 'uir-00000000-0000-4000-8000-000000000001'
    let notifyStarted!: () => void
    const started = new Promise<void>(resolve => { notifyStarted = resolve })
    uiAutomationExecutionMock.mockImplementationOnce(async (asset, options) => {
      notifyStarted()
      await new Promise<void>(resolve => {
        if (options.signal.aborted) return resolve()
        options.signal.addEventListener('abort', () => resolve(), { once: true })
      })
      const now = new Date().toISOString()
      return {
        id: options.runId, status: 'cancelled', startedAt: now, finishedAt: now, durationMs: 1,
        total: asset.steps.length, passed: 0, failed: 0, message: 'Execution cancelled by user.',
        evidence: [], events: [{ type: 'run_finished', status: 'cancelled', total: asset.steps.length, passed: 0, failed: 0 }],
      }
    })

    try {
      expect((await call('/api/test-studio/projects', { id: 'ui-cancel-project', name: 'UI cancel project' })).status).toBe(200)
      expect((await call('/api/test-studio/projects', { id: 'ui-cancel-other', name: 'Other project' })).status).toBe(200)
      expect((await call('/api/test-studio/projects/workspace', {
        projectId: 'ui-cancel-project', workspacePath: workspaceRoot,
      })).status).toBe(200)
      expect((await call('/api/test-studio/scenarios', {
        id: 'ui-cancel-scenario', projectId: 'ui-cancel-project', title: 'Cancel flow',
        scenarioType: 'ui', steps: [{ id: 'open', kind: 'navigate', title: 'Open', target: 'https://ui.example.test/' }],
      })).status).toBe(200)
      expect((await call('/api/test-studio/scenarios/review', {
        id: 'ui-cancel-scenario', expectedVersion: 1, reviewStatus: 'approved',
      })).status).toBe(200)

      const invalid = await call('/api/test-studio/ui-automation/assets', {
        assetId: 'ui-cancel-asset', projectId: 'ui-cancel-project', scenarioId: 'ui-cancel-scenario',
        name: 'Invalid steps', steps: [{ id: 'bad', kind: 'navigate', title: 'Missing URL' }],
      })
      expect(invalid.status).toBe(422)

      const duplicateIds = await call('/api/test-studio/ui-automation/assets', {
        assetId: 'ui-cancel-asset', projectId: 'ui-cancel-project', scenarioId: 'ui-cancel-scenario',
        name: 'Duplicate step IDs', steps: [
          { id: 'same', kind: 'navigate', title: 'Open one', url: 'https://ui.example.test/one' },
          { id: 'same', kind: 'navigate', title: 'Open two', url: 'https://ui.example.test/two' },
        ],
      })
      expect(duplicateIds.status).toBe(422)

      const saved = await call('/api/test-studio/ui-automation/assets', {
        assetId: 'ui-cancel-asset', projectId: 'ui-cancel-project', scenarioId: 'ui-cancel-scenario',
        name: 'Cancelable flow', steps: [{ id: 'open', kind: 'navigate', title: 'Open', url: 'https://ui.example.test/' }],
      })
      expect(saved.status).toBe(200)
      const reviewed = await call('/api/test-studio/ui-automation/assets/review', {
        assetId: 'ui-cancel-asset', expectedVersion: 1, reviewStatus: 'approved',
      })
      expect(reviewed.status).toBe(200)
      const revisionId = (await reviewed.json() as { asset: { id: string } }).asset.id

      const execution = call('/api/test-studio/ui-automation/execute', { assetRevisionId: revisionId, runId })
      await started
      const wrongProject = await call('/api/test-studio/ui-automation/runs/cancel', {
        projectId: 'ui-cancel-other', runId,
      })
      expect(wrongProject.status).toBe(404)

      const cancelled = await call('/api/test-studio/ui-automation/runs/cancel', {
        projectId: 'ui-cancel-project', runId,
      })
      expect(cancelled.status).toBe(200)
      expect(await cancelled.json()).toMatchObject({ cancellationRequested: true, runId })

      const executionResponse = await execution
      expect(executionResponse.status).toBe(200)
      const executionBody = await executionResponse.json() as { run: { status: string; failed: number; passed: number; id: string } }
      expect(executionBody.run).toMatchObject({
        id: runId, status: 'cancelled', passed: 0, failed: 0,
        assetId: 'ui-cancel-asset', assetRevisionId: revisionId, assetVersion: 1,
        assetSnapshot: { name: 'Cancelable flow', version: 1, steps: [{ id: 'open', kind: 'navigate', title: 'Open', url: 'https://ui.example.test/' }] },
      })

      const history = await call('/api/test-studio/ui-automation/runs?projectId=ui-cancel-project', undefined, 'GET')
      expect(history.status).toBe(200)
      expect((await history.json() as { runs: Array<{ id: string; status: string; assetRevisionId: string; assetVersion: number }> }).runs)
        .toContainEqual(expect.objectContaining({ id: runId, status: 'cancelled', assetRevisionId: revisionId, assetVersion: 1 }))

      const afterFinish = await call('/api/test-studio/ui-automation/runs/cancel', {
        projectId: 'ui-cancel-project', runId,
      })
      expect(afterFinish.status).toBe(404)
    } finally {
      uiAutomationExecutionMock.mockReset()
      if (previousOrigins === undefined) delete process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
      else process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = previousOrigins
    }
  })

})
