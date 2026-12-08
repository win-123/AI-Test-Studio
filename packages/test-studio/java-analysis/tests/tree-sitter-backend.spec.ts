import { describe, expect, it } from 'vitest';
import type { TreeSitterJavaNode, TreeSitterJavaParser } from '../src/tree-sitter-backend.js';
import { createTreeSitterJavaBackend } from '../src/tree-sitter-backend.js';
import { parseJavaSource } from '../src/parser.js';

function node(
  type: string,
  text: string,
  startIndex: number,
  endIndex: number,
  namedChildren: TreeSitterJavaNode[] = [],
  fields: Record<string, TreeSitterJavaNode | null> = {},
  hasError = false,
): TreeSitterJavaNode {
  return {
    type, text, startIndex, endIndex,
    startPosition: { row: 0, column: startIndex },
    endPosition: { row: 0, column: endIndex },
    namedChildren, hasError,
    childForFieldName: name => fields[name] ?? null,
  };
}

function parser(rootNode: TreeSitterJavaNode): TreeSitterJavaParser {
  return { parse: () => ({ rootNode }) };
}

describe('Tree-sitter Java backend mapping', () => {
  it('maps package, imports, declarations and call sites', () => {
    const sourceText = 'package com.acme; class Pay { void run() { svc.charge(id); new Request(id); } }'.padEnd(103, ' ');
    const pkg = node('package_declaration', 'package com.acme;', 0, 17);
    const imported = node('import_declaration', 'import static java.util.Collections.*;', 18, 56);
    const methodName = node('identifier', 'run', 62, 65);
    const returnType = node('void_type', 'void', 57, 61);
    const parameterList = node('formal_parameters', '()', 65, 67);
    const receiver = node('identifier', 'svc', 70, 73);
    const callName = node('identifier', 'charge', 74, 80);
    const args = node('argument_list', '(id)', 80, 84, [node('identifier', 'id', 81, 83)]);
    const call = node('method_invocation', 'svc.charge(id)', 70, 84, [receiver, callName, args], {
      object: receiver, name: callName, arguments: args,
    });
    const createdType = node('type_identifier', 'Request', 89, 96);
    const createdArgs = node('argument_list', '(id)', 96, 100, [node('identifier', 'id', 97, 99)]);
    const creation = node('object_creation_expression', 'new Request(id)', 85, 100, [createdType, createdArgs], {
      type: createdType, arguments: createdArgs,
    });
    const body = node('block', '{ svc.charge(id); new Request(id); }', 68, 102, [call, creation]);
    const method = node('method_declaration', 'void run() { ... }', 57, 102, [returnType, methodName, parameterList, body], {
      name: methodName, type: returnType, parameters: parameterList,
    });
    const className = node('identifier', 'Pay', 25, 28);
    const classBody = node('class_body', '{ ... }', 29, 103, [method]);
    const klass = node('class_declaration', 'class Pay { ... }', 19, 103, [className, classBody], {
      name: className, body: classBody,
    });
    const root = node('program', sourceText, 0, sourceText.length, [pkg, imported, klass]);
    const result = parseJavaSource({
      path: 'src/Pay.java', content: sourceText, byteLength: Buffer.byteLength(sourceText),
    }, createTreeSitterJavaBackend(parser(root)));

    expect(result.packageName).toBe('com.acme');
    expect(result.imports).toMatchObject([{ name: 'java.util.Collections.*', isStatic: true, isWildcard: true }]);
    expect(result.declarations.map(item => item.qualifiedName)).toEqual(['com.acme.Pay', 'com.acme.Pay.run']);
    expect(result.callSites).toHaveLength(2);
    expect(result.callSites[0]).toMatchObject({
      kind: 'methodInvocation', name: 'charge', receiver: 'svc', argumentCount: 1,
      callerDeclarationId: result.declarations[1]?.id,
    });
    expect(result.callSites[1]).toMatchObject({
      kind: 'objectCreationExpression', name: 'Request', argumentCount: 1,
      callerDeclarationId: result.declarations[1]?.id,
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('rejects an unexpected root and grammar-recovered syntax errors', () => {
    const wrongRoot = node('compilation_unit', '', 0, 0);
    expect(() => createTreeSitterJavaBackend(parser(wrongRoot)).parse('', 'src/A.java')).toThrow(/Unexpected Java grammar root/);
    const recovered = node('program', 'class A {', 0, 9, [], {}, true);
    expect(() => createTreeSitterJavaBackend(parser(recovered)).parse('class A {', 'src/A.java')).toThrow(/syntax errors/);
  });

  it('expands multi-variable fields into separate declarations', () => {
    const nameA = node('identifier', 'first', 10, 15);
    const nameB = node('identifier', 'second', 17, 23);
    const varA = node('variable_declarator', 'first = 1', 10, 19, [nameA], { name: nameA });
    const varB = node('variable_declarator', 'second = 2', 20, 30, [nameB], { name: nameB });
    const type = node('type_identifier', 'int', 6, 9);
    const fieldDecl = node('field_declaration', 'int first = 1, second = 2;', 6, 31, [type, varA, varB], { type });
    const klassName = node('identifier', 'A', 0, 1);
    const klass = node('class_declaration', 'class A { ... }', 0, 31, [klassName, fieldDecl], { name: klassName });
    const sourceText = 'class A { int first = 1, second = 2; }';
    const root = node('program', sourceText, 0, sourceText.length, [klass]);
    const result = parseJavaSource({
      path: 'src/A.java', content: sourceText, byteLength: Buffer.byteLength(sourceText),
    }, createTreeSitterJavaBackend(parser(root)));
    expect(result.declarations.filter(item => item.kind === 'fieldDeclaration').map(item => item.name))
      .toEqual(['first', 'second']);
  });
});
