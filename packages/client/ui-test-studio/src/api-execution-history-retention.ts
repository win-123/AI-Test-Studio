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
  let remaining = ordered
  if (options.cursor) {
    let decoded: unknown
    try { decoded = JSON.parse(decodeURIComponent(options.cursor)) as unknown } catch { return undefined }
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)
      || typeof (decoded as { startedAt?: unknown }).startedAt !== 'string'
      || typeof (decoded as { id?: unknown }).id !== 'string') return undefined
    const cursor = decoded as { startedAt: string; id: string }
    if (!cursor.id || cursor.id.length > 256 || !Number.isFinite(Date.parse(cursor.startedAt))) return undefined
    remaining = ordered.filter(record =>
      record.startedAt.localeCompare(cursor.startedAt) < 0
      || (record.startedAt === cursor.startedAt && record.id.localeCompare(cursor.id) < 0),
    )
  }
  const items = remaining.slice(0, options.limit)
  const hasMore = remaining.length > items.length
  const last = items.at(-1)
  return {
    items,
    hasMore,
    ...(hasMore && last ? { nextCursor: encodeURIComponent(JSON.stringify({ startedAt: last.startedAt, id: last.id })) } : {}),
  }
}
