import { describe, expect, it } from 'vitest'
import { compareCoverageSnapshots } from '../src/client/java-coverage-delta.js'

const snapshot = (id: string, counters: Array<{ type: string; missed: number; covered: number; total: number; percentage: number | null }>) => ({
  id, reportName: id, importedAt: new Date(0).toISOString(), counters, uncoveredMethodCount: 0,
})

describe('Java coverage snapshot comparison', () => {
  it('calculates covered-item and percentage-point deltas for matching JaCoCo counters', () => {
    const [line] = compareCoverageSnapshots(
      snapshot('before', [{ type: 'LINE', missed: 6, covered: 4, total: 10, percentage: 40 }]),
      snapshot('after', [{ type: 'LINE', missed: 3, covered: 7, total: 10, percentage: 70 }]),
    )
    expect(line).toMatchObject({ type: 'LINE', coveredDelta: 3, totalDelta: 0, percentagePointDelta: 30 })
  })

  it('keeps unavailable coverage percentages null rather than inventing a delta', () => {
    const [line] = compareCoverageSnapshots(
      snapshot('before', [{ type: 'LINE', missed: 0, covered: 0, total: 0, percentage: null }]),
      snapshot('after', [{ type: 'LINE', missed: 1, covered: 9, total: 10, percentage: 90 }]),
    )
    expect(line?.percentagePointDelta).toBeNull()
    expect(line?.coveredDelta).toBe(9)
  })

  it('marks a counter missing from either report as non-comparable', () => {
    const [branch] = compareCoverageSnapshots(
      snapshot('before', []),
      snapshot('after', [{ type: 'BRANCH', missed: 2, covered: 8, total: 10, percentage: 80 }]),
    )
    expect(branch).toMatchObject({ before: null, after: { covered: 8 }, coveredDelta: null, totalDelta: null, percentagePointDelta: null })
  })
})
