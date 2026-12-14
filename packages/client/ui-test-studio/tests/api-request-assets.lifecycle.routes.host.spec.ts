import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage, { storageBackendServiceKey } from '@deepseek-ai/dsh-storage'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import { afterEach, describe, expect, it } from 'vitest'
import { apply as applyTestStudio } from '../src/index.js'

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
  const root = await mkdtemp(join(tmpdir(), 'ai-test-studio-api-assets-lifecycle-'))
  roots.push(root)
  const backend = new JsonStorageBackend(root)
  const unregisterBackend = ctx.storage.backend.register('json', backend)
  const unregisterBackendService = ctx.provide(storageBackendServiceKey('json'), backend)
  const domains = new DomainFacility(ctx, { backend: 'json' })
  const unmountDomain = ctx.storage.mount('domain', domains)
  const unregisterDomain = ctx.provide('storageDomain', domains)
  const unregisterCredentials = ctx.provide('credentials', {
    readRecord: async () => undefined,
    modifyRecord: async () => undefined,
  } as never)
  const unregisterAgents = ctx.provide('agents', {} as never)
  const connectionFiber = ctx.plugin(pluginCtx => {
    new ConnectionAuthentication(pluginCtx)
    new HostConnectionService(pluginCtx, [])
  })
  await connectionFiber.await()
  const connection = ctx.connection as HostConnectionService
  const studioFiber = ctx.plugin({
    name: 'ai-test-studio-api-assets-lifecycle-test',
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
  return { call }
}

const projectId = 'api-history-project'
const assetId = 'api-history-request'
const collectionId = 'api-history-collection'

function requestAsset(expectedVersion: number, url: string) {
  return {
    id: assetId,
    name: 'Read order',
    method: 'GET',
    url,
    headers: [],
    expectedVersion,
  }
}

describe('API request asset lifecycle HTTP routes', () => {
  it('creates, updates, deletes, queries and restores exact immutable revisions through Host routes', async () => {
    const { call } = await mountedRoutes()
    const project = await call('/api/test-studio/projects', { id: projectId, name: 'API history project' })
    expect(project.status).toBe(200)

    const created = await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(0, 'https://example.test/orders?v=1')],
    })
    expect(created.status).toBe(200)
    const createdBody = await created.json() as { assets: Array<{ id: string; version: number }> }
    expect(createdBody.assets).toHaveLength(1)
    expect(createdBody.assets[0]).toMatchObject({ id: assetId, version: 1 })

    const updated = await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(1, 'https://example.test/orders?v=2')],
    })
    expect(updated.status).toBe(200)
    const updatedBody = await updated.json() as { assets: Array<{ version: number }> }
    expect(updatedBody.assets[0].version).toBe(2)

    const historyBeforeDelete = await call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET',
    )
    expect(historyBeforeDelete.status).toBe(200)
    const historyBeforeDeleteBody = await historyBeforeDelete.json() as {
      revisions: Array<{ version: number; snapshot: { request: { url: string } } }>
    }
    expect(historyBeforeDeleteBody.revisions.map(item => item.version)).toEqual([2, 1])
    expect(historyBeforeDeleteBody.revisions.find(item => item.version === 1)?.snapshot.request.url)
      .toBe('https://example.test/orders?v=1')

    const staleDelete = await call('/api/test-studio/api-request-assets', {
      projectId, id: assetId, expectedVersion: 1,
    }, 'DELETE')
    expect(staleDelete.status).toBe(409)

    const deleted = await call('/api/test-studio/api-request-assets', {
      projectId, id: assetId, expectedVersion: 2,
    }, 'DELETE')
    expect(deleted.status).toBe(200)
    expect(await deleted.json()).toMatchObject({ deleted: true })

    const current = await call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    expect(current.status).toBe(200)
    expect((await current.json() as { assets: unknown[] }).assets).toEqual([])

    const historyAfterDelete = await call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET',
    )
    expect(historyAfterDelete.status).toBe(200)
    const historyAfterDeleteBody = await historyAfterDelete.json() as {
      revisions: Array<{ version: number; snapshot: { request: { url: string } } }>
    }
    expect(historyAfterDeleteBody.revisions.map(item => item.version)).toEqual([2, 1])

    const restored = await call('/api/test-studio/api-request-assets/restore', {
      projectId, assetId, version: 1,
    })
    expect(restored.status).toBe(201)
    const restoredBody = await restored.json() as {
      asset: { id: string; version: number; request: { url: string; reviewRequired?: boolean } }
      restoredFrom: { assetId: string; version: number }
    }
    expect(restoredBody.restoredFrom).toEqual({ assetId, version: 1 })
    expect(restoredBody.asset).toMatchObject({
      version: 1,
      request: { url: 'https://example.test/orders?v=1', reviewRequired: true },
    })
    expect(restoredBody.asset.id).not.toBe(assetId)

    const originalHistoryAfterRestore = await call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET',
    )
    const originalHistory = await originalHistoryAfterRestore.json() as {
      revisions: Array<{ version: number; snapshot: { request: { url: string } } }>
    }
    expect(originalHistory.revisions).toEqual(historyAfterDeleteBody.revisions)

    const restoredAssets = await call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    expect(restoredAssets.status).toBe(200)
    const restoredCurrent = (await restoredAssets.json() as { assets: Array<{ id: string; version: number; request: { url: string } }> }).assets
    expect(restoredCurrent).toHaveLength(1)
    expect(restoredCurrent[0]).toMatchObject({
      id: restoredBody.asset.id,
      version: 1,
      request: { url: 'https://example.test/orders?v=1' },
    })

    const restoredHistory = await call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${restoredBody.asset.id}`, undefined, 'GET',
    )
    expect(restoredHistory.status).toBe(200)
    expect((await restoredHistory.json() as { revisions: Array<{ version: number }> }).revisions.map(item => item.version))
      .toEqual([1])
  })

  it('rejects cross-project history reads and invalid restore selectors', async () => {
    const { call } = await mountedRoutes()
    const first = await call('/api/test-studio/projects', { id: projectId, name: 'API history project' })
    const second = await call('/api/test-studio/projects', { id: 'api-history-other-project', name: 'Other project' })
    expect(first.status).toBe(200)
    expect(second.status).toBe(200)
    const created = await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(0, 'https://example.test/orders')],
    })
    expect(created.status).toBe(200)

    const crossProject = await call(
      `/api/test-studio/api-request-assets?projectId=api-history-other-project&assetId=${assetId}`, undefined, 'GET',
    )
    expect(crossProject.status).toBe(404)
    const invalidRestore = await call('/api/test-studio/api-request-assets/restore', {
      projectId, assetId, version: 0,
    })
    expect(invalidRestore.status).toBe(400)
    const missingRevision = await call('/api/test-studio/api-request-assets/restore', {
      projectId, assetId, version: 99,
    })
    expect(missingRevision.status).toBe(404)
  })
  it('pins exact request revisions in workflows and rejects stale workflow editors', async () => {
    const { call } = await mountedRoutes()
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Workflow pin project' })).status).toBe(200)
    const requestUrl = 'https://example.test/orders?v=1'
    const createdRequest = await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(0, requestUrl)],
    })
    expect(createdRequest.status).toBe(200)

    const steps = [{ id: assetId, method: 'GET', url: requestUrl, headers: {} }]
    const createdWorkflow = await call('/api/test-studio/api-workflows', {
      projectId, name: 'Read order workflow', steps, expectedVersion: 0,
    })
    expect(createdWorkflow.status).toBe(200)
    const createdBody = await createdWorkflow.json() as {
      workflow: { id: string; version: number; requestAssetRefs: Array<{ id: string; version: number }> }
    }
    expect(createdBody.workflow).toMatchObject({ version: 1, requestAssetRefs: [{ id: assetId, version: 1 }] })

    const staleCreate = await call('/api/test-studio/api-workflows', {
      projectId, id: createdBody.workflow.id, name: 'Stale create', steps, expectedVersion: 0,
    })
    expect(staleCreate.status).toBe(409)

    const updatedWorkflow = await call('/api/test-studio/api-workflows', {
      projectId, id: createdBody.workflow.id, name: 'Read order workflow v2', steps, expectedVersion: 1,
    })
    expect(updatedWorkflow.status).toBe(200)
    expect((await updatedWorkflow.json() as { workflow: { version: number } }).workflow.version).toBe(2)

    const staleUpdate = await call('/api/test-studio/api-workflows', {
      projectId, id: createdBody.workflow.id, name: 'Overwrite v2 with stale v1', steps, expectedVersion: 1,
    })
    expect(staleUpdate.status).toBe(409)

    const updatedRequest = await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual',
      requests: [requestAsset(1, 'https://example.test/orders?v=2')],
    })
    expect(updatedRequest.status).toBe(200)

    const currentWorkflow = await call(`/api/test-studio/api-workflows?projectId=${projectId}`, undefined, 'GET')
    expect(currentWorkflow.status).toBe(200)
    const currentWorkflows = (await currentWorkflow.json() as {
      workflows: Array<{ id: string; version: number; requestAssetRefs: Array<{ id: string; version: number }> }>
    }).workflows
    expect(currentWorkflows).toHaveLength(1)
    expect(currentWorkflows[0]).toMatchObject({
      id: createdBody.workflow.id, version: 2, requestAssetRefs: [{ id: assetId, version: 1 }],
    })

    const requestHistory = await call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET',
    )
    const revisions = (await requestHistory.json() as {
      revisions: Array<{ version: number; snapshot: { request: { url: string } } }>
    }).revisions
    expect(revisions.find(item => item.version === 1)?.snapshot.request.url).toBe(requestUrl)
    expect(revisions.find(item => item.version === 2)?.snapshot.request.url).toBe('https://example.test/orders?v=2')
  })


  it('accepts historical workflow versions and resolves their pinned request revisions before execution', async () => {
    const { call } = await mountedRoutes()
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Historical workflow execution' })).status).toBe(200)

    const urlV1 = 'https://example.test/orders?v=1'
    const urlV2 = 'https://example.test/orders?v=2'
    expect((await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(0, urlV1)],
    })).status).toBe(200)

    const stepsV1 = [{ id: assetId, method: 'GET', url: urlV1, headers: {} }]
    const createdV1 = await call('/api/test-studio/api-workflows', {
      projectId, name: 'Historical workflow', steps: stepsV1, expectedVersion: 0,
    })
    expect(createdV1.status).toBe(200)
    const workflowV1 = (await createdV1.json() as {
      workflow: { id: string; version: number }
    }).workflow
    expect(workflowV1.version).toBe(1)

    expect((await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(1, urlV2)],
    })).status).toBe(200)
    const stepsV2 = [{ id: assetId, method: 'GET', url: urlV2, headers: {} }]
    const updatedV2 = await call('/api/test-studio/api-workflows', {
      projectId, id: workflowV1.id, name: 'Historical workflow v2', steps: stepsV2, expectedVersion: 1,
    })
    expect(updatedV2.status).toBe(200)
    expect((await updatedV2.json() as { workflow: { version: number } }).workflow.version).toBe(2)

    const deletedCurrentWorkflow = await call('/api/test-studio/api-workflows', {
      projectId, id: workflowV1.id,
    }, 'DELETE')
    expect(deletedCurrentWorkflow.status).toBe(200)

    const runV1 = await call('/api/test-studio/workflow', {
      projectId, environmentId: 'missing-environment', apiWorkflowAssetId: workflowV1.id,
      apiWorkflowAssetVersion: 1, steps: stepsV1,
    })
    // The route reaches environment validation only after resolving workflow v1 and its request v1.
    // This deliberately avoids making a real HTTP request in the Host test.
    expect(runV1.status).toBe(404)
    expect(await runV1.json()).toMatchObject({ error: 'Selected environment was not found.' })

    const runV2 = await call('/api/test-studio/workflow', {
      projectId, environmentId: 'missing-environment', apiWorkflowAssetId: workflowV1.id,
      apiWorkflowAssetVersion: 2, steps: stepsV2,
    })
    expect(runV2.status).toBe(404)
    expect(await runV2.json()).toMatchObject({ error: 'Selected environment was not found.' })

    const staleSteps = await call('/api/test-studio/workflow', {
      projectId, environmentId: 'missing-environment', apiWorkflowAssetId: workflowV1.id,
      apiWorkflowAssetVersion: 1, steps: stepsV2,
    })
    expect(staleSteps.status).toBe(409)
  })

})
