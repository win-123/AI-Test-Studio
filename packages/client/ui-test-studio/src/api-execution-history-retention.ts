export interface ApiExecutionHistoryRetentionRecord {
  id: string
  startedAt: string
}

/**
 * Selects deterministic pruning candidates. Pruning is opt-in and records
 * referenced by findings or execution comparisons are never selected.
 */
export function selectApiExecutionHistoryPruneCandidates(
  records: readonly ApiExecutionHistoryRetentionRecord[],
  options: { enabled: boolean; maxRecords: number; protectedIds?: ReadonlySet<string> },
): string[] {
  if (!options.enabled || !Number.isSafeInteger(options.maxRecords) || options.maxRecords < 1) return []
  const protectedIds = options.protectedIds ?? new Set<string>()
  const ordered = [...records].sort((a, b) =>
    b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id),
  )
  if (ordered.length <= options.maxRecords) return []
  const candidates: string[] = []
  for (const record of ordered.slice(options.maxRecords)) {
    if (!protectedIds.has(record.id)) candidates.push(record.id)
  }
  return candidates
}

export interface ApiExecutionHistoryPageRecord {
  id: string
  startedAt: string
}

export interface ApiExecutionHistoryPage<T extends ApiExecutionHistoryPageRecord> {
  items: T[]
  nextCursor?: string
  hasMore: boolean
}

export function paginateApiExecutionHistory<T extends ApiExecutionHistoryPageRecord>(
  records: readonly T[],
  options: { limit: number; cursor?: string },
): ApiExecutionHistoryPage<T> | undefined {
  if (!Number.isSafeInteger(options.limit) || options.limit < 1 || options.limit > 100) return undefined
  const ordered = [...records].sort((a, b) =>
    b.startedAt.localeCompare(a.startedAt) || b.id.localeCompare(a.id),
  )
  let start = 0
  if (options.cursor) {
    const cursorIndex = ordered.findIndex(record => record.id === options.cursor)
    if (cursorIndex < 0) return undefined
    start = cursorIndex + 1
  }
  const items = ordered.slice(start, start + options.limit)
  const hasMore = start + items.length < ordered.length
  return {
    items,
    hasMore,
    ...(hasMore && items.length ? { nextCursor: items[items.length - 1].id } : {}),
  }
}
