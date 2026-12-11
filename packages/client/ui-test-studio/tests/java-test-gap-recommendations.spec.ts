import { describe, expect, it } from 'vitest'
import { buildJavaTestGapRecommendations } from '../src/java-test-gap-recommendations.js'
import type { CorrelatedCoverageMethod } from '../src/java-coverage-callgraph.js'

function method(overrides: Partial<CorrelatedCoverageMethod> = {}): CorrelatedCoverageMethod {
  return {
    id: 'Payments#refund()V', className: 'com.example.Payments', methodName: 'refund', descriptor: '()V', firstLine: 10,
    status: 'matched', reason: 'exact', declaration: { id: 'refund', kind: 'methodDeclaration', name: 'refund', ownerId: 'Payments', qualifiedName: 'com.example.Payments.refund', signature: 'refund()', range: { startLine: 10, endLine: 22 } },
    candidates: [], methodCounter: { missed: 1, covered: 0, total: 1, percentage: 0 }, coverageState: 'uncovered', callers: [], callees: [], graphState: 'entry-or-isolated',
    ...overrides,
  }
}

describe('Java test gap recommendations', () => {
  it('creates a reviewable draft from unique uncovered runtime evidence', () => {
    const [item] = buildJavaTestGapRecommendations([method()])
    expect(item).toMatchObject({ target: 'com.example.Payments.refund', confidence: 'evidence-backed', status: 'draft' })
    expect(item?.evidence[0]).toContain('missed 1')
    expect(item?.suggestedChecks.length).toBeGreaterThanOrEqual(2)
  })
  it('adds caller and callee entry points without claiming unresolved behavior', () => {
    const [item] = buildJavaTestGapRecommendations([method({
      callers: [{ name: 'PaymentsController.refund', signature: 'refund()', callSite: 'Controller.java:18' }],
      callees: [{ name: 'Gateway.charge', signature: 'charge()', callSite: 'Payments.java:15', resolution: 'unresolved' }],
    })])
    expect(item?.suggestedChecks.join(' ')).toContain('调用方')
    expect(item?.suggestedChecks.join(' ')).toContain('不假定其运行时行为')
  })
  it('does not recommend for ambiguous, unmatched, covered, or missing runtime evidence', () => {
    expect(buildJavaTestGapRecommendations([
      method({ status: 'ambiguous', declaration: null }),
      method({ status: 'unmatched', declaration: null }),
      method({ coverageState: 'covered', methodCounter: { missed: 0, covered: 1, total: 1, percentage: 100 } }),
      method({ methodCounter: null, coverageState: 'unknown' }),
    ])).toEqual([])
  })
  it('does not invent recommendations when counters have no executable total', () => {
    expect(buildJavaTestGapRecommendations([method({ methodCounter: { missed: 0, covered: 0, total: 0, percentage: null }, coverageState: 'unknown' })])).toEqual([])
  })

  it('rejects inconsistent counters even when the supplied coverage state claims a gap', () => {
    expect(buildJavaTestGapRecommendations([
      method({ methodCounter: { missed: 1, covered: 0, total: 2, percentage: 0 }, coverageState: 'uncovered' }),
      method({ methodCounter: { missed: -1, covered: 2, total: 1, percentage: 200 }, coverageState: 'partial' }),
    ])).toEqual([])
  })

  it('rejects a percentage that contradicts the METHOD counter ratio', () => {
    expect(buildJavaTestGapRecommendations([
      method({ methodCounter: { missed: 1, covered: 0, total: 1, percentage: 100 }, coverageState: 'uncovered' }),
    ])).toEqual([])
  })

  it('rejects stale coverage states that disagree with valid counters', () => {
    expect(buildJavaTestGapRecommendations([
      method({ methodCounter: { missed: 0, covered: 1, total: 1, percentage: 100 }, coverageState: 'uncovered' }),
      method({ methodCounter: { missed: 1, covered: 0, total: 1, percentage: 0 }, coverageState: 'partial' }),
    ])).toEqual([])
  })
})
