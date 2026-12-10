export type CoverageCounter = {
  type: string
  missed: number
  covered: number
  total: number
  percentage: number | null
}

export type CoverageSnapshotForComparison = {
  id: string
  reportName: string
  importedAt: string
  counters: CoverageCounter[]
  uncoveredMethodCount: number
}

export type CoverageCounterDelta = {
  type: string
  before: CoverageCounter | null
  after: CoverageCounter | null
  coveredDelta: number | null
  totalDelta: number | null
  percentagePointDelta: number | null
}

/**
 * Compare only counters actually present in both imported JaCoCo reports.
 * A null percentage or missing counter stays unavailable; static-analysis
 * inventory is never substituted for runtime coverage.
 */
export function compareCoverageSnapshots(
  before: CoverageSnapshotForComparison,
  after: CoverageSnapshotForComparison,
): CoverageCounterDelta[] {
  const types = ['LINE', 'BRANCH', 'METHOD', 'INSTRUCTION', 'COMPLEXITY', 'CLASS']
  const beforeByType = new Map(before.counters.map(counter => [counter.type, counter]))
  const afterByType = new Map(after.counters.map(counter => [counter.type, counter]))
  return types.flatMap(type => {
    const left = beforeByType.get(type) ?? null
    const right = afterByType.get(type) ?? null
    if (!left && !right) return []
    return [{
      type,
      before: left,
      after: right,
      coveredDelta: left && right ? right.covered - left.covered : null,
      totalDelta: left && right ? right.total - left.total : null,
      percentagePointDelta: left?.percentage != null && right?.percentage != null
        ? Number((right.percentage - left.percentage).toFixed(4))
        : null,
    }]
  })
}
