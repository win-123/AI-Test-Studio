import type { JavaTestGapRecommendation, JavaTestScenario } from './java-test-gap-recommendations.js'

export interface GeneratedJavaTestDraft {
  recommendationId: string
  target: string
  fileName: string
  source: string
  scenarioIds: string[]
  status: 'draft-needs-review'
  warnings: string[]
}

function javaIdentifier(value: string, fallback: string): string {
  const normalized = value.replace(/[^A-Za-z0-9_$]/g, '_')
  const safe = /^[A-Za-z_$]/.test(normalized) ? normalized : `_${normalized}`
  return safe || fallback
}

function splitTarget(target: string): { packageName: string | null; className: string; methodName: string } {
  const qualified = target.trim()
  const lastDot = qualified.lastIndexOf('.')
  const owner = lastDot >= 0 ? qualified.slice(0, lastDot) : qualified
  const methodName = lastDot >= 0 ? qualified.slice(lastDot + 1) : 'targetMethod'
  const ownerDot = owner.lastIndexOf('.')
  return {
    packageName: ownerDot >= 0 ? owner.slice(0, ownerDot) : null,
    className: ownerDot >= 0 ? owner.slice(ownerDot + 1).split('.').at(-1) ?? 'Target' : owner,
    methodName,
  }
}

function scenarioMethodName(scenario: JavaTestScenario): string {
  const suffix = scenario.kind === 'unit' ? 'unitBehavior'
    : scenario.kind === 'integration' ? 'integrationPath' : 'dependencyContract'
  return `shouldReview_${javaIdentifier(suffix, 'scenario')}_${javaIdentifier(scenario.id.split(':').at(-1) ?? 'draft', 'draft')}`
}

function commentLines(values: string[]): string[] {
  return values.flatMap(value => value.split(/\\r?\\n/).map(line => `    // ${line.replace(/\\*\\//g, '* /')}`))
}

/**
 * Produce compile-shaped JUnit 5 review drafts. Assertions and fixtures remain
 * TODOs until business contracts and concrete constructors are known.
 */
export function generateJavaJUnitTestDrafts(
  recommendations: JavaTestGapRecommendation[],
): GeneratedJavaTestDraft[] {
  return recommendations.flatMap(recommendation => {
    if (!recommendation.id || !recommendation.target || !Array.isArray(recommendation.testScenarios)
      || recommendation.testScenarios.length === 0) return []
    const { packageName, className, methodName } = splitTarget(recommendation.target)
    if (!className || !methodName) return []
    const safeClass = javaIdentifier(className, 'Target')
    const safeMethod = javaIdentifier(methodName, 'targetMethod')
    const testClassName = `${safeClass}${safeMethod[0]!.toUpperCase()}${safeMethod.slice(1)}GeneratedTest`
    const lines = [
      ...(packageName ? [`package ${packageName};`, ''] : []),
      'import org.junit.jupiter.api.Test;',
      '',
      '/**',
      ' * Generated review draft. Complete fixtures and assertions from confirmed contracts before execution.',
      ` * Target: ${recommendation.target.replace(/\\*\\//g, '* /')}`,
      ` * Recommendation: ${recommendation.id.replace(/\\*\\//g, '* /')}`,
      ' */',
      `class ${testClassName} {`,
    ]
    for (const scenario of recommendation.testScenarios) {
      lines.push(
        ...commentLines([
          `Scenario: ${scenario.title}`,
          `Scenario ID: ${scenario.id}`,
          `Preconditions: ${scenario.preconditions.join(' | ')}`,
          `Inputs: ${scenario.inputs.join(' | ')}`,
          `Expected result [${scenario.expectedResults.status}]: ${scenario.expectedResults.description}`,
          `Evidence: ${scenario.evidenceRefs.join(' | ')}`,
          ...scenario.verificationPoints.map(point => `Verify: ${point}`),
        ]),
        '    @Test',
        `    void ${scenarioMethodName(scenario)}() {`,
        '        // TODO: Arrange the target and its confirmed dependencies.',
        '        // TODO: Invoke the target using the verified Java signature and inputs.',
        '        // TODO: Add assertions only after expected behavior is confirmed.',
      )
      if (scenario.kind === 'dependency-contract') {
        lines.push('        // TODO Mockito: add @Mock fields and stubbing after dependency types and contracts are resolved.')
      } else if (scenario.kind === 'integration') {
        lines.push('        // TODO: Build the entry-point fixture and verify observable response/state.')
      } else {
        lines.push('        // TODO: Add direct unit assertions for return value, state changes, and documented exceptions.')
      }
      lines.push('    }', '')
    }
    lines.push('}')
    return [{
      recommendationId: recommendation.id,
      target: recommendation.target,
      fileName: `${testClassName}.java`,
      source: lines.join('\\n'),
      scenarioIds: recommendation.testScenarios.map(scenario => scenario.id),
      status: 'draft-needs-review' as const,
      warnings: [
        'Generated code is a compile-shaped draft; target construction and invocation are intentionally left as TODOs.',
        'Expected results are not asserted until a business or interface contract is supplied.',
      ],
    }]
  })
}
