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

export type ApiAssetRepairTable = 'assets' | 'history' | 'workflow_assets' | 'workflow_history' | 'import_batches'

export interface ApiAssetRevisionOperation<T = unknown> {
  table: ApiAssetRevisionTable<T>
  repairTable?: ApiAssetRepairTable
  action?: 'put' | 'delete'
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
  recordIncompleteRollback?: (snapshots: ApiAssetRepairSnapshot[], error: unknown) => Promise<void>,
): Promise<void> {
  const snapshots: ApiAssetRepairSnapshot[] = operations.flatMap(operation => {
    if (!operation.repairTable) return []
    const previous = operation.table.get(operation.id)
    return [{ table: operation.repairTable, id: operation.id, existed: previous !== undefined, ...(previous === undefined ? {} : { previous }) }]
  })
  const rollback: Array<{ id: string; restore: () => Promise<unknown> }> = []
  try {
    for (const operation of operations) {
      const previous = operation.table.get(operation.id)
      rollback.push({
        id: operation.id,
        restore: async () => {
          if (previous === undefined) await operation.table.delete(operation.id)
          else await operation.table.put(operation.id, previous)
        },
      })
      if (operation.action === 'delete') await operation.table.delete(operation.id)
      else await operation.table.put(operation.id, operation.value)
    }
  } catch (error) {
    const rollbackErrors: unknown[] = []
    const rollbackOperationIds: string[] = []
    for (const item of rollback.reverse()) {
      try { await item.restore() } catch (rollbackError) {
        rollbackErrors.push(rollbackError)
        rollbackOperationIds.push(item.id)
      }
    }
    if (rollbackErrors.length) {
      const failure = new Error(
        `API persistence failed and rollback was incomplete (${rollbackErrors.length} restore operation(s)); affected records require reconciliation before retrying.`,
      )
      failure.name = 'ApiAssetRevisionRollbackError'
      Object.defineProperty(failure, 'cause', {
        value: { operationError: error, rollbackErrors, rollbackOperationIds },
      })
      if (recordIncompleteRollback) await recordIncompleteRollback(snapshots, failure)
      throw failure
    }
    throw error
  }
}

/**
 * Keep the current asset and its immutable revision in sync. History is
 * written first so a visible current version never points at a missing revision.
 */
export interface ApiAssetRepairSnapshot {
  table: ApiAssetRepairTable
  id: string
  existed: boolean
  previous?: unknown
}

export async function persistApiAssetRevisionBatch<TAsset, THistory>(
  writes: readonly ApiAssetRevisionWrite<TAsset, THistory>[],
  assets: ApiAssetRevisionTable<TAsset>,
  history: ApiAssetRevisionTable<THistory>,
  recordIncompleteRollback?: (snapshots: ApiAssetRepairSnapshot[], error: unknown) => Promise<void>,
  additionalOperations: readonly ApiAssetRevisionOperation[] = [],
): Promise<void> {
  const operations: ApiAssetRevisionOperation[] = []
  // Stage every immutable revision before publishing current asset records.
  // This ensures no current asset can point to a revision that has not yet been
  // written; compensating rollback handles failures during the publish phase.
  for (const item of writes) {
    operations.push({ table: history, repairTable: 'history', id: item.historyId, value: item.history })
  }
  for (const item of writes) {
    operations.push({ table: assets, repairTable: 'assets', id: item.assetId, value: item.asset })
  }
  operations.push(...additionalOperations)
  const snapshots: ApiAssetRepairSnapshot[] = [
    ...writes.map(item => {
      const previous = history.get(item.historyId)
      return { table: 'history' as const, id: item.historyId, existed: previous !== undefined, ...(previous === undefined ? {} : { previous }) }
    }),
    ...writes.map(item => {
      const previous = assets.get(item.assetId)
      return { table: 'assets' as const, id: item.assetId, existed: previous !== undefined, ...(previous === undefined ? {} : { previous }) }
    }),
    ...additionalOperations.flatMap(operation => operation.repairTable ? [{
      table: operation.repairTable, id: operation.id, existed: operation.table.get(operation.id) !== undefined,
      ...(operation.table.get(operation.id) === undefined ? {} : { previous: operation.table.get(operation.id) }),
    }] : []),
  ]
  try {
    await persistApiAssetRevisionOperations(operations)
  } catch (error) {
    if (recordIncompleteRollback && error instanceof Error && error.name === 'ApiAssetRevisionRollbackError') {
      await recordIncompleteRollback(snapshots, error)
    }
    throw error
  }
}
