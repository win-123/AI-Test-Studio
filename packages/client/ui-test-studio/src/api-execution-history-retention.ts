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
