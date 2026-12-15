import { describe, expect, it } from 'vitest'
import type { JavaParsedSource } from '../src/parser.js'
import { traceJavaObjectInstanceFacts } from '../src/object-instance-flow.js'

const source: JavaParsedSource = {
  path: 'src/OrderController.java',
  parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
  packageName: 'com.acme',
  imports: [],
  declarations: [{
    id: 'controller-class', kind: 'classDeclaration', name: 'OrderController', ownerId: null,
    qualifiedName: 'com.acme.OrderController', signature: null, type: null, modifiers: [],
    annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
    range: { startOffset: 0, endOffset: 200, startLine: 1, endLine: 12 },
  }, {
    id: 'handle-method', kind: 'methodDeclaration', name: 'handle', ownerId: 'controller-class',
    qualifiedName: 'com.acme.OrderController.handle', signature: '()', type: 'void', parameterNames: [],
    modifiers: [], annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
    range: { startOffset: 20, endOffset: 180, startLine: 2, endLine: 10 },
  }],
  callSites: [{
    id: 'new-service', kind: 'objectCreationExpression', callerDeclarationId: 'handle-method',
    name: 'OrderService', receiver: null, argumentCount: 0,
    range: { startOffset: 80, endOffset: 103, startLine: 5, endLine: 5 },
  }],
  dataFlowFacts: [{
    id: 'service-declarator', declarationId: 'handle-method', kind: 'variable-declaration',
    syntaxType: 'variable_declarator', expression: 'service = new OrderService()', declaredType: 'OrderService',
    range: { startOffset: 55, endOffset: 104, startLine: 5, endLine: 5 },
  }],
  diagnostics: [],
}

describe('traceJavaObjectInstanceFacts', () => {
  it('binds a local variable to its contained constructor allocation site', () => {
    expect(traceJavaObjectInstanceFacts([source])).toEqual([{
      id: 'src/OrderController.java#object-instance:80:service',
      variableName: 'service',
      declaredType: 'OrderService',
      allocatedType: 'OrderService',
      creationCallSiteId: 'new-service',
      declarationId: 'handle-method',
      methodName: 'handle',
      sourcePath: 'src/OrderController.java',
      startOffset: 55,
      endOffset: Number.MAX_SAFE_INTEGER,
      startLine: 5,
      endLine: 5,
      bindingKind: 'allocation',
      confidence: 'resolved-local-constructor-binding',
      evidence: 'typed-variable-declarator-contains-object-creation',
    }])
  })

  it('supports local var only when the initializer has one contained allocation', () => {
    const inferred = {
      ...source,
      dataFlowFacts: [{
        ...source.dataFlowFacts![0]!,
        expression: 'service = new OrderService()', declaredType: 'var',
      }],
    }
    expect(traceJavaObjectInstanceFacts([inferred])[0]).toMatchObject({
      variableName: 'service', declaredType: 'OrderService', allocatedType: 'OrderService',
    })
  })


  it('uses the inferred compile-time type for var allocations and aliases', () => {
    const inferred = {
      ...source,
      dataFlowFacts: [
        { ...source.dataFlowFacts![0]!, declaredType: 'var' },
        {
          id: 'copy-declarator', declarationId: 'handle-method', kind: 'variable-declaration' as const,
          syntaxType: 'variable_declarator', expression: 'copy = service', declaredType: 'var',
          range: { startOffset: 110, endOffset: 124, startLine: 7, endLine: 7 },
        },
      ],
    }
    const facts = traceJavaObjectInstanceFacts([inferred])
    expect(facts).toMatchObject([
      { variableName: 'service', declaredType: 'OrderService', allocatedType: 'OrderService' },
      { variableName: 'copy', declaredType: 'OrderService', allocatedType: 'OrderService', bindingKind: 'alias' },
    ])
  })


  it('accepts a constructor allocation assignable to a resolved superclass', () => {
    const polymorphic = {
      ...source,
      declarations: [...source.declarations,
        {
          id: 'base-service', kind: 'classDeclaration' as const, name: 'BaseService', ownerId: null,
          qualifiedName: 'com.acme.BaseService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 },
        },
        {
          id: 'child-service', kind: 'classDeclaration' as const, name: 'ChildService', ownerId: null,
          qualifiedName: 'com.acme.ChildService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          superClass: 'BaseService',
          range: { startOffset: 310, endOffset: 400, startLine: 21, endLine: 27 },
        },
      ],
      callSites: [{ ...source.callSites[0]!, name: 'ChildService' }],
      dataFlowFacts: [{
        ...source.dataFlowFacts![0]!,
        expression: 'service = new ChildService()',
        declaredType: 'BaseService',
      }],
    }
    expect(traceJavaObjectInstanceFacts([polymorphic])).toMatchObject([{
      variableName: 'service',
      declaredType: 'BaseService',
      allocatedType: 'ChildService',
      bindingKind: 'allocation',
    }])
  })


  it('accepts a constructor allocation assignable to a resolved implemented interface', () => {
    const withInterface = {
      ...source,
      declarations: [...source.declarations,
        {
          id: 'service-contract', kind: 'interfaceDeclaration' as const, name: 'ServiceContract', ownerId: null,
          qualifiedName: 'com.acme.ServiceContract', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: true, isDefault: false, isVarargs: false,
          range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 },
        },
        {
          id: 'child-service', kind: 'classDeclaration' as const, name: 'ChildService', ownerId: null,
          qualifiedName: 'com.acme.ChildService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          interfaces: ['ServiceContract'],
          range: { startOffset: 310, endOffset: 400, startLine: 21, endLine: 27 },
        },
      ],
      callSites: [{ ...source.callSites[0]!, name: 'ChildService' }],
      dataFlowFacts: [{
        ...source.dataFlowFacts![0]!,
        expression: 'service = new ChildService()',
        declaredType: 'ServiceContract',
      }],
    }
    expect(traceJavaObjectInstanceFacts([withInterface])).toMatchObject([{
      variableName: 'service',
      declaredType: 'ServiceContract',
      allocatedType: 'ChildService',
      bindingKind: 'allocation',
    }])
  })

  it('does not accept a type merely because its simple name matches an unresolved interface', () => {
    const unresolved = {
      ...source,
      declarations: source.declarations.map(item => item.id === 'controller-class'
        ? { ...item, interfaces: ['ServiceContract'] } : item),
      callSites: [{ ...source.callSites[0]!, name: 'OrderService' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!, declaredType: 'ServiceContract' }],
    }
    expect(traceJavaObjectInstanceFacts([unresolved])).toEqual([])
  })

  it('tracks a simple local alias and expires it when the target is reassigned', () => {
    const withAliasAndReassignment = {
      ...source,
      dataFlowFacts: [
        ...source.dataFlowFacts!,
        {
          id: 'copy-declarator', declarationId: 'handle-method', kind: 'variable-declaration' as const,
          syntaxType: 'variable_declarator', expression: 'copy = service', declaredType: 'OrderService',
          range: { startOffset: 110, endOffset: 124, startLine: 7, endLine: 7 },
        },
        {
          id: 'second-copy-declarator', declarationId: 'handle-method', kind: 'variable-declaration' as const,
          syntaxType: 'variable_declarator', expression: 'secondCopy = copy', declaredType: 'OrderService',
          range: { startOffset: 130, endOffset: 148, startLine: 8, endLine: 8 },
        },
        {
          id: 'copy-reassignment', declarationId: 'handle-method', kind: 'assignment' as const,
          syntaxType: 'assignment_expression', expression: 'copy = resolveOther()',
          range: { startOffset: 150, endOffset: 171, startLine: 9, endLine: 9 },
        },
      ],
    }
    const facts = traceJavaObjectInstanceFacts([withAliasAndReassignment])
    expect(facts).toHaveLength(3)
    expect(facts.find(item => item.variableName === 'service')).toMatchObject({
      bindingKind: 'allocation', startOffset: 55, endOffset: Number.MAX_SAFE_INTEGER,
    })
    expect(facts.find(item => item.variableName === 'copy')).toMatchObject({
      bindingKind: 'alias', confidence: 'resolved-local-alias-binding',
      evidence: 'same-method-simple-identifier-assignment',
      creationCallSiteId: 'new-service', startOffset: 110, endOffset: 150,
    })
    expect(facts.find(item => item.variableName === 'secondCopy')).toMatchObject({
      bindingKind: 'alias', creationCallSiteId: 'new-service',
      startOffset: 130, endOffset: Number.MAX_SAFE_INTEGER,
    })
  })


  it('preserves a live alias with a proven superclass declared type', () => {
    const polymorphicAlias = {
      ...source,
      declarations: [...source.declarations,
        {
          id: 'base-service', kind: 'classDeclaration' as const, name: 'BaseService', ownerId: null,
          qualifiedName: 'com.acme.BaseService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 },
        },
        {
          id: 'child-service', kind: 'classDeclaration' as const, name: 'ChildService', ownerId: null,
          qualifiedName: 'com.acme.ChildService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          superClass: 'BaseService',
          range: { startOffset: 310, endOffset: 400, startLine: 21, endLine: 27 },
        },
      ],
      callSites: [{ ...source.callSites[0]!, name: 'ChildService' }],
      dataFlowFacts: [
        { ...source.dataFlowFacts![0]!, expression: 'service = new ChildService()', declaredType: 'BaseService' },
        {
          id: 'base-copy-declarator', declarationId: 'handle-method', kind: 'variable-declaration' as const,
          syntaxType: 'variable_declarator', expression: 'copy = service', declaredType: 'BaseService',
          range: { startOffset: 110, endOffset: 124, startLine: 7, endLine: 7 },
        },
      ],
    }
    expect(traceJavaObjectInstanceFacts([polymorphicAlias])).toMatchObject([
      { variableName: 'service', declaredType: 'BaseService', allocatedType: 'ChildService', bindingKind: 'allocation' },
      { variableName: 'copy', declaredType: 'BaseService', allocatedType: 'ChildService', bindingKind: 'alias' },
    ])
  })

  it('does not create an alias when the source variable has no earlier allocation binding', () => {
    const unboundAlias = {
      ...source,
      dataFlowFacts: [{
        id: 'copy-declarator', declarationId: 'handle-method', kind: 'variable-declaration' as const,
        syntaxType: 'variable_declarator', expression: 'copy = missing', declaredType: 'OrderService',
        range: { startOffset: 110, endOffset: 124, startLine: 7, endLine: 7 },
      }],
    }
    expect(traceJavaObjectInstanceFacts([unboundAlias])).toEqual([])
  })

  it('rejects mismatched types, multiple allocations, and calls outside the declarator range', () => {
    const mismatch = {
      ...source,
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!, declaredType: 'OtherService' }],
    }
    const multiple = {
      ...source,
      callSites: [...source.callSites, {
        ...source.callSites[0]!, id: 'new-other', name: 'OrderService',
        range: { startOffset: 90, endOffset: 103, startLine: 5, endLine: 5 },
      }],
    }
    const outside = {
      ...source,
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!, range: { startOffset: 55, endOffset: 75, startLine: 5, endLine: 5 } }],
    }
    expect(traceJavaObjectInstanceFacts([mismatch])).toEqual([])
    expect(traceJavaObjectInstanceFacts([multiple])).toEqual([])
    expect(traceJavaObjectInstanceFacts([outside])).toEqual([])
  })

  it('follows extended interface chains and every implemented interface without accepting unrelated types', () => {
    const contracts = {
      ...source,
      declarations: [...source.declarations,
        {
          id: 'base-contract', kind: 'interfaceDeclaration' as const, name: 'BaseContract', ownerId: null,
          qualifiedName: 'com.acme.BaseContract', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: true, isDefault: false, isVarargs: false,
          range: { startOffset: 210, endOffset: 270, startLine: 14, endLine: 18 },
        },
        {
          id: 'child-contract', kind: 'interfaceDeclaration' as const, name: 'ChildContract', ownerId: null,
          qualifiedName: 'com.acme.ChildContract', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: true, isDefault: false, isVarargs: false,
          interfaces: ['BaseContract'],
          range: { startOffset: 280, endOffset: 340, startLine: 19, endLine: 23 },
        },
        {
          id: 'audit-contract', kind: 'interfaceDeclaration' as const, name: 'AuditContract', ownerId: null,
          qualifiedName: 'com.acme.AuditContract', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: true, isDefault: false, isVarargs: false,
          range: { startOffset: 350, endOffset: 410, startLine: 24, endLine: 28 },
        },
        {
          id: 'unrelated-contract', kind: 'interfaceDeclaration' as const, name: 'UnrelatedContract', ownerId: null,
          qualifiedName: 'com.acme.UnrelatedContract', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: true, isDefault: false, isVarargs: false,
          range: { startOffset: 420, endOffset: 480, startLine: 29, endLine: 33 },
        },
        {
          id: 'multi-contract-service', kind: 'classDeclaration' as const, name: 'MultiContractService', ownerId: null,
          qualifiedName: 'com.acme.MultiContractService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          interfaces: ['ChildContract', 'AuditContract'],
          range: { startOffset: 490, endOffset: 570, startLine: 34, endLine: 40 },
        },
      ],
      callSites: [{ ...source.callSites[0]!, name: 'MultiContractService' }],
      dataFlowFacts: [{
        ...source.dataFlowFacts![0]!,
        expression: 'service = new MultiContractService()',
        declaredType: 'BaseContract',
      }],
    }

    expect(traceJavaObjectInstanceFacts([contracts])).toMatchObject([{
      variableName: 'service', declaredType: 'BaseContract',
      allocatedType: 'MultiContractService', bindingKind: 'allocation',
    }])

    const secondImplementedInterface = {
      ...contracts,
      dataFlowFacts: [{ ...contracts.dataFlowFacts![0]!, declaredType: 'AuditContract' }],
    }
    expect(traceJavaObjectInstanceFacts([secondImplementedInterface])).toMatchObject([{
      declaredType: 'AuditContract', allocatedType: 'MultiContractService',
    }])

    const unrelated = {
      ...contracts,
      dataFlowFacts: [{ ...contracts.dataFlowFacts![0]!, declaredType: 'UnrelatedContract' }],
    }
    expect(traceJavaObjectInstanceFacts([unrelated])).toEqual([])
  })


  it('does not resolve an unimported type from another package by globally unique simple name', () => {
    const foreignPackageOnly = {
      ...source,
      declarations: [...source.declarations,
        {
          id: 'foreign-order-service', kind: 'classDeclaration' as const, name: 'OrderService', ownerId: null,
          qualifiedName: 'com.other.OrderService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 },
        },
      ],
    }
    expect(traceJavaObjectInstanceFacts([foreignPackageOnly])).toEqual([])
  })


  it('resolves explicitly imported types and interface chains across source files', () => {
    const controller = {
      ...source,
      imports: [
        { name: 'com.impl.ChildService', isStatic: false, isWildcard: false,
          range: { startOffset: 1, endOffset: 30, startLine: 1, endLine: 1 } },
        { name: 'com.contract.BaseContract', isStatic: false, isWildcard: false,
          range: { startOffset: 31, endOffset: 62, startLine: 2, endLine: 2 } },
      ],
      callSites: [{ ...source.callSites[0]!, name: 'ChildService' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!, declaredType: 'BaseContract',
        expression: 'service = new ChildService()' }],
    }
    const implementation: JavaParsedSource = {
      ...source,
      path: 'src/com/impl/ChildService.java',
      packageName: 'com.impl',
      imports: [{ name: 'com.contract.ChildContract', isStatic: false, isWildcard: false,
        range: { startOffset: 1, endOffset: 35, startLine: 1, endLine: 1 } }],
      declarations: [{
        id: 'child-service', kind: 'classDeclaration', name: 'ChildService', ownerId: null,
        qualifiedName: 'com.impl.ChildService', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        interfaces: ['ChildContract'],
        range: { startOffset: 40, endOffset: 120, startLine: 3, endLine: 9 },
      }],
      callSites: [], dataFlowFacts: [],
    }
    const contracts: JavaParsedSource = {
      ...source,
      path: 'src/com/contract/ChildContract.java',
      packageName: 'com.contract',
      imports: [],
      declarations: [{
        id: 'base-contract', kind: 'interfaceDeclaration', name: 'BaseContract', ownerId: null,
        qualifiedName: 'com.contract.BaseContract', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: true, isDefault: false, isVarargs: false,
        range: { startOffset: 1, endOffset: 50, startLine: 1, endLine: 4 },
      }, {
        id: 'child-contract', kind: 'interfaceDeclaration', name: 'ChildContract', ownerId: null,
        qualifiedName: 'com.contract.ChildContract', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: true, isDefault: false, isVarargs: false,
        interfaces: ['BaseContract'],
        range: { startOffset: 55, endOffset: 110, startLine: 5, endLine: 8 },
      }],
      callSites: [], dataFlowFacts: [],
    }

    expect(traceJavaObjectInstanceFacts([controller, implementation, contracts])).toMatchObject([{
      variableName: 'service', declaredType: 'BaseContract',
      allocatedType: 'ChildService', bindingKind: 'allocation',
    }])
  })

  it('keeps a wildcard-import type ambiguous when two imported packages declare the same simple name', () => {
    const importingSource = {
      ...source,
      imports: [
        { name: 'com.first.*', isStatic: false, isWildcard: true,
          range: { startOffset: 1, endOffset: 20, startLine: 1, endLine: 1 } },
        { name: 'com.second.*', isStatic: false, isWildcard: true,
          range: { startOffset: 21, endOffset: 41, startLine: 2, endLine: 2 } },
      ],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!, declaredType: 'ServiceContract' }],
    }
    const first: JavaParsedSource = {
      ...source, path: 'src/com/first/ServiceContract.java', packageName: 'com.first',
      declarations: [{
        id: 'first-contract', kind: 'interfaceDeclaration', name: 'ServiceContract', ownerId: null,
        qualifiedName: 'com.first.ServiceContract', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: true, isDefault: false, isVarargs: false,
        range: { startOffset: 1, endOffset: 40, startLine: 1, endLine: 3 },
      }],
      callSites: [], dataFlowFacts: [],
    }
    const second: JavaParsedSource = {
      ...source, path: 'src/com/second/ServiceContract.java', packageName: 'com.second',
      declarations: [{
        id: 'second-contract', kind: 'interfaceDeclaration', name: 'ServiceContract', ownerId: null,
        qualifiedName: 'com.second.ServiceContract', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: true, isDefault: false, isVarargs: false,
        range: { startOffset: 1, endOffset: 40, startLine: 1, endLine: 3 },
      }],
      callSites: [], dataFlowFacts: [],
    }
    expect(traceJavaObjectInstanceFacts([importingSource, first, second])).toEqual([])
  })


  it('keeps an alias bound to the original object after its source variable is reassigned', () => {
    const sourceReassignment = {
      ...source,
      dataFlowFacts: [
        ...source.dataFlowFacts!,
        {
          id: 'copy-declarator', declarationId: 'handle-method', kind: 'variable-declaration' as const,
          syntaxType: 'variable_declarator', expression: 'copy = service', declaredType: 'OrderService',
          range: { startOffset: 110, endOffset: 124, startLine: 7, endLine: 7 },
        },
        {
          id: 'service-reassignment', declarationId: 'handle-method', kind: 'assignment' as const,
          syntaxType: 'assignment_expression', expression: 'service = resolveOther()',
          range: { startOffset: 130, endOffset: 153, startLine: 8, endLine: 8 },
        },
      ],
    }

    const facts = traceJavaObjectInstanceFacts([sourceReassignment])
    expect(facts).toHaveLength(2)
    expect(facts.find(item => item.variableName === 'service')).toMatchObject({
      bindingKind: 'allocation',
      creationCallSiteId: 'new-service',
      startOffset: 55,
      endOffset: 130,
    })
    expect(facts.find(item => item.variableName === 'copy')).toMatchObject({
      bindingKind: 'alias',
      creationCallSiteId: 'new-service',
      startOffset: 110,
      endOffset: Number.MAX_SAFE_INTEGER,
    })
  })

  it('does not revive an expired source binding through a later alias assignment', () => {
    const expiredSource = {
      ...source,
      dataFlowFacts: [
        ...source.dataFlowFacts!,
        {
          id: 'service-reassignment', declarationId: 'handle-method', kind: 'assignment' as const,
          syntaxType: 'assignment_expression', expression: 'service = resolveOther()',
          range: { startOffset: 110, endOffset: 133, startLine: 7, endLine: 7 },
        },
        {
          id: 'copy-declarator', declarationId: 'handle-method', kind: 'variable-declaration' as const,
          syntaxType: 'variable_declarator', expression: 'copy = service', declaredType: 'OrderService',
          range: { startOffset: 140, endOffset: 154, startLine: 8, endLine: 8 },
        },
      ],
    }

    const facts = traceJavaObjectInstanceFacts([expiredSource])
    expect(facts).toHaveLength(1)
    expect(facts[0]).toMatchObject({
      variableName: 'service',
      bindingKind: 'allocation',
      startOffset: 55,
      endOffset: 110,
    })
    expect(facts.some(item => item.variableName === 'copy')).toBe(false)
  })

  it('does not merge same-named locals when lexical shadowing cannot be represented', () => {
    const shadowedLocal = {
      ...source,
      callSites: [
        ...source.callSites,
        {
          id: 'new-inner-service', kind: 'objectCreationExpression' as const,
          callerDeclarationId: 'handle-method', name: 'OrderService', receiver: null,
          argumentCount: 0,
          range: { startOffset: 160, endOffset: 183, startLine: 8, endLine: 8 },
        },
      ],
      dataFlowFacts: [
        ...source.dataFlowFacts!,
        {
          id: 'inner-service-declarator', declarationId: 'handle-method',
          kind: 'variable-declaration' as const, syntaxType: 'variable_declarator',
          expression: 'service = new OrderService()', declaredType: 'OrderService',
          range: { startOffset: 140, endOffset: 184, startLine: 8, endLine: 8 },
        },
        {
          id: 'copy-declarator', declarationId: 'handle-method',
          kind: 'variable-declaration' as const, syntaxType: 'variable_declarator',
          expression: 'copy = service', declaredType: 'OrderService',
          range: { startOffset: 190, endOffset: 204, startLine: 9, endLine: 9 },
        },
      ],
    }

    // Without lexical scope IDs, the two service declarations may be an outer
    // local and a nested shadow. Neither allocation nor a later alias is proven.
    expect(traceJavaObjectInstanceFacts([shadowedLocal])).toEqual([])
  })
  it('does not use runtime allocation type to prove an invalid narrowing alias', () => {
    const narrowingAlias = {
      ...source,
      declarations: [...source.declarations,
        {
          id: 'base-service', kind: 'classDeclaration' as const, name: 'BaseService', ownerId: null,
          qualifiedName: 'com.acme.BaseService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 },
        },
        {
          id: 'child-service', kind: 'classDeclaration' as const, name: 'ChildService', ownerId: null,
          qualifiedName: 'com.acme.ChildService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          superClass: 'BaseService',
          range: { startOffset: 310, endOffset: 400, startLine: 21, endLine: 27 },
        },
      ],
      callSites: [{ ...source.callSites[0]!, name: 'ChildService' }],
      dataFlowFacts: [
        { ...source.dataFlowFacts![0]!, expression: 'service = new ChildService()', declaredType: 'BaseService' },
        {
          id: 'child-copy-declarator', declarationId: 'handle-method', kind: 'variable-declaration' as const,
          syntaxType: 'variable_declarator', expression: 'copy = service', declaredType: 'ChildService',
          range: { startOffset: 110, endOffset: 124, startLine: 7, endLine: 7 },
        },
      ],
    }

    expect(traceJavaObjectInstanceFacts([narrowingAlias])).toMatchObject([
      { variableName: 'service', declaredType: 'BaseService', allocatedType: 'ChildService', bindingKind: 'allocation' },
    ])
    expect(traceJavaObjectInstanceFacts([narrowingAlias]).some(item => item.variableName === 'copy')).toBe(false)
  })
  it('does not treat array component types as scalar object assignment types', () => {
    const arrayTyped = {
      ...source,
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!, declaredType: 'OrderService[]' }],
    }
    const multidimensionalArrayTyped = {
      ...source,
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!, declaredType: 'OrderService[][]' }],
    }
    expect(traceJavaObjectInstanceFacts([arrayTyped])).toEqual([])
    expect(traceJavaObjectInstanceFacts([multidimensionalArrayTyped])).toEqual([])
  })

  it('resolves package-relative nested class names without global simple-name guessing', () => {
    const nested = {
      ...source,
      declarations: [...source.declarations, {
        id: 'outer-inner', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'outer',
        qualifiedName: 'com.acme.Outer.Inner', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 },
      }],
      callSites: [{ ...source.callSites[0]!, name: 'Outer.Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Outer.Inner()', declaredType: 'Outer.Inner',
      }],
    }
    expect(traceJavaObjectInstanceFacts([nested])).toMatchObject([{
      variableName: 'service', declaredType: 'Outer.Inner', allocatedType: 'Outer.Inner',
      bindingKind: 'allocation',
    }])
  })

  it('erases nested generic arguments when resolving a package-relative nested class', () => {
    const nestedGeneric = {
      ...source,
      declarations: [...source.declarations, {
        id: 'outer-inner-generic', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'outer',
        qualifiedName: 'com.acme.Outer.Inner', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 },
      }],
      callSites: [{ ...source.callSites[0]!, name: 'Outer<String>.Inner<Integer>' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Outer<String>().new Inner<Integer>()',
        declaredType: 'Outer<List<String>>.Inner<Integer>',
      }],
    }
    expect(traceJavaObjectInstanceFacts([nestedGeneric])).toMatchObject([{
      variableName: 'service',
      declaredType: 'Outer<List<String>>.Inner<Integer>',
      allocatedType: 'Outer<String>.Inner<Integer>',
      bindingKind: 'allocation',
    }])
  })

  it('does not infer an Outer.Inner reference from an import of an unrelated nested Inner type', () => {
    const importedNestedType = {
      ...source,
      imports: [{
        name: 'com.other.Outer.Inner', isStatic: false, isWildcard: false,
        range: { startOffset: 1, endOffset: 35, startLine: 1, endLine: 1 },
      }],
      declarations: [...source.declarations, {
        id: 'other-outer-inner', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'other-outer',
        qualifiedName: 'com.other.Outer.Inner', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 },
      }],
      callSites: [{ ...source.callSites[0]!, name: 'Outer.Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Outer.Inner()', declaredType: 'Outer.Inner',
      }],
    }
    expect(traceJavaObjectInstanceFacts([importedNestedType])).toEqual([])
  })

  it('resolves a nested class by its explicit single-type import and simple name', () => {
    const importingNestedType = {
      ...source,
      imports: [{
        name: 'com.other.Outer.Inner', isStatic: false, isWildcard: false,
        range: { startOffset: 1, endOffset: 35, startLine: 1, endLine: 1 },
      }],
      declarations: [...source.declarations, {
        id: 'other-outer-inner', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'other-outer',
        qualifiedName: 'com.other.Outer.Inner', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 },
      }],
      callSites: [{ ...source.callSites[0]!, name: 'Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Inner()', declaredType: 'Inner',
      }],
    }
    expect(traceJavaObjectInstanceFacts([importingNestedType])).toMatchObject([{
      variableName: 'service',
      declaredType: 'Inner',
      allocatedType: 'Inner',
      bindingKind: 'allocation',
    }])
  })

  it('keeps a simple nested type name unresolved when explicit imports are ambiguous', () => {
    const ambiguousNestedImports = {
      ...source,
      imports: [
        { name: 'com.first.Outer.Inner', isStatic: false, isWildcard: false,
          range: { startOffset: 1, endOffset: 30, startLine: 1, endLine: 1 } },
        { name: 'com.second.Outer.Inner', isStatic: false, isWildcard: false,
          range: { startOffset: 31, endOffset: 62, startLine: 2, endLine: 2 } },
      ],
      declarations: [...source.declarations,
        {
          id: 'first-outer-inner', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'first-outer',
          qualifiedName: 'com.first.Outer.Inner', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 210, endOffset: 270, startLine: 14, endLine: 18 },
        },
        {
          id: 'second-outer-inner', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'second-outer',
          qualifiedName: 'com.second.Outer.Inner', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 280, endOffset: 340, startLine: 19, endLine: 23 },
        },
      ],
      callSites: [{ ...source.callSites[0]!, name: 'Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Inner()', declaredType: 'Inner',
      }],
    }
    expect(traceJavaObjectInstanceFacts([ambiguousNestedImports])).toEqual([])
  })


  it('resolves a nested type through a type-on-demand import from its enclosing type', () => {
    const importingNestedType = {
      ...source,
      imports: [{
        name: 'com.other.Outer.*', isStatic: false, isWildcard: true,
        range: { startOffset: 1, endOffset: 34, startLine: 1, endLine: 1 },
      }],
      declarations: [...source.declarations, {
        id: 'other-outer-inner', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'other-outer',
        qualifiedName: 'com.other.Outer.Inner', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 },
      }],
      callSites: [{ ...source.callSites[0]!, name: 'Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Inner()', declaredType: 'Inner',
      }],
    }

    expect(traceJavaObjectInstanceFacts([importingNestedType])).toMatchObject([{
      variableName: 'service', declaredType: 'Inner', allocatedType: 'Inner',
      bindingKind: 'allocation',
    }])
  })

  it('keeps nested types unresolved when enclosing-type wildcard imports are ambiguous', () => {
    const importingNestedTypes = {
      ...source,
      imports: [
        { name: 'com.first.Outer.*', isStatic: false, isWildcard: true,
          range: { startOffset: 1, endOffset: 30, startLine: 1, endLine: 1 } },
        { name: 'com.second.Outer.*', isStatic: false, isWildcard: true,
          range: { startOffset: 31, endOffset: 62, startLine: 2, endLine: 2 } },
      ],
      declarations: [...source.declarations,
        {
          id: 'first-outer-inner', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'first-outer',
          qualifiedName: 'com.first.Outer.Inner', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 210, endOffset: 270, startLine: 14, endLine: 18 },
        },
        {
          id: 'second-outer-inner', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'second-outer',
          qualifiedName: 'com.second.Outer.Inner', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 280, endOffset: 340, startLine: 19, endLine: 23 },
        },
      ],
      callSites: [{ ...source.callSites[0]!, name: 'Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Inner()', declaredType: 'Inner',
      }],
    }

    expect(traceJavaObjectInstanceFacts([importingNestedTypes])).toEqual([])
  })


  it('does not resolve nested types through static imports until static member import semantics are modeled', () => {
    const staticSingleImport = {
      ...source,
      imports: [{
        name: 'com.other.Outer.Inner', isStatic: true, isWildcard: false,
        range: { startOffset: 1, endOffset: 42, startLine: 1, endLine: 1 },
      }],
      declarations: [...source.declarations, {
        id: 'other-outer-inner', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'other-outer',
        qualifiedName: 'com.other.Outer.Inner', signature: null, type: null, modifiers: ['static'],
        annotations: [], isStatic: true, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 },
      }],
      callSites: [{ ...source.callSites[0]!, name: 'Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Inner()', declaredType: 'Inner',
      }],
    }
    const staticWildcardImport = {
      ...staticSingleImport,
      imports: [{
        name: 'com.other.Outer.*', isStatic: true, isWildcard: true,
        range: { startOffset: 1, endOffset: 40, startLine: 1, endLine: 1 },
      }],
    }

    expect(traceJavaObjectInstanceFacts([staticSingleImport])).toEqual([])
    expect(traceJavaObjectInstanceFacts([staticWildcardImport])).toEqual([])
  })


  it('enforces conservative visibility for imported nested Java types', () => {
    const importingSource = {
      ...source,
      imports: [{
        name: 'com.other.Outer.Inner', isStatic: false, isWildcard: false,
        range: { startOffset: 1, endOffset: 35, startLine: 1, endLine: 1 },
      }],
      callSites: [{ ...source.callSites[0]!, name: 'Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Inner()', declaredType: 'Inner',
      }],
    }
    const declaringSource = (modifiers: string[], packageName = 'com.other', outerModifiers = ['public']): JavaParsedSource => ({
      ...source,
      path: 'src/com/other/Outer.java',
      packageName,
      imports: [],
      declarations: [
        {
          id: 'other-outer', kind: 'classDeclaration', name: 'Outer', ownerId: null,
          qualifiedName: 'com.other.Outer', signature: null, type: null, modifiers: outerModifiers,
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 1, endOffset: 200, startLine: 1, endLine: 12 },
        },
        {
          id: 'other-outer-inner', kind: 'classDeclaration', name: 'Inner', ownerId: 'other-outer',
          qualifiedName: 'com.other.Outer.Inner', signature: null, type: null, modifiers,
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 40, endOffset: 120, startLine: 3, endLine: 9 },
        },
      ],
      callSites: [],
      dataFlowFacts: [],
    })

    expect(traceJavaObjectInstanceFacts([
      importingSource, declaringSource(['public']),
    ])).toMatchObject([{ variableName: 'service', allocatedType: 'Inner' }])

    // Package-private and protected member types are not visible from another package.
    expect(traceJavaObjectInstanceFacts([
      importingSource, declaringSource([]),
    ])).toEqual([])
    expect(traceJavaObjectInstanceFacts([
      importingSource, declaringSource(['protected']),
    ])).toEqual([])

    // A public member type is still inaccessible through a package-private outer type.
    expect(traceJavaObjectInstanceFacts([
      importingSource, declaringSource(['public'], 'com.other', []),
    ])).toEqual([])

    // Same-package access is supported for package-private member types.
    const samePackageSource = {
      ...source,
      packageName: 'com.other',
      imports: [],
      callSites: [{ ...source.callSites[0]!, name: 'Outer.Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Outer.Inner()', declaredType: 'Outer.Inner',
      }],
    }
    expect(traceJavaObjectInstanceFacts([
      samePackageSource, declaringSource([]),
    ])).toMatchObject([{ variableName: 'service', allocatedType: 'Outer.Inner' }])

    // Private member-type access needs enclosing/nest context; same-package
    // membership alone is insufficient evidence.
    expect(traceJavaObjectInstanceFacts([
      samePackageSource, declaringSource(['private']),
    ])).toEqual([])
  })

  it('resolves three-level nested types only when every enclosing type is accessible', () => {
    const nestedSource = {
      ...source,
      declarations: [...source.declarations,
        {
          id: 'outer-public', kind: 'classDeclaration' as const, name: 'Outer', ownerId: null,
          qualifiedName: 'com.acme.Outer', signature: null, type: null, modifiers: ['public'],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 210, endOffset: 500, startLine: 14, endLine: 30 },
        },
        {
          id: 'middle-nested', kind: 'classDeclaration' as const, name: 'Middle', ownerId: 'outer-public',
          qualifiedName: 'com.acme.Outer.Middle', signature: null, type: null, modifiers: ['public'],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 240, endOffset: 450, startLine: 16, endLine: 27 },
        },
        {
          id: 'inner-nested', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'middle-nested',
          qualifiedName: 'com.acme.Outer.Middle.Inner', signature: null, type: null, modifiers: ['public'],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 270, endOffset: 400, startLine: 18, endLine: 24 },
        },
      ],
      callSites: [{ ...source.callSites[0]!, name: 'Outer.Middle.Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Outer.Middle.Inner()', declaredType: 'Outer.Middle.Inner',
      }],
    }

    expect(traceJavaObjectInstanceFacts([nestedSource])).toMatchObject([{
      variableName: 'service', allocatedType: 'Outer.Middle.Inner', bindingKind: 'allocation',
    }])

    const inaccessibleMiddleImporter = {
      ...source,
      packageName: 'com.consumer',
      imports: [{
        name: 'com.acme.Outer.Middle.Inner', isStatic: false, isWildcard: false,
        range: { startOffset: 1, endOffset: 45, startLine: 1, endLine: 1 },
      }],
      callSites: [{ ...source.callSites[0]!, name: 'Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Inner()', declaredType: 'Inner',
      }],
    }
    const inaccessibleMiddleDeclaration: JavaParsedSource = {
      ...nestedSource,
      path: 'src/com/acme/Outer.java',
      packageName: 'com.acme',
      declarations: nestedSource.declarations.map(item =>
        item.id === 'middle-nested' ? { ...item, modifiers: [] } : item),
      callSites: [],
      dataFlowFacts: [],
    }
    expect(traceJavaObjectInstanceFacts([
      inaccessibleMiddleImporter, inaccessibleMiddleDeclaration,
    ])).toEqual([])
  })

  it('does not resolve a package-relative nested type through a same-named outer type in another package', () => {
    const localNested = {
      ...source,
      declarations: [...source.declarations, {
        id: 'local-outer-inner', kind: 'classDeclaration' as const, name: 'Inner', ownerId: 'local-outer',
        qualifiedName: 'com.acme.Outer.Inner', signature: null, type: null, modifiers: ['public'],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 210, endOffset: 280, startLine: 14, endLine: 18 },
      }, {
        id: 'local-outer', kind: 'classDeclaration' as const, name: 'Outer', ownerId: null,
        qualifiedName: 'com.acme.Outer', signature: null, type: null, modifiers: ['public'],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 200, endOffset: 300, startLine: 13, endLine: 20 },
      }],
      callSites: [{ ...source.callSites[0]!, name: 'Outer.Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Outer.Inner()', declaredType: 'Outer.Inner',
      }],
    }
    const unrelatedNested: JavaParsedSource = {
      ...source,
      path: 'src/other/Outer.java',
      packageName: 'com.other',
      declarations: [{
        id: 'other-outer', kind: 'classDeclaration', name: 'Outer', ownerId: null,
        qualifiedName: 'com.other.Outer', signature: null, type: null, modifiers: ['public'],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 1, endOffset: 150, startLine: 1, endLine: 10 },
      }, {
        id: 'other-outer-inner', kind: 'classDeclaration', name: 'Inner', ownerId: 'other-outer',
        qualifiedName: 'com.other.Outer.Inner', signature: null, type: null, modifiers: ['public'],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 20, endOffset: 100, startLine: 2, endLine: 7 },
      }],
      callSites: [],
      dataFlowFacts: [],
    }

    expect(traceJavaObjectInstanceFacts([localNested, unrelatedNested])).toMatchObject([{
      variableName: 'service', allocatedType: 'Outer.Inner', bindingKind: 'allocation',
    }])
  })

  it('rejects cross-package access to a package-private top-level Java type', () => {
    const declarationSource: JavaParsedSource = {
      ...source,
      path: 'src/com/other/HiddenType.java',
      packageName: 'com.other',
      declarations: [{
        id: 'hidden-top-level', kind: 'classDeclaration', name: 'HiddenType', ownerId: null,
        qualifiedName: 'com.other.HiddenType', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 1, endOffset: 80, startLine: 1, endLine: 5 },
      }],
      callSites: [],
      dataFlowFacts: [],
    }
    const crossPackageImporter = {
      ...source,
      packageName: 'com.consumer',
      imports: [{
        name: 'com.other.HiddenType', isStatic: false, isWildcard: false,
        range: { startOffset: 1, endOffset: 32, startLine: 1, endLine: 1 },
      }],
      callSites: [{ ...source.callSites[0]!, name: 'HiddenType' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new HiddenType()', declaredType: 'HiddenType',
      }],
    }
    expect(traceJavaObjectInstanceFacts([
      crossPackageImporter, declarationSource,
    ])).toEqual([])

    const samePackageImporter = {
      ...crossPackageImporter,
      packageName: 'com.other',
      imports: [],
      callSites: [{ ...source.callSites[0]!, name: 'HiddenType' }],
    }
    expect(traceJavaObjectInstanceFacts([
      samePackageImporter, declarationSource,
    ])).toMatchObject([{
      variableName: 'service', allocatedType: 'HiddenType', bindingKind: 'allocation',
    }])
  })


  it('keeps nested type resolution unresolved when duplicate declarations share the same qualified name', () => {
    const importingSource = {
      ...source,
      packageName: 'com.consumer',
      imports: [{
        name: 'com.other.Outer.Inner', isStatic: false, isWildcard: false,
        range: { startOffset: 1, endOffset: 35, startLine: 1, endLine: 1 },
      }],
      callSites: [{ ...source.callSites[0]!, name: 'Inner' }],
      dataFlowFacts: [{ ...source.dataFlowFacts![0]!,
        expression: 'service = new Inner()', declaredType: 'Inner',
      }],
    }
    const declaringSource = (suffix: string): JavaParsedSource => ({
      ...source,
      path: 'src/com/other/Outer' + suffix + '.java',
      packageName: 'com.other',
      imports: [],
      declarations: [{
        id: 'outer' + suffix, kind: 'classDeclaration', name: 'Outer', ownerId: null,
        qualifiedName: 'com.other.Outer', signature: null, type: null, modifiers: ['public'],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 1, endOffset: 150, startLine: 1, endLine: 10 },
      }, {
        id: 'inner' + suffix, kind: 'classDeclaration', name: 'Inner', ownerId: 'outer' + suffix,
        qualifiedName: 'com.other.Outer.Inner', signature: null, type: null, modifiers: ['public'],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 20, endOffset: 100, startLine: 2, endLine: 7 },
      }],
      callSites: [],
      dataFlowFacts: [],
    })

    expect(traceJavaObjectInstanceFacts([
      importingSource, declaringSource('-copy-a'), declaringSource('-copy-b'),
    ])).toEqual([])
  })

})
