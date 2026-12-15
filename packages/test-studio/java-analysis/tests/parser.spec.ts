import { describe, expect, it } from 'vitest';
import type { JavaParserBackend, JavaSourceRange, JavaSyntaxNode } from '../src/parser.js';
import { parseJavaSource } from '../src/parser.js';

const range = (startOffset: number, endOffset: number, startLine = 1, endLine = startLine): JavaSourceRange => ({
  startOffset, endOffset, startLine, endLine,
});
const source = {
  path: 'src/main/java/com/acme/PaymentController.java',
  content: 'package com.acme; class PaymentController { void pay() {} void pay(String id) {} }',
  byteLength: 81,
};
function backend(root: JavaSyntaxNode): JavaParserBackend {
  return { id: 'fixture-java-parser', grammarVersion: 'fixture-1', parse: () => root };
}

describe('parseJavaSource parser-neutral adapter', () => {
  it('extracts package, imports, nested declarations and overload-safe method IDs', () => {
    const tree: JavaSyntaxNode = {
      kind: 'compilationUnit', range: range(0, source.content.length),
      children: [
        { kind: 'packageDeclaration', name: 'com.acme', range: range(0, 17) },
        { kind: 'importDeclaration', name: 'java.util.List', range: range(18, 42) },
        { kind: 'classDeclaration', name: 'PaymentController', modifiers: ['public'], annotations: ['RestController'],
          range: range(43, 81), children: [
            { kind: 'fieldDeclaration', name: 'service', type: 'PaymentService', range: range(64, 70) },
            { kind: 'methodDeclaration', name: 'pay', parameterTypes: [], type: 'void', range: range(71, 77) },
            { kind: 'methodDeclaration', name: 'pay', parameterTypes: ['java.lang.String'], type: 'void', range: range(78, 80) },
          ] },
      ],
    };
    const result = parseJavaSource(source, backend(tree));
    expect(result.packageName).toBe('com.acme');
    expect(result.imports.map(item => item.name)).toEqual(['java.util.List']);
    expect(result.declarations.map(item => item.qualifiedName)).toEqual([
      'com.acme.PaymentController', 'com.acme.PaymentController.service',
      'com.acme.PaymentController.pay', 'com.acme.PaymentController.pay',
    ]);
    expect(result.declarations[2]?.signature).toBe('pay()');
    expect(result.declarations[3]?.signature).toBe('pay(java.lang.String)');
    expect(result.declarations[2]?.id).not.toBe(result.declarations[3]?.id);
    expect(result.declarations[1]?.ownerId).toBe(result.declarations[0]?.id);
    expect(result.diagnostics).toEqual([]);
  });

  it('distinguishes a confirmed zero-argument method from incomplete parameter metadata', () => {
    const tree: JavaSyntaxNode = {
      kind: 'compilationUnit', range: range(0, source.content.length), children: [
        { kind: 'classDeclaration', name: 'PaymentController', range: range(0, source.content.length), children: [
          { kind: 'methodDeclaration', name: 'knownEmpty', parameterTypes: [], range: range(20, 30) },
          { kind: 'methodDeclaration', name: 'unknownParameters', range: range(31, 50) },
        ] },
      ],
    };
    const declarations = parseJavaSource(source, backend(tree)).declarations;
    expect(declarations[1]).toMatchObject({ name: 'knownEmpty', parameterTypes: [], parameterTypesComplete: true });
    expect(declarations[2]).toMatchObject({ name: 'unknownParameters', parameterTypes: [], parameterTypesComplete: false });
  });

  it('preserves superclass and interface relations separately', () => {
    const tree: JavaSyntaxNode = {
      kind: 'compilationUnit', range: range(0, source.content.length), children: [
        { kind: 'classDeclaration', name: 'PaymentController', superClass: 'BaseController',
          interfaces: ['Auditable', 'Closeable'], range: range(0, source.content.length) },
      ],
    };
    const declaration = parseJavaSource(source, backend(tree)).declarations[0];
    expect(declaration).toMatchObject({
      superClass: 'BaseController',
      interfaces: ['Auditable', 'Closeable'],
      superTypes: ['BaseController', 'Auditable', 'Closeable'],
    });
  });

  it('records method and constructor call sites with their enclosing caller', () => {
    const tree: JavaSyntaxNode = {
      kind: 'compilationUnit', range: range(0, source.content.length), children: [
        { kind: 'classDeclaration', name: 'PaymentController', range: range(0, source.content.length), children: [
          { kind: 'methodDeclaration', name: 'pay', parameterTypes: [], type: 'void', range: range(20, 60), children: [
            { kind: 'methodInvocation', name: 'charge', receiver: 'paymentService', argumentCount: 2, range: range(30, 45) },
            { kind: 'objectCreationExpression', name: 'PaymentRequest', argumentCount: 1, range: range(46, 58) },
          ] },
        ] },
      ],
    };
    const result = parseJavaSource(source, backend(tree));
    expect(result.callSites).toHaveLength(2);
    expect(result.callSites[0]).toMatchObject({
      kind: 'methodInvocation', name: 'charge', receiver: 'paymentService',
      argumentCount: 2, callerDeclarationId: result.declarations[1]?.id,
    });
    expect(result.callSites[1]).toMatchObject({
      kind: 'objectCreationExpression', name: 'PaymentRequest',
      argumentCount: 1, callerDeclarationId: result.declarations[1]?.id,
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('preserves explicit constructor invocation semantics on normalized call sites', () => {
    const tree: JavaSyntaxNode = {
      kind: 'compilationUnit', range: range(0, source.content.length), children: [
        { kind: 'classDeclaration', name: 'PaymentController', range: range(0, source.content.length), children: [
          { kind: 'constructorDeclaration', name: 'PaymentController', parameterTypes: [],
            range: range(20, 60), children: [
              { kind: 'explicitConstructorInvocation', name: 'super', receiver: 'outer',
                constructorInvocationKind: 'qualified-super-initialization',
                argumentCount: 1, argumentTypes: ['java.lang.String'],
                range: range(30, 45) },
            ] },
        ] },
      ],
    };
    const result = parseJavaSource(source, backend(tree));
    expect(result.callSites).toMatchObject([{
      kind: 'explicitConstructorInvocation',
      name: 'super',
      receiver: 'outer',
      constructorInvocationKind: 'qualified-super-initialization',
    }]);
    expect(result.diagnostics).toEqual([]);
  });

  it('keeps stable IDs for identical parser output', () => {
    const tree: JavaSyntaxNode = { kind: 'compilationUnit', range: range(0, source.content.length),
      children: [{ kind: 'classDeclaration', name: 'PaymentController', range: range(0, 10) }] };
    expect(parseJavaSource(source, backend(tree)).declarations[0]?.id)
      .toBe(parseJavaSource(source, backend(tree)).declarations[0]?.id);
  });

  it('returns a structured diagnostic when the backend rejects malformed Java', () => {
    const result = parseJavaSource(source, { id: 'fixture', grammarVersion: '1',
      parse: () => { throw new Error('unexpected token at line 1'); } });
    expect(result.diagnostics[0]).toMatchObject({ code: 'PARSE_FAILED', path: source.path });
  });

  it('rejects invalid parser output and enforces node/depth limits', () => {
    const invalid = parseJavaSource(source, backend({ kind: 'compilationUnit', range: range(0, source.content.length + 1) }));
    expect(invalid.diagnostics[0]?.code).toBe('INVALID_SYNTAX_TREE');
    const deep: JavaSyntaxNode = { kind: 'compilationUnit', range: range(0, source.content.length),
      children: [{ kind: 'other', range: range(0, 1), children: [{ kind: 'other', range: range(0, 1) }] }] };
    expect(parseJavaSource(source, backend(deep), { maxDepth: 1 }).diagnostics[0]?.code).toBe('DEPTH_LIMIT');
    expect(parseJavaSource(source, backend(deep), { maxNodes: 2 }).diagnostics[0]?.code).toBe('NODE_LIMIT');
  });

  it('rejects nodes with a missing source range at runtime', () => {
    const malformed = { kind: 'classDeclaration', name: 'PaymentController' } as unknown as JavaSyntaxNode;
    const tree: JavaSyntaxNode = {
      kind: 'compilationUnit', range: range(0, source.content.length), children: [malformed],
    };
    const result = parseJavaSource(source, backend(tree));
    expect(result.diagnostics[0]?.code).toBe('INVALID_SYNTAX_TREE');
    expect(result.declarations).toEqual([]);
  });

  it('rejects malformed optional parser metadata without throwing', () => {
    const malformedMethod = {
      kind: 'methodDeclaration', name: 'pay', parameterTypes: 'java.lang.String',
      modifiers: ['public'], annotations: [], range: range(10, 20),
    } as unknown as JavaSyntaxNode;
    const tree: JavaSyntaxNode = {
      kind: 'compilationUnit', range: range(0, source.content.length), children: [malformedMethod],
    };
    expect(() => parseJavaSource(source, backend(tree))).not.toThrow();
    const result = parseJavaSource(source, backend(tree));
    expect(result.diagnostics[0]).toMatchObject({
      code: 'INVALID_SYNTAX_TREE',
      path: source.path,
    });
    expect(result.declarations).toEqual([]);
  });

  it('rejects unnamed declarations and duplicate package declarations', () => {
    const tree: JavaSyntaxNode = { kind: 'compilationUnit', range: range(0, source.content.length), children: [
      { kind: 'packageDeclaration', name: 'a', range: range(0, 1) },
      { kind: 'packageDeclaration', name: 'b', range: range(2, 3) },
      { kind: 'methodDeclaration', range: range(4, 5) },
    ] };
    expect(parseJavaSource(source, backend(tree)).diagnostics.map(item => item.code))
      .toEqual(['INVALID_SYNTAX_TREE', 'INVALID_SYNTAX_TREE']);
  });
  it('rejects child syntax ranges that escape their parent node', () => {
    const tree: JavaSyntaxNode = {
      kind: 'compilationUnit', range: range(0, source.content.length), children: [
        { kind: 'classDeclaration', name: 'PaymentController', range: range(10, 30), children: [
          { kind: 'fieldDeclaration', name: 'service', type: 'PaymentService', range: range(9, 18) },
        ] },
      ],
    };
    const result = parseJavaSource(source, backend(tree));
    expect(result.diagnostics[0]).toMatchObject({
      code: 'INVALID_SYNTAX_TREE',
      path: source.path,
    });
    expect(result.declarations.map(item => item.name)).toEqual(['PaymentController']);
  });

});
