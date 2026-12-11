import { describe, expect, it } from 'vitest';
import type { JavaParsedSource } from '../../../test-studio/java-analysis/src/parser.js';
import { extractJavaConstructorFixtureEvidence, extractJavaInjectionFixtureEvidence } from '../src/java-test-fixture-evidence.js';

function parsed(declarations: JavaParsedSource['declarations']): JavaParsedSource {
  return {
    path: 'src/main/java/com/example/Payments.java',
    parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
    packageName: 'com.example', imports: [], declarations, callSites: [], diagnostics: [],
  };
}
const owner = {
  id: 'owner', kind: 'classDeclaration' as const, name: 'Payments', ownerId: null,
  qualifiedName: 'com.example.Payments', signature: null, type: null,
  modifiers: ['public'], annotations: [], isStatic: false, isAbstract: false,
  isDefault: false, isVarargs: false,
  range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 20 },
};
describe('Java injection fixture evidence extraction', () => {
  it('extracts constructor descriptors and real parameter names without guessing dependency roles', () => {
    const source = parsed([
      owner,
      { ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
        signature: 'Payments(com.example.Gateway,int)', parameterNames: ['gateway', 'retryCount'] },
    ]);
    const [fixture] = extractJavaConstructorFixtureEvidence('gap-1', [source], 'com.example.Payments');
    expect(fixture).toEqual({
      recommendationId: 'gap-1', targetClass: 'com.example.Payments', verified: true,
      descriptor: '(Lcom/example/Gateway;I)V',
      parameters: [
        { name: 'gateway', javaType: 'com.example.Gateway', role: 'value' },
        { name: 'retryCount', javaType: 'int', role: 'value' },
      ],
    });
  });

  it('rejects constructors with missing names, unsupported generic types, or ambiguous overloads', () => {
    const missingName = parsed([owner, {
      ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
      signature: 'Payments(com.example.Gateway)', parameterNames: [],
    }]);
    expect(extractJavaConstructorFixtureEvidence('gap-1', [missingName], 'com.example.Payments')).toEqual([]);
    const generic = parsed([owner, {
      ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
      signature: 'Payments(java.util.List<com.example.Gateway>)', parameterNames: ['gateways'],
    }]);
    expect(extractJavaConstructorFixtureEvidence('gap-1', [generic], 'com.example.Payments')).toEqual([]);
    const overloaded = parsed([owner,
      { ...owner, id: 'ctor1', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
        signature: 'Payments(com.example.Gateway)', parameterNames: ['gateway'] },
      { ...owner, id: 'ctor2', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
        signature: 'Payments(int)', parameterNames: ['count'] },
    ]);
    expect(extractJavaConstructorFixtureEvidence('gap-1', [overloaded], 'com.example.Payments')).toEqual([]);
  });


  it('marks constructor parameters as dependencies only with explicit DI annotations', () => {
    const source = parsed([owner, {
      ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
      signature: 'Payments(com.example.Gateway,int)', parameterNames: ['gateway', 'retryCount'],
      parameterAnnotations: [['jakarta.inject.Inject'], []],
    }]);
    const [fixture] = extractJavaConstructorFixtureEvidence('gap-1', [source], 'com.example.Payments');
    expect(fixture?.parameters).toEqual([
      { name: 'gateway', javaType: 'com.example.Gateway', role: 'dependency', mockable: true },
      { name: 'retryCount', javaType: 'int', role: 'value' },
    ]);
    const withoutEvidence = parsed([owner, {
      ...owner, id: 'plain', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
      signature: 'Payments(com.example.Gateway)', parameterNames: ['gateway'],
    }]);
    expect(extractJavaConstructorFixtureEvidence('gap-1', [withoutEvidence], 'com.example.Payments')[0]?.parameters[0]?.role)
      .toBe('value');
  });

  it('preserves explicit Qualifier and Named values only on injected constructor parameters', () => {
    const source = parsed([owner, {
      ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
      signature: 'Payments(com.example.Gateway,com.example.Gateway)',
      parameterNames: ['primaryGateway', 'backupGateway'],
      parameterAnnotations: [
        ['@jakarta.inject.Inject', '@org.springframework.beans.factory.annotation.Qualifier("primary")'],
        ['@jakarta.inject.Inject', '@jakarta.inject.Named("backup")'],
      ],
    }]);
    const [fixture] = extractJavaConstructorFixtureEvidence('gap-1', [source], 'com.example.Payments');
    expect(fixture?.parameters).toEqual([
      { name: 'primaryGateway', javaType: 'com.example.Gateway', role: 'dependency', mockable: true, qualifier: 'primary' },
      { name: 'backupGateway', javaType: 'com.example.Gateway', role: 'dependency', mockable: true, qualifier: 'backup' },
    ]);
  });

  it('rejects duplicate same-type qualifier evidence rather than guessing a binding', () => {
    const source = parsed([owner, {
      ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
      signature: 'Payments(com.example.Gateway,com.example.Gateway)',
      parameterNames: ['first', 'second'],
      parameterAnnotations: [
        ['@Inject', '@Named("primary")'],
        ['@Inject', '@Named("primary")'],
      ],
    }]);
    expect(extractJavaConstructorFixtureEvidence('gap-1', [source], 'com.example.Payments')).toEqual([]);
  });

  it('converts only the final varargs parameter to an array type', () => {
    const source = parsed([owner, {
      ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
      signature: 'Payments(com.example.Gateway,int...)', parameterNames: ['gateway', 'retryCounts'],
      isVarargs: true,
    }]);
    const [fixture] = extractJavaConstructorFixtureEvidence('gap-1', [source], 'com.example.Payments');
    expect(fixture?.descriptor).toBe('(Lcom/example/Gateway;[I)V');
    expect(fixture?.parameters.map(item => item.javaType)).toEqual(['com.example.Gateway', 'int[]']);
  });

  it('resolves imported, java.lang, nested, generic, and multidimensional parameter types', () => {
    const source = parsed([
      owner,
      { ...owner, id: 'nested', kind: 'classDeclaration', name: 'Gateway', ownerId: 'owner',
        qualifiedName: 'com.example.Payments.Gateway' },
      { ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
        signature: 'Payments(Gateway,Ledger,String,Map<String,List<Gateway>>,Gateway[][],int[][])',
        parameterNames: ['gateway', 'ledger', 'label', 'routes', 'matrix', 'counts'] },
    ]);
    source.imports.push({
      name: 'com.acme.shared.Ledger', isStatic: false, isWildcard: false,
      range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 },
    });
    source.imports.push({ name: 'java.util.Map', isStatic: false, isWildcard: false,
      range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 } });
    const [fixture] = extractJavaConstructorFixtureEvidence('gap-1', [source], 'com.example.Payments');
    expect(fixture?.parameters.map(item => item.javaType)).toEqual([
      'com.example.Payments.Gateway', 'com.acme.shared.Ledger', 'java.lang.String',
      'java.util.Map', 'com.example.Payments.Gateway[][]', 'int[][]',
    ]);
    expect(fixture?.descriptor).toBe('(Lcom/example/Payments$Gateway;Lcom/acme/shared/Ledger;Ljava/lang/String;Ljava/util/Map;[[Lcom/example/Payments$Gateway;[[I)V');
  });

  it('resolves a single explicit import and rejects ambiguous wildcard imports', () => {
    const source = parsed([owner, {
      ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
      signature: 'Payments(Gateway)', parameterNames: ['gateway'],
    }]);
    source.imports.push({
      name: 'com.acme.Gateway', isStatic: false, isWildcard: false,
      range: { startOffset: 0, endOffset: 0, startLine: 1, endLine: 1 },
    });
    expect(extractJavaConstructorFixtureEvidence('gap-1', [source], 'com.example.Payments')[0]?.parameters[0]?.javaType)
      .toBe('com.acme.Gateway');
    source.imports = [
      { name: 'com.one.*', isStatic: false, isWildcard: true, range: source.imports[0]!.range },
      { name: 'com.two.*', isStatic: false, isWildcard: true, range: source.imports[0]!.range },
    ];
    expect(extractJavaConstructorFixtureEvidence('gap-1', [source], 'com.example.Payments')).toEqual([]);
  });

  it('resolves a constructor dependency declared in another source file in the same package', () => {
    const target = parsed([owner, {
      ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
      signature: 'Payments(Gateway)', parameterNames: ['gateway'],
    }]);
    const dependency = parsed([{
      ...owner, id: 'gateway', kind: 'interfaceDeclaration', name: 'Gateway', ownerId: null,
      qualifiedName: 'com.example.Gateway', signature: null,
    }]);
    dependency.path = 'src/main/java/com/example/Gateway.java';
    const [fixture] = extractJavaConstructorFixtureEvidence('gap-1', [target, dependency], 'com.example.Payments');
    expect(fixture?.parameters).toEqual([
      { name: 'gateway', javaType: 'com.example.Gateway', role: 'value' },
    ]);
    expect(fixture?.descriptor).toBe('(Lcom/example/Gateway;)V');
  });

  it('rejects duplicate same-package declarations instead of choosing a source file', () => {
    const target = parsed([owner, {
      ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
      signature: 'Payments(Gateway)', parameterNames: ['gateway'],
    }]);
    const first = parsed([{ ...owner, id: 'gateway-a', kind: 'interfaceDeclaration', name: 'Gateway',
      qualifiedName: 'com.example.Gateway' }]);
    const second = parsed([{ ...owner, id: 'gateway-b', kind: 'classDeclaration', name: 'Gateway',
      qualifiedName: 'com.example.Gateway' }]);
    expect(extractJavaConstructorFixtureEvidence('gap-1', [target, first, second], 'com.example.Payments')).toEqual([]);
  });

  it('uses JVM nested binary names for nested interface dependencies', () => {
    const source = parsed([
      owner,
      { ...owner, id: 'nested-api', kind: 'interfaceDeclaration', name: 'Gateway', ownerId: 'owner',
        qualifiedName: 'com.example.Payments.Gateway' },
      { ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
        signature: 'Payments(Gateway)', parameterNames: ['gateway'] },
    ]);
    const [fixture] = extractJavaConstructorFixtureEvidence('gap-1', [source], 'com.example.Payments');
    expect(fixture?.descriptor).toBe('(Lcom/example/Payments$Gateway;)V');
  });

  it('extracts annotated fields and one-argument void injection methods', () => {
    const source = parsed([
      owner,
      { ...owner, id: 'field', kind: 'fieldDeclaration', name: 'gateway', ownerId: 'owner',
        type: 'com.example.Gateway', modifiers: ['private'], annotations: ['Autowired'] },
      { ...owner, id: 'setter', kind: 'methodDeclaration', name: 'setLedger', ownerId: 'owner',
        type: 'void', signature: 'setLedger(com.example.Ledger)', annotations: ['jakarta.inject.Inject'] },
      { ...owner, id: 'bad', kind: 'methodDeclaration', name: 'setMany', ownerId: 'owner',
        type: 'void', signature: 'setMany(com.example.A,com.example.B)', annotations: ['Inject'] },
    ]);
    const [fixture] = extractJavaInjectionFixtureEvidence('gap-1', [source], 'com.example.Payments');
    expect(fixture).toMatchObject({
      verified: true, noArgConstructorDescriptor: '()V',
      injectionPoints: [{
        kind: 'setter', name: 'setLedger', javaType: 'com.example.Ledger',
        setterDescriptor: '(Lcom/example/Ledger;)V',
      }],
    });
    expect(fixture?.injectionPoints).toHaveLength(1);
  });

  it('includes inherited injection fields across superclass and implemented interface source files', () => {
    const target = parsed([{
      ...owner, superClass: 'BasePayments', interfaces: ['AuditContract'],
    }]);
    const base = parsed([
      { ...owner, id: 'base', kind: 'classDeclaration', name: 'BasePayments', ownerId: null,
        qualifiedName: 'com.example.BasePayments', superClass: undefined, interfaces: ['AuditContract'] },
      { ...owner, id: 'base-field', kind: 'fieldDeclaration', name: 'gateway', ownerId: 'base',
        type: 'Gateway', modifiers: ['protected'], annotations: ['Autowired'] },
    ]);
    const contract = parsed([{
      ...owner, id: 'contract', kind: 'interfaceDeclaration', name: 'AuditContract', ownerId: null,
      qualifiedName: 'com.example.AuditContract',
    }]);
    const gateway = parsed([{
      ...owner, id: 'gateway', kind: 'interfaceDeclaration', name: 'Gateway', ownerId: null,
      qualifiedName: 'com.example.Gateway',
    }]);
    const [fixture] = extractJavaInjectionFixtureEvidence('gap-1', [target, base, contract, gateway], 'com.example.Payments');
    expect(fixture?.injectionPoints).toContainEqual({
      kind: 'field', name: 'gateway', javaType: 'com.example.Gateway', accessible: true, mockable: true,
    });
  });

  it('does not inherit private or cross-package package-private fields, but permits protected fields', () => {
    const target = parsed([{ ...owner, superClass: 'com.other.BasePayments' }]);
    const baseOwner = { ...owner, id: 'base', name: 'BasePayments', qualifiedName: 'com.other.BasePayments', superClass: undefined };
    const base = parsed([
      baseOwner,
      { ...owner, id: 'private-field', kind: 'fieldDeclaration', name: 'privateGateway', ownerId: 'base',
        type: 'com.example.Gateway', modifiers: ['private'], annotations: ['Inject'] },
      { ...owner, id: 'package-field', kind: 'fieldDeclaration', name: 'packageGateway', ownerId: 'base',
        type: 'com.example.Gateway', modifiers: [], annotations: ['Inject'] },
      { ...owner, id: 'protected-field', kind: 'fieldDeclaration', name: 'protectedGateway', ownerId: 'base',
        type: 'com.example.Gateway', modifiers: ['protected'], annotations: ['Inject'] },
    ]);
    base.packageName = 'com.other';
    const [fixture] = extractJavaInjectionFixtureEvidence('gap-1', [target, base], 'com.example.Payments');
    expect(fixture?.injectionPoints.map(point => point.name)).toEqual(['protectedGateway']);
  });

  it('lets child fields hide annotated superclass fields even when the child field is not injected', () => {
    const target = parsed([
      { ...owner, superClass: 'BasePayments' },
      { ...owner, id: 'shadow', kind: 'fieldDeclaration', name: 'gateway', ownerId: 'owner',
        type: 'com.example.Gateway', modifiers: ['private'], annotations: [] },
    ]);
    const base = parsed([
      { ...owner, id: 'base', name: 'BasePayments', qualifiedName: 'com.example.BasePayments' },
      { ...owner, id: 'base-field', kind: 'fieldDeclaration', name: 'gateway', ownerId: 'base',
        type: 'com.example.Gateway', modifiers: ['protected'], annotations: ['Inject'] },
    ]);
    expect(extractJavaInjectionFixtureEvidence('gap-1', [target, base], 'com.example.Payments')).toEqual([]);
  });

  it('suppresses an annotated parent setter overridden by an unannotated child setter', () => {
    const target = parsed([
      { ...owner, superClass: 'BasePayments' },
      { ...owner, id: 'child-setter', kind: 'methodDeclaration', name: 'setGateway', ownerId: 'owner',
        type: 'void', signature: 'setGateway(Gateway)', modifiers: ['public'], annotations: [] },
    ]);
    const base = parsed([
      { ...owner, id: 'base', name: 'BasePayments', qualifiedName: 'com.example.BasePayments' },
      { ...owner, id: 'base-setter', kind: 'methodDeclaration', name: 'setGateway', ownerId: 'base',
        type: 'void', signature: 'setGateway(com.example.Gateway)', modifiers: ['public'], annotations: ['Inject'] },
    ]);
    const gateway = parsed([{ ...owner, id: 'gateway', kind: 'interfaceDeclaration', name: 'Gateway',
      qualifiedName: 'com.example.Gateway' }]);
    expect(extractJavaInjectionFixtureEvidence('gap-1', [target, base, gateway], 'com.example.Payments')).toEqual([]);
  });

  it('resolves inherited field types using the declaring parent imports and nested type context', () => {
    const target = parsed([{ ...owner, superClass: 'BasePayments' }]);
    const baseOwner = { ...owner, id: 'base', name: 'BasePayments', qualifiedName: 'com.example.BasePayments' };
    const base = parsed([
      baseOwner,
      { ...owner, id: 'nested-gateway', kind: 'interfaceDeclaration', name: 'Gateway', ownerId: 'base',
        qualifiedName: 'com.example.BasePayments.Gateway' },
      { ...owner, id: 'base-field', kind: 'fieldDeclaration', name: 'gateway', ownerId: 'base',
        type: 'Gateway', modifiers: ['protected'], annotations: ['Inject'] },
    ]);
    const [fixture] = extractJavaInjectionFixtureEvidence('gap-1', [target, base], 'com.example.Payments');
    expect(fixture?.injectionPoints[0]?.javaType).toBe('com.example.BasePayments.Gateway');
  });

  it('traverses diamond interface ancestry once without treating interface members as class injection points', () => {
    const target = parsed([{ ...owner, interfaces: ['LeftContract', 'RightContract'] }]);
    const left = parsed([{ ...owner, id: 'left', kind: 'interfaceDeclaration', name: 'LeftContract',
      qualifiedName: 'com.example.LeftContract', interfaces: ['SharedContract'] }]);
    const right = parsed([{ ...owner, id: 'right', kind: 'interfaceDeclaration', name: 'RightContract',
      qualifiedName: 'com.example.RightContract', interfaces: ['SharedContract'] }]);
    const shared = parsed([
      { ...owner, id: 'shared', kind: 'interfaceDeclaration', name: 'SharedContract',
        qualifiedName: 'com.example.SharedContract' },
      { ...owner, id: 'interface-field', kind: 'fieldDeclaration', name: 'gateway', ownerId: 'shared',
        type: 'com.example.Gateway', modifiers: ['public', 'static'], annotations: ['Inject'] },
    ]);
    expect(extractJavaInjectionFixtureEvidence('gap-1', [target, left, right, shared], 'com.example.Payments')).toEqual([]);
  });

  it('supports public annotated field injection', () => {
    const source = parsed([owner, {
      ...owner, id: 'field', kind: 'fieldDeclaration', name: 'gateway', ownerId: 'owner',
      type: 'com.example.Gateway', modifiers: ['public'], annotations: ['Autowired'],
    }]);
    const [fixture] = extractJavaInjectionFixtureEvidence('gap-1', [source], 'com.example.Payments');
    expect(fixture?.injectionPoints[0]).toMatchObject({ kind: 'field', name: 'gateway', accessible: true });
  });

  it('rejects ambiguous classes, private-only injection, and classes without a usable no-arg constructor', () => {
    const privateField = parsed([owner, {
      ...owner, id: 'field', kind: 'fieldDeclaration', name: 'gateway', ownerId: 'owner',
      type: 'com.example.Gateway', modifiers: ['private'], annotations: ['Inject'],
    }]);
    expect(extractJavaInjectionFixtureEvidence('gap-1', [privateField], 'com.example.Payments')).toEqual([]);
    expect(extractJavaInjectionFixtureEvidence('gap-1', [privateField, privateField], 'com.example.Payments')).toEqual([]);
    const withArgs = parsed([owner, {
      ...owner, id: 'ctor', kind: 'constructorDeclaration', name: 'Payments', ownerId: 'owner',
      signature: 'Payments(com.example.Gateway)',
    }]);
    expect(extractJavaInjectionFixtureEvidence('gap-1', [withArgs], 'com.example.Payments')).toEqual([]);
  });

  it('ignores parser files with diagnostics and unsupported generic or primitive injection types', () => {
    const source = parsed([owner, {
      ...owner, id: 'field', kind: 'fieldDeclaration', name: 'gateway', ownerId: 'owner',
      type: 'java.util.List<com.example.Gateway>', modifiers: ['public'], annotations: ['Inject'],
    }]);
    source.diagnostics.push({ code: 'PARSE_FAILED', path: source.path, message: 'failed' });
    expect(extractJavaInjectionFixtureEvidence('gap-1', [source], 'com.example.Payments')).toEqual([]);
  });
});
