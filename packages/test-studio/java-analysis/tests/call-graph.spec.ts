import { describe, expect, it } from 'vitest';
import { buildJavaCallGraph } from '../src/call-graph.js';
import type { JavaParsedSource } from '../src/parser.js';

function source(overrides: Partial<JavaParsedSource> = {}): JavaParsedSource {
  const type = {
    id: 'A#class:0', kind: 'classDeclaration' as const, name: 'A', ownerId: null,
    qualifiedName: 'demo.A', signature: null, type: null, modifiers: [], annotations: [],
    isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
    range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 10 },
  };
  const caller = {
    id: 'A#method:caller:1', kind: 'methodDeclaration' as const, name: 'caller', ownerId: type.id,
    qualifiedName: 'demo.A.caller', signature: 'caller()', type: null, modifiers: [], annotations: [],
    isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
    range: { startOffset: 10, endOffset: 50, startLine: 2, endLine: 5 },
  };
  const target = {
    ...caller, id: 'A#method:work:2', name: 'work', qualifiedName: 'demo.A.work',
    signature: 'work(String)', range: { startOffset: 60, endOffset: 90, startLine: 7, endLine: 9 },
  };
  return {
    path: 'src/A.java', parser: { id: 'tree-sitter-java', grammarVersion: '0.23.5' },
    packageName: 'demo', imports: [], declarations: [type, caller, target],
    callSites: [{ id: 'call-1', kind: 'methodInvocation', callerDeclarationId: caller.id,
      name: 'work', receiver: null, argumentCount: 1, argumentTypes: ['java.lang.String'],
      range: { startOffset: 20, endOffset: 30, startLine: 3, endLine: 3 } }],
    diagnostics: [], ...overrides,
  };
}

describe('Java source-local call graph', () => {
  it('prefers an explicit type import over a same-name wildcard-import candidate', () => {
    const caller = source({ imports: [
      { name: 'billing.api.*', isStatic: false, isWildcard: true,
        range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 } },
      { name: 'payments.api.Worker', isStatic: false, isWildcard: false,
        range: { startOffset: 0, endOffset: 0, startLine: 2, endLine: 2 } },
    ] });
    caller.callSites[0]!.receiver = 'worker';
    const field = {
      ...caller.declarations[1]!, id: 'A#field:worker', kind: 'fieldDeclaration' as const,
      name: 'worker', signature: null, type: 'Worker', ownerId: caller.declarations[0]!.id,
      annotationSources: ['@Autowired'],
    };
    caller.declarations = [caller.declarations[0]!, caller.declarations[1]!, field, caller.declarations[2]!];
    const makeWorker = (id: string, packageName: string) => {
      const type = { ...caller.declarations[0]!, id: id + '#type', name: 'Worker',
        qualifiedName: packageName + '.Worker' };
      const method = { ...caller.declarations[2]!, id: id + '#work', ownerId: type.id,
        qualifiedName: packageName + '.Worker.work' };
      return { ...source(), path: 'src/' + packageName.replaceAll('.', '/') + '/Worker.java',
        packageName, declarations: [type, method], callSites: [] };
    };
    const billing = makeWorker('Billing', 'billing.api');
    const payments = makeWorker('Payments', 'payments.api');
    const graph = buildJavaCallGraph([caller, billing, payments]);
    expect(graph.edges[0]).toMatchObject({ resolution: 'resolved', targetId: 'Payments#work' });
  });

  it('prefers a same-package type over a same-name wildcard-import candidate', () => {
    const caller = source({ imports: [
      { name: 'billing.api.*', isStatic: false, isWildcard: true,
        range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 } },
    ] });
    caller.callSites[0]!.receiver = 'worker';
    const field = {
      ...caller.declarations[1]!, id: 'A#field:worker', kind: 'fieldDeclaration' as const,
      name: 'worker', signature: null, type: 'Worker', ownerId: caller.declarations[0]!.id,
    };
    caller.declarations = [caller.declarations[0]!, caller.declarations[1]!, field, caller.declarations[2]!];
    const billingType = { ...caller.declarations[0]!, id: 'Billing#type', name: 'Worker',
      qualifiedName: 'billing.api.Worker' };
    const billingMethod = { ...caller.declarations[2]!, id: 'Billing#work', ownerId: billingType.id };
    const billing = { ...source(), path: 'src/billing/api/Worker.java', packageName: 'billing.api',
      declarations: [billingType, billingMethod], callSites: [] };
    const localType = { ...caller.declarations[0]!, id: 'Local#type', name: 'Worker',
      qualifiedName: 'demo.Worker' };
    const localMethod = { ...caller.declarations[2]!, id: 'Local#work', ownerId: localType.id };
    const local = { ...source(), path: 'src/Worker.java', packageName: 'demo',
      declarations: [localType, localMethod], callSites: [] };
    const graph = buildJavaCallGraph([caller, billing, local]);
    expect(graph.edges[0]).toMatchObject({ resolution: 'resolved', targetId: 'Local#work' });
  });

  it('resolves a unique same-type method when argument type evidence is complete', () => {
    const graph = buildJavaCallGraph([source()]);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.edges).toMatchObject([{ resolution: 'resolved', targetId: 'A#method:work:2', reason: 'same-type-match' }]);
    expect(graph.resolvedCount).toBe(1);
  });

  it('does not label an arity-only match as resolved when argument types are unknown', () => {
    const parsed = source();
    const call = parsed.callSites[0];
    if (!call) throw new Error('Call graph fixture is incomplete');
    call.argumentTypes = [null];
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'unresolved', targetId: null, candidateTargetId: 'A#method:work:2', reason: 'insufficient-argument-type-information',
    });
    expect(graph.resolvedCount).toBe(0);
  });

  it('rejects a same-arity overload when a known primitive argument cannot match a String parameter', () => {
    const parsed = source();
    const call = parsed.callSites[0];
    if (!call) throw new Error('Call graph fixture is incomplete');
    call.argumentTypes = ['int'];
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'unresolved', targetId: null, reason: 'no-local-target',
    });
    expect(graph.resolvedCount).toBe(0);
  });

  it('uses known literal types to select a compatible overload', () => {
    const parsed = source();
    const method = parsed.declarations.find(declaration => declaration.id === 'A#method:work:2');
    const call = parsed.callSites[0];
    if (!method || !call) throw new Error('Call graph fixture is incomplete');
    parsed.declarations.push({ ...method, id: 'A#method:work:int', signature: 'work(int)' });
    call.argumentTypes = ['int'];
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'resolved', targetId: 'A#method:work:int',
    });
  });

  it('does not guess when overload arity is unavailable', () => {
    const parsed = source();
    const existingTarget = parsed.declarations.find(declaration => declaration.id === 'A#method:work:2');
    const call = parsed.callSites[0];
    if (!existingTarget || !call) throw new Error('Call graph fixture is incomplete');
    parsed.declarations.push({ ...existingTarget, id: 'A#method:work:3', signature: 'work(Integer)' });
    call.argumentCount = null;
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'unresolved', targetId: null, reason: 'insufficient-argument-type-information',
    });
    expect(graph.resolvedCount).toBe(0);
  });

  it('resolves method calls through explicitly injected Spring fields', () => {
    const controller = source()
    const owner = controller.declarations[0]!
    const call = controller.callSites[0]!
    call.receiver = 'this.orderService'
    call.name = 'work'
    const field = {
      id: 'A#field:orderService', kind: 'fieldDeclaration' as const, name: 'orderService',
      ownerId: owner.id, qualifiedName: 'demo.A.orderService', signature: null, type: 'OrderService',
      modifiers: ['private'], annotations: ['Autowired'], annotationSources: ['@Autowired'],
      isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 5, endOffset: 9, startLine: 1, endLine: 1 },
    }
    const serviceType = {
      ...owner, id: 'Service#class:0', name: 'OrderService', qualifiedName: 'demo.OrderService',
      range: { startOffset: 100, endOffset: 180, startLine: 12, endLine: 20 },
    }
    const serviceMethodBase = controller.declarations.find(item => item.kind === 'methodDeclaration' && item.name === 'caller')
    if (!serviceMethodBase) throw new Error('Controller method fixture is incomplete')
    const serviceMethod = {
      ...serviceMethodBase, id: 'Service#method:work', name: 'work', ownerId: serviceType.id,
      qualifiedName: 'demo.OrderService.work', signature: 'work(String)',
      range: { startOffset: 120, endOffset: 160, startLine: 14, endLine: 17 },
    }
    controller.declarations.push(field)
    const serviceSource: JavaParsedSource = {
      ...source(), path: 'src/OrderService.java', declarations: [serviceType, serviceMethod],
      callSites: [], imports: [], packageName: 'demo',
    }
    const graph = buildJavaCallGraph([controller, serviceSource])
    expect(graph.edges[0]).toMatchObject({
      resolution: 'resolved', targetId: serviceMethod.id, reason: 'cross-file-type-match',
    })
  })

  it('resolves calls through a Spring single-constructor injected field assignment', () => {
    const parsed = source()
    const owner = parsed.declarations[0]!
    const call = parsed.callSites[0]!
    owner.annotations = ['Service']
    owner.annotationSources = ['@Service']
    call.receiver = 'this.orderService'
    call.name = 'work'
    parsed.declarations.push({
      id: 'field-order-service', kind: 'fieldDeclaration', name: 'orderService', ownerId: owner.id,
      qualifiedName: 'demo.A.orderService', signature: null, type: 'OrderService',
      modifiers: ['private'], annotations: [], isStatic: false, isAbstract: false,
      isDefault: false, isVarargs: false,
      range: { startOffset: 2, endOffset: 8, startLine: 1, endLine: 1 },
    })
    parsed.declarations.push({
      id: 'constructor-a', kind: 'constructorDeclaration', name: 'A', ownerId: owner.id,
      qualifiedName: 'demo.A.A', signature: '(OrderService)', type: null,
      parameterNames: ['dependency'], parameterTypes: ['OrderService'],
      modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
      isDefault: false, isVarargs: false,
      range: { startOffset: 8, endOffset: 18, startLine: 1, endLine: 2 },
    })
    parsed.dataFlowFacts = [{
      id: 'constructor-field-assignment', declarationId: 'constructor-a', kind: 'assignment',
      syntaxType: 'assignment_expression', expression: 'this.orderService = dependency',
      range: { startOffset: 12, endOffset: 17, startLine: 2, endLine: 2 },
    }]
    const serviceType = {
      ...owner, id: 'Service#class:0', name: 'OrderService', qualifiedName: 'demo.OrderService',
    }
    const serviceMethod = {
      ...parsed.declarations[1]!, id: 'Service#method:work', name: 'work', ownerId: serviceType.id,
      qualifiedName: 'demo.OrderService.work', signature: 'work(String)',
    }
    const serviceSource: JavaParsedSource = {
      ...source(), path: 'src/OrderService.java', declarations: [serviceType, serviceMethod],
      callSites: [], imports: [], packageName: 'demo',
    }
    expect(buildJavaCallGraph([parsed, serviceSource]).edges[0]).toMatchObject({
      resolution: 'resolved', targetId: serviceMethod.id,
    })
  })

  it('leaves external or dynamic receivers unresolved', () => {
    const parsed = source();
    const call = parsed.callSites[0];
    if (!call) throw new Error('Call graph fixture is incomplete');
    call.receiver = 'paymentService';
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).toMatchObject({ resolution: 'unresolved', targetId: null, reason: 'external-or-dynamic-receiver' });
  });

  it('resolves a type-qualified call into another selected source file', () => {
    const callerSource = source();
    const call = callerSource.callSites[0];
    if (!call) throw new Error('Call fixture is incomplete');
    call.receiver = 'BillingService';
    call.name = 'charge';
    const callerType = callerSource.declarations[0];
    if (!callerType) throw new Error('Type fixture is incomplete');
    const targetType = { ...callerType, id: 'Billing#class:0', name: 'BillingService', qualifiedName: 'demo.BillingService' };
    const existingMethod = callerSource.declarations[2];
    if (!existingMethod) throw new Error('Method fixture is incomplete');
    const targetMethod = { ...existingMethod, id: 'Billing#method:charge:1', name: 'charge', qualifiedName: 'demo.BillingService.charge', ownerId: targetType.id, signature: 'charge(String)' };
    const billingSource: JavaParsedSource = { ...source(), path: 'src/BillingService.java', declarations: [targetType, targetMethod], callSites: [], imports: [], packageName: 'demo' };
    const graph = buildJavaCallGraph([callerSource, billingSource]);
    expect(graph.edges[0]).toMatchObject({ resolution: 'resolved', targetId: targetMethod.id, reason: 'cross-file-type-match' });
  });

  it('resolves a fully qualified type receiver across selected source files', () => {
    const callerSource = source();
    const call = callerSource.callSites[0];
    if (!call) throw new Error('Call fixture is incomplete');
    call.receiver = 'demo.billing.BillingService';
    call.name = 'charge';
    const base = callerSource.declarations[0];
    const method = callerSource.declarations[2];
    if (!base || !method) throw new Error('Billing fixture is incomplete');
    const targetType = { ...base, id: 'Billing#class:0', name: 'BillingService', qualifiedName: 'demo.billing.BillingService' };
    const targetMethod = { ...method, id: 'Billing#method:charge:1', name: 'charge', qualifiedName: 'demo.billing.BillingService.charge', ownerId: targetType.id, signature: 'charge(String)' };
    const billingSource: JavaParsedSource = {
      ...source(), path: 'src/BillingService.java', packageName: 'demo.billing',
      declarations: [targetType, targetMethod], imports: [], callSites: [],
    };
    const graph = buildJavaCallGraph([callerSource, billingSource]);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'resolved', targetId: targetMethod.id, reason: 'cross-file-type-match',
    });
  });

  it('does not match wildcard imports by a partial package-name prefix', () => {
    const callerSource = source();
    const call = callerSource.callSites[0];
    if (!call) throw new Error('Call fixture is incomplete');
    call.receiver = 'BillingService';
    call.name = 'charge';
    callerSource.imports = [{ name: 'demo.billing.*', isStatic: false, isWildcard: true, range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 } }];
    const base = source().declarations[0];
    const method = source().declarations[2];
    if (!base || !method) throw new Error('Billing fixture is incomplete');
    const wrongPackage: JavaParsedSource = { ...source(), path: 'src/BillingService.java', packageName: 'demo.billingExtra', declarations: [{ ...base, id: 'Billing#class:0', name: 'BillingService', qualifiedName: 'demo.billingExtra.BillingService' }, { ...method, id: 'Billing#method:charge:1', name: 'charge', qualifiedName: 'demo.billingExtra.BillingService.charge', ownerId: 'Billing#class:0' }], imports: [], callSites: [] };
    const graph = buildJavaCallGraph([callerSource, wrongPackage]);
    expect(graph.edges[0]).toMatchObject({ resolution: 'unresolved', targetId: null });
  });

  it('does not resolve super calls to methods declared on the current type', () => {
    const parsed = source();
    const call = parsed.callSites[0];
    if (!call) throw new Error('Call fixture is incomplete');
    call.receiver = 'super';
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).toMatchObject({ resolution: 'unresolved', targetId: null, reason: 'unsupported-super-dispatch' });
  });

  it('resolves explicit super calls to a unique direct-superclass declaration', () => {
    const childSource = source();
    const childType = childSource.declarations[0];
    const call = childSource.callSites[0];
    if (!childType || !call) throw new Error('Child fixture is incomplete');
    childType.superClass = 'BasePaymentService';
    call.receiver = 'super';
    call.name = 'work';
    const parentType = {
      ...childType, id: 'Base#class:0', name: 'BasePaymentService',
      qualifiedName: 'demo.BasePaymentService', superTypes: [],
    };
    const parentMethod = {
      ...childSource.declarations[2]!, id: 'Base#method:work:1',
      ownerId: parentType.id, qualifiedName: 'demo.BasePaymentService.work',
    };
    const parentSource: JavaParsedSource = {
      ...source(), path: 'src/BasePaymentService.java',
      declarations: [parentType, parentMethod], callSites: [],
    };
    const graph = buildJavaCallGraph([childSource, parentSource]);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'resolved', targetId: parentMethod.id, reason: 'superclass-declaration-match',
    });
  });

  it('does not guess when a simple receiver name is ambiguous across packages', () => {
    const callerSource = source();
    const call = callerSource.callSites[0];
    if (!call) throw new Error('Call fixture is incomplete');
    call.receiver = 'BillingService';
    callerSource.imports = [
      { name: 'one.*', isStatic: false, isWildcard: true, range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 } },
      { name: 'two.*', isStatic: false, isWildcard: true, range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 } },
    ];
    const makeBilling = (path: string, packageName: string, id: string): JavaParsedSource => {
      const base = source().declarations[0];
      if (!base) throw new Error('Type fixture is incomplete');
      return { ...source(), path, packageName, declarations: [{ ...base, id, name: 'BillingService', qualifiedName: packageName + '.BillingService' }], callSites: [], imports: [] };
    };
    const graph = buildJavaCallGraph([callerSource, makeBilling('one/BillingService.java', 'one', 'one#BillingService'), makeBilling('two/BillingService.java', 'two', 'two#BillingService')]);
    expect(graph.edges[0]).toMatchObject({ resolution: 'ambiguous', targetId: null, reason: 'ambiguous-type-receiver' });
  });

  it('resolves an explicitly imported constructor across source files', () => {
    const callerSource = source();
    const call = callerSource.callSites[0];
    if (!call) throw new Error('Call fixture is incomplete');
    call.kind = 'objectCreationExpression';
    call.name = 'BillingService';
    call.receiver = null;
    callerSource.imports = [{
      name: 'demo.billing.BillingService', isStatic: false, isWildcard: false,
      range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 },
    }];
    const type = callerSource.declarations[0];
    if (!type) throw new Error('Type fixture is incomplete');
    const billingType = { ...type, id: 'Billing#class:0', name: 'BillingService', qualifiedName: 'demo.billing.BillingService' };
    const constructor = {
      ...callerSource.declarations[1]!,
      id: 'Billing#constructor:1', kind: 'constructorDeclaration' as const,
      name: 'BillingService', qualifiedName: 'demo.billing.BillingService.BillingService',
      ownerId: billingType.id, signature: 'BillingService(String)',
    };
    const billingSource: JavaParsedSource = {
      ...source(), path: 'src/BillingService.java', packageName: 'demo.billing',
      imports: [], declarations: [billingType, constructor], callSites: [],
    };
    const graph = buildJavaCallGraph([callerSource, billingSource]);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'resolved', targetId: constructor.id, reason: 'cross-file-constructor-match',
    });
  });

  it('does not resolve a unique constructor when argument type evidence is incomplete', () => {
    const parsed = source();
    const call = parsed.callSites[0];
    const type = parsed.declarations[0];
    if (!call || !type) throw new Error('Constructor fixture is incomplete');
    call.kind = 'objectCreationExpression';
    call.name = 'A';
    call.argumentCount = 1;
    call.argumentTypes = [null];
    parsed.declarations.push({
      ...parsed.declarations[1]!,
      id: 'A#constructor:1',
      kind: 'constructorDeclaration',
      name: 'A',
      qualifiedName: 'demo.A.A',
      ownerId: type.id,
      signature: 'A(String)',
    });
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'unresolved', targetId: null, reason: 'insufficient-argument-type-information',
    });
    expect(graph.resolvedCount).toBe(0);
  });

  it('resolves this(...) delegation to another constructor of the same type', () => {
    const parsed = source();
    const type = parsed.declarations[0]!;
    const caller = parsed.declarations[1]!;
    const delegated = {
      ...caller, id: 'A#constructor:delegated', kind: 'constructorDeclaration' as const,
      name: 'A', ownerId: type.id, signature: 'A(String)',
    };
    parsed.declarations = [type, {
      ...caller, id: 'A#constructor:caller', kind: 'constructorDeclaration',
      name: 'A', ownerId: type.id, signature: 'A()',
    }, delegated];
    parsed.callSites = [{
      ...parsed.callSites[0]!, id: 'this-delegation', kind: 'explicitConstructorInvocation',
      callerDeclarationId: 'A#constructor:caller', name: 'this', receiver: null,
      constructorInvocationKind: 'this-delegation', argumentCount: 1,
      argumentTypes: ['java.lang.String'],
    }];
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'resolved', targetId: delegated.id,
      constructorInvocationKind: 'this-delegation', reason: 'this-constructor-delegation-match',
    });
  });

  it('resolves super(...) and qualified outer.super(...) to the direct superclass constructor with distinct semantics', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.superClass = 'Base';
    const caller = {
      ...child.declarations[1]!, id: 'A#constructor:caller',
      kind: 'constructorDeclaration' as const, name: 'A', ownerId: childType.id, signature: 'A(String)',
    };
    child.declarations = [childType, caller];
    const parentType = {
      ...childType, id: 'Base#class:0', name: 'Base', qualifiedName: 'demo.Base',
    };
    const parentConstructor = {
      ...caller, id: 'Base#constructor:0', name: 'Base', ownerId: parentType.id,
      qualifiedName: 'demo.Base.Base', signature: 'Base(String)',
    };
    const parent = {
      ...source(), path: 'src/Base.java', declarations: [parentType, parentConstructor], callSites: [],
    };
    child.callSites = [
      { ...child.callSites[0]!, id: 'super-call', kind: 'explicitConstructorInvocation',
        callerDeclarationId: caller.id, name: 'super', receiver: null,
        constructorInvocationKind: 'super-initialization', argumentCount: 1,
        argumentTypes: ['java.lang.String'] },
      { ...child.callSites[0]!, id: 'qualified-super-call', kind: 'explicitConstructorInvocation',
        callerDeclarationId: caller.id, name: 'super', receiver: 'outer',
        constructorInvocationKind: 'qualified-super-initialization', argumentCount: 1,
        argumentTypes: ['java.lang.String'] },
    ];
    const graph = buildJavaCallGraph([child, parent]);
    expect(graph.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({
        callSiteId: 'super-call', resolution: 'resolved', targetId: parentConstructor.id,
        constructorInvocationKind: 'super-initialization', reason: 'superclass-constructor-match',
      }),
      expect.objectContaining({
        callSiteId: 'qualified-super-call', resolution: 'resolved', targetId: parentConstructor.id,
        constructorInvocationKind: 'qualified-super-initialization', reason: 'qualified-super-constructor-match',
      }),
    ]));
  });

  it('does not resolve constructor chaining without complete argument type evidence', () => {
    const parsed = source();
    const type = parsed.declarations[0]!;
    const caller = {
      ...parsed.declarations[1]!, id: 'A#constructor:caller',
      kind: 'constructorDeclaration' as const, name: 'A', ownerId: type.id, signature: 'A()',
    };
    const target = {
      ...caller, id: 'A#constructor:target', signature: 'A(String)',
    };
    parsed.declarations = [type, caller, target];
    parsed.callSites = [{
      ...parsed.callSites[0]!, id: 'unknown-this', kind: 'explicitConstructorInvocation',
      callerDeclarationId: caller.id, name: 'this', receiver: null,
      constructorInvocationKind: 'this-delegation', argumentCount: 1, argumentTypes: [null],
    }];
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({
      resolution: 'unresolved', targetId: null, candidateTargetId: target.id,
      constructorInvocationKind: 'this-delegation', reason: 'insufficient-argument-type-information',
    });
  });

  it('models an implicit default superclass constructor as a synthetic node', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.superClass = 'Base';
    const caller = {
      ...child.declarations[1]!, id: 'A#constructor:caller',
      kind: 'constructorDeclaration' as const, name: 'A', ownerId: childType.id, signature: 'A()',
    };
    child.declarations = [childType, caller];
    const parentType = {
      ...childType, id: 'Base#class:0', name: 'Base', qualifiedName: 'demo.Base',
    };
    const parent = {
      ...source(), path: 'src/Base.java', declarations: [parentType], callSites: [],
    };
    child.callSites = [{
      ...child.callSites[0]!, id: 'implicit-super', kind: 'explicitConstructorInvocation',
      callerDeclarationId: caller.id, name: 'super', receiver: null,
      constructorInvocationKind: 'super-initialization', argumentCount: 0, argumentTypes: [],
    }];
    const graph = buildJavaCallGraph([child, parent]);
    const synthetic = graph.nodes.find(node => node.synthetic);
    expect(synthetic).toMatchObject({
      id: 'Base#class:0#implicit-default-constructor',
      kind: 'constructorDeclaration', signature: 'Base()',
      path: 'src/Base.java', synthetic: true,
    });
    expect(graph.edges[0]).toMatchObject({
      resolution: 'resolved', targetId: synthetic?.id,
      reason: 'superclass-constructor-match',
    });
  });

  it('does not synthesize a default constructor when the superclass declares constructors', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.superClass = 'Base';
    const caller = {
      ...child.declarations[1]!, id: 'A#constructor:caller',
      kind: 'constructorDeclaration' as const, name: 'A', ownerId: childType.id, signature: 'A()',
    };
    child.declarations = [childType, caller];
    const parentType = {
      ...childType, id: 'Base#class:0', name: 'Base', qualifiedName: 'demo.Base',
    };
    const parentCtor = {
      ...caller, id: 'Base#constructor:private', name: 'Base', ownerId: parentType.id,
      qualifiedName: 'demo.Base.Base', signature: 'Base(String)', modifiers: ['private'],
    };
    const parent = {
      ...source(), path: 'src/Base.java', declarations: [parentType, parentCtor], callSites: [],
    };
    child.callSites = [{
      ...child.callSites[0]!, id: 'missing-noarg-super', kind: 'explicitConstructorInvocation',
      callerDeclarationId: caller.id, name: 'super', receiver: null,
      constructorInvocationKind: 'super-initialization', argumentCount: 0, argumentTypes: [],
    }];
    const graph = buildJavaCallGraph([child, parent]);
    expect(graph.nodes.some(node => node.synthetic && node.path === 'src/Base.java')).toBe(false);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'unresolved', targetId: null, reason: 'no-local-target',
    });
  });

  it('does not infer an accessible implicit constructor for an inaccessible cross-package superclass', () => {
    const child = source();
    child.packageName = 'demo.child';
    const childType = child.declarations[0]!;
    childType.superClass = 'Base';
    const caller = {
      ...child.declarations[1]!, id: 'A#constructor:caller',
      kind: 'constructorDeclaration' as const, name: 'A', ownerId: childType.id, signature: 'A()',
    };
    child.declarations = [childType, caller];
    child.imports = [{
      name: 'demo.parent.Base', isStatic: false, isWildcard: false,
      range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 },
    }];
    const parentType = {
      ...childType, id: 'Base#class:0', name: 'Base', qualifiedName: 'demo.parent.Base',
      ownerId: null, modifiers: [],
    };
    const parent = {
      ...source(), path: 'src/Base.java', packageName: 'demo.parent',
      declarations: [parentType], callSites: [],
    };
    child.callSites = [{
      ...child.callSites[0]!, id: 'inaccessible-implicit-super', kind: 'explicitConstructorInvocation',
      callerDeclarationId: caller.id, name: 'super', receiver: null,
      constructorInvocationKind: 'super-initialization', argumentCount: 0, argumentTypes: [],
    }];
    const graph = buildJavaCallGraph([child, parent]);
    expect(graph.nodes.some(node => node.synthetic && node.path === 'src/Base.java')).toBe(false);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'unresolved', targetId: null, reason: 'no-local-target',
    });
  });

  it('resolves an inherited public method when the selected subclass has no declaration', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.superClass = 'Base';
    const call = child.callSites[0]!;
    call.receiver = 'this';
    const parentType = { ...childType, id: 'Base#type', name: 'Base', qualifiedName: 'demo.Base' };
    const parentMethod = { ...child.declarations[2]!, id: 'Base#method:work', ownerId: parentType.id, modifiers: ['public'] };
    const parent = { ...source(), path: 'src/Base.java', declarations: [parentType, parentMethod], callSites: [] };
    expect(buildJavaCallGraph([child, parent]).edges[0]).toMatchObject({ resolution: 'resolved', targetId: parentMethod.id, reason: 'inherited-method-match' });
  });

  it('prefers a subclass override over the same inherited method signature', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.superClass = 'Base';
    const local = child.declarations[2]!;
    local.modifiers = ['public'];
    const parentType = { ...childType, id: 'Base#type', name: 'Base', qualifiedName: 'demo.Base' };
    const parentMethod = { ...local, id: 'Base#method:work', ownerId: parentType.id, modifiers: ['public'] };
    const parent = { ...source(), path: 'src/Base.java', declarations: [parentType, parentMethod], callSites: [] };
    expect(buildJavaCallGraph([child, parent]).edges[0]).toMatchObject({ resolution: 'resolved', targetId: local.id, reason: 'same-type-match' });
  });

  it('keeps inherited overloads alongside a subclass overload', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.superClass = 'Base';
    const local = child.declarations[2]!;
    local.signature = 'work(Integer)';
    const parentType = { ...childType, id: 'Base#type', name: 'Base', qualifiedName: 'demo.Base' };
    const parentMethod = { ...local, id: 'Base#method:work', ownerId: parentType.id, signature: 'work(String)', modifiers: ['public'] };
    const parent = { ...source(), path: 'src/Base.java', declarations: [parentType, parentMethod], callSites: [] };
    expect(buildJavaCallGraph([child, parent]).edges[0]).toMatchObject({ resolution: 'resolved', targetId: parentMethod.id, reason: 'inherited-method-match' });
  });

  it('keeps same-depth interface declarations ambiguous instead of choosing by source order', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.interfaces = ['FirstContract', 'SecondContract'];
    child.callSites[0]!.receiver = 'this';
    const firstType = { ...childType, id: 'First#interface', kind: 'interfaceDeclaration' as const, name: 'FirstContract', qualifiedName: 'demo.FirstContract' };
    const secondType = { ...firstType, id: 'Second#interface', name: 'SecondContract', qualifiedName: 'demo.SecondContract' };
    const firstMethod = { ...child.declarations[2]!, id: 'First#method:work', ownerId: firstType.id, modifiers: ['public'] };
    const secondMethod = { ...firstMethod, id: 'Second#method:work', ownerId: secondType.id };
    const first = { ...source(), path: 'src/First.java', declarations: [firstType, firstMethod], callSites: [] };
    const second = { ...source(), path: 'src/Second.java', declarations: [secondType, secondMethod], callSites: [] };
    expect(buildJavaCallGraph([child, first, second]).edges[0]).toMatchObject({
      resolution: 'ambiguous', targetId: null, reason: 'multiple-overloads',
    });
  });

  it('does not expose an inherited private method to a subclass', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.superClass = 'Base';
    const call = child.callSites[0]!;
    call.receiver = 'this';
    const parentType = { ...childType, id: 'Base#type', name: 'Base', qualifiedName: 'demo.Base' };
    const privateMethod = { ...child.declarations[2]!, id: 'Base#private:work', ownerId: parentType.id, modifiers: ['private'] };
    const parent = { ...source(), path: 'src/Base.java', declarations: [parentType, privateMethod], callSites: [] };
    expect(buildJavaCallGraph([child, parent]).edges[0]).toMatchObject({ resolution: 'unresolved', targetId: null, reason: 'no-local-target' });
  });

  it('rejects a private method accessed from another selected type', () => {
    const caller = source();
    const call = caller.callSites[0]!;
    call.receiver = 'BillingService';
    const callerType = caller.declarations[0]!;
    const targetType = { ...callerType, id: 'Billing#type', name: 'BillingService', qualifiedName: 'demo.BillingService' };
    const privateMethod = { ...caller.declarations[2]!, id: 'Billing#private:work', ownerId: targetType.id, modifiers: ['private'] };
    const target = { ...source(), path: 'src/Billing.java', declarations: [targetType, privateMethod], callSites: [] };
    expect(buildJavaCallGraph([caller, target]).edges[0]).toMatchObject({ resolution: 'unresolved', targetId: null, reason: 'inaccessible-method' });
  });

  it('does not resolve a type-qualified receiver to an instance method', () => {
    const caller = source();
    caller.callSites[0]!.receiver = 'BillingService';
    const callerType = caller.declarations[0]!;
    const targetType = { ...callerType, id: 'Billing#type', name: 'BillingService', qualifiedName: 'demo.BillingService' };
    const instanceMethod = { ...caller.declarations[2]!, id: 'Billing#method:work', ownerId: targetType.id, isStatic: false };
    const target = { ...source(), path: 'src/Billing.java', declarations: [targetType, instanceMethod], callSites: [] };
    expect(buildJavaCallGraph([caller, target]).edges[0]).toMatchObject({ resolution: 'unresolved', targetId: null, reason: 'static-instance-mismatch' });
  });

  it('resolves a type-qualified receiver to a static method', () => {
    const caller = source();
    caller.callSites[0]!.receiver = 'BillingService';
    const callerType = caller.declarations[0]!;
    const targetType = { ...callerType, id: 'Billing#type', name: 'BillingService', qualifiedName: 'demo.BillingService' };
    const staticMethod = { ...caller.declarations[2]!, id: 'Billing#method:work', ownerId: targetType.id, isStatic: true };
    const target = { ...source(), path: 'src/Billing.java', declarations: [targetType, staticMethod], callSites: [] };
    expect(buildJavaCallGraph([caller, target]).edges[0]).toMatchObject({ resolution: 'resolved', targetId: staticMethod.id, reason: 'cross-file-type-match' });
  });

  it('allows protected inherited methods for a cross-package subclass', () => {
    const child = source();
    child.packageName = 'demo.child';
    child.imports = [{ name: 'demo.parent.Base', isStatic: false, isWildcard: false, range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 } }];
    child.declarations[0]!.superClass = 'Base';
    child.callSites[0]!.receiver = 'this';
    const parentType = { ...child.declarations[0]!, id: 'Base#type', name: 'Base', qualifiedName: 'demo.parent.Base' };
    const protectedMethod = { ...child.declarations[2]!, id: 'Base#method:work', ownerId: parentType.id, modifiers: ['protected'] };
    const parent = { ...source(), path: 'src/Base.java', packageName: 'demo.parent', declarations: [parentType, protectedMethod], callSites: [] };
    expect(buildJavaCallGraph([child, parent]).edges[0]).toMatchObject({
      resolution: 'resolved', targetId: protectedMethod.id, reason: 'inherited-method-match',
    });
  });

  it('does not resolve an implicit instance call from a static caller', () => {
    const parsed = source();
    parsed.declarations[1]!.isStatic = true;
    parsed.callSites[0]!.receiver = null;
    parsed.declarations[2]!.isStatic = false;
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({
      resolution: 'unresolved', targetId: null, reason: 'static-instance-mismatch',
    });
  });

  it('filters package-private inherited methods across package boundaries', () => {
    const child = source();
    child.packageName = 'demo.child';
    child.imports = [{ name: 'demo.parent.Base', isStatic: false, isWildcard: false, range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 } }];
    child.declarations[0]!.superClass = 'Base';
    child.callSites[0]!.receiver = 'this';
    const parentType = { ...child.declarations[0]!, id: 'Base#type', name: 'Base', qualifiedName: 'demo.parent.Base' };
    const packageMethod = { ...child.declarations[2]!, id: 'Base#method:work', ownerId: parentType.id, modifiers: [] };
    const parent = { ...source(), path: 'src/Base.java', packageName: 'demo.parent', declarations: [parentType, packageMethod], callSites: [] };
    expect(buildJavaCallGraph([child, parent]).edges[0]).toMatchObject({ resolution: 'unresolved', targetId: null, reason: 'inaccessible-method' });
  });
  it('selects an exact primitive constructor overload ahead of a widening overload', () => {
    const parsed = source();
    const type = parsed.declarations[0]!;
    const caller = {
      ...parsed.declarations[1]!, id: 'A#constructor:caller',
      kind: 'constructorDeclaration' as const, name: 'A', ownerId: type.id, signature: 'A()',
    };
    const intCtor = { ...caller, id: 'A#constructor:int', signature: 'A(int)', modifiers: ['public'] };
    const longCtor = { ...caller, id: 'A#constructor:long', signature: 'A(long)', modifiers: ['public'] };
    parsed.declarations = [type, caller, intCtor, longCtor];
    parsed.callSites = [{
      ...parsed.callSites[0]!, id: 'this-int', kind: 'explicitConstructorInvocation',
      callerDeclarationId: caller.id, name: 'this', receiver: null,
      constructorInvocationKind: 'this-delegation', argumentCount: 1, argumentTypes: ['int'],
    }];
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({
      resolution: 'resolved', targetId: intCtor.id, reason: 'this-constructor-delegation-match',
    });
  });

  it('does not treat primitive widening followed by boxing as a valid conversion', () => {
    const parsed = source();
    const owner = parsed.declarations[0]!;
    const caller = { ...parsed.declarations[1]!, id: 'A#constructor:caller', kind: 'constructorDeclaration' as const, name: 'A', ownerId: owner.id, signature: 'A()' };
    const boxedLong = { ...caller, id: 'A#constructor:Long', signature: 'A(Long)', modifiers: ['public'] };
    const primitiveLong = { ...caller, id: 'A#constructor:long', signature: 'A(long)', modifiers: ['public'] };
    parsed.declarations = [owner, caller, boxedLong, primitiveLong];
    parsed.callSites = [{ ...parsed.callSites[0]!, id: 'this-int', kind: 'explicitConstructorInvocation', callerDeclarationId: caller.id, name: 'this', receiver: null, constructorInvocationKind: 'this-delegation', argumentCount: 1, argumentTypes: ['int'] }];
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({ resolution: 'resolved', targetId: primitiveLong.id, reason: 'this-constructor-delegation-match' });
  });

  it('selects the nearest primitive widening conversion', () => {
    const parsed = source();
    const type = parsed.declarations[0]!;
    const caller = {
      ...parsed.declarations[1]!, id: 'A#constructor:caller',
      kind: 'constructorDeclaration' as const, name: 'A', ownerId: type.id, signature: 'A()',
    };
    const longCtor = { ...caller, id: 'A#constructor:long', signature: 'A(long)', modifiers: ['public'] };
    const doubleCtor = { ...caller, id: 'A#constructor:double', signature: 'A(double)', modifiers: ['public'] };
    parsed.declarations = [type, caller, longCtor, doubleCtor];
    parsed.callSites = [{
      ...parsed.callSites[0]!, id: 'this-short', kind: 'explicitConstructorInvocation',
      callerDeclarationId: caller.id, name: 'this', receiver: null,
      constructorInvocationKind: 'this-delegation', argumentCount: 1, argumentTypes: ['short'],
    }];
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({
      resolution: 'resolved', targetId: longCtor.id, reason: 'this-constructor-delegation-match',
    });
  });

  it('retains a unique constructor candidate when argument count metadata is absent', () => {
    const parsed = source();
    const owner = parsed.declarations[0]!;
    const caller = { ...parsed.declarations[1]!, id: 'A#constructor:caller', kind: 'constructorDeclaration' as const, name: 'A', ownerId: owner.id, signature: 'A()' };
    const target = { ...caller, id: 'A#constructor:target', signature: 'A(String)', modifiers: ['public'] };
    parsed.declarations = [owner, caller, target];
    parsed.callSites = [{ ...parsed.callSites[0]!, id: 'this-unknown-arity', kind: 'explicitConstructorInvocation', callerDeclarationId: caller.id, name: 'this', receiver: null, constructorInvocationKind: 'this-delegation', argumentCount: null, argumentTypes: undefined }];
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({
      resolution: 'unresolved', targetId: null, candidateTargetId: target.id,
      reason: 'insufficient-argument-type-information',
    });
  });

  it('selects the most-specific reference constructor for a null literal when hierarchy is known', () => {
    const parsed = source();
    const owner = parsed.declarations[0]!;
    const caller = { ...parsed.declarations[1]!, id: 'A#constructor:caller', kind: 'constructorDeclaration' as const, name: 'A', ownerId: owner.id, signature: 'A()' };
    const objectType = { ...owner, id: 'Object#type', name: 'Object', qualifiedName: 'java.lang.Object', superClass: undefined };
    const stringType = { ...owner, id: 'String#type', name: 'String', qualifiedName: 'java.lang.String', superClass: 'Object' };
    const stringCtor = { ...caller, id: 'A#constructor:string', signature: 'A(String)', modifiers: ['public'] };
    const objectCtor = { ...caller, id: 'A#constructor:object', signature: 'A(Object)', modifiers: ['public'] };
    parsed.declarations = [owner, caller, stringCtor, objectCtor];
    const library = { ...source(), path: 'src/Types.java', packageName: 'java.lang', declarations: [objectType, stringType], callSites: [] };
    parsed.callSites = [{ ...parsed.callSites[0]!, id: 'this-null', kind: 'explicitConstructorInvocation', callerDeclarationId: caller.id, name: 'this', receiver: null, constructorInvocationKind: 'this-delegation', argumentCount: 1, argumentTypes: ['null'] }];
    expect(buildJavaCallGraph([parsed, library]).edges[0]).toMatchObject({ resolution: 'resolved', targetId: stringCtor.id, reason: 'this-constructor-delegation-match' });
  });

  it('uses selected-source inheritance to rank reference constructor overloads', () => {
    const parsed = source();
    const owner = parsed.declarations[0]!;
    const caller = { ...parsed.declarations[1]!, id: 'A#constructor:caller', kind: 'constructorDeclaration' as const, name: 'A', ownerId: owner.id, signature: 'A()' };
    const parent = { ...owner, id: 'Parent#type', name: 'Parent', qualifiedName: 'demo.Parent', superClass: 'Object' };
    const child = { ...owner, id: 'Child#type', name: 'Child', qualifiedName: 'demo.Child', superClass: 'Parent' };
    const parentCtor = { ...caller, id: 'A#constructor:parent', signature: 'A(Parent)', modifiers: ['public'] };
    const objectCtor = { ...caller, id: 'A#constructor:object', signature: 'A(Object)', modifiers: ['public'] };
    parsed.declarations = [owner, caller, parentCtor, objectCtor];
    const hierarchy = { ...source(), path: 'src/Types.java', declarations: [parent, child], callSites: [] };
    parsed.callSites = [{ ...parsed.callSites[0]!, id: 'this-child', kind: 'explicitConstructorInvocation', callerDeclarationId: caller.id, name: 'this', receiver: null, constructorInvocationKind: 'this-delegation', argumentCount: 1, argumentTypes: ['Child'] }];
    expect(buildJavaCallGraph([parsed, hierarchy]).edges[0]).toMatchObject({ resolution: 'resolved', targetId: parentCtor.id, reason: 'this-constructor-delegation-match' });
  });

  it('excludes primitive constructor overloads for a null literal', () => {
    const parsed = source();
    const owner = parsed.declarations[0]!;
    const caller = { ...parsed.declarations[1]!, id: 'A#constructor:caller', kind: 'constructorDeclaration' as const, name: 'A', ownerId: owner.id, signature: 'A()' };
    const stringCtor = { ...caller, id: 'A#constructor:string', signature: 'A(String)', modifiers: ['public'] };
    const primitiveCtor = { ...caller, id: 'A#constructor:int', signature: 'A(int)', modifiers: ['public'] };
    parsed.declarations = [owner, caller, stringCtor, primitiveCtor];
    parsed.callSites = [{ ...parsed.callSites[0]!, id: 'this-null-reference-only', kind: 'explicitConstructorInvocation', callerDeclarationId: caller.id, name: 'this', receiver: null, constructorInvocationKind: 'this-delegation', argumentCount: 1, argumentTypes: ['null'] }];
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({ resolution: 'resolved', targetId: stringCtor.id, reason: 'this-constructor-delegation-match' });
  });

  it('keeps unrelated reference overloads ambiguous for a null literal', () => {
    const parsed = source();
    const owner = parsed.declarations[0]!;
    const caller = { ...parsed.declarations[1]!, id: 'A#constructor:caller', kind: 'constructorDeclaration' as const, name: 'A', ownerId: owner.id, signature: 'A()' };
    const stringCtor = { ...caller, id: 'A#constructor:string', signature: 'A(String)', modifiers: ['public'] };
    const integerCtor = { ...caller, id: 'A#constructor:integer', signature: 'A(Integer)', modifiers: ['public'] };
    parsed.declarations = [owner, caller, stringCtor, integerCtor];
    parsed.callSites = [{ ...parsed.callSites[0]!, id: 'this-null-ambiguous', kind: 'explicitConstructorInvocation', callerDeclarationId: caller.id, name: 'this', receiver: null, constructorInvocationKind: 'this-delegation', argumentCount: 1, argumentTypes: ['null'] }];
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({ resolution: 'ambiguous', targetId: null, reason: 'multiple-overloads' });
  });

  it('prefers fixed-arity constructors over variable-arity applicability', () => {
    const parsed = source();
    const owner = parsed.declarations[0]!;
    const caller = { ...parsed.declarations[1]!, id: 'A#constructor:caller', kind: 'constructorDeclaration' as const, name: 'A', ownerId: owner.id, signature: 'A()' };
    const fixed = { ...caller, id: 'A#constructor:fixed', signature: 'A(String,String)', modifiers: ['public'] };
    const variable = { ...caller, id: 'A#constructor:varargs', signature: 'A(String...)', parameterTypes: ['String...'], isVarargs: true, modifiers: ['public'] };
    parsed.declarations = [owner, caller, fixed, variable];
    parsed.callSites = [{ ...parsed.callSites[0]!, id: 'this-varargs-fixed', kind: 'explicitConstructorInvocation', callerDeclarationId: caller.id, name: 'this', receiver: null, constructorInvocationKind: 'this-delegation', argumentCount: 2, argumentTypes: ['java.lang.String', 'java.lang.String'] }];
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({ resolution: 'resolved', targetId: fixed.id, reason: 'this-constructor-delegation-match' });
  });

  it('resolves expanded variable-arity constructor arguments', () => {
    const parsed = source();
    const owner = parsed.declarations[0]!;
    const caller = { ...parsed.declarations[1]!, id: 'A#constructor:caller', kind: 'constructorDeclaration' as const, name: 'A', ownerId: owner.id, signature: 'A()' };
    const variable = { ...caller, id: 'A#constructor:varargs', signature: 'A(String...)', parameterTypes: ['String...'], isVarargs: true, modifiers: ['public'] };
    parsed.declarations = [owner, caller, variable];
    parsed.callSites = [{ ...parsed.callSites[0]!, id: 'this-varargs-expanded', kind: 'explicitConstructorInvocation', callerDeclarationId: caller.id, name: 'this', receiver: null, constructorInvocationKind: 'this-delegation', argumentCount: 2, argumentTypes: ['java.lang.String', 'java.lang.String'] }];
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({ resolution: 'resolved', targetId: variable.id, reason: 'this-constructor-delegation-match' });
  });

  it('matches array constructor parameters and prefers an exact array overload', () => {
    const parsed = source();
    const owner = parsed.declarations[0]!;
    const caller = { ...parsed.declarations[1]!, id: 'A#constructor:caller', kind: 'constructorDeclaration' as const, name: 'A', ownerId: owner.id, signature: 'A()' };
    const arrayCtor = { ...caller, id: 'A#constructor:array', signature: 'A(String[])', modifiers: ['public'] };
    const objectCtor = { ...caller, id: 'A#constructor:object', signature: 'A(Object)', modifiers: ['public'] };
    parsed.declarations = [owner, caller, arrayCtor, objectCtor];
    parsed.callSites = [{ ...parsed.callSites[0]!, id: 'this-array', kind: 'explicitConstructorInvocation', callerDeclarationId: caller.id, name: 'this', receiver: null, constructorInvocationKind: 'this-delegation', argumentCount: 1, argumentTypes: ['java.lang.String[]'] }];
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({ resolution: 'resolved', targetId: arrayCtor.id, reason: 'this-constructor-delegation-match' });
  });

  it('rejects a private superclass constructor from a subclass', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.superClass = 'Base';
    const caller = {
      ...child.declarations[1]!, id: 'A#constructor:caller',
      kind: 'constructorDeclaration' as const, name: 'A', ownerId: childType.id, signature: 'A()',
    };
    child.declarations = [childType, caller];
    const parentType = { ...childType, id: 'Base#class:0', name: 'Base', qualifiedName: 'demo.Base' };
    const privateCtor = {
      ...caller, id: 'Base#constructor:private', name: 'Base', ownerId: parentType.id,
      qualifiedName: 'demo.Base.Base', signature: 'Base()', modifiers: ['private'],
    };
    const parent = { ...source(), path: 'src/Base.java', declarations: [parentType, privateCtor], callSites: [] };
    child.callSites = [{
      ...child.callSites[0]!, id: 'private-super', kind: 'explicitConstructorInvocation',
      callerDeclarationId: caller.id, name: 'super', receiver: null,
      constructorInvocationKind: 'super-initialization', argumentCount: 0, argumentTypes: [],
    }];
    expect(buildJavaCallGraph([child, parent]).edges[0]).toMatchObject({
      resolution: 'unresolved', targetId: null, reason: 'inaccessible-constructor',
    });
  });

  it('allows a protected superclass constructor for a subclass across packages', () => {
    const child = source();
    child.packageName = 'demo.child';
    const childType = child.declarations[0]!;
    childType.superClass = 'Base';
    const caller = {
      ...child.declarations[1]!, id: 'A#constructor:caller',
      kind: 'constructorDeclaration' as const, name: 'A', ownerId: childType.id, signature: 'A()',
    };
    child.declarations = [childType, caller];
    child.imports = [{
      name: 'demo.parent.Base', isStatic: false, isWildcard: false,
      range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 },
    }];
    const parentType = { ...childType, id: 'Base#class:0', name: 'Base', qualifiedName: 'demo.parent.Base' };
    const protectedCtor = {
      ...caller, id: 'Base#constructor:protected', name: 'Base', ownerId: parentType.id,
      qualifiedName: 'demo.parent.Base.Base', signature: 'Base()', modifiers: ['protected'],
    };
    const parent = {
      ...source(), path: 'src/Base.java', packageName: 'demo.parent',
      declarations: [parentType, protectedCtor], callSites: [],
    };
    child.callSites = [{
      ...child.callSites[0]!, id: 'protected-super', kind: 'explicitConstructorInvocation',
      callerDeclarationId: caller.id, name: 'super', receiver: null,
      constructorInvocationKind: 'super-initialization', argumentCount: 0, argumentTypes: [],
    }];
    expect(buildJavaCallGraph([child, parent]).edges[0]).toMatchObject({
      resolution: 'resolved', targetId: protectedCtor.id, reason: 'superclass-constructor-match',
    });
  });

  it('marks every edge in a resolved this(...) delegation cycle as unresolved', () => {
    const parsed = source();
    const type = parsed.declarations[0]!;
    const first = {
      ...parsed.declarations[1]!, id: 'A#constructor:first',
      kind: 'constructorDeclaration' as const, name: 'A', ownerId: type.id, signature: 'A(int)',
    };
    const second = {
      ...first, id: 'A#constructor:second', signature: 'A(String)',
    };
    parsed.declarations = [type, first, second];
    parsed.callSites = [
      { ...parsed.callSites[0]!, id: 'first-to-second', kind: 'explicitConstructorInvocation',
        callerDeclarationId: first.id, name: 'this', receiver: null,
        constructorInvocationKind: 'this-delegation', argumentCount: 1, argumentTypes: ['java.lang.String'] },
      { ...parsed.callSites[0]!, id: 'second-to-first', kind: 'explicitConstructorInvocation',
        callerDeclarationId: second.id, name: 'this', receiver: null,
        constructorInvocationKind: 'this-delegation', argumentCount: 1, argumentTypes: ['int'] },
    ];
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges).toEqual(expect.arrayContaining([
      expect.objectContaining({
        callSiteId: 'first-to-second', resolution: 'unresolved',
        candidateTargetId: second.id, reason: 'cyclic-constructor-delegation',
      }),
      expect.objectContaining({
        callSiteId: 'second-to-first', resolution: 'unresolved',
        candidateTargetId: first.id, reason: 'cyclic-constructor-delegation',
      }),
    ]));
    expect(graph.resolvedCount).toBe(0);
    expect(graph.unresolvedCount).toBe(2);
  });

  it('retains a self-delegation target as an invalid cycle instead of dropping it', () => {
    const parsed = source();
    const type = parsed.declarations[0]!;
    const ctor = {
      ...parsed.declarations[1]!, id: 'A#constructor:self',
      kind: 'constructorDeclaration' as const, name: 'A', ownerId: type.id, signature: 'A()',
    };
    parsed.declarations = [type, ctor];
    parsed.callSites = [{
      ...parsed.callSites[0]!, id: 'self-delegation', kind: 'explicitConstructorInvocation',
      callerDeclarationId: ctor.id, name: 'this', receiver: null,
      constructorInvocationKind: 'this-delegation', argumentCount: 0, argumentTypes: [],
    }];
    expect(buildJavaCallGraph([parsed]).edges[0]).toMatchObject({
      resolution: 'unresolved', candidateTargetId: ctor.id,
      reason: 'cyclic-constructor-delegation',
    });
  });

  it('keeps call sites without a caller declaration out of the graph', () => {
    const parsed = source();
    const call = parsed.callSites[0];
    if (!call) throw new Error('Call graph fixture is incomplete');
    call.callerDeclarationId = null;
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges).toEqual([]);
  });

  it('selects a single inherited interface default over matching abstract contracts', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.interfaces = ['DefaultContract', 'AbstractContract'];
    child.callSites[0]!.receiver = 'this';
    const makeInterface = (id: string, name: string) => ({
      ...childType, id, kind: 'interfaceDeclaration' as const, name,
      qualifiedName: 'demo.' + name,
    });
    const defaultType = makeInterface('Default#interface', 'DefaultContract');
    const abstractType = makeInterface('Abstract#interface', 'AbstractContract');
    const defaultMethod = {
      ...child.declarations[2]!, id: 'Default#method:work', ownerId: defaultType.id,
      modifiers: ['public'], isDefault: true,
    };
    const abstractMethod = {
      ...defaultMethod, id: 'Abstract#method:work', ownerId: abstractType.id, isDefault: false,
    };
    const defaultSource = { ...source(), path: 'src/DefaultContract.java', declarations: [defaultType, defaultMethod], callSites: [] };
    const abstractSource = { ...source(), path: 'src/AbstractContract.java', declarations: [abstractType, abstractMethod], callSites: [] };
    expect(buildJavaCallGraph([child, defaultSource, abstractSource]).edges[0]).toMatchObject({
      resolution: 'resolved', targetId: defaultMethod.id, reason: 'inherited-method-match',
    });
  });

  it('keeps competing unrelated interface defaults ambiguous', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.interfaces = ['FirstDefault', 'SecondDefault'];
    child.callSites[0]!.receiver = 'this';
    const makeDefault = (id: string, name: string) => {
      const type = { ...childType, id: id + '#type', kind: 'interfaceDeclaration' as const, name, qualifiedName: 'demo.' + name };
      const method = { ...child.declarations[2]!, id: id + '#method', ownerId: type.id, modifiers: ['public'], isDefault: true };
      return { type, method, source: { ...source(), path: 'src/' + name + '.java', declarations: [type, method], callSites: [] } };
    };
    const first = makeDefault('First', 'FirstDefault');
    const second = makeDefault('Second', 'SecondDefault');
    expect(buildJavaCallGraph([child, first.source, second.source]).edges[0]).toMatchObject({
      resolution: 'ambiguous', targetId: null, reason: 'multiple-overloads',
    });
  });

  it('uses erased generic parameter signatures when hiding inherited methods', () => {
    const child = source();
    child.declarations[0]!.superClass = 'Base';
    child.callSites[0]!.receiver = 'this';
    const local = child.declarations[2]!;
    local.signature = 'work(java.util.List<String>)';
    const baseType = { ...child.declarations[0]!, id: 'Base#type', name: 'Base', qualifiedName: 'demo.Base' };
    const baseMethod = { ...local, id: 'Base#method', ownerId: baseType.id, signature: 'work(java.util.List<Integer>)', modifiers: ['public'] };
    const base = { ...source(), path: 'src/Base.java', declarations: [baseType, baseMethod], callSites: [] };
    expect(buildJavaCallGraph([child, base]).edges[0]).toMatchObject({
      resolution: 'resolved', targetId: local.id, reason: 'same-type-match',
    });
  });

  it('selects a covariant narrowest return declaration across same-depth interfaces', () => {
    const child = source();
    const childType = child.declarations[0]!;
    childType.interfaces = ['BroadContract', 'NarrowContract'];
    child.callSites[0]!.receiver = 'this';
    const objectType = { ...childType, id: 'Object#type', name: 'Object', qualifiedName: 'java.lang.Object', superClass: undefined };
    const stringType = { ...childType, id: 'String#type', name: 'String', qualifiedName: 'java.lang.String', superClass: 'Object' };
    const broadType = { ...childType, id: 'Broad#interface', kind: 'interfaceDeclaration' as const, name: 'BroadContract', qualifiedName: 'demo.BroadContract' };
    const narrowType = { ...broadType, id: 'Narrow#interface', name: 'NarrowContract', qualifiedName: 'demo.NarrowContract' };
    const broadMethod = { ...child.declarations[2]!, id: 'Broad#method', ownerId: broadType.id, type: 'Object', modifiers: ['public'] };
    const narrowMethod = { ...broadMethod, id: 'Narrow#method', ownerId: narrowType.id, type: 'String' };
    const broad = { ...source(), path: 'src/Broad.java', declarations: [broadType, broadMethod], callSites: [] };
    const narrow = { ...source(), path: 'src/Narrow.java', declarations: [narrowType, narrowMethod], callSites: [] };
    const types = { ...source(), path: 'src/Types.java', declarations: [objectType, stringType], callSites: [] };
    expect(buildJavaCallGraph([child, broad, narrow, types]).edges[0]).toMatchObject({
      resolution: 'resolved', targetId: narrowMethod.id, reason: 'inherited-method-match',
    });
  });


  it('prefers a subclass static method over the hidden superclass static method', () => {
    const child = source();
    child.callSites[0]!.receiver = 'A';
    const childMethod = child.declarations[2]!;
    childMethod.isStatic = true;
    const baseType = { ...child.declarations[0]!, id: 'Base#type', name: 'Base', qualifiedName: 'demo.Base' };
    child.declarations[0]!.superClass = 'Base';
    const baseMethod = { ...childMethod, id: 'Base#static:work', ownerId: baseType.id, isStatic: true, modifiers: ['public'] };
    const base = { ...source(), path: 'src/Base.java', declarations: [baseType, baseMethod], callSites: [] };
    expect(buildJavaCallGraph([child, base]).edges[0]).toMatchObject({
      resolution: 'resolved', targetId: childMethod.id, reason: 'same-type-match',
    });
  });

  it('does not inherit static interface methods through an implementing class', () => {
    const child = source();
    child.declarations[0]!.interfaces = ['StaticContract'];
    child.callSites[0]!.receiver = 'this';
    const contract = {
      ...child.declarations[0]!, id: 'Static#interface', kind: 'interfaceDeclaration' as const,
      name: 'StaticContract', qualifiedName: 'demo.StaticContract',
    };
    const staticMethod = {
      ...child.declarations[2]!, id: 'Static#method:work', ownerId: contract.id,
      isStatic: true, modifiers: ['public'],
    };
    const contractSource = { ...source(), path: 'src/StaticContract.java', declarations: [contract, staticMethod], callSites: [] };
    expect(buildJavaCallGraph([child, contractSource]).edges[0]).toMatchObject({
      resolution: 'unresolved', targetId: null, reason: 'no-local-target',
    });
  });

  it('records selected-source overriding implementations as runtime dispatch candidates', () => {
    const parsed = source();
    const baseType = parsed.declarations[0]!;
    const baseMethod = parsed.declarations[2]!;
    parsed.callSites[0]!.receiver = 'this';
    const childType = {
      ...baseType, id: 'Child#type', name: 'Child', qualifiedName: 'demo.Child',
      superClass: 'A', interfaces: [],
    };
    const override = {
      ...baseMethod, id: 'Child#method:work', ownerId: childType.id,
      qualifiedName: 'demo.Child.work', modifiers: ['public'], isStatic: false,
    };
    const childSource = { ...source(), path: 'src/Child.java', declarations: [childType, override], callSites: [] };
    const graph = buildJavaCallGraph([parsed, childSource]);
    expect(graph.edges[0]).toMatchObject({
      resolution: 'resolved', targetId: baseMethod.id,
      dispatchTargetIds: [baseMethod.id, override.id],
    });
  });

  it('does not expand private methods into runtime dispatch candidates', () => {
    const parsed = source();
    parsed.callSites[0]!.receiver = 'this';
    parsed.declarations[2]!.modifiers = ['private'];
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).not.toHaveProperty('dispatchTargetIds');
  });


  it('does not treat a cross-package package-private declaration as an override', () => {
    const base = source();
    base.packageName = 'base.pkg';
    base.callSites[0]!.receiver = 'this';
    const baseType = base.declarations[0]!;
    const baseMethod = base.declarations[2]!;
    baseMethod.modifiers = [];
    const childType = { ...baseType, id: 'Child#type', name: 'Child', qualifiedName: 'child.pkg.Child', superClass: 'Base' };
    const childMethod = { ...baseMethod, id: 'Child#method', ownerId: childType.id, qualifiedName: 'child.pkg.Child.work', modifiers: ['public'] };
    const childSource = { ...source(), packageName: 'child.pkg', path: 'src/Child.java', declarations: [childType, childMethod], callSites: [] };
    const graph = buildJavaCallGraph([base, childSource]);
    expect(graph.edges[0]).not.toHaveProperty('dispatchTargetIds');
  });

  it('rejects an override candidate with an incompatible return type', () => {
    const base = source();
    base.callSites[0]!.receiver = 'this';
    const baseType = base.declarations[0]!;
    const baseMethod = base.declarations[2]!;
    baseMethod.type = 'String';
    const childType = { ...baseType, id: 'Child#type', name: 'Child', qualifiedName: 'demo.Child', superClass: 'A' };
    const childMethod = { ...baseMethod, id: 'Child#method', ownerId: childType.id, type: 'int', modifiers: ['public'] };
    const childSource = { ...source(), path: 'src/Child.java', declarations: [childType, childMethod], callSites: [] };
    const graph = buildJavaCallGraph([base, childSource]);
    expect(graph.edges[0]).not.toHaveProperty('dispatchTargetIds');
  });


  it('marks runtime dispatch as partial when only selected sources are analyzed', () => {
    const parsed = source();
    parsed.callSites[0]!.receiver = 'this';
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).toMatchObject({
      dispatchScope: 'selected-sources',
      dispatchComplete: false,
    });
  });

  it('selects a concrete grandchild override instead of an abstract intermediate declaration', () => {
    const parsed = source();
    parsed.callSites[0]!.receiver = 'this';
    const baseType = parsed.declarations[0]!;
    const baseMethod = parsed.declarations[2]!;
    const middleType = {
      ...baseType, id: 'Middle#type', name: 'Middle', qualifiedName: 'demo.Middle',
      superClass: 'A', isAbstract: true,
    };
    const abstractMiddleMethod = {
      ...baseMethod, id: 'Middle#method', ownerId: middleType.id,
      qualifiedName: 'demo.Middle.work', isAbstract: true, modifiers: ['public'],
    };
    const leafType = {
      ...baseType, id: 'Leaf#type', name: 'Leaf', qualifiedName: 'demo.Leaf',
      superClass: 'Middle',
    };
    const leafMethod = {
      ...baseMethod, id: 'Leaf#method', ownerId: leafType.id,
      qualifiedName: 'demo.Leaf.work', isAbstract: false, modifiers: ['public'],
    };
    const middleSource = {
      ...source(), path: 'src/Middle.java', declarations: [middleType, abstractMiddleMethod], callSites: [],
    };
    const leafSource = { ...source(), path: 'src/Leaf.java', declarations: [leafType, leafMethod], callSites: [] };
    const graph = buildJavaCallGraph([parsed, middleSource, leafSource]);
    expect(graph.edges[0]).toMatchObject({
      dispatchScope: 'selected-sources',
      dispatchComplete: false,
      dispatchTargetIds: [parsed.declarations[2]!.id, leafMethod.id],
    });
    expect(graph.edges[0]?.dispatchTargetIds).not.toContain(abstractMiddleMethod.id);
  });

  it('finds a concrete class implementation of an abstract interface method', () => {
    const parsed = source();
    parsed.callSites[0]!.receiver = 'service';
    const caller = parsed.declarations[1]!;
    const contract = {
      ...parsed.declarations[0]!, id: 'Contract#type', kind: 'interfaceDeclaration' as const,
      name: 'Contract', qualifiedName: 'demo.Contract',
    };
    const contractMethod = {
      ...parsed.declarations[2]!, id: 'Contract#method', ownerId: contract.id,
      modifiers: ['public'], isAbstract: true, isDefault: false,
    };
    const field = {
      ...parsed.declarations[1]!, id: 'A#field:service', kind: 'fieldDeclaration' as const,
      name: 'service', ownerId: caller.ownerId, qualifiedName: 'demo.A.service',
      signature: null, type: 'Contract', annotationSources: ['@Autowired'],
    };
    const implementationType = {
      ...parsed.declarations[0]!, id: 'Impl#type', name: 'Impl', qualifiedName: 'demo.Impl',
      interfaces: ['Contract'],
    };
    const implementation = {
      ...parsed.declarations[2]!, id: 'Impl#method', ownerId: implementationType.id,
      modifiers: ['public'], isAbstract: false,
    };
    parsed.declarations = [parsed.declarations[0]!, caller, field];
    const contractSource = {
      ...source(), path: 'src/Contract.java', declarations: [contract, contractMethod], callSites: [],
    };
    const implementationSource = {
      ...source(), path: 'src/Impl.java', declarations: [implementationType, implementation], callSites: [],
    };
    const graph = buildJavaCallGraph([parsed, contractSource, implementationSource]);
    expect(graph.edges[0]).toMatchObject({
      targetId: contractMethod.id,
      dispatchTargetIds: [implementation.id],
      dispatchScope: 'selected-sources',
      dispatchComplete: false,
    });
  });

  it('rejects a runtime override that narrows protected visibility', () => {
    const base = source();
    base.callSites[0]!.receiver = 'this';
    const baseMethod = base.declarations[2]!;
    baseMethod.modifiers = ['protected'];
    const childType = {
      ...base.declarations[0]!, id: 'Child#type', name: 'Child',
      qualifiedName: 'demo.Child', superClass: 'A',
    };
    const narrowed = {
      ...baseMethod, id: 'Child#method', ownerId: childType.id,
      qualifiedName: 'demo.Child.work', modifiers: [],
    };
    const childSource = {
      ...source(), path: 'src/Child.java', declarations: [childType, narrowed], callSites: [],
    };
    const graph = buildJavaCallGraph([base, childSource]);
    expect(graph.edges[0]?.dispatchTargetIds).not.toContain(narrowed.id);
  });


  it('prefers a more-specific inherited interface default for a concrete runtime class', () => {
    const parsed = source();
    parsed.callSites[0]!.receiver = 'service';
    const caller = parsed.declarations[1]!;
    const parent = {
      ...parsed.declarations[0]!, id: 'Parent#type', kind: 'interfaceDeclaration' as const,
      name: 'Parent', qualifiedName: 'demo.Parent',
    };
    const parentDefault = {
      ...parsed.declarations[2]!, id: 'Parent#default', ownerId: parent.id,
      modifiers: ['public'], isAbstract: false, isDefault: true,
    };
    const child = {
      ...parsed.declarations[0]!, id: 'ChildContract#type', kind: 'interfaceDeclaration' as const,
      name: 'ChildContract', qualifiedName: 'demo.ChildContract', interfaces: ['Parent'],
    };
    const childDefault = {
      ...parentDefault, id: 'ChildContract#default', ownerId: child.id,
      qualifiedName: 'demo.ChildContract.work',
    };
    const field = {
      ...parsed.declarations[1]!, id: 'A#field:service', kind: 'fieldDeclaration' as const,
      name: 'service', ownerId: caller.ownerId, qualifiedName: 'demo.A.service',
      signature: null, type: 'Parent', annotationSources: ['@Autowired'],
    };
    const baseClass = {
      ...parsed.declarations[0]!, id: 'Base#type', name: 'Base', qualifiedName: 'demo.Base',
      interfaces: ['ChildContract'],
    };
    const runtimeType = {
      ...parsed.declarations[0]!, id: 'Impl#type', name: 'Impl', qualifiedName: 'demo.Impl',
      superClass: 'Base',
    };
    parsed.declarations = [parsed.declarations[0]!, caller, field];
    const parentSource = {
      ...source(), path: 'src/Parent.java', declarations: [parent, parentDefault], callSites: [],
    };
    const childSource = {
      ...source(), path: 'src/ChildContract.java', declarations: [child, childDefault], callSites: [],
    };
    const baseSource = {
      ...source(), path: 'src/Base.java', declarations: [baseClass], callSites: [],
    };
    const runtimeSource = {
      ...source(), path: 'src/Impl.java', declarations: [runtimeType], callSites: [],
    };
    const graph = buildJavaCallGraph([parsed, parentSource, childSource, baseSource, runtimeSource]);
    expect(graph.edges[0]).toMatchObject({
      targetId: parentDefault.id,
      dispatchTargetIds: [parentDefault.id, childDefault.id],
      dispatchScope: 'selected-sources',
      dispatchComplete: false,
    });
  });

  it('does not inherit a parent default through a child interface abstract redeclaration', () => {
    const parsed = source();
    parsed.callSites[0]!.receiver = 'service';
    const caller = parsed.declarations[1]!;
    const parent = {
      ...parsed.declarations[0]!, id: 'Parent#type', kind: 'interfaceDeclaration' as const,
      name: 'Parent', qualifiedName: 'demo.Parent',
    };
    const parentDefault = {
      ...parsed.declarations[2]!, id: 'Parent#default', ownerId: parent.id,
      modifiers: ['public'], isAbstract: false, isDefault: true,
    };
    const child = {
      ...parent, id: 'Child#type', name: 'Child', qualifiedName: 'demo.Child', interfaces: ['Parent'],
    };
    const abstractRedeclaration = {
      ...parentDefault, id: 'Child#abstract', ownerId: child.id,
      modifiers: ['public', 'abstract'], isAbstract: true, isDefault: false,
    };
    const field = {
      ...parsed.declarations[1]!, id: 'A#field:service', kind: 'fieldDeclaration' as const,
      name: 'service', ownerId: caller.ownerId, qualifiedName: 'demo.A.service',
      signature: null, type: 'Child', annotationSources: ['@Autowired'],
    };
    const runtimeType = {
      ...parsed.declarations[0]!, id: 'Impl#type', name: 'Impl', qualifiedName: 'demo.Impl',
      interfaces: ['Child'],
    };
    parsed.declarations = [parsed.declarations[0]!, caller, field];
    const parentSource = {
      ...source(), path: 'src/Parent.java', declarations: [parent, parentDefault], callSites: [],
    };
    const childSource = {
      ...source(), path: 'src/Child.java', declarations: [child, abstractRedeclaration], callSites: [],
    };
    const runtimeSource = {
      ...source(), path: 'src/Impl.java', declarations: [runtimeType], callSites: [],
    };
    const graph = buildJavaCallGraph([parsed, parentSource, childSource, runtimeSource]);
    expect(graph.edges[0]?.dispatchTargetIds).not.toContain(parentDefault.id);
  });

  it('does not guess between unrelated inherited interface defaults', () => {
    const parsed = source();
    parsed.callSites[0]!.receiver = 'service';
    const caller = parsed.declarations[1]!;
    const contract = {
      ...parsed.declarations[0]!, id: 'Contract#type', kind: 'interfaceDeclaration' as const,
      name: 'Contract', qualifiedName: 'demo.Contract',
    };
    const contractMethod = {
      ...parsed.declarations[2]!, id: 'Contract#method', ownerId: contract.id,
      modifiers: ['public'], isAbstract: true, isDefault: false,
    };
    const field = {
      ...parsed.declarations[1]!, id: 'A#field:service', kind: 'fieldDeclaration' as const,
      name: 'service', ownerId: caller.ownerId, qualifiedName: 'demo.A.service',
      signature: null, type: 'Contract', annotationSources: ['@Autowired'],
    };
    const left = {
      ...parsed.declarations[0]!, id: 'Left#type', kind: 'interfaceDeclaration' as const,
      name: 'Left', qualifiedName: 'demo.Left',
    };
    const right = {
      ...left, id: 'Right#type', name: 'Right', qualifiedName: 'demo.Right',
    };
    const leftDefault = {
      ...parsed.declarations[2]!, id: 'Left#default', ownerId: left.id,
      modifiers: ['public'], isAbstract: false, isDefault: true,
    };
    const rightDefault = {
      ...leftDefault, id: 'Right#default', ownerId: right.id,
    };
    const runtimeType = {
      ...parsed.declarations[0]!, id: 'Impl#type', name: 'Impl', qualifiedName: 'demo.Impl',
      interfaces: ['Left', 'Right'],
    };
    parsed.declarations = [parsed.declarations[0]!, caller, field];
    const contractSource = {
      ...source(), path: 'src/Contract.java', declarations: [contract, contractMethod], callSites: [],
    };
    const leftSource = {
      ...source(), path: 'src/Left.java', declarations: [left, leftDefault], callSites: [],
    };
    const rightSource = {
      ...source(), path: 'src/Right.java', declarations: [right, rightDefault], callSites: [],
    };
    const runtimeSource = {
      ...source(), path: 'src/Impl.java', declarations: [runtimeType], callSites: [],
    };
    const graph = buildJavaCallGraph([parsed, contractSource, leftSource, rightSource, runtimeSource]);
    expect(graph.edges[0]?.dispatchTargetIds).not.toContain(leftDefault.id);
    expect(graph.edges[0]?.dispatchTargetIds).not.toContain(rightDefault.id);
  });


});
