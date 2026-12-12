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

export interface ApiAssetRevisionOperation<T = unknown> {
  table: ApiAssetRevisionTable<T>
  id: string
  value: T
}

/**
 * Apply writes spanning multiple domain tables as one compensating transaction.
 * Rollback handlers are registered before writes because a backend may mutate
 * storage and then reject its promise.
 */
export async function persistApiAssetRevisionOperations(
  operations: readonly ApiAssetRevisionOperation[],
): Promise<void> {
  const rollback: Array<() => Promise<unknown>> = []
  try {
    for (const operation of operations) {
      const previous = operation.table.get(operation.id)
      rollback.push(async () => {
        if (previous === undefined) await operation.table.delete(operation.id)
        else await operation.table.put(operation.id, previous)
      })
      await operation.table.put(operation.id, operation.value)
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

/**
 * Keep the current asset and its immutable revision in sync. History is
 * written first so a visible current version never points at a missing revision.
 */
export async function persistApiAssetRevisionBatch<TAsset, THistory>(
  writes: readonly ApiAssetRevisionWrite<TAsset, THistory>[],
  assets: ApiAssetRevisionTable<TAsset>,
  history: ApiAssetRevisionTable<THistory>,
): Promise<void> {
  const operations: ApiAssetRevisionOperation[] = []
  for (const item of writes) {
    operations.push(
      { table: history, id: item.historyId, value: item.history },
      { table: assets, id: item.assetId, value: item.asset },
    )
  }
  await persistApiAssetRevisionOperations(operations)
}
