import { describe, expect, it } from 'vitest'
import { persistApiAssetRevisionBatch } from '../src/api-asset-revision-persistence.js'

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
    ], assets, history)

    expect(writes).toEqual(['history:history-1', 'asset:asset-1'])
  })
})
