import { describe, expect, it } from 'vitest'
import { persistApiAssetRevisionBatch, persistApiAssetRevisionOperations } from '../src/api-asset-revision-persistence.js'
import { createAsyncMutationLock } from '../src/secret-protection.js'

function table<T>(initial: Record<string, T> = {}) {
  const records = new Map(Object.entries(initial))
  let failPut: ((id: string, value: T) => boolean) | undefined
  let failAfterPut: ((id: string, value: T) => boolean) | undefined
  return {
    get: (id: string) => records.get(id),
    put: async (id: string, value: T) => {
      if (failPut?.(id, value)) throw new Error(`injected write failure: ${id}`)
      records.set(id, structuredClone(value))
      if (failAfterPut?.(id, value)) throw new Error(`injected post-write failure: ${id}`)
    },
    delete: async (id: string) => { records.delete(id) },
    values: () => Object.fromEntries(records),
    failWhen: (predicate: (id: string, value: T) => boolean) => { failPut = predicate },
    failAfterWrite: (predicate: (id: string, value: T) => boolean) => { failAfterPut = predicate },
  }
}

describe('API asset revision batch persistence', () => {
  it('queues readers behind an in-flight import commit on the shared Host mutation lock', async () => {
    const withLock = createAsyncMutationLock()
    const events: string[] = []
    let releaseWriter!: () => void
    let signalWriterStarted!: () => void
    const writerStarted = new Promise<void>(resolve => { signalWriterStarted = resolve })
    const writerGate = new Promise<void>(resolve => { releaseWriter = resolve })

    const writer = withLock(async () => {
      events.push('write-start')
      signalWriterStarted()
      await writerGate
      events.push('write-finish')
    })
    await writerStarted
    const reader = withLock(async () => { events.push('read-snapshot') })

    expect(events).toEqual(['write-start'])
    releaseWriter()
    await Promise.all([writer, reader])
    expect(events).toEqual(['write-start', 'write-finish', 'read-snapshot'])
  })

  it('restores all current assets and removes staged history when a later revision write fails', async () => {
    const assets = table({ first: { version: 1, value: 'old-first' }, second: { version: 4, value: 'old-second' } })
    const history = table({ old: { assetId: 'first', version: 1 } })
    history.failWhen(id => id === 'history-second')

    await expect(persistApiAssetRevisionBatch([
      { assetId: 'first', historyId: 'history-first', asset: { version: 2, value: 'new-first' }, history: { assetId: 'first', version: 2 } },
      { assetId: 'second', historyId: 'history-second', asset: { version: 5, value: 'new-second' }, history: { assetId: 'second', version: 5 } },
    ], assets, history)).rejects.toThrow('injected write failure')

    expect(assets.values()).toEqual({
      first: { version: 1, value: 'old-first' },
      second: { version: 4, value: 'old-second' },
    })
    expect(history.values()).toEqual({ old: { assetId: 'first', version: 1 } })
  })

  it('rolls back a mixed create-and-update batch when a later current asset write mutates then fails', async () => {
    const assets = table({ existing: { version: 3, value: 'before' } })
    const history = table({ previous: { assetId: 'existing', version: 3 } })
    assets.failAfterWrite(id => id === 'new-asset')

    await expect(persistApiAssetRevisionBatch([
      { assetId: 'existing', historyId: 'history-existing-v4', asset: { version: 4, value: 'updated' }, history: { assetId: 'existing', version: 4 } },
      { assetId: 'new-asset', historyId: 'history-new-v1', asset: { version: 1, value: 'created' }, history: { assetId: 'new-asset', version: 1 } },
    ], assets, history)).rejects.toThrow('injected post-write failure')

    expect(assets.values()).toEqual({ existing: { version: 3, value: 'before' } })
    expect(history.values()).toEqual({ previous: { assetId: 'existing', version: 3 } })
  })

  it('rolls back a newly created asset when its current-record write fails', async () => {
    const assets = table<{ version: number }>({})
    assets.failWhen(id => id === 'new-asset')
    const history = table<{ version: number }>({})

    await expect(persistApiAssetRevisionBatch([
      { assetId: 'new-asset', historyId: 'new-history', asset: { version: 1 }, history: { version: 1 } },
    ], assets, history)).rejects.toThrow('injected write failure')

    expect(assets.values()).toEqual({})
    expect(history.values()).toEqual({})
  })

  it('repairs a storage adapter that mutates a history key before rejecting the write', async () => {
    const assets = table<{ version: number }>({})
    const history = table<{ version: number }>({})
    history.failAfterWrite(id => id === 'history-1')

    await expect(persistApiAssetRevisionBatch([
      { assetId: 'asset-1', historyId: 'history-1', asset: { version: 1 }, history: { version: 1 } },
    ], assets, history)).rejects.toThrow('injected post-write failure')

    expect(assets.values()).toEqual({})
    expect(history.values()).toEqual({})
  })

  it('rolls back request assets and workflow records when the final workflow history write fails', async () => {
    const requestAssets = table<{ version: number }>({})
    const requestHistory = table<{ assetId: string; version: number }>({})
    const workflows = table<{ version: number }>({})
    const workflowHistory = table<{ version: number }>({})
    workflowHistory.failAfterWrite(id => id === 'workflow-history-1')

    await expect(persistApiAssetRevisionOperations([
      { table: requestHistory, id: 'request-history-1', value: { assetId: 'request-1', version: 1 } },
      { table: requestAssets, id: 'request-1', value: { version: 1 } },
      { table: workflows, id: 'workflow-1', value: { version: 1 } },
      { table: workflowHistory, id: 'workflow-history-1', value: { version: 1 } },
    ])).rejects.toThrow('injected post-write failure')

    expect(requestHistory.values()).toEqual({})
    expect(requestAssets.values()).toEqual({})
    expect(workflows.values()).toEqual({})
    expect(workflowHistory.values()).toEqual({})
  })

  it('restores pre-existing records across tables when a later write fails', async () => {
    const requestAssets = table({ request: { version: 3 } })
    const requestHistory = table({ old: { assetId: 'request', version: 3 } })
    const workflows = table({ workflow: { version: 2 } })
    const workflowHistory = table({ old: { version: 2 } })
    workflowHistory.failWhen(id => id === 'new-history')

    await expect(persistApiAssetRevisionOperations([
      { table: requestHistory, id: 'new-request-history', value: { assetId: 'request', version: 4 } },
      { table: requestAssets, id: 'request', value: { version: 4 } },
      { table: workflows, id: 'workflow', value: { version: 3 } },
      { table: workflowHistory, id: 'new-history', value: { version: 3 } },
    ])).rejects.toThrow('injected write failure')

    expect(requestAssets.values()).toEqual({ request: { version: 3 } })
    expect(requestHistory.values()).toEqual({ old: { assetId: 'request', version: 3 } })
    expect(workflows.values()).toEqual({ workflow: { version: 2 } })
    expect(workflowHistory.values()).toEqual({ old: { version: 2 } })
  })


  it('rolls back a workflow update when its immutable workflow history write fails after mutation', async () => {
    const workflows = table({ workflow: { version: 4, name: 'previous' } })
    const history = table({ previous: { version: 4, name: 'previous' } })
    history.failAfterWrite(id => id === 'history-v5')

    await expect(persistApiAssetRevisionOperations([
      { table: history, id: 'history-v5', value: { version: 5, name: 'next' } },
      { table: workflows, id: 'workflow', value: { version: 5, name: 'next' } },
    ])).rejects.toThrow('injected post-write failure')

    expect(workflows.values()).toEqual({ workflow: { version: 4, name: 'previous' } })
    expect(history.values()).toEqual({ previous: { version: 4, name: 'previous' } })
  })

  it('removes a new workflow draft if its history cannot be persisted', async () => {
    const workflows = table<{ version: number }>({})
    const history = table<{ version: number }>({})
    history.failWhen(id => id === 'history-new')

    await expect(persistApiAssetRevisionOperations([
      { table: history, id: 'history-new', value: { version: 1 } },
      { table: workflows, id: 'workflow-new', value: { version: 1 } },
    ])).rejects.toThrow('injected write failure')

    expect(workflows.values()).toEqual({})
    expect(history.values()).toEqual({})
  })

  it('exposes safe rollback diagnostics when a compensation write also fails', async () => {
    const assets = table({ existing: { version: 1 } })
    const history = table<{ assetId: string; version: number }>({})
    assets.failWhen(id => id === 'existing')

    let failure: unknown
    try {
      await persistApiAssetRevisionOperations([
        { table: history, id: 'staged-history', value: { assetId: 'existing', version: 2 } },
        { table: assets, id: 'existing', value: { version: 2 } },
      ])
    } catch (error) {
      failure = error
    }

    expect(failure).toMatchObject({
      name: 'ApiAssetRevisionRollbackError',
      message: expect.stringContaining('rollback was incomplete'),
    })
    expect((failure as Error & { cause?: { rollbackOperationIds?: string[] } }).cause?.rollbackOperationIds).toEqual(['existing'])
    expect(history.values()).toEqual({})
  })

  it('commits every current record only after its immutable revision is stored', async () => {
    const writes: string[] = []
    const assets = {
      get: (_id: string) => undefined,
      put: async (id: string, _value: { version: number }) => { writes.push(`asset:${id}`) },
      delete: async (_id: string) => undefined,
    }
    const history = {
      get: (_id: string) => undefined,
      put: async (id: string, _value: { version: number }) => { writes.push(`history:${id}`) },
      delete: async (_id: string) => undefined,
    }

    await persistApiAssetRevisionBatch([
      { assetId: 'asset-1', historyId: 'history-1', asset: { version: 1 }, history: { version: 1 } },
      { assetId: 'asset-2', historyId: 'history-2', asset: { version: 1 }, history: { version: 1 } },
    ], assets, history)

    expect(writes).toEqual([
      'history:history-1',
      'history:history-2',
      'asset:asset-1',
      'asset:asset-2',
    ])
  })
  it('rolls back a restored request draft when its immutable history write fails after mutation', async () => {
    const assets = table<{ version: number; restoredFrom: string }>({})
    const history = table<{ assetId: string; version: number }>({})
    history.failAfterWrite(id => id === 'restore-history')

    await expect(persistApiAssetRevisionOperations([
      {
        table: history,
        id: 'restore-history',
        value: { assetId: 'restored-request', version: 1 },
      },
      {
        table: assets,
        id: 'restored-request',
        value: { version: 1, restoredFrom: 'original-request@3' },
      },
    ])).rejects.toThrow('injected post-write failure')

    expect(history.values()).toEqual({})
    expect(assets.values()).toEqual({})
  })

  it('rolls back every restored request draft if the final workflow history write fails', async () => {
    const assets = table<{ version: number }>({})
    const history = table<{ assetId: string; version: number }>({})
    const workflows = table<{ version: number }>({})
    const workflowHistory = table<{ version: number }>({})
    workflowHistory.failAfterWrite(id => id === 'restored-workflow-history')

    await expect(persistApiAssetRevisionOperations([
      { table: history, id: 'request-history-a', value: { assetId: 'request-a', version: 1 } },
      { table: assets, id: 'request-a', value: { version: 1 } },
      { table: history, id: 'request-history-b', value: { assetId: 'request-b', version: 1 } },
      { table: assets, id: 'request-b', value: { version: 1 } },
      { table: workflowHistory, id: 'restored-workflow-history', value: { version: 1 } },
      { table: workflows, id: 'restored-workflow', value: { version: 1 } },
    ])).rejects.toThrow('injected post-write failure')

    expect(history.values()).toEqual({})
    expect(assets.values()).toEqual({})
    expect(workflowHistory.values()).toEqual({})
    expect(workflows.values()).toEqual({})
  })

})
