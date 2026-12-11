import { describe, expect, it } from 'vitest';
import type { JavaParsedSource } from '../../../test-studio/java-analysis/src/parser.js';
import { extractJavaInjectionFixtureEvidence } from '../src/java-test-fixture-evidence.js';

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
