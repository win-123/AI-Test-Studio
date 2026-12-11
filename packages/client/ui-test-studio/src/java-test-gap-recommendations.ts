import { isValidJavaCoverageCounter } from './java-coverage-counter.js'
import {
  traceJavaCallGraph,
  type CorrelatedCoverageMethod,
  type CoverageCallGraphInput,
  type CoverageCallSite,
  type JavaCallChain,
} from './java-coverage-callgraph.js'

export interface JavaTestGapRecommendation {
  id: string
  target: string
  objective: string
  suggestedChecks: string[]
  rationale: string
  evidence: string[]
  confidence: 'evidence-backed'
  status: 'draft'
}

/** Create conservative test ideas only from uniquely mapped methods with real JaCoCo counters. */
export function buildJavaTestGapRecommendations(
  methods: CorrelatedCoverageMethod[],
): JavaTestGapRecommendation[] {
  return methods.flatMap(method => {
    const counter = method.methodCounter
    const validCounter = isValidJavaCoverageCounter(counter)
    const evidenceState = !validCounter ? 'unknown'
      : counter.missed === counter.total ? 'uncovered'
        : counter.missed > 0 ? 'partial' : 'covered'
    if (method.status !== 'matched' || !method.declaration
      || !validCounter || method.coverageState !== evidenceState
      || (evidenceState !== 'uncovered' && evidenceState !== 'partial')) return []

    const target = method.declaration.qualifiedName
    const evidence = [
      `JaCoCo METHOD counter: missed ${method.methodCounter.missed}, covered ${method.methodCounter.covered}, total ${method.methodCounter.total}`,
      `Source declaration: ${target} (lines ${method.declaration.range.startLine}-${method.declaration.range.endLine})`,
    ]
    const suggestedChecks = [
      '补充该方法的正常输入路径测试，并依据需求或现有契约确认预期结果。',
      '针对参数边界、空值及非法输入补充测试；具体取值和预期行为需由业务规则确认。',
    ]
    if (method.callers.length) {
      suggestedChecks.push('从已识别的调用方补充集成测试，验证调用前置条件、参数传递及结果处理。')
      evidence.push(`Static callers: ${method.callers.map(caller => caller.name).join(', ')}`)
    }
    if (method.callees.length) {
      suggestedChecks.push('对被调用依赖补充边界验证；未解析调用仅作为待核实依赖线索，不假定其运行时行为。')
      evidence.push(`Static callees: ${method.callees.map(callee => `${callee.name} [${callee.resolution}]`).join(', ')}`)
    }
    return [{
      id: `java-gap:${method.id}`, target,
      objective: method.coverageState === 'uncovered' ? '为尚无 JaCoCo 方法覆盖的声明补充可执行验证。' : '针对 JaCoCo 部分覆盖的方法补齐未覆盖路径。',
      suggestedChecks, rationale: '建议由真实 JaCoCo 方法计数与唯一源码声明映射触发；静态调用关系仅用于补充测试切入点。业务断言需结合需求确认。',
      evidence, confidence: 'evidence-backed' as const, status: 'draft' as const,
      callChains: [], entryPoints: [], unresolvedDependencies: [],
    }]
  })
}


export interface JavaTestGapTraceOptions {
  maxDepth?: number
  maxPaths?: number
}

/**
 * Enrich evidence-backed gap drafts with bounded static caller/callee traces.
 * Runtime coverage eligibility is decided by the base builder; static analysis
 * can add context but can never create a coverage gap by itself.
 */
export function buildJavaTestGapRecommendationsWithCallChains(
  methods: CorrelatedCoverageMethod[],
  graph: CoverageCallGraphInput,
  callSites: CoverageCallSite[],
  options: JavaTestGapTraceOptions = {},
): JavaTestGapRecommendation[] {
  return buildJavaTestGapRecommendations(methods).map(recommendation => {
    const method = methods.find(item => `java-gap:${item.id}` === recommendation.id)
    const declarationId = method?.declaration?.id
    if (!declarationId) return recommendation
    const callers = traceJavaCallGraph(graph, callSites, declarationId, 'callers', options)
    const callees = traceJavaCallGraph(graph, callSites, declarationId, 'callees', options)
    if (callers.state !== 'ok' || callees.state !== 'ok') {
      return {
        ...recommendation,
        evidence: [...recommendation.evidence, 'Static call-chain evidence unavailable; no caller/dependency path was inferred.'],
      }
    }
    const callChains = [...callers.chains, ...callees.chains]
    const entryPoints = [...new Set(callers.chains
      .filter(chain => chain.termination === 'entry')
      .map(chain => chain.steps.at(-1))
      .filter((step): step is NonNullable<typeof step> => Boolean(step))
      .map(step => `${step.name} (${step.path})`))]
    const unresolvedDependencies = [...new Set(callees.chains
      .filter(chain => chain.termination === 'unresolved' || chain.termination === 'ambiguous')
      .map(chain => chain.steps.at(-1))
      .filter((step): step is NonNullable<typeof step> => Boolean(step))
      .map(step => `${step.name} [${step.resolution}] at ${step.callSite ?? step.path}`))]
    const traceEvidence = [
      ...entryPoints.map(value => `Caller entry path: ${value}`),
      ...unresolvedDependencies.map(value => `Dependency to verify: ${value}`),
      ...callChains.filter(chain => chain.termination === 'cycle' || chain.termination === 'max-depth')
        .map(chain => `Call-chain traversal ended: ${chain.termination}`),
      ...(callers.truncated || callees.truncated ? ['Call-chain results reached the configured path limit.'] : []),
    ]
    const suggestedChecks = [...recommendation.suggestedChecks]
    if (entryPoints.length) suggestedChecks.push('从识别出的业务入口补充端到端或集成测试，并沿调用路径核对参数与结果。')
    if (unresolvedDependencies.length) suggestedChecks.push('核实未解析或有歧义的依赖调用，再决定是否增加 Mock、契约或集成测试。')
    return {
      ...recommendation,
      suggestedChecks,
      evidence: [...recommendation.evidence, ...traceEvidence],
      callChains,
      entryPoints,
      unresolvedDependencies,
    }
  })
}
