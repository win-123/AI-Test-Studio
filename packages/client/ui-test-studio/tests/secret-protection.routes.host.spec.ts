import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage, { storageBackendServiceKey } from '@deepseek-ai/dsh-storage'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { apply as applyTestStudio } from '../src/index.js'

const { replayHttpRequestMock } = vi.hoisted(() => ({
  replayHttpRequestMock: vi.fn(),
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

async function mountedRoutes() {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)

  const root = await mkdtemp(join(tmpdir(), 'ai-test-studio-route-race-'))
  roots.push(root)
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

  cleanups.push(() => { unregisterCredentials(); unregisterAgents() })
  cleanups.push(async () => { unregisterBackend(); unregisterBackendService(); await backend.close() })
  cleanups.push(() => { unmountDomain(); unregisterDomain() })
  cleanups.push(async () => { await domains.closeAll() })
  cleanups.push(async () => { await connectionFiber.dispose() })
  cleanups.push(async () => { await studioFiber.dispose() })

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

})
