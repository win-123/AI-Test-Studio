import { isValidJavaCoverageCounter } from './java-coverage-counter.js'
import {
  traceJavaCallGraph,
  type CorrelatedCoverageMethod,
  type CoverageCallGraphInput,
  type CoverageCallSite,
  type JavaCallChain,
} from './java-coverage-callgraph.js'

export interface JavaTestScenario {
  id: string
  kind: 'unit' | 'integration' | 'dependency-contract'
  title: string
  preconditions: string[]
  inputs: string[]
  expectedResults: { status: 'needs-business-contract' | 'defined'; description: string }
  verificationPoints: string[]
  evidenceRefs: string[]
}

export interface JavaTestGapRecommendation {
  id: string
  target: string
  methodName: string
  methodDescriptor: string
  objective: string
  suggestedChecks: string[]
  rationale: string
  evidence: string[]
  confidence: 'evidence-backed'
  status: 'draft'
  callChains: JavaCallChain[]
  entryPoints: string[]
  unresolvedDependencies: string[]
  testScenarios: JavaTestScenario[]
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
      id: `java-gap:${method.id}`, target, methodName: method.methodName, methodDescriptor: method.descriptor,
      objective: method.coverageState === 'uncovered' ? '为尚无 JaCoCo 方法覆盖的声明补充可执行验证。' : '针对 JaCoCo 部分覆盖的方法补齐未覆盖路径。',
      suggestedChecks, rationale: '建议由真实 JaCoCo 方法计数与唯一源码声明映射触发；静态调用关系仅用于补充测试切入点。业务断言需结合需求确认。',
      evidence, confidence: 'evidence-backed' as const, status: 'draft' as const,
      callChains: [], entryPoints: [], unresolvedDependencies: [],
      testScenarios: [{
        id: `java-scenario:${method.id}:unit`,
        kind: 'unit',
        title: `验证 ${target} 的方法行为`,
        preconditions: ['准备该方法所需的依赖与测试数据；具体前置条件需结合业务契约确认。'],
        inputs: ['覆盖正常输入、边界值、空值及非法输入；具体取值需由方法契约确定。'],
        expectedResults: {
          status: 'needs-business-contract',
          description: '预期返回值、状态变化及异常行为尚需依据需求或现有契约确认。',
        },
        verificationPoints: ['验证返回结果', '验证可观察状态变化', '验证异常与边界行为'],
        evidenceRefs: [`JaCoCo METHOD:${method.methodCounter.missed}/${method.methodCounter.total} missed`,
          `Source lines:${method.declaration.range.startLine}-${method.declaration.range.endLine}`],
      }],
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
      testScenarios: [
        ...recommendation.testScenarios,
        ...(entryPoints.length ? [{
          id: `java-scenario:${method.id}:integration`,
          kind: 'integration' as const,
          title: `从业务入口验证 ${recommendation.target}`,
          preconditions: ['准备入口所需的认证、请求上下文和业务数据；具体要求需由接口契约确认。'],
          inputs: [`从入口 ${entryPoints.join('; ')} 发起调用，输入数据需依据接口契约确定。`],
          expectedResults: {
            status: 'needs-business-contract' as const,
            description: '端到端响应、持久化结果和副作用需依据业务契约确认。',
          },
          verificationPoints: ['验证入口到目标方法的调用链', '验证参数传递', '验证响应及可观察副作用'],
          evidenceRefs: entryPoints,
        }] : []),
        ...(unresolvedDependencies.length ? [{
          id: `java-scenario:${method.id}:dependency-contract`,
          kind: 'dependency-contract' as const,
          title: `核实 ${recommendation.target} 的外部依赖契约`,
          preconditions: ['先确认未解析调用的真实目标、接口和依赖边界。'],
          inputs: unresolvedDependencies,
          expectedResults: {
            status: 'needs-business-contract' as const,
            description: '依赖成功、失败、超时及异常映射行为需在确认真实契约后定义。',
          },
          verificationPoints: ['核实依赖接口与参数', '确认成功和失败语义', '确认超时、重试及异常处理约定'],
          evidenceRefs: unresolvedDependencies,
        }] : []),
      ],
    }
  })
}
