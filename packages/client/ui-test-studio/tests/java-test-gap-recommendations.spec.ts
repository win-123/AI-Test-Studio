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

  it('enriches an evidence-backed gap with entry paths and unresolved dependency evidence', async () => {
    const { buildJavaTestGapRecommendationsWithCallChains } = await import('../src/java-test-gap-recommendations.js')
    const target = method({ declaration: {
      id: 'service', kind: 'methodDeclaration', name: 'refund', ownerId: 'Payments',
      qualifiedName: 'com.example.Payments.refund', signature: 'refund()',
      range: { startLine: 10, endLine: 30 },
    } })
    const graph = {
      nodes: [
        { id: 'api', path: 'Api.java', qualifiedName: 'Api.refund', signature: 'refund()' },
        { id: 'service', path: 'Payments.java', qualifiedName: 'com.example.Payments.refund', signature: 'refund()' },
      ],
      edges: [
        { id: 'entry-edge', sourceId: 'api', callSiteId: 'api-call', targetId: 'service', resolution: 'resolved' as const },
        { id: 'dependency-edge', sourceId: 'service', callSiteId: 'dependency-call', targetId: null, resolution: 'unresolved' as const },
      ],
    }
    const sites = [
      { id: 'api-call', name: 'refund', path: 'Api.java', range: { startLine: 15, endLine: 15 } },
      { id: 'dependency-call', name: 'paymentGateway.charge', path: 'Payments.java', range: { startLine: 20, endLine: 20 } },
    ]
    const [item] = buildJavaTestGapRecommendationsWithCallChains([target], graph, sites)
    expect(item?.entryPoints).toEqual(['Api.refund (Api.java)'])
    expect(item?.unresolvedDependencies).toEqual(['paymentGateway.charge [unresolved] at Payments.java:20'])
    expect(item?.callChains).toHaveLength(2)
    expect(item?.evidence.join(' ')).toContain('Caller entry path')
    expect(item?.suggestedChecks.join(' ')).toContain('Mock')
  })

  it('does not create coverage recommendations without runtime counters even when static paths exist', async () => {
    const { buildJavaTestGapRecommendationsWithCallChains } = await import('../src/java-test-gap-recommendations.js')
    const noRuntimeEvidence = method({ methodCounter: null, coverageState: 'unknown' })
    const [item] = buildJavaTestGapRecommendationsWithCallChains([noRuntimeEvidence], {
      nodes: [{ id: 'refund', path: 'Payments.java', qualifiedName: 'com.example.Payments.refund', signature: 'refund()' }],
      edges: [],
    }, [])
    expect(item).toBeUndefined()
  })

  it('keeps recommendations but marks static trace evidence unavailable for malformed graphs', async () => {
    const { buildJavaTestGapRecommendationsWithCallChains } = await import('../src/java-test-gap-recommendations.js')
    const [item] = buildJavaTestGapRecommendationsWithCallChains([method()], {
      nodes: [], edges: [{ id: 'broken', sourceId: 'missing', callSiteId: 'missing', targetId: null, resolution: 'unresolved' }],
    }, [])
    expect(item?.callChains).toEqual([])
    expect(item?.evidence.join(' ')).toContain('Static call-chain evidence unavailable')
  })


  it('emits structured unit, integration, and dependency-contract scenarios with explicit pending expectations', async () => {
    const { buildJavaTestGapRecommendationsWithCallChains } = await import('../src/java-test-gap-recommendations.js')
    const target = method({ declaration: {
      id: 'service', kind: 'methodDeclaration', name: 'refund', ownerId: 'Payments',
      qualifiedName: 'com.example.Payments.refund', signature: 'refund()',
      range: { startLine: 10, endLine: 30 },
    } })
    const graph = {
      nodes: [
        { id: 'api', path: 'Api.java', qualifiedName: 'Api.refund', signature: 'refund()' },
        { id: 'service', path: 'Payments.java', qualifiedName: 'com.example.Payments.refund', signature: 'refund()' },
      ],
      edges: [
        { id: 'entry-edge', sourceId: 'api', callSiteId: 'api-call', targetId: 'service', resolution: 'resolved' as const },
        { id: 'dependency-edge', sourceId: 'service', callSiteId: 'dependency-call', targetId: null, resolution: 'unresolved' as const },
      ],
    }
    const sites = [
      { id: 'api-call', name: 'refund', path: 'Api.java', range: { startLine: 15, endLine: 15 } },
      { id: 'dependency-call', name: 'paymentGateway.charge', path: 'Payments.java', range: { startLine: 20, endLine: 20 } },
    ]
    const [item] = buildJavaTestGapRecommendationsWithCallChains([target], graph, sites)
    expect(item?.testScenarios.map(scenario => scenario.kind)).toEqual(['unit', 'integration', 'dependency-contract'])
    expect(item?.testScenarios.every(scenario => scenario.expectedResults.status === 'needs-business-contract')).toBe(true)
    expect(item?.testScenarios[0]?.evidenceRefs).toContain('JaCoCo METHOD:1/1 missed')
    expect(item?.testScenarios[1]?.verificationPoints).toContain('验证参数传递')
    expect(item?.testScenarios[2]?.inputs[0]).toContain('paymentGateway.charge')
  })

  it('keeps a unit scenario when static call-chain evidence is unavailable', async () => {
    const { buildJavaTestGapRecommendationsWithCallChains } = await import('../src/java-test-gap-recommendations.js')
    const [item] = buildJavaTestGapRecommendationsWithCallChains([method()], {
      nodes: [], edges: [{ id: 'broken', sourceId: 'missing', callSiteId: 'missing', targetId: null, resolution: 'unresolved' }],
    }, [])
    expect(item?.testScenarios.map(scenario => scenario.kind)).toEqual(['unit'])
    expect(item?.testScenarios[0]?.expectedResults.status).toBe('needs-business-contract')
  })

})
