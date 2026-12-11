import { describe, expect, it } from 'vitest'
import { generateJavaJUnitTestDrafts, generateJavaJUnitTestDraftsFromParsedSources, type JavaConstructorFixtureEvidence, type JavaInjectionFixtureEvidence } from '../src/java-test-codegen.js'
import type { JavaTestGapRecommendation } from '../src/java-test-gap-recommendations.js'
import type { JavaParsedSource } from '../../../test-studio/java-analysis/src/parser.js'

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
      target: 'OddClass.do-work',
      methodName: 'do-work',
      methodDescriptor: '()V',
      testScenarios: [recommendation().testScenarios[0]!],
    })])
    expect(draft?.fileName).toBe('OddClassDo_workGeneratedTest.java')
    expect(draft?.source).not.toContain('package ')
  })

  it('rejects invalid Java package and owner identifiers before emitting source', () => {
    expect(generateJavaJUnitTestDrafts([recommendation({ target: 'com.example.class.Payments.refund' })])).toEqual([])
    expect(generateJavaJUnitTestDrafts([recommendation({ target: 'com.example.Payments-Class.refund' })])).toEqual([])
  })

  it('sanitizes Java keyword method names into legal generated test identifiers', () => {
    const [draft] = generateJavaJUnitTestDrafts([recommendation({ target: 'com.example.Payments.class', methodName: 'class' })])
    expect(draft?.fileName).toBe('PaymentsClassGeneratedGeneratedTest.java')
    expect(draft?.source).toContain('target.classGenerated(arg0, arg1);')
  })

  it('resolves nested target classes from parser ownership instead of treating them as packages', () => {
    const nestedSource: JavaParsedSource = {
      path: 'src/main/java/com/example/Outer.java',
      parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
      packageName: 'com.example', imports: [], callSites: [], diagnostics: [],
      declarations: [
        {
          id: 'outer', kind: 'classDeclaration', name: 'Outer', ownerId: null,
          qualifiedName: 'com.example.Outer', signature: null, type: null,
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 200, startLine: 1, endLine: 30 },
        },
        {
          id: 'inner', kind: 'classDeclaration', name: 'Inner', ownerId: 'outer',
          qualifiedName: 'com.example.Outer.Inner', signature: null, type: null,
          modifiers: ['public', 'static'], annotations: [], isStatic: true, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 20, endOffset: 180, startLine: 2, endLine: 25 },
        },
      ],
    }
    const nestedRecommendation = recommendation({ target: 'com.example.Outer.Inner.refund' })
    const fixture: JavaConstructorFixtureEvidence = {
      recommendationId: nestedRecommendation.id,
      targetClass: 'com.example.Outer.Inner',
      verified: true,
      descriptor: '()V',
      parameters: [],
    }
    const [draft] = generateJavaJUnitTestDrafts([nestedRecommendation], [fixture], [], [nestedSource])
    expect(draft?.fixtureStatus).toBe('constructor-generated')
    expect(draft?.fileName).toBe('InnerRefundGeneratedTest.java')
    expect(draft?.source).toContain('package com.example;')
    expect(draft?.source).toContain('private Outer.Inner target;')
    expect(draft?.source).toContain('target = new Outer.Inner();')
    expect(draft?.source).not.toContain('package com.example.Outer;')
  })

  it('keeps non-static member-class targets on manual setup and rejects missing parser matches', () => {
    const nestedSource: JavaParsedSource = {
      path: 'src/main/java/com/example/Outer.java',
      parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
      packageName: 'com.example', imports: [], callSites: [], diagnostics: [],
      declarations: [
        {
          id: 'outer', kind: 'classDeclaration', name: 'Outer', ownerId: null,
          qualifiedName: 'com.example.Outer', signature: null, type: null,
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 200, startLine: 1, endLine: 30 },
        },
        {
          id: 'inner', kind: 'classDeclaration', name: 'Inner', ownerId: 'outer',
          qualifiedName: 'com.example.Outer.Inner', signature: null, type: null,
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 20, endOffset: 180, startLine: 2, endLine: 25 },
        },
      ],
    }
    const nestedRecommendation = recommendation({ target: 'com.example.Outer.Inner.refund' })
    const fixture: JavaConstructorFixtureEvidence = {
      recommendationId: nestedRecommendation.id,
      targetClass: 'com.example.Outer.Inner',
      verified: true,
      descriptor: '()V',
      parameters: [],
    }
    const [draft] = generateJavaJUnitTestDrafts([nestedRecommendation], [fixture], [], [nestedSource])
    expect(draft?.fixtureStatus).toBe('manual-setup-required')
    expect(draft?.source).toContain('private Outer.Inner target;')
    expect(draft?.source).not.toContain('new Outer.Inner()')
    expect(generateJavaJUnitTestDrafts([nestedRecommendation], [fixture], [], [])).toHaveLength(1)
    expect(generateJavaJUnitTestDrafts([nestedRecommendation], [fixture], [], [{
      ...nestedSource,
      declarations: nestedSource.declarations.filter(item => item.id === 'outer'),
    }])).toEqual([])
  })

  it('only emits direct method calls for one parser declaration matching the full JVM descriptor', () => {
    const parsedSource: JavaParsedSource = {
      path: 'src/main/java/com/example/Payments.java',
      parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
      packageName: 'com.example', imports: [], callSites: [], diagnostics: [],
      declarations: [
        {
          id: 'owner', kind: 'classDeclaration', name: 'Payments', ownerId: null,
          qualifiedName: 'com.example.Payments', signature: null, type: null,
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 20 },
        },
        {
          id: 'refund-int', kind: 'methodDeclaration', name: 'refund', ownerId: 'owner',
          qualifiedName: 'com.example.Payments.refund', signature: 'refund(int)', type: 'boolean',
          parameterNames: ['amount'], modifiers: ['public'], annotations: [],
          isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 20, endOffset: 50, startLine: 3, endLine: 5 },
        },
        {
          id: 'refund-string', kind: 'methodDeclaration', name: 'refund', ownerId: 'owner',
          qualifiedName: 'com.example.Payments.refund', signature: 'refund(java.lang.String)', type: 'boolean',
          parameterNames: ['reference'], modifiers: ['public'], annotations: [],
          isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 51, endOffset: 80, startLine: 6, endLine: 8 },
        },
      ],
    }
    const matching = recommendation({ methodName: 'refund', methodDescriptor: '(I)Z' })
    const [verified] = generateJavaJUnitTestDrafts([matching], [], [], [parsedSource])
    expect(verified?.source).toContain('target.refund(arg0);')
    expect(verified?.warnings.join(' ')).not.toContain('Target method declaration')

    const wrongReturn = recommendation({ methodName: 'refund', methodDescriptor: '(I)V' })
    const [mismatched] = generateJavaJUnitTestDrafts([wrongReturn], [], [], [parsedSource])
    expect(mismatched?.source).not.toContain('target.refund(arg0);')
    expect(mismatched?.source).toContain('Confirm the target method declaration and overload')
    expect(mismatched?.warnings.join(' ')).toContain('JVM descriptor could not be uniquely verified')

    const missingMethod = recommendation({ methodName: 'capture', methodDescriptor: '(I)Z' })
    const [missing] = generateJavaJUnitTestDrafts([missingMethod], [], [], [parsedSource])
    expect(missing?.source).not.toContain('target.capture(arg0);')
  })

  it('respects Java method visibility and emits static calls without requiring an instance', () => {
    const parsedSource: JavaParsedSource = {
      path: 'src/main/java/com/example/Payments.java',
      parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
      packageName: 'com.example', imports: [], callSites: [], diagnostics: [],
      declarations: [
        {
          id: 'owner', kind: 'classDeclaration', name: 'Payments', ownerId: null,
          qualifiedName: 'com.example.Payments', signature: null, type: null,
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 20 },
        },
        {
          id: 'private-method', kind: 'methodDeclaration', name: 'refund', ownerId: 'owner',
          qualifiedName: 'com.example.Payments.refund', signature: 'refund(int)', type: 'boolean',
          modifiers: ['private'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 20, endOffset: 50, startLine: 3, endLine: 5 },
        },
      ],
    }
    const [privateDraft] = generateJavaJUnitTestDrafts(
      [recommendation({ methodDescriptor: '(I)Z' })], [], [], [parsedSource],
    )
    expect(privateDraft?.source).not.toContain('target.refund(arg0);')
    expect(privateDraft?.warnings.join(' ')).toContain('accessibility')

    const staticSource: JavaParsedSource = {
      ...parsedSource,
      declarations: [
        parsedSource.declarations[0]!,
        {
          ...parsedSource.declarations[1]!,
          id: 'static-method', modifiers: ['public', 'static'], isStatic: true,
        },
      ],
    }
    const [staticDraft] = generateJavaJUnitTestDrafts(
      [recommendation({ methodDescriptor: '(I)Z' })], [], [], [staticSource],
    )
    expect(staticDraft?.invocation.receiver).toBe('Payments')
    expect(staticDraft?.source).toContain('Payments.refund(arg0);')
    expect(staticDraft?.source).not.toContain('if (target != null) { Payments.refund')
  })

  it('resolves inherited class methods and interface defaults without crossing protected package boundaries', () => {
    const range = { startOffset: 0, endOffset: 100, startLine: 1, endLine: 20 }
    const child: JavaParsedSource = {
      path: 'src/main/java/com/example/Child.java',
      parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
      packageName: 'com.example', imports: [], callSites: [], diagnostics: [],
      declarations: [{
        id: 'child', kind: 'classDeclaration', name: 'Child', ownerId: null,
        qualifiedName: 'com.example.Child', signature: null, type: null,
        modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
        isDefault: false, isVarargs: false, superClass: 'Base', interfaces: [],
        range,
      }],
    }
    const base: JavaParsedSource = {
      path: 'src/main/java/com/example/Base.java',
      parser: child.parser, packageName: 'com.example', imports: [], callSites: [], diagnostics: [],
      declarations: [
        {
          id: 'base', kind: 'classDeclaration', name: 'Base', ownerId: null,
          qualifiedName: 'com.example.Base', signature: null, type: null,
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false, range,
        },
        {
          id: 'base-refund', kind: 'methodDeclaration', name: 'refund', ownerId: 'base',
          qualifiedName: 'com.example.Base.refund', signature: 'refund(int)', type: 'boolean',
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false, range,
        },
      ],
    }
    const inherited = recommendation({
      target: 'com.example.Child.refund', methodDescriptor: '(I)Z',
      testScenarios: [recommendation().testScenarios[0]!],
    })
    const [inheritedDraft] = generateJavaJUnitTestDrafts([inherited], [], [], [child, base])
    expect(inheritedDraft?.source).toContain('target.refund(arg0);')
    expect(inheritedDraft?.warnings.join(' ')).not.toContain('JVM descriptor could not be uniquely verified')

    const crossPackageBase: JavaParsedSource = {
      ...base, packageName: 'com.base', path: 'src/main/java/com/base/Base.java',
      declarations: base.declarations.map(item => ({
        ...item, qualifiedName: item.qualifiedName.replace('com.example', 'com.base'),
        ...(item.id === 'base-refund' ? { modifiers: ['protected'] } : {}),
      })),
    }
    const crossPackageChild: JavaParsedSource = {
      ...child, declarations: child.declarations.map(item => ({ ...item, superClass: 'com.base.Base' })),
    }
    const [protectedDraft] = generateJavaJUnitTestDrafts([inherited], [], [], [crossPackageChild, crossPackageBase])
    expect(protectedDraft?.source).not.toContain('target.refund(arg0);')
    expect(protectedDraft?.warnings.join(' ')).toContain('accessibility')

    const contract: JavaParsedSource = {
      ...base, path: 'src/main/java/com/example/Gateway.java',
      declarations: [
        {
          id: 'gateway', kind: 'interfaceDeclaration', name: 'Gateway', ownerId: null,
          qualifiedName: 'com.example.Gateway', signature: null, type: null,
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false, range,
        },
        {
          id: 'gateway-default', kind: 'methodDeclaration', name: 'refund', ownerId: 'gateway',
          qualifiedName: 'com.example.Gateway.refund', signature: 'refund(int)', type: 'boolean',
          modifiers: ['public', 'default'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: true, isVarargs: false, range,
        },
      ],
    }
    const implementingChild: JavaParsedSource = {
      ...child, declarations: child.declarations.map(item => ({ ...item, interfaces: ['Gateway'] })),
    }
    const [defaultDraft] = generateJavaJUnitTestDrafts([inherited], [], [], [implementingChild, contract])
    expect(defaultDraft?.source).toContain('target.refund(arg0);')

    const overrideSource: JavaParsedSource = {
      ...implementingChild,
      declarations: [
        ...implementingChild.declarations,
        {
          id: 'child-refund', kind: 'methodDeclaration', name: 'refund', ownerId: 'child',
          qualifiedName: 'com.example.Child.refund', signature: 'refund(int)', type: 'boolean',
          modifiers: ['public'], annotations: ['Override'], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false, range,
        },
      ],
    }
    const [overrideDraft] = generateJavaJUnitTestDrafts([inherited], [], [], [overrideSource, contract])
    expect(overrideDraft?.source).toContain('target.refund(arg0);')
    expect(overrideDraft?.warnings.join(' ')).not.toContain('JVM descriptor could not be uniquely verified')

    const secondContract: JavaParsedSource = {
      ...contract,
      path: 'src/main/java/com/example/AlternateGateway.java',
      declarations: contract.declarations.map(item => ({
        ...item, id: item.id.replace('gateway', 'alternate'),
        ownerId: item.ownerId === 'gateway' ? 'alternate' : item.ownerId,
        name: item.name === 'Gateway' ? 'AlternateGateway' : item.name,
        qualifiedName: item.qualifiedName.replace('Gateway', 'AlternateGateway'),
      })),
    }
    const ambiguousChild: JavaParsedSource = {
      ...child,
      declarations: child.declarations.map(item => ({ ...item, interfaces: ['Gateway', 'AlternateGateway'] })),
    }
    const [ambiguousDraft] = generateJavaJUnitTestDrafts(
      [inherited], [], [], [ambiguousChild, contract, secondContract],
    )
    expect(ambiguousDraft?.source).not.toContain('target.refund(arg0);')
    expect(ambiguousDraft?.warnings.join(' ')).toContain('JVM descriptor could not be uniquely verified')

    const extendedContract: JavaParsedSource = {
      ...contract,
      path: 'src/main/java/com/example/ExtendedGateway.java',
      declarations: [{
        id: 'extended-gateway', kind: 'interfaceDeclaration', name: 'ExtendedGateway', ownerId: null,
        qualifiedName: 'com.example.ExtendedGateway', signature: null, type: null,
        modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
        isDefault: false, isVarargs: false, interfaces: ['Gateway'], range,
      }],
    }
    const extendedChild: JavaParsedSource = {
      ...child,
      declarations: child.declarations.map(item => ({ ...item, interfaces: ['Gateway', 'ExtendedGateway'] })),
    }
    const [extendedDefaultDraft] = generateJavaJUnitTestDrafts(
      [inherited], [], [], [extendedChild, extendedContract, contract],
    )
    expect(extendedDefaultDraft?.source).toContain('target.refund(arg0);')

    const abstractExtendedContract: JavaParsedSource = {
      ...extendedContract,
      declarations: [
        ...extendedContract.declarations,
        {
          id: 'extended-gateway-refund', kind: 'methodDeclaration', name: 'refund',
          ownerId: 'extended-gateway', qualifiedName: 'com.example.ExtendedGateway.refund',
          signature: 'refund(int)', type: 'boolean', modifiers: ['public', 'abstract'],
          annotations: [], isStatic: false, isAbstract: true, isDefault: false,
          isVarargs: false, range,
        },
      ],
    }
    const [suppressedDefaultDraft] = generateJavaJUnitTestDrafts(
      [inherited], [], [], [extendedChild, abstractExtendedContract, contract],
    )
    expect(suppressedDefaultDraft?.source).not.toContain('target.refund(arg0);')
    expect(suppressedDefaultDraft?.warnings.join(' ')).toContain('JVM descriptor could not be uniquely verified')

    const classAndInterfaceChild: JavaParsedSource = {
      ...implementingChild,
      declarations: implementingChild.declarations.map(item => ({
        ...item, superClass: 'Base', interfaces: ['Gateway'],
      })),
    }
    const [classPrecedenceDraft] = generateJavaJUnitTestDrafts(
      [inherited], [], [], [classAndInterfaceChild, base, contract],
    )
    expect(classPrecedenceDraft?.source).toContain('target.refund(arg0);')
    expect(classPrecedenceDraft?.warnings.join(' ')).not.toContain('JVM descriptor could not be uniquely verified')
  })

  it('does not claim abstract, interface, enum, or non-static nested targets are directly instantiable', () => {
    const abstractSource: JavaParsedSource = {
      path: 'src/main/java/com/example/Payments.java',
      parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
      packageName: 'com.example', imports: [], callSites: [], diagnostics: [],
      declarations: [{
        id: 'owner', kind: 'classDeclaration', name: 'Payments', ownerId: null,
        qualifiedName: 'com.example.Payments', signature: null, type: null,
        modifiers: ['public', 'abstract'], annotations: [], isStatic: false, isAbstract: true,
        isDefault: false, isVarargs: false,
        range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 20 },
      }],
    }
    const [abstractDraft] = generateJavaJUnitTestDraftsFromParsedSources(
      [recommendation({ methodDescriptor: '(Ljava/lang/String;I)Z' })], [abstractSource],
    )
    expect(abstractDraft?.fixtureStatus).toBe('manual-setup-required')
    expect(abstractDraft?.source).toContain('TODO: Initialize target')
    expect(abstractDraft?.source).not.toContain('target = new Payments(')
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
    expect(draft?.source).toContain('com.example.Gateway gatewayMock = org.mockito.Mockito.mock(com.example.Gateway.class);')
    expect(draft?.source).toContain('target = new Payments(gatewayMock, 0);')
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

  it('generates verified no-arg field and setter injection fixtures', () => {
    const fixture: JavaInjectionFixtureEvidence = {
      recommendationId: 'java-gap:com.example.Payments#refund()V',
      targetClass: 'com.example.Payments',
      verified: true,
      noArgConstructorDescriptor: '()V',
      injectionPoints: [
        { kind: 'field', name: 'gateway', javaType: 'com.example.Gateway', accessible: true, mockable: true },
        { kind: 'setter', name: 'setLedger', javaType: 'com.example.Ledger', accessible: true, mockable: true, setterDescriptor: '(Lcom/example/Ledger;)V' },
      ],
    }
    const [draft] = generateJavaJUnitTestDrafts([recommendation()], [], [fixture])
    expect(draft?.fixtureStatus).toBe('injection-generated')
    expect(draft?.source).toContain('target = new Payments();')
    expect(draft?.source).toContain('target.gateway = org.mockito.Mockito.mock(com.example.Gateway.class);')
    expect(draft?.source).toContain('target.setLedger(org.mockito.Mockito.mock(com.example.Ledger.class));')
    expect(draft?.source).toContain('target.refund(arg0, arg1);')
  })

  it('creates one shared Mockito mock for same-type field and setter injection points', () => {
    const fixture: JavaInjectionFixtureEvidence = {
      recommendationId: 'java-gap:com.example.Payments#refund()V',
      targetClass: 'com.example.Payments',
      verified: true,
      noArgConstructorDescriptor: '()V',
      injectionPoints: [
        { kind: 'field', name: 'gateway', javaType: 'com.example.Gateway', accessible: true, mockable: true },
        { kind: 'setter', name: 'setGateway', javaType: 'com.example.Gateway', accessible: true, mockable: true,
          setterDescriptor: '(Lcom/example/Gateway;)V' },
        { kind: 'setter', name: 'setLedger', javaType: 'com.example.Ledger', accessible: true, mockable: true,
          setterDescriptor: '(Lcom/example/Ledger;)V' },
      ],
    }
    const [draft] = generateJavaJUnitTestDrafts([recommendation()], [], [fixture])
    expect(draft?.fixtureStatus).toBe('injection-generated')
    expect(draft?.source.match(/Mockito\.mock\(com\.example\.Gateway\.class\)/g)).toHaveLength(1)
    expect(draft?.source).toContain('com.example.Gateway gatewayMock = org.mockito.Mockito.mock(com.example.Gateway.class);')
    expect(draft?.source).toContain('target.gateway = gatewayMock;')
    expect(draft?.source).toContain('target.setGateway(gatewayMock);')
    expect(draft?.source).toContain('target.setLedger(ledgerMock);')
    expect(draft?.source.match(/Mockito\.mock\(com\.example\.Ledger\.class\)/g)).toHaveLength(1)
  })

  it('rejects inaccessible, malformed, or ambiguous injection evidence', () => {
    const fixture: JavaInjectionFixtureEvidence = {
      recommendationId: 'java-gap:com.example.Payments#refund()V',
      targetClass: 'com.example.Payments',
      verified: true,
      noArgConstructorDescriptor: '()V',
      injectionPoints: [{ kind: 'field', name: 'gateway', javaType: 'com.example.Gateway', accessible: false, mockable: true }],
    }
    expect(generateJavaJUnitTestDrafts([recommendation()], [], [fixture])[0]?.fixtureStatus).toBe('manual-setup-required')
    expect(generateJavaJUnitTestDrafts([recommendation()], [], [{ ...fixture, noArgConstructorDescriptor: '(I)V' }])[0]?.fixtureStatus).toBe('manual-setup-required')
    expect(generateJavaJUnitTestDrafts([recommendation()], [], [{ ...fixture, injectionPoints: [{ kind: 'setter', name: 'setGateway', javaType: 'com.example.Gateway', accessible: true, mockable: true, setterDescriptor: '(I)V' }] }])[0]?.fixtureStatus).toBe('manual-setup-required')
    expect(generateJavaJUnitTestDrafts([recommendation()], [], [fixture, fixture])[0]?.fixtureStatus).toBe('manual-setup-required')
  })

  it('generates constructor setup from parser-confirmed parameter names and JVM types', () => {
    const parsedSource: JavaParsedSource = {
      path: 'src/main/java/com/example/Payments.java',
      parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
      packageName: 'com.example', imports: [], callSites: [], diagnostics: [],
      declarations: [
        {
          id: 'owner', kind: 'classDeclaration', name: 'Payments', ownerId: null,
          qualifiedName: 'com.example.Payments', signature: null, type: null,
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 20 },
        },
        {
          id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
          qualifiedName: 'com.example.Payments.Payments', signature: 'Payments(com.example.Gateway,int)',
          type: null, parameterNames: ['gateway', 'retries'], parameterAnnotations: [['Inject'], []],
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 20, endOffset: 50, startLine: 3, endLine: 5 },
        },
      ],
    }
    const [draft] = generateJavaJUnitTestDraftsFromParsedSources([recommendation()], [parsedSource])
    expect(draft?.fixtureStatus).toBe('constructor-generated')
    expect(draft?.source).toContain('target = new Payments(org.mockito.Mockito.mock(com.example.Gateway.class), 0);')
  })

  it('creates distinct named mocks for same-type constructor dependencies and retains qualifier evidence', () => {
    const fixture: JavaConstructorFixtureEvidence = {
      recommendationId: 'java-gap:com.example.Payments#refund()V',
      targetClass: 'com.example.Payments',
      verified: true,
      descriptor: '(Lcom/example/Gateway;Lcom/example/Gateway;)V',
      parameters: [
        { name: 'primaryGateway', javaType: 'com.example.Gateway', role: 'dependency', mockable: true, qualifier: 'primary' },
        { name: 'backupGateway', javaType: 'com.example.Gateway', role: 'dependency', mockable: true, qualifier: 'backup' },
      ],
    };
    const [draft] = generateJavaJUnitTestDrafts([recommendation()], [fixture]);
    expect(draft?.fixtureStatus).toBe('constructor-generated');
    expect(draft?.source).toContain('Gateway primaryGatewayMock = org.mockito.Mockito.mock(com.example.Gateway.class); // qualifier: primary');
    expect(draft?.source).toContain('Gateway backupGatewayMock = org.mockito.Mockito.mock(com.example.Gateway.class); // qualifier: backup');
    expect(draft?.source).toContain('target = new Payments(primaryGatewayMock, backupGatewayMock);');
    expect(draft?.source).not.toContain('target = new Payments(org.mockito.Mockito.mock');
  });

  it('rejects unsafe qualifier metadata and duplicate generated local names', () => {
    const base: JavaConstructorFixtureEvidence = {
      recommendationId: 'java-gap:com.example.Payments#refund()V',
      targetClass: 'com.example.Payments',
      verified: true,
      descriptor: '(Lcom/example/Gateway;)V',
      parameters: [{ name: 'gateway', javaType: 'com.example.Gateway', role: 'dependency', mockable: true, qualifier: 'bad */ value' }],
    };
    const [draft] = generateJavaJUnitTestDrafts([recommendation()], [base]);
    expect(draft?.fixtureStatus).toBe('constructor-generated');
    expect(draft?.source).not.toContain('qualifier: bad');
    const duplicateNames: JavaConstructorFixtureEvidence = {
      ...base,
      descriptor: '(Lcom/example/Gateway;Lcom/example/Gateway;)V',
      parameters: [
        { name: 'gateway', javaType: 'com.example.Gateway', role: 'dependency', mockable: true },
        { name: 'gateway', javaType: 'com.example.Gateway', role: 'dependency', mockable: true },
      ],
    };
    expect(generateJavaJUnitTestDrafts([recommendation()], [duplicateNames])[0]?.fixtureStatus)
      .toBe('manual-setup-required');
  });

  it('connects parsed Java injection declarations to generated JUnit setup', () => {
    const parsedSource: JavaParsedSource = {
      path: 'src/main/java/com/example/Payments.java',
      parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
      packageName: 'com.example',
      imports: [],
      callSites: [],
      diagnostics: [],
      declarations: [
        {
          id: 'owner', kind: 'classDeclaration', name: 'Payments', ownerId: null,
          qualifiedName: 'com.example.Payments', signature: null, type: null,
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 20 },
        },
        {
          id: 'setter', kind: 'methodDeclaration', name: 'setGateway', ownerId: 'owner',
          qualifiedName: 'com.example.Payments.setGateway', signature: 'setGateway(com.example.Gateway)',
          type: 'void', modifiers: ['public'], annotations: ['Autowired'],
          isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 20, endOffset: 50, startLine: 3, endLine: 5 },
        },
      ],
    }
    const [draft] = generateJavaJUnitTestDraftsFromParsedSources([recommendation()], [parsedSource])
    expect(draft?.fixtureStatus).toBe('injection-generated')
    expect(draft?.source).toContain('target = new Payments();')
    expect(draft?.source).toContain('target.setGateway(org.mockito.Mockito.mock(com.example.Gateway.class));')
    expect(draft?.source).toContain('target.refund(arg0, arg1);')
  })

  it('wires inherited field and setter injection evidence into one executable fixture setup', () => {
    const target: JavaParsedSource = {
      path: 'src/main/java/com/example/Payments.java',
      parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
      packageName: 'com.example', imports: [], callSites: [], diagnostics: [],
      declarations: [{
        id: 'owner', kind: 'classDeclaration', name: 'Payments', ownerId: null,
        qualifiedName: 'com.example.Payments', signature: null, type: null,
        modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
        isDefault: false, isVarargs: false, superClass: 'BasePayments',
        range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 20 },
      }],
    }
    const base: JavaParsedSource = {
      path: 'src/main/java/com/example/BasePayments.java',
      parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
      packageName: 'com.example', imports: [], callSites: [], diagnostics: [],
      declarations: [
        {
          id: 'base', kind: 'classDeclaration', name: 'BasePayments', ownerId: null,
          qualifiedName: 'com.example.BasePayments', signature: null, type: null,
          modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 20 },
        },
        {
          id: 'gateway', kind: 'fieldDeclaration', name: 'gateway', ownerId: 'base',
          qualifiedName: 'com.example.BasePayments.gateway', signature: null,
          type: 'com.example.Gateway', modifiers: ['protected'], annotations: ['Autowired'],
          isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 20, endOffset: 30, startLine: 3, endLine: 3 },
        },
      ],
    }
    const [draft] = generateJavaJUnitTestDraftsFromParsedSources([recommendation()], [target, base])
    expect(draft?.fixtureStatus).toBe('injection-generated')
    expect(draft?.source).toContain('target = new Payments();')
    expect(draft?.source).toContain('com.example.Gateway gatewayMock = org.mockito.Mockito.mock(com.example.Gateway.class);')
    expect(draft?.source).toContain('target.gateway = gatewayMock;')
  })

  it('keeps manual setup when parsed Java has diagnostics', () => {
    const parsedSource: JavaParsedSource = {
      path: 'src/main/java/com/example/Payments.java',
      parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
      packageName: 'com.example', imports: [], callSites: [],
      diagnostics: [{ code: 'PARSE_FAILED', path: 'src/main/java/com/example/Payments.java', message: 'parse failed' }],
      declarations: [],
    }
    const [draft] = generateJavaJUnitTestDraftsFromParsedSources([recommendation()], [parsedSource])
    expect(draft?.fixtureStatus).toBe('manual-setup-required')
  })

  it('does not generate a file without structured scenarios', () => {
    expect(generateJavaJUnitTestDrafts([recommendation({ testScenarios: [] })])).toEqual([])
  })
})
