import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage, { storageBackendServiceKey } from '@deepseek-ai/dsh-storage'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import { afterEach, describe, expect, it } from 'vitest'
import { apply as applyTestStudio } from '../src/index.js'

interface CredentialRecord {
  readonly kind: 'api-key'
  readonly key: string
}

const contexts: Context[] = []
const roots: string[] = []
const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  await Promise.all(cleanups.splice(0).reverse().map(cleanup => cleanup()))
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
  const credentials = {
    readRecord: async (key: string) => records.get(key),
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

  cleanups.push(async () => { await studioFiber.dispose() })
  cleanups.push(async () => { await connectionFiber.dispose() })
  cleanups.push(async () => { await domains.closeAll() })
  cleanups.push(() => { unmountDomain(); unregisterDomain() })
  cleanups.push(async () => { unregisterBackend(); unregisterBackendService(); await backend.close() })
  cleanups.push(() => { unregisterCredentials(); unregisterAgents() })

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
  return { call }
}

describe('Secret-reference mutation HTTP routes', () => {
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
})
