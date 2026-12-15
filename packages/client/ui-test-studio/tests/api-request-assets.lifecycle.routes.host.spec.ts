import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import Storage, { storageBackendServiceKey } from '@deepseek-ai/dsh-storage'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { MemoryMediaPool, MemoryStorageBackend } from '../../../storage/storage-domain/tests/helpers/memory-backend.js'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { ConnectionAuthentication, HostConnectionService } from '@deepseek-ai/dsh-client-connection'
import { afterEach, describe, expect, it, vi } from 'vitest'

const replayHttpStub = vi.hoisted(() => vi.fn())

vi.mock('../../../test-studio/api-replay/src/replay.js', () => ({
  replayHttpRequest: replayHttpStub,
}))

import { apply as applyTestStudio } from '../src/index.js'

const contexts: Context[] = []
const roots: string[] = []
const cleanups: Array<() => Promise<void> | void> = []

const originalAllowedOrigins = process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
const originalAllowHttp = process.env.AI_TEST_STUDIO_ALLOW_HTTP

afterEach(async () => {
  replayHttpStub.mockReset()
  if (originalAllowedOrigins === undefined) delete process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS
  else process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = originalAllowedOrigins
  if (originalAllowHttp === undefined) delete process.env.AI_TEST_STUDIO_ALLOW_HTTP
  else process.env.AI_TEST_STUDIO_ALLOW_HTTP = originalAllowHttp
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
  await Promise.all(contexts.splice(0).map(ctx => ctx.fiber.dispose()))
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function mountedRoutes(failurePool?: MemoryMediaPool) {
  const ctx = new Context()
  contexts.push(ctx)
  await ctx.plugin(Storage)
  const root = await mkdtemp(join(tmpdir(), 'ai-test-studio-api-assets-lifecycle-'))
  roots.push(root)
  const backend = failurePool ? new MemoryStorageBackend(failurePool) : new JsonStorageBackend(root)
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
  cleanups.push(() => { unregisterCredentials(); unregisterAgents() })
  cleanups.push(async () => { unregisterBackend(); unregisterBackendService(); await backend.close() })
  cleanups.push(() => { unmountDomain(); unregisterDomain() })
  cleanups.push(async () => { await domains.closeAll() })
  cleanups.push(async () => { await connectionFiber.dispose() })
  cleanups.push(async () => { await studioFiber.dispose() })
  await studioFiber.await()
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
  return { call, failurePool, close: async () => { await domains.closeAll(); await backend.close() } }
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


  it('executes the pinned historical request through a controlled replay stub and traces failed assertions into findings', async () => {
    process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS = 'https://example.test'
    delete process.env.AI_TEST_STUDIO_ALLOW_HTTP
    replayHttpStub.mockImplementation(async request => ({
      requestId: request.id,
      url: request.url,
      status: 200,
      statusText: 'OK',
      headers: { 'content-type': 'application/json' },
      bodyText: JSON.stringify({ data: { id: 1, revision: 'v1' } }),
      durationMs: 3,
      passed: true,
    }))

    const { call } = await mountedRoutes()
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'API execution provenance' })).status).toBe(200)
    const urlV1 = 'https://example.test/orders?v=1'
    expect((await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(0, urlV1)],
    })).status).toBe(200)

    const step = {
      id: assetId,
      stepId: 'read-order-step',
      method: 'GET',
      url: urlV1,
      headers: {},
      assertions: [{
        id: 'order-id-matches',
        source: 'json',
        path: '$.data.id',
        operator: 'equals',
        expected: 2,
        message: 'Order id should match the expected value.',
      }],
    }
    const workflowResponse = await call('/api/test-studio/api-workflows', {
      projectId, name: 'Read order v1', steps: [step], expectedVersion: 0,
    })
    expect(workflowResponse.status).toBe(200)
    const workflow = (await workflowResponse.json() as {
      workflow: { id: string; version: number }
    }).workflow

    const urlV2 = 'https://example.test/orders?v=2'
    const updatedRequest = await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(1, urlV2)],
    })
    expect(updatedRequest.status).toBe(200)
    const stepV2 = { ...step, url: urlV2 }
    const updatedWorkflow = await call('/api/test-studio/api-workflows', {
      projectId, id: workflow.id, name: 'Read order v2', steps: [stepV2], expectedVersion: 1,
    })
    expect(updatedWorkflow.status).toBe(200)
    expect((await updatedWorkflow.json() as { workflow: { version: number } }).workflow.version).toBe(2)
    const deletedCurrentWorkflow = await call('/api/test-studio/api-workflows', {
      projectId, id: workflow.id,
    }, 'DELETE')
    expect(deletedCurrentWorkflow.status).toBe(200)

    const runResponse = await call('/api/test-studio/workflow', {
      projectId,
      apiWorkflowAssetId: workflow.id,
      apiWorkflowAssetVersion: 1,
      steps: [step],
    })
    expect(runResponse.status).toBe(200)
    const runBody = await runResponse.json() as {
      run: { id: string; status: string; apiWorkflowAssetId: string; apiWorkflowAssetVersion: number }
      events: Array<{ type: string; data?: { requestId?: string; stepId?: string; stepIndex?: number; passed?: boolean; startedAt?: string; completedAt?: string; durationMs?: number; transportDurationMs?: number; failureKind?: string; assertions?: Array<{ id: string; passed: boolean }>; total?: number; skipped?: number } }>
    }
    expect(replayHttpStub).toHaveBeenCalledTimes(1)
    expect(replayHttpStub.mock.calls[0]?.[0]).toMatchObject({ url: urlV1, id: assetId })
    expect(runBody.run).toMatchObject({
      status: 'failed',
      apiWorkflowAssetId: workflow.id,
      apiWorkflowAssetVersion: 1,
    })
    const assertionEvent = runBody.events.find(event => event.type === 'assertion')
    expect(assertionEvent?.data).toMatchObject({
      requestId: assetId,
      stepId: 'read-order-step',
      stepIndex: 0,
      passed: false,
      failureKind: 'assertion',
      startedAt: expect.any(String),
      completedAt: expect.any(String),
      durationMs: expect.any(Number),
      transportDurationMs: 3,
      assertions: [{ id: 'order-id-matches', passed: false }],
    })

    const historyResponse = await call(`/api/test-studio/history?id=${runBody.run.id}`, undefined, 'GET')
    expect(historyResponse.status).toBe(200)
    const history = await historyResponse.json() as {
      run: { apiWorkflowAssetVersion: number; apiWorkflowSnapshot: { version: number }; apiWorkflowRequestSnapshots: Array<{ version: number }> }
      events: Array<{ type: string; data?: { total?: number; passed?: number; failed?: number; skipped?: number; executed?: number } }>
      workflowSnapshot: { version: number }
      requestAssetSnapshots: Array<{ version: number; snapshot: { request: { url: string } } }>
    }
    expect(history.run).toMatchObject({
      apiWorkflowAssetVersion: 1,
      apiWorkflowSnapshot: { version: 1 },
      apiWorkflowRequestSnapshots: [{ version: 1 }],
    })
    expect(history.workflowSnapshot.version).toBe(1)
    expect(history.requestAssetSnapshots).toMatchObject([{ version: 1, snapshot: { request: { url: urlV1 } } }])
    expect(history.events.some(event => event.type === 'assertion')).toBe(true)
    expect(history.events.find(event => event.type === 'finished')?.data).toMatchObject({
      total: 1, executed: 1, passed: 0, failed: 1, skipped: 0,
    })

    const findingResponse = await call('/api/test-studio/api-findings', {
      projectId,
      executionId: runBody.run.id,
      requestId: assetId,
      stepId: 'read-order-step',
      assertionId: 'order-id-matches',
      title: 'Order ID assertion failed',
    })
    expect(findingResponse.status).toBe(201)
    const finding = (await findingResponse.json() as {
      finding: { executionId: string; apiWorkflowAssetId: string; apiWorkflowAssetVersion: number; requestAssetId: string; requestAssetVersion: number; stepId: string; assertionId: string; expected: unknown; actual: unknown }
    }).finding
    expect(finding).toMatchObject({
      executionId: runBody.run.id,
      apiWorkflowAssetId: workflow.id,
      apiWorkflowAssetVersion: 1,
      requestAssetId: assetId,
      requestAssetVersion: 1,
      stepId: 'read-order-step',
      assertionId: 'order-id-matches',
      expected: 2,
      actual: 1,
    })

    const findingsResponse = await call(`/api/test-studio/api-findings?projectId=${projectId}`, undefined, 'GET')
    expect(findingsResponse.status).toBe(200)
    const findings = (await findingsResponse.json() as { findings: Array<{ id: string; executionId: string }> }).findings
    expect(findings).toHaveLength(1)
    expect(findings[0]).toMatchObject({ id: finding.id, executionId: runBody.run.id })
  })


  it('rejects a mixed batch before publishing any item when a later asset has a stale expected version', async () => {
    const { call } = await mountedRoutes()
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Atomic API import project' })).status).toBe(200)

    const secondAssetId = 'api-history-request-second'
    const initial = await call('/api/test-studio/api-request-assets', {
      projectId,
      collectionId,
      sourceType: 'manual',
      requests: [
        requestAsset(0, 'https://example.test/orders?v=1'),
        { ...requestAsset(0, 'https://example.test/customers?v=1'), id: secondAssetId, name: 'Read customers' },
      ],
    })
    expect(initial.status).toBe(200)
    const initialBody = await initial.json() as { assets: Array<{ id: string; version: number }> }
    expect(initialBody.assets.sort((a, b) => a.id.localeCompare(b.id)).map(asset => [asset.id, asset.version])).toEqual([
      [assetId, 1],
      [secondAssetId, 1],
    ])

    const rejectedBatch = await call('/api/test-studio/api-request-assets', {
      projectId,
      collectionId,
      sourceType: 'manual',
      requests: [
        requestAsset(1, 'https://example.test/orders?v=2'),
        { ...requestAsset(0, 'https://example.test/customers?v=2'), id: secondAssetId, name: 'Read customers' },
      ],
    })
    expect(rejectedBatch.status).toBe(409)

    const current = await call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    expect(current.status).toBe(200)
    const currentAssets = (await current.json() as {
      assets: Array<{ id: string; version: number; request: { url: string } }>
    }).assets
    expect(currentAssets).toHaveLength(2)
    expect(currentAssets.sort((a, b) => a.id.localeCompare(b.id)).map(asset => [asset.id, asset.version, asset.request.url])).toEqual([
      [assetId, 1, 'https://example.test/orders?v=1'],
      [secondAssetId, 1, 'https://example.test/customers?v=1'],
    ])

    for (const id of [assetId, secondAssetId]) {
      const history = await call(
        `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${id}`, undefined, 'GET',
      )
      expect(history.status).toBe(200)
      const revisions = (await history.json() as { revisions: Array<{ version: number }> }).revisions
      expect(revisions.map(revision => revision.version)).toEqual([1])
    }
  })

  it('treats an identical import replay as a no-op without creating duplicate history', async () => {
    const { call } = await mountedRoutes()
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Idempotent import project' })).status).toBe(200)
    const request = { ...requestAsset(0, 'https://example.test/idempotent-import'), expectedVersion: undefined }
    const payload = { projectId, collectionId, sourceType: 'manual', requests: [request] }
    const [first, replay] = await Promise.all([
      call('/api/test-studio/api-request-assets', payload),
      call('/api/test-studio/api-request-assets', payload),
    ])
    expect(first.status).toBe(200)
    expect(replay.status).toBe(200)
    const replayBody = await replay.json() as { assets: Array<{ id: string; version: number }> }
    expect(replayBody.assets).toEqual([expect.objectContaining({ id: assetId, version: 1 })])
    const current = await call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    expect((await current.json() as { assets: Array<{ id: string; version: number }> }).assets)
      .toEqual([expect.objectContaining({ id: assetId, version: 1 })])
    const history = await call(`/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET')
    expect((await history.json() as { revisions: Array<{ version: number }> }).revisions.map(item => item.version)).toEqual([1])
  })
  it('allows only one concurrent update from the same expected asset version', async () => {
    const { call } = await mountedRoutes()
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Concurrent API import project' })).status).toBe(200)
    const initial = await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(0, 'https://example.test/concurrent?v=1')],
    })
    expect(initial.status).toBe(200)
    const update = (url: string) => call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(1, url)],
    })
    const results = await Promise.all([
      update('https://example.test/concurrent?v=2a'),
      update('https://example.test/concurrent?v=2b'),
    ])
    expect(results.map(result => result.status).sort()).toEqual([200, 409])
    const current = await call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    const currentAssets = (await current.json() as { assets: Array<{ id: string; version: number; request: { url: string } }> }).assets
    expect(currentAssets).toHaveLength(1)
    expect(currentAssets[0].id).toBe(assetId)
    expect(currentAssets[0].version).toBe(2)
    expect(['https://example.test/concurrent?v=2a', 'https://example.test/concurrent?v=2b']).toContain(currentAssets[0].request.url)
    const history = await call(`/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET')
    expect((await history.json() as { revisions: Array<{ version: number }> }).revisions.map(item => item.version).sort()).toEqual([1, 2])
  })
  it('compensates a real Host batch import when the storage backend fails on a later current-asset write', async () => {
    const pool = new MemoryMediaPool()
    const { call, close } = await mountedRoutes(pool)
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Storage failure import project' })).status).toBe(200)

    // The batch writes two immutable history rows first, then current assets.
    // Let both history rows and the first current asset persist; fail the second
    // current-asset write so Host must compensate across both domain tables.
    pool.failOnMutationNumbers.add(pool.mutationCount + 4)
    const failedImport = await call('/api/test-studio/api-request-assets', {
      projectId,
      collectionId,
      sourceType: 'manual',
      requests: [
        requestAsset(0, 'https://example.test/orders?v=1'),
        { ...requestAsset(0, 'https://example.test/customers?v=1'), id: 'api-history-request-second', name: 'Read customers' },
      ],
    })
    expect(failedImport.status).not.toBe(200)
    expect(await failedImport.json()).toMatchObject({
      error: expect.stringContaining('injected write failure'),
    })

    const current = await call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    expect(current.status).toBe(200)
    expect((await current.json() as { assets: unknown[] }).assets).toEqual([])

    for (const id of [assetId, 'api-history-request-second']) {
      const history = await call(
        `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${id}`, undefined, 'GET',
      )
      expect(history.status).toBe(200)
      expect((await history.json() as { revisions: unknown[] }).revisions).toEqual([])
    }

    // Reopen the same durable medium with a fresh Host context to ensure the
    // compensated state is not merely an in-memory view of the first domain.
    await close()
    const reopened = await mountedRoutes(pool)
    const afterRestart = await reopened.call(
      `/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET',
    )
    // Each mounted Host has its own project table handle over the same medium.
    // The project itself survives; neither half of the failed import does.
    expect(afterRestart.status).toBe(200)
    expect((await afterRestart.json() as { assets: unknown[] }).assets).toEqual([])
    for (const id of [assetId, 'api-history-request-second']) {
      const historyAfterRestart = await reopened.call(
        `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${id}`, undefined, 'GET',
      )
      expect(historyAfterRestart.status).toBe(200)
      expect((await historyAfterRestart.json() as { revisions: unknown[] }).revisions).toEqual([])
    }
  })


  it('repairs an incomplete Host batch rollback on restart and remains idempotent across another restart', async () => {
    const pool = new MemoryMediaPool()
    const { call, close } = await mountedRoutes(pool)
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Rollback failure import project' })).status).toBe(200)

    // History A, history B, and asset A are written; asset B then fails.
    // Fail compensation for asset A and its matching history A as well. The
    // remaining pair must stay mutually consistent and the route must not
    // report the failed batch as a successful import.
    const firstMutation = pool.mutationCount
    pool.failOnMutationNumbers.add(firstMutation + 4)
    pool.failOnMutationNumbers.add(firstMutation + 5)
    pool.failOnMutationNumbers.add(firstMutation + 7)
    const failedImport = await call('/api/test-studio/api-request-assets', {
      projectId,
      collectionId,
      sourceType: 'manual',
      requests: [
        requestAsset(0, 'https://example.test/orders?v=1'),
        { ...requestAsset(0, 'https://example.test/customers?v=1'), id: 'api-history-request-second', name: 'Read customers' },
      ],
    })
    expect(failedImport.status).not.toBe(200)
    expect(await failedImport.json()).toMatchObject({
      error: expect.stringContaining('rollback was incomplete'),
    })

    const current = await call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    expect(current.status).toBe(200)
    expect((await current.json() as { assets: Array<{ id: string; version: number }> }).assets).toEqual([
      expect.objectContaining({ id: assetId, version: 1 }),
    ])
    const survivingHistory = await call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET',
    )
    expect(survivingHistory.status).toBe(200)
    expect((await survivingHistory.json() as { revisions: Array<{ version: number }> }).revisions)
      .toEqual([expect.objectContaining({ version: 1 })])

    const secondAssetHistory = await call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=api-history-request-second`, undefined, 'GET',
    )
    expect(secondAssetHistory.status).toBe(404)

    await close()
    const reopened = await mountedRoutes(pool)
    const currentAfterRestart = await reopened.call(
      `/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET',
    )
    expect(currentAfterRestart.status).toBe(200)
    expect((await currentAfterRestart.json() as { assets: unknown[] }).assets).toEqual([])
    const historyAfterRestart = await reopened.call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET',
    )
    expect(historyAfterRestart.status).toBe(404)

    // A second restart must not replay the already completed repair or
    // resurrect records from the failed batch.
    await reopened.close()
    const reopenedAgain = await mountedRoutes(pool)
    const currentAfterSecondRestart = await reopenedAgain.call(
      `/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET',
    )
    expect(currentAfterSecondRestart.status).toBe(200)
    expect((await currentAfterSecondRestart.json() as { assets: unknown[] }).assets).toEqual([])
    const historyAfterSecondRestart = await reopenedAgain.call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET',
    )
    expect(historyAfterSecondRestart.status).toBe(404)
  })


  it('retries journal persistence, blocks writes, and resumes an interrupted repair on the next Host start', async () => {
    const pool = new MemoryMediaPool()
    const { call, close } = await mountedRoutes(pool)
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Repair retry project' })).status).toBe(200)

    const firstMutation = pool.mutationCount
    // Fail the second asset write, two compensating restores, and the first
    // repair-journal write. The journal retry should persist the recovery plan.
    for (const offset of [4, 5, 7, 8]) pool.failOnMutationNumbers.add(firstMutation + offset)
    const failedImport = await call('/api/test-studio/api-request-assets', {
      projectId,
      collectionId,
      sourceType: 'manual',
      requests: [
        requestAsset(0, 'https://example.test/orders?v=1'),
        { ...requestAsset(0, 'https://example.test/customers?v=1'), id: 'api-history-request-second', name: 'Read customers' },
      ],
    })
    expect(failedImport.status).not.toBe(200)
    expect(await failedImport.json()).toMatchObject({
      error: expect.stringContaining('rollback was incomplete'),
    })

    // A persisted repair journal is a write barrier until startup recovery
    // completes; reads remain available for diagnosis.
    const blockedWrite = await call('/api/test-studio/api-request-assets', {
      projectId,
      collectionId,
      sourceType: 'manual',
      requests: [requestAsset(0, 'https://example.test/blocked?v=1')],
    })
    expect(blockedWrite.status).toBe(503)

    await close()
    // Interrupt the first replay after the Host has reopened the medium.
    pool.failOnMutationNumbers.add(pool.mutationCount + 1)
    await expect(mountedRoutes(pool)).rejects.toThrow(/injected write failure/)

    // The journal remains needs_repair because the status transition is only
    // written after every before-image has been restored.
    const reopened = await mountedRoutes(pool)
    const currentAfterRecovery = await reopened.call(
      `/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET',
    )
    expect(currentAfterRecovery.status).toBe(200)
    expect((await currentAfterRecovery.json() as { assets: unknown[] }).assets).toEqual([])
    for (const id of [assetId, 'api-history-request-second']) {
      const history = await reopened.call(
        `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${id}`, undefined, 'GET',
      )
      expect(history.status).toBe(404)
    }

    const acceptedAfterRecovery = await reopened.call('/api/test-studio/api-request-assets', {
      projectId,
      collectionId,
      sourceType: 'manual',
      requests: [requestAsset(0, 'https://example.test/recovered?v=1')],
    })
    expect(acceptedAfterRecovery.status).toBe(200)
  })

  it('journals a partial workflow revision write and restores current plus history after Host restart', async () => {
    const pool = new MemoryMediaPool()
    const { call, close } = await mountedRoutes(pool)
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Workflow repair journal project' })).status).toBe(200)
    const requestUrlV1 = 'https://example.test/workflow-repair?v=1'
    expect((await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(0, requestUrlV1)],
    })).status).toBe(200)
    const stepV1 = { id: assetId, method: 'GET', url: requestUrlV1 }
    const created = await call('/api/test-studio/api-workflows', {
      projectId, name: 'Workflow revision v1', steps: [stepV1], expectedVersion: 0,
    })
    expect(created.status).toBe(200)
    const workflowId = (await created.json() as { workflow: { id: string; version: number } }).workflow.id

    // The v2 history row is written first, then publishing the current workflow
    // fails. Both compensating writes fail, so the journal retains the v1 before-image.
    const firstMutation = pool.mutationCount
    for (const offset of [2, 3, 4]) pool.failOnMutationNumbers.add(firstMutation + offset)
    const failedSave = await call('/api/test-studio/api-workflows', {
      projectId, id: workflowId, name: 'Workflow revision v2',
      steps: [{ ...stepV1, url: 'https://example.test/workflow-repair?v=2' }], expectedVersion: 1,
    })
    expect(failedSave.status).not.toBe(200)
    expect(await failedSave.json()).toMatchObject({ error: expect.stringContaining('rollback was incomplete') })

    await close()
    const reopened = await mountedRoutes(pool)
    const current = await reopened.call(`/api/test-studio/api-workflows?projectId=${projectId}`, undefined, 'GET')
    expect(current.status).toBe(200)
    expect((await current.json() as { workflows: Array<{ id: string; version: number; name: string }> }).workflows)
      .toEqual([expect.objectContaining({ id: workflowId, version: 1, name: 'Workflow revision v1' })])
    const history = await reopened.call(
      `/api/test-studio/api-workflows?projectId=${projectId}&assetId=${workflowId}`, undefined, 'GET',
    )
    expect(history.status).toBe(200)
    expect((await history.json() as { revisions: Array<{ version: number; snapshot: { name: string } }> }).revisions)
      .toEqual([expect.objectContaining({ version: 1, snapshot: expect.objectContaining({ name: 'Workflow revision v1' }) })])
  })
  it('repairs all four request and workflow tables after an interrupted workflow restore', async () => {
    const pool = new MemoryMediaPool()
    const { call, close } = await mountedRoutes(pool)
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Four-table workflow restore project' })).status).toBe(200)
    const requestUrl = 'https://example.test/four-table-restore?v=1'
    expect((await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(0, requestUrl)],
    })).status).toBe(200)
    const step = { id: assetId, method: 'GET', url: requestUrl }
    const created = await call('/api/test-studio/api-workflows', {
      projectId, name: 'Source workflow', steps: [step], expectedVersion: 0,
    })
    expect(created.status).toBe(200)
    const workflowId = (await created.json() as { workflow: { id: string } }).workflow.id

    // Restore writes request history, request asset, workflow history, then workflow asset.
    // Fail the last write and two compensations; recovery must replay before-images for all tables.
    const firstMutation = pool.mutationCount
    for (const offset of [4, 5, 7]) pool.failOnMutationNumbers.add(firstMutation + offset)
    const failedRestore = await call('/api/test-studio/api-workflows/restore', {
      projectId, assetId: workflowId, version: 1,
    })
    expect(failedRestore.status).not.toBe(201)
    expect(await failedRestore.json()).toMatchObject({ error: expect.stringContaining('rollback was incomplete') })

    await close()
    const reopened = await mountedRoutes(pool)
    const assets = await reopened.call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    expect(assets.status).toBe(200)
    expect((await assets.json() as { assets: Array<{ id: string }> }).assets.map(item => item.id)).toEqual([assetId])
    const workflows = await reopened.call(`/api/test-studio/api-workflows?projectId=${projectId}`, undefined, 'GET')
    expect(workflows.status).toBe(200)
    expect((await workflows.json() as { workflows: Array<{ id: string }> }).workflows.map(item => item.id)).toEqual([workflowId])
    const requestHistory = await reopened.call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET',
    )
    expect((await requestHistory.json() as { revisions: Array<{ version: number }> }).revisions.map(item => item.version)).toEqual([1])
    const workflowHistory = await reopened.call(
      `/api/test-studio/api-workflows?projectId=${projectId}&assetId=${workflowId}`, undefined, 'GET',
    )
    expect((await workflowHistory.json() as { revisions: Array<{ version: number }> }).revisions.map(item => item.version)).toEqual([1])
  })
  it('journals a failed request-asset deletion compensation and restores the before-image after restart', async () => {
    const pool = new MemoryMediaPool()
    const { call, close } = await mountedRoutes(pool)
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Delete repair journal project' })).status).toBe(200)
    expect((await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(0, 'https://example.test/delete-repair')],
    })).status).toBe(200)
    const firstMutation = pool.mutationCount
    pool.failOnMutationNumbers.add(firstMutation + 1)
    pool.failOnMutationNumbers.add(firstMutation + 2)
    const deletion = await call('/api/test-studio/api-request-assets', { projectId, id: assetId, expectedVersion: 1 }, 'DELETE')
    expect(deletion.status).not.toBe(200)
    expect(await deletion.json()).toMatchObject({ error: expect.stringContaining('rollback was incomplete') })
    await close()
    const reopened = await mountedRoutes(pool)
    const current = await reopened.call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    expect(current.status).toBe(200)
    expect((await current.json() as { assets: Array<{ id: string; version: number }> }).assets)
      .toEqual([expect.objectContaining({ id: assetId, version: 1 })])
    const history = await reopened.call(`/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET')
    expect(history.status).toBe(200)
    expect((await history.json() as { revisions: Array<{ version: number }> }).revisions.map(item => item.version)).toEqual([1])
  })

  it('journals a failed workflow deletion compensation and restores the before-image after restart', async () => {
    const pool = new MemoryMediaPool()
    const { call, close } = await mountedRoutes(pool)
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Workflow delete repair project' })).status).toBe(200)
    expect((await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', requests: [requestAsset(0, 'https://example.test/workflow-delete-repair')],
    })).status).toBe(200)
    const created = await call('/api/test-studio/api-workflows', {
      projectId, name: 'Delete repair workflow',
      steps: [{ id: assetId, method: 'GET', url: 'https://example.test/workflow-delete-repair' }], expectedVersion: 0,
    })
    expect(created.status).toBe(200)
    const workflowId = (await created.json() as { workflow: { id: string } }).workflow.id
    const firstMutation = pool.mutationCount
    pool.failOnMutationNumbers.add(firstMutation + 1)
    pool.failOnMutationNumbers.add(firstMutation + 2)
    const deletion = await call('/api/test-studio/api-workflows', { projectId, id: workflowId }, 'DELETE')
    expect(deletion.status).not.toBe(200)
    expect(await deletion.json()).toMatchObject({ error: expect.stringContaining('rollback was incomplete') })
    await close()
    const reopened = await mountedRoutes(pool)
    const current = await reopened.call(`/api/test-studio/api-workflows?projectId=${projectId}`, undefined, 'GET')
    expect(current.status).toBe(200)
    expect((await current.json() as { workflows: Array<{ id: string; version: number }> }).workflows)
      .toEqual([expect.objectContaining({ id: workflowId, version: 1 })])
    const history = await reopened.call(`/api/test-studio/api-workflows?projectId=${projectId}&assetId=${workflowId}`, undefined, 'GET')
    expect(history.status).toBe(200)
    expect((await history.json() as { revisions: Array<{ version: number }> }).revisions.map(item => item.version)).toEqual([1])
  })
  it('blocks further mutations when both durable repair-journal writes fail', async () => {
    const pool = new MemoryMediaPool()
    const { call } = await mountedRoutes(pool)
    const isolatedProjectId = 'api-history-journal-failure'
    expect((await call('/api/test-studio/projects', { id: isolatedProjectId, name: 'Journal failure project' })).status).toBe(200)

    const firstMutation = pool.mutationCount
    // Fail the second asset write, two compensating restores, and both
    // attempts to persist the only durable repair instructions.
    for (const offset of [4, 5, 7, 8, 9]) pool.failOnMutationNumbers.add(firstMutation + offset)
    const failedImport = await call('/api/test-studio/api-request-assets', {
      projectId: isolatedProjectId,
      collectionId,
      sourceType: 'manual',
      requests: [
        requestAsset(0, 'https://example.test/journal-a?v=1'),
        { ...requestAsset(0, 'https://example.test/journal-b?v=1'), id: 'api-journal-failure-second', name: 'Read second' },
      ],
    })
    expect(failedImport.status).not.toBe(200)
    expect(await failedImport.json()).toMatchObject({
      error: expect.stringContaining('repair journal could not be persisted after retry'),
    })

    const blockedWrite = await call('/api/test-studio/api-request-assets', {
      projectId: isolatedProjectId,
      collectionId,
      sourceType: 'manual',
      requests: [requestAsset(0, 'https://example.test/must-not-write?v=1')],
    })
    expect(blockedWrite.status).toBe(503)

    const blockedAssetRestore = await call('/api/test-studio/api-request-assets/restore', {
      projectId: isolatedProjectId, assetId, version: 1,
    })
    expect(blockedAssetRestore.status).toBe(503)

    const blockedWorkflowSave = await call('/api/test-studio/api-workflows', {
      projectId: isolatedProjectId, expectedVersion: 0, name: 'Must remain blocked',
      steps: [{ id: assetId, method: 'GET', url: 'https://example.test/orders' }],
    })
    expect(blockedWorkflowSave.status).toBe(503)

    const blockedWorkflowDelete = await call('/api/test-studio/api-workflows', {
      projectId: isolatedProjectId, id: 'apiwf-must-not-delete',
    }, 'DELETE')
    expect(blockedWorkflowDelete.status).toBe(503)
  })


  it('replays a durable import batch receipt across restart and rejects key reuse with changed content', async () => {
    const pool = new MemoryMediaPool()
    const { call, close } = await mountedRoutes(pool)
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Durable import idempotency' })).status).toBe(200)
    const payload = {
      projectId, collectionId, sourceType: 'manual', batchId: 'batch-replay-001',
      requests: [requestAsset(0, 'https://example.test/idempotent?v=1')],
    }
    const [first, concurrentRetry] = await Promise.all([
      call('/api/test-studio/api-request-assets', payload),
      call('/api/test-studio/api-request-assets', payload),
    ])
    expect(first.status).toBe(200)
    expect(concurrentRetry.status).toBe(200)
    const firstAssets = (await first.json() as { assets: Array<{ id: string; version: number }> }).assets
    expect(firstAssets).toMatchObject([{ id: assetId, version: 1 }])
    expect((await concurrentRetry.json() as { assets: Array<{ id: string; version: number }> }).assets).toEqual(firstAssets)

    const retry = await call('/api/test-studio/api-request-assets', payload)
    expect(retry.status).toBe(200)
    expect((await retry.json() as { assets: Array<{ id: string; version: number }> }).assets).toEqual(firstAssets)

    // JSON object key order is not semantic: equivalent payloads must share the same durable digest.
    const reorderedPayload = {
      batchId: payload.batchId,
      sourceType: payload.sourceType,
      requests: payload.requests.map(item => ({
        url: item.url, method: item.method, headers: item.headers, id: item.id, name: item.name, expectedVersion: item.expectedVersion,
      })),
      collectionId: payload.collectionId,
      projectId: payload.projectId,
    }
    const reorderedRetry = await call('/api/test-studio/api-request-assets', reorderedPayload)
    expect(reorderedRetry.status).toBe(200)
    expect((await reorderedRetry.json() as { assets: Array<{ id: string; version: number }> }).assets).toEqual(firstAssets)

    const changedPayload = {
      ...payload,
      requests: [requestAsset(0, 'https://example.test/idempotent?v=2')],
    }
    const keyReuse = await call('/api/test-studio/api-request-assets', changedPayload)
    expect(keyReuse.status).toBe(409)

    // A later edit must not rewrite the immutable result associated with the original batch.
    const updated = await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual',
      requests: [requestAsset(1, 'https://example.test/idempotent?v=2')],
    })
    expect(updated.status).toBe(200)
    expect((await updated.json() as { assets: Array<{ id: string; version: number }> }).assets)
      .toMatchObject([{ id: assetId, version: 2 }])
    const replayAfterEdit = await call('/api/test-studio/api-request-assets', payload)
    expect(replayAfterEdit.status).toBe(200)
    expect((await replayAfterEdit.json() as { assets: Array<{ id: string; version: number }> }).assets).toEqual(firstAssets)

    await close()
    const reopened = await mountedRoutes(pool)
    const afterRestart = await reopened.call('/api/test-studio/api-request-assets', payload)
    expect(afterRestart.status).toBe(200)
    expect((await afterRestart.json() as { assets: Array<{ id: string; version: number }> }).assets).toEqual(firstAssets)
    const currentAfterRestart = await reopened.call(
      `/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET',
    )
    expect((await currentAfterRestart.json() as { assets: Array<{ id: string; version: number }> }).assets)
      .toMatchObject([{ id: assetId, version: 2 }])

    const history = await reopened.call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET',
    )
    expect(history.status).toBe(200)
    expect((await history.json() as { revisions: Array<{ version: number }> }).revisions.map(item => item.version)).toEqual([2, 1])
  })


  it('fails closed when a durable batch receipt survives but its immutable snapshot is missing', async () => {
    const pool = new MemoryMediaPool()
    const { call, close } = await mountedRoutes(pool)
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Missing batch snapshot' })).status).toBe(200)
    const payload = {
      projectId, collectionId, sourceType: 'manual', batchId: 'batch-missing-snapshot',
      requests: [requestAsset(0, 'https://example.test/missing-snapshot')],
    }
    const imported = await call('/api/test-studio/api-request-assets', payload)
    expect(imported.status).toBe(200)
    await close()

    // Simulate on-disk damage: keep the durable receipt but remove its referenced immutable history row.
    const medium = [...pool.media.values()].find(item =>
      item.tables.has('api_import_batches') && item.tables.has('api_request_asset_history'))
    expect(medium).toBeDefined()
    const historyTable = medium?.tables.get('api_request_asset_history')
    expect(historyTable).toBeDefined()
    for (const [key, value] of historyTable ?? []) {
      if (typeof value === 'object' && value !== null && 'assetId' in value
        && (value as { assetId?: unknown }).assetId === assetId) historyTable?.delete(key)
    }

    const reopened = await mountedRoutes(pool)
    const retry = await reopened.call('/api/test-studio/api-request-assets', payload)
    expect(retry.status).toBe(409)
    expect(await retry.json()).toMatchObject({
      error: expect.stringContaining('immutable result snapshots are unavailable or ambiguous'),
    })
    const current = await reopened.call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    expect((await current.json() as { assets: Array<{ id: string; version: number }> }).assets)
      .toMatchObject([{ id: assetId, version: 1 }])
  })


  it('validates the entire import batch before persisting any request or history row', async () => {
    const { call } = await mountedRoutes()
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Import validation atomicity' })).status).toBe(200)
    const validFirst = { ...requestAsset(0, 'https://example.test/valid-first'), id: 'api-import-valid-first' }
    const invalidSecond = {
      ...requestAsset(0, 'https://example.test/invalid-second'),
      id: 'api-import-invalid-second',
      headers: [{ name: 'Authorization', value: 'plaintext-secret-must-not-persist' }],
    }
    const rejected = await call('/api/test-studio/api-request-assets', {
      projectId, collectionId, sourceType: 'manual', batchId: 'batch-invalid-second',
      requests: [validFirst, invalidSecond],
    })
    expect(rejected.status).toBe(400)

    const current = await call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    expect(current.status).toBe(200)
    expect((await current.json() as { assets: unknown[] }).assets).toEqual([])
    for (const id of [validFirst.id, invalidSecond.id]) {
      const history = await call(
        `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${id}`, undefined, 'GET',
      )
      expect(history.status).toBe(404)
    }
  })


  it('compensates asset and history writes when durable batch receipt persistence fails', async () => {
    const pool = new MemoryMediaPool()
    const { call } = await mountedRoutes(pool)
    expect((await call('/api/test-studio/projects', { id: projectId, name: 'Import receipt rollback' })).status).toBe(200)
    const payload = {
      projectId, collectionId, sourceType: 'manual', batchId: 'batch-receipt-failure',
      requests: [requestAsset(0, 'https://example.test/receipt-failure')],
    }
    // One history write, one current-asset write, then the batch receipt.
    pool.failOnMutationNumbers.add(pool.mutationCount + 3)
    const failed = await call('/api/test-studio/api-request-assets', payload)
    expect(failed.status).not.toBe(200)

    const current = await call(`/api/test-studio/api-request-assets?projectId=${projectId}`, undefined, 'GET')
    expect(current.status).toBe(200)
    expect((await current.json() as { assets: unknown[] }).assets).toEqual([])
    const history = await call(
      `/api/test-studio/api-request-assets?projectId=${projectId}&assetId=${assetId}`, undefined, 'GET',
    )
    expect(history.status).toBe(404)

    // The failed receipt must not reserve the key: a clean retry commits v1.
    const retry = await call('/api/test-studio/api-request-assets', payload)
    expect(retry.status).toBe(200)
    expect((await retry.json() as { assets: Array<{ version: number }> }).assets).toMatchObject([{ version: 1 }])
  })

  it('scopes durable import batch identifiers independently per project', async () => {
    const { call } = await mountedRoutes()
    const secondProjectId = 'api-history-batch-scope-project'
    const firstProject = await call('/api/test-studio/projects', { id: projectId, name: 'Batch scope project A' })
    const secondProject = await call('/api/test-studio/projects', { id: secondProjectId, name: 'Batch scope project B' })
    expect(firstProject.status).toBe(200)
    expect(secondProject.status).toBe(200)

    const firstPayload = {
      projectId, collectionId, sourceType: 'manual', batchId: 'shared-batch-id',
      requests: [requestAsset(0, 'https://example.test/project-a')],
    }
    const secondPayload = {
      projectId: secondProjectId, collectionId, sourceType: 'manual', batchId: 'shared-batch-id',
      requests: [{
        ...requestAsset(0, 'https://example.test/project-b'),
        id: 'api-history-request-project-b',
      }],
    }
    const firstImport = await call('/api/test-studio/api-request-assets', firstPayload)
    const secondImport = await call('/api/test-studio/api-request-assets', secondPayload)
    expect(firstImport.status).toBe(200)
    expect(secondImport.status).toBe(200)

    const firstReplay = await call('/api/test-studio/api-request-assets', firstPayload)
    const secondReplay = await call('/api/test-studio/api-request-assets', secondPayload)
    expect(firstReplay.status).toBe(200)
    expect(secondReplay.status).toBe(200)
    expect((await firstReplay.json() as { assets: Array<{ id: string; version: number; request: { url: string } }> }).assets)
      .toMatchObject([{ id: assetId, version: 1, request: { url: 'https://example.test/project-a' } }])
    expect((await secondReplay.json() as { assets: Array<{ id: string; version: number; request: { url: string } }> }).assets)
      .toMatchObject([{
        id: 'api-history-request-project-b',
        version: 1,
        request: { url: 'https://example.test/project-b' },
      }])
  })

})
