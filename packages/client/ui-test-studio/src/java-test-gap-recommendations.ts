import type { CorrelatedCoverageMethod } from './java-coverage-callgraph.js'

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
    const validCounter = counter !== null
      && Number.isSafeInteger(counter.missed) && counter.missed >= 0
      && Number.isSafeInteger(counter.covered) && counter.covered >= 0
      && Number.isSafeInteger(counter.total) && counter.total > 0
      && counter.missed + counter.covered === counter.total
      && (counter.percentage === null
        || (Number.isFinite(counter.percentage) && counter.percentage >= 0 && counter.percentage <= 100))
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
    }]
  })
}
