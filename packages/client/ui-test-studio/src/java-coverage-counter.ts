export interface JavaCoverageCounterEvidence {
  missed: number
  covered: number
  total: number
  percentage: number | null
}

/** Validate JaCoCo METHOD evidence consistently at every consumer boundary. */
export function isValidJavaCoverageCounter(
  counter: JavaCoverageCounterEvidence | null | undefined,
): counter is JavaCoverageCounterEvidence {
  if (!counter
    || !Number.isSafeInteger(counter.missed) || counter.missed < 0
    || !Number.isSafeInteger(counter.covered) || counter.covered < 0
    || !Number.isSafeInteger(counter.total) || counter.total <= 0
    || !Number.isSafeInteger(counter.missed + counter.covered)
    || counter.missed + counter.covered !== counter.total) {
    return false
  }
  if (counter.percentage === null) return true
  if (!Number.isFinite(counter.percentage) || counter.percentage < 0 || counter.percentage > 100) return false
  const expected = counter.covered / counter.total * 100
  return Math.abs(counter.percentage - expected) <= 1e-6
}
