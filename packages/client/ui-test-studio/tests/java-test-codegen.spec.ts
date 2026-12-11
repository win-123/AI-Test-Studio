import { describe, expect, it } from 'vitest'
import { generateJavaJUnitTestDrafts, type JavaConstructorFixtureEvidence } from '../src/java-test-codegen.js'
import type { JavaTestGapRecommendation } from '../src/java-test-gap-recommendations.js'

function recommendation(overrides: Partial<JavaTestGapRecommendation> = {}): JavaTestGapRecommendation {
  return {
    id: 'java-gap:com.example.Payments#refund()V',
    target: 'com.example.Payments.refund',
    methodName: 'refund',
    methodDescriptor: '(Ljava/lang/String;I)Z',
    objective: 'Add method coverage',
    suggestedChecks: [],
    rationale: 'JaCoCo-backed gap',
    evidence: ['JaCoCo METHOD:1/1 missed'],
    confidence: 'evidence-backed',
    status: 'draft',
    callChains: [],
    entryPoints: [],
    unresolvedDependencies: [],
    testScenarios: [
      {
        id: 'java-scenario:refund:unit',
        kind: 'unit',
        title: 'Verify refund method behavior',
        preconditions: ['Construct target with confirmed dependencies'],
        inputs: ['Valid refund request'],
        expectedResults: { status: 'needs-business-contract', description: 'Confirm result contract' },
        verificationPoints: ['Verify returned result'],
        evidenceRefs: ['JaCoCo METHOD:1/1 missed'],
      },
      {
        id: 'java-scenario:refund:dependency-contract',
        kind: 'dependency-contract',
        title: 'Verify gateway contract',
        preconditions: ['Resolve gateway type'],
        inputs: ['Gateway request'],
        expectedResults: { status: 'needs-business-contract', description: 'Confirm error mapping' },
        verificationPoints: ['Verify timeout mapping'],
        evidenceRefs: ['Payments.java:20'],
      },
    ],
    ...overrides,
  }
}

describe('Java JUnit draft generation', () => {
  it('creates one JUnit 5 file with traceable test methods for each scenario', () => {
    const [draft] = generateJavaJUnitTestDrafts([recommendation()])
    expect(draft?.fileName).toBe('PaymentsRefundGeneratedTest.java')
    expect(draft?.source).toContain('import org.junit.jupiter.api.Test;')
    expect(draft?.source).toContain('void shouldReview_unitBehavior_unit()')
    expect(draft?.source).toContain('void shouldReview_dependencyContract_dependency_contract()')
    expect(draft?.invocation.arguments).toEqual([
      { name: 'arg0', javaType: 'java.lang.String', placeholder: 'null' },
      { name: 'arg1', javaType: 'int', placeholder: '0' },
    ])
    expect(draft?.source).toContain('int arg1 = 0;')
    expect(draft?.source).toContain('target.refund(arg0, arg1);')
    expect(draft?.scenarioIds).toEqual(['java-scenario:refund:unit', 'java-scenario:refund:dependency-contract'])
    expect(draft?.source).toContain('java-scenario:refund:unit')
  })

  it('leaves unconfirmed assertions as TODO and emits a Mockito setup skeleton for unresolved dependencies', () => {
    const [draft] = generateJavaJUnitTestDrafts([recommendation()])
    expect(draft?.source).toContain('Expected result [needs-business-contract]')
    expect(draft?.source).toContain('Add assertions only after expected behavior is confirmed')
    expect(draft?.source).toContain('TODO Mockito: add @Mock fields')
    expect(draft?.warnings).toHaveLength(2)
    expect(draft?.status).toBe('draft-needs-review')
  })

  it('supports targets without a package and sanitizes Java identifiers', () => {
    const [draft] = generateJavaJUnitTestDrafts([recommendation({
      target: 'Odd-Class.do-work',
      methodName: 'do-work',
      methodDescriptor: '()V',
      testScenarios: [recommendation().testScenarios[0]!],
    })])
    expect(draft?.fileName).toBe('Odd_ClassDo_workGeneratedTest.java')
    expect(draft?.source).not.toContain('package ')
  })

  it('rejects malformed JVM descriptors rather than guessing Java parameter types', () => {
    expect(generateJavaJUnitTestDrafts([recommendation({ methodDescriptor: '(Q)Z' })])).toEqual([])
  })

  it('generates constructor setup and Mockito mocks from verified constructor evidence', () => {
    const fixture: JavaConstructorFixtureEvidence = {
      recommendationId: 'java-gap:com.example.Payments#refund()V',
      targetClass: 'com.example.Payments',
      verified: true,
      descriptor: '(Lcom/example/Gateway;I)V',
      parameters: [
        { name: 'gateway', javaType: 'com.example.Gateway', role: 'dependency', mockable: true },
        { name: 'retryLimit', javaType: 'int', role: 'value' },
      ],
    }
    const [draft] = generateJavaJUnitTestDrafts([recommendation()], [fixture])
    expect(draft?.fixtureStatus).toBe('constructor-generated')
    expect(draft?.source).toContain('org.mockito.Mockito.mock(com.example.Gateway.class)')
    expect(draft?.source).toContain('target = new Payments(org.mockito.Mockito.mock(com.example.Gateway.class), 0);')
    expect(draft?.source).toContain('target.refund(arg0, arg1);')
    expect(draft?.source).not.toContain('if (target != null)')
  })

  it('rejects unverified, ambiguous, and descriptor-mismatched constructor evidence', () => {
    const fixture: JavaConstructorFixtureEvidence = {
      recommendationId: 'java-gap:com.example.Payments#refund()V',
      targetClass: 'com.example.Payments',
      verified: true,
      descriptor: '(Lcom/example/Gateway;)V',
      parameters: [{ name: 'gateway', javaType: 'com.example.Gateway', role: 'dependency', mockable: true }],
    }
    expect(generateJavaJUnitTestDrafts([recommendation()], [{ ...fixture, verified: false }])[0]?.fixtureStatus).toBe('manual-setup-required')
    expect(generateJavaJUnitTestDrafts([recommendation()], [fixture, fixture])[0]?.fixtureStatus).toBe('manual-setup-required')
    expect(generateJavaJUnitTestDrafts([recommendation()], [{ ...fixture, descriptor: '(I)V' }])[0]?.fixtureStatus).toBe('manual-setup-required')
  })

  it('does not generate a file without structured scenarios', () => {
    expect(generateJavaJUnitTestDrafts([recommendation({ testScenarios: [] })])).toEqual([])
  })
})
