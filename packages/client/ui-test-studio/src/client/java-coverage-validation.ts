type CounterType = 'INSTRUCTION' | 'BRANCH' | 'LINE' | 'COMPLEXITY' | 'METHOD' | 'CLASS'

const COUNTER_TYPES = new Set<CounterType>(['INSTRUCTION', 'BRANCH', 'LINE', 'COMPLEXITY', 'METHOD', 'CLASS'])

/** Validate normalized JaCoCo parser output before it can be saved as durable evidence. */
export function validateImportedJaCoCoReport(value: unknown): string[] {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return ['JaCoCo parser returned an invalid report object.']
  const report = value as Record<string, unknown>
  if (!Array.isArray(report.counters) || report.counters.length > 6) return ['JaCoCo report must contain at most six aggregate counters.']
  const seen = new Set<string>()
  for (const [index, item] of report.counters.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return [`JaCoCo counter ${index + 1} is invalid.`]
    const counter = item as Record<string, unknown>
    if (typeof counter.type !== 'string' || !COUNTER_TYPES.has(counter.type as CounterType)) return [`JaCoCo counter ${index + 1} has an unsupported type.`]
    if (seen.has(counter.type)) return [`JaCoCo report contains duplicate ${counter.type} counters.`]
    seen.add(counter.type)
    for (const field of ['missed', 'covered', 'total'] as const) {
      if (!Number.isSafeInteger(counter[field]) || (counter[field] as number) < 0) return [`JaCoCo ${counter.type} counter has an invalid ${field} value.`]
    }
    if ((counter.covered as number) + (counter.missed as number) !== counter.total) return [`JaCoCo ${counter.type} total does not equal covered plus missed.`]
    if (counter.percentage !== null && (typeof counter.percentage !== 'number' || !Number.isFinite(counter.percentage) || counter.percentage < 0 || counter.percentage > 100)) return [`JaCoCo ${counter.type} percentage is outside 0–100.`]
    if (counter.total === 0 && counter.percentage !== null) return [`JaCoCo ${counter.type} percentage must be unavailable when total is zero.`]
    if (typeof counter.percentage === 'number' && (counter.total as number) > 0) {
      const expected = (counter.covered as number) / (counter.total as number) * 100
      if (Math.abs(counter.percentage - expected) > 0.11) return [`JaCoCo ${counter.type} percentage does not match its covered/total counters.`]
    }
  }
  return []
}
