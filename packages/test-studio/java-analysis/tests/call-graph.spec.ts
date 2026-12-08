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
      name: 'work', receiver: null, argumentCount: 1,
      range: { startOffset: 20, endOffset: 30, startLine: 3, endLine: 3 } }],
    diagnostics: [], ...overrides,
  };
}

describe('Java source-local call graph', () => {
  it('resolves a unique same-type method by name and arity', () => {
    const graph = buildJavaCallGraph([source()]);
    expect(graph.nodes).toHaveLength(2);
    expect(graph.edges).toMatchObject([{ resolution: 'resolved', targetId: 'A#method:work:2', reason: 'same-type-match' }]);
    expect(graph.resolvedCount).toBe(1);
  });

  it('does not guess when overload arity is unavailable', () => {
    const parsed = source();
    const existingTarget = parsed.declarations.find(declaration => declaration.id === 'A#method:work:2');
    const call = parsed.callSites[0];
    if (!existingTarget || !call) throw new Error('Call graph fixture is incomplete');
    parsed.declarations.push({ ...existingTarget, id: 'A#method:work:3', signature: 'work(Integer)' });
    call.argumentCount = null;
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).toMatchObject({ resolution: 'ambiguous', targetId: null, reason: 'multiple-overloads' });
    expect(graph.ambiguousCount).toBe(1);
  });

  it('leaves external or dynamic receivers unresolved', () => {
    const parsed = source();
    const call = parsed.callSites[0];
    if (!call) throw new Error('Call graph fixture is incomplete');
    call.receiver = 'paymentService';
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges[0]).toMatchObject({ resolution: 'unresolved', targetId: null, reason: 'external-or-dynamic-receiver' });
  });

  it('keeps call sites without a caller declaration out of the graph', () => {
    const parsed = source();
    const call = parsed.callSites[0];
    if (!call) throw new Error('Call graph fixture is incomplete');
    call.callerDeclarationId = null;
    const graph = buildJavaCallGraph([parsed]);
    expect(graph.edges).toEqual([]);
  });
});
