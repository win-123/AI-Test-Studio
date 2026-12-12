export interface ApiAssetRevisionWrite<TAsset, THistory> {
  assetId: string
  historyId: string
  asset: TAsset
  history: THistory
}

export interface ApiAssetRevisionTable<T> {
  get(id: string): T | undefined
  put(id: string, value: T): Promise<unknown>
  delete(id: string): Promise<unknown>
}

/**
 * Keep the current asset and its immutable revision in sync. If any write
 * fails, restore every touched key to its pre-batch value before propagating
 * the original error. History is written first so a visible current version
 * never points at a revision that has not yet been persisted.
 */
export async function persistApiAssetRevisionBatch<TAsset, THistory>(
  writes: readonly ApiAssetRevisionWrite<TAsset, THistory>[],
  assets: ApiAssetRevisionTable<TAsset>,
  history: ApiAssetRevisionTable<THistory>,
): Promise<void> {
  const rollback: Array<() => Promise<unknown>> = []
  try {
    for (const item of writes) {
      const previousAsset = assets.get(item.assetId)
      const previousHistory = history.get(item.historyId)
      await history.put(item.historyId, item.history)
      rollback.push(async () => {
        if (previousHistory === undefined) await history.delete(item.historyId)
        else await history.put(item.historyId, previousHistory)
      })
      await assets.put(item.assetId, item.asset)
      rollback.push(async () => {
        if (previousAsset === undefined) await assets.delete(item.assetId)
        else await assets.put(item.assetId, previousAsset)
      })
    }
  } catch (error) {
    const rollbackErrors: unknown[] = []
    for (const restore of rollback.reverse()) {
      try { await restore() } catch (rollbackError) { rollbackErrors.push(rollbackError) }
    }
    if (rollbackErrors.length) {
      const failure = new Error('API asset revision batch failed and rollback was incomplete; reconcile the asset and history records before retrying.')
      Object.defineProperty(failure, 'cause', { value: { operationError: error, rollbackErrors } })
      throw failure
    }
    throw error
  }
}
