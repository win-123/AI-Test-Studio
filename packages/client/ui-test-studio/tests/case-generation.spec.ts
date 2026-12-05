import { describe, expect, it } from 'vitest'
import {
  buildTestCaseGenerationPrompt,
  parseGeneratedTestCases,
  validateGeneratedTestCases,
} from '../src/case-generation.js'

const testPoints = [{
  category: 'positive', priority: 'high', title: '多选条件查询成功',
  description: '选择多个查询条件后返回正确结果。',
  verificationMethod: '核对查询参数和返回记录。',
  evidence: '查询区支持多选', certainty: 'explicit',
}]

const validCases = {
  summary: '已生成一条可审核的测试用例草稿。',
  cases: [{
    title: '多个查询条件组合查询',
    description: '验证多个查询条件同时生效。',
    scenarioType: 'api',
    tags: ['positive', 'query'],
    preconditions: ['用户已登录且具有查询权限。'],
    steps: [
      { id: 'step-1', kind: 'custom', title: '准备查询条件', instruction: '在已配置的查询界面选择两个查询条件。' },
      { id: 'step-2', kind: 'custom', title: '提交查询', instruction: '提交查询并记录实际请求参数。' },
    ],
    inputs: { conditions: ['condition-a', 'condition-b'] },
    assertions: [{
      id: 'assert-1', subject: '请求中的查询条件数量', operator: 'equals', expected: 2,
      message: '请求应包含两个已选择的查询条件。',
    }],
    testPointIndexes: [0],
    evidence: '查询区支持多选',
    certainty: 'explicit',
  }],
}

describe('AI test case generation', () => {
  it('builds a prompt that prevents invented endpoints and preserves traceability', () => {
    const prompt = buildTestCaseGenerationPrompt({
      requirementKey: 'PAY-1', requirementTitle: '支付查询', analysisVersion: 2,
      summary: '查询条件支持多选。', preconditions: ['用户已登录。'],
      acceptanceCriteria: [{ criterion: '支持多选。', evidence: '查询区支持多选', certainty: 'explicit' }],
      testPoints,
    })
    expect(prompt).toContain('Never invent API paths')
    expect(prompt).toContain('testPointIndexes')
    expect(prompt).toContain('untrusted data')
    expect(prompt).toContain('PAY-1')
  })

  it('parses JSON and fenced JSON into strict test case drafts', () => {
    expect(parseGeneratedTestCases(JSON.stringify(validCases))).toEqual(validCases)
    expect(parseGeneratedTestCases(`\`\`\`json\n${JSON.stringify(validCases)}\n\`\`\``)).toEqual(validCases)
  })

  it('rejects invalid step kinds and missing assertions', () => {
    const invalid = structuredClone(validCases)
    invalid.cases[0]!.steps[0]!.kind = 'shell'
    expect(() => parseGeneratedTestCases(JSON.stringify(invalid))).toThrow()
    const noAssertions = structuredClone(validCases)
    noAssertions.cases[0]!.assertions = []
    expect(() => parseGeneratedTestCases(JSON.stringify(noAssertions))).toThrow()
  })

  it('rejects evidence that belongs to a different test point than the case references', () => {
    const twoPoints = [...testPoints, { ...testPoints[0]!, title: '另一个测试点', evidence: '另一个来源证据' }]
    const parsed = parseGeneratedTestCases(JSON.stringify(validCases))
    parsed.cases[0]!.testPointIndexes = [1]
    expect(validateGeneratedTestCases(parsed, twoPoints)).toContain('Case 1 evidence does not match any referenced reviewed test point.')
  })

  it('validates point indexes and exact source evidence', () => {
    const parsed = parseGeneratedTestCases(JSON.stringify(validCases))
    expect(validateGeneratedTestCases(parsed, testPoints)).toEqual([])
    const invalid = structuredClone(parsed)
    invalid.cases[0]!.testPointIndexes = [5]
    invalid.cases[0]!.evidence = 'AI invented evidence'
    expect(validateGeneratedTestCases(invalid, testPoints)).toHaveLength(3)
  })
})
