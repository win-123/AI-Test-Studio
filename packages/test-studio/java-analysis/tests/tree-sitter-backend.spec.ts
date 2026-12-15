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
  it('carries the enclosing local declaration type onto its variable declarator fact', () => {
    const sourceText = 'class Sample { void run() { OrderService service = new OrderService(); } }'
    const at = (value: string, from = 0): number => {
      const index = sourceText.indexOf(value, from)
      if (index < 0) throw new Error('Missing fixture text: ' + value)
      return index
    }
    const methodStart = at('void run()')
    const bodyStart = at('{', methodStart)
    const declaratorStart = at('service =')
    const creationStart = at('new OrderService()')
    const typeStart = at('OrderService')
    const localType = node('type_identifier', 'OrderService', typeStart, typeStart + 12)
    const variableName = node('identifier', 'service', declaratorStart, declaratorStart + 7)
    const createdTypeStart = creationStart + 4
    const createdType = node('type_identifier', 'OrderService', createdTypeStart, createdTypeStart + 12)
    const creation = node('object_creation_expression', 'new OrderService()', creationStart,
      creationStart + 'new OrderService()'.length, [createdType], { type: createdType })
    const declaratorText = 'service = new OrderService()'
    const declarator = node('variable_declarator', declaratorText, declaratorStart,
      declaratorStart + declaratorText.length, [variableName, creation], { name: variableName })
    const localEnd = declaratorStart + declaratorText.length
    const local = node('local_variable_declaration', sourceText.slice(typeStart, localEnd),
      typeStart, localEnd, [localType, declarator], { type: localType })
    const body = node('block', sourceText.slice(bodyStart, sourceText.lastIndexOf('}')),
      bodyStart, sourceText.lastIndexOf('}'), [local])
    const methodNameStart = at('run')
    const methodName = node('identifier', 'run', methodNameStart, methodNameStart + 3)
    const returnType = node('void_type', 'void', methodStart, methodStart + 4)
    const method = node('method_declaration', sourceText.slice(methodStart, sourceText.lastIndexOf('}')),
      methodStart, sourceText.lastIndexOf('}'), [returnType, methodName, body],
      { name: methodName, type: returnType, body })
    const root = node('program', sourceText, 0, sourceText.length, [method])
    const parsed = parseJavaSource({
      path: 'Sample.java', content: sourceText, byteLength: new TextEncoder().encode(sourceText).length,
    }, createTreeSitterJavaBackend(parser(root)))
    expect(parsed.diagnostics, JSON.stringify(parsed.diagnostics)).toEqual([])
    expect(parsed.dataFlowFacts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'variable-declaration', expression: declaratorText, declaredType: 'OrderService',
      }),
    ]))
    expect(parsed.callSites).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'objectCreationExpression', name: 'OrderService' }),
    ]))
  })

  it('does not treat a missing formal-parameters CST field as a confirmed zero-argument method', () => {
    const sourceText = 'class A { void run() {} }'
    const className = node('identifier', 'A', 6, 7)
    const methodName = node('identifier', 'run', 15, 18)
    const returnType = node('void_type', 'void', 10, 14)
    const body = node('block', '{}', 21, 23)
    const method = node('method_declaration', 'void run() {}', 10, 23,
      [returnType, methodName, body], { name: methodName, type: returnType, body })
    const classBody = node('class_body', '{ void run() {} }', 8, 25, [method])
    const klass = node('class_declaration', sourceText, 0, sourceText.length,
      [className, classBody], { name: className, body: classBody })
    const parsed = parseJavaSource({
      path: 'A.java', content: sourceText, byteLength: new TextEncoder().encode(sourceText).length,
    }, createTreeSitterJavaBackend(parser(node('program', sourceText, 0, sourceText.length, [klass]))))
    expect(parsed.declarations.find(item => item.name === 'run')).toMatchObject({
      parameterTypes: [], parameterTypesComplete: false,
    })
  })

  it('maps package, imports, declarations and call sites', () => {
    const sourceText = 'package com.acme; import static java.util.Collections.*; class Pay extends BasePay implements Payable { String run(String id, Request request) { String normalized = id.trim(); normalized = request.id(); return normalized; svc.charge(/* note */ id); new Request(id); } }';
    const at = (fragment: string, from = 0): number => {
      const value = sourceText.indexOf(fragment, from);
      if (value < 0) throw new Error(`Fixture text not found: ${fragment}`);
      return value;
    };
    const packageStart = at('package com.acme;');
    const importStart = at('import static');
    const classStart = at('class Pay');
    const methodStart = at('String run(');
    const bodyStart = at('{', methodStart);
    const callStart = at('svc.charge(/* note */ id)');
    const creationStart = at('new Request(id)');
    const classEnd = sourceText.length;
    const pkg = node('package_declaration', 'package com.acme;', packageStart, packageStart + 'package com.acme;'.length);
    const importText = 'import static java.util.Collections.*;';
    const imported = node('import_declaration', importText, importStart, importStart + importText.length);
    const methodName = node('identifier', 'run', at('run', methodStart), at('run', methodStart) + 3);
    const returnType = node('type_identifier', 'String', methodStart, methodStart + 'String'.length);
    const parameterStart = at('(String id, Request request)', methodStart);
    const parameterList = node('formal_parameters', '(String id, Request request)', parameterStart, parameterStart + '(String id, Request request)'.length);
    const receiver = node('identifier', 'svc', callStart, callStart + 3);
    const callName = node('identifier', 'charge', callStart + 4, callStart + 10);
    const argsStart = callStart + 'svc.charge'.length;
    const commentStart = at('/* note */', argsStart);
    const argumentStart = at('id', commentStart);
    const argsEnd = argumentStart + 2;
    const args = node('argument_list', sourceText.slice(argsStart, argsEnd + 1), argsStart, argsEnd + 1, [
      node('block_comment', '/* note */', commentStart, commentStart + '/* note */'.length),
      node('identifier', 'id', argumentStart, argsEnd),
    ]);
    const callText = 'svc.charge(/* note */ id)';
    const call = node('method_invocation', callText, callStart, callStart + callText.length,
      [receiver, callName, args], { object: receiver, name: callName, arguments: args });
    const createdTypeStart = creationStart + 'new '.length;
    const createdType = node('type_identifier', 'Request', createdTypeStart, createdTypeStart + 7);
    const createdArgsStart = createdTypeStart + 7;
    const createdArgs = node('argument_list', '(id)', createdArgsStart, createdArgsStart + 4, [
      node('identifier', 'id', createdArgsStart + 1, createdArgsStart + 3),
    ]);
    const creation = node('object_creation_expression', 'new Request(id)', creationStart,
      creationStart + 'new Request(id)'.length, [createdType, createdArgs],
      { type: createdType, arguments: createdArgs });
    const variableDeclaratorStart = at('normalized = id.trim()', bodyStart);
    const variableDeclaratorText = 'normalized = id.trim()';
    const variableDeclarator = node('variable_declarator', variableDeclaratorText, variableDeclaratorStart, variableDeclaratorStart + variableDeclaratorText.length);
    const assignmentText = 'normalized = request.id()';
    const assignmentStart = at(assignmentText, variableDeclaratorStart + variableDeclaratorText.length);
    const assignment = node('assignment_expression', assignmentText, assignmentStart, assignmentStart + assignmentText.length);
    const returnText = 'return normalized;';
    const returnStart = at(returnText, assignmentStart + assignmentText.length);
    const returnStatement = node('return_statement', returnText, returnStart, returnStart + returnText.length);
    const body = node('block', sourceText.slice(bodyStart, classEnd - 1), bodyStart, classEnd - 1, [call, creation, variableDeclarator, assignment, returnStatement]);
    const method = node('method_declaration', sourceText.slice(methodStart, classEnd - 1), methodStart, classEnd - 1,
      [returnType, methodName, parameterList, body], { name: methodName, type: returnType, parameters: parameterList });
    const baseTypeStart = at('BasePay', classStart);
    const baseType = node('type_identifier', 'BasePay', baseTypeStart, baseTypeStart + 'BasePay'.length);
    const superclassStart = at('extends BasePay', classStart);
    const superclass = node('superclass', 'extends BasePay', superclassStart, baseTypeStart + 'BasePay'.length, [baseType]);
    const contractTypeStart = at('Payable', classStart);
    const contractType = node('type_identifier', 'Payable', contractTypeStart, contractTypeStart + 'Payable'.length);
    const interfacesList = node('type_list', 'Payable', contractTypeStart, contractTypeStart + 'Payable'.length, [contractType]);
    const interfacesStart = at('implements Payable', classStart);
    const interfaces = node('super_interfaces', 'implements Payable', interfacesStart, contractTypeStart + 'Payable'.length, [interfacesList]);
    const classNameStart = classStart + 'class '.length;
    const className = node('identifier', 'Pay', classNameStart, classNameStart + 3);
    const classBodyStart = at('{', classStart);
    const classBody = node('class_body', sourceText.slice(classBodyStart), classBodyStart, classEnd, [method]);
    const klass = node('class_declaration', sourceText.slice(classStart), classStart, classEnd,
      [className, superclass, interfaces, classBody], { name: className, body: classBody, superclass, interfaces });
    const root = node('program', sourceText, 0, sourceText.length, [pkg, imported, klass]);
    const result = parseJavaSource({
      path: 'src/Pay.java', content: sourceText, byteLength: Buffer.byteLength(sourceText),
    }, createTreeSitterJavaBackend(parser(root)));

    expect(result.diagnostics, JSON.stringify(result.diagnostics)).toEqual([]);
    expect(result.packageName).toBe('com.acme');
    expect(result.imports).toMatchObject([{ name: 'java.util.Collections.*', isStatic: true, isWildcard: true }]);
    expect(result.declarations.map(item => item.qualifiedName)).toEqual(['com.acme.Pay', 'com.acme.Pay.run']);
    expect(result.declarations[0]).toMatchObject({
      superClass: 'BasePay', interfaces: ['Payable'], superTypes: ['BasePay', 'Payable'],
    });
    expect(result.callSites).toHaveLength(2);
    expect(result.callSites[0]).toMatchObject({
      kind: 'methodInvocation', name: 'charge', receiver: 'svc', argumentCount: 1, argumentTypes: [null], argumentExpressions: ['id'],
      callerDeclarationId: result.declarations[1]?.id,
      nameRange: { startOffset: sourceText.indexOf('charge'), endOffset: sourceText.indexOf('charge') + 'charge'.length, startLine: 1, endLine: 1 },
    });
    expect(result.callSites[1]).toMatchObject({
      kind: 'objectCreationExpression', name: 'Request', argumentCount: 1,
      callerDeclarationId: result.declarations[1]?.id,
    });
    expect(result.dataFlowFacts).toMatchObject([
      { kind: 'variable-declaration', syntaxType: 'variable_declarator', expression: 'normalized = id.trim()', declarationId: result.declarations[1]?.id },
      { kind: 'assignment', syntaxType: 'assignment_expression', expression: 'normalized = request.id()', declarationId: result.declarations[1]?.id },
      { kind: 'return', syntaxType: 'return_statement', expression: 'return normalized;', declarationId: result.declarations[1]?.id },
    ]);
    expect(result.diagnostics).toEqual([]);
  });

  it('maps constructor parameter names and types from formal parameter nodes', () => {
    const sourceText = 'package com.acme; class Pay { Pay(@Inject Gateway gateway, int retries) {} }';
    const classStart = sourceText.indexOf('class Pay');
    const className = node('identifier', 'Pay', classStart + 6, classStart + 9);
    const ctorStart = sourceText.indexOf('Pay(', classStart + 9);
    const ctorName = node('identifier', 'Pay', ctorStart, ctorStart + 3);
    const annotationStart = sourceText.indexOf('@Inject', ctorStart);
    const annotation = node('marker_annotation', '@Inject', annotationStart, annotationStart + 7);
    const modifiers = node('modifiers', '@Inject', annotationStart, annotationStart + 7, [annotation]);
    const gatewayTypeStart = sourceText.indexOf('Gateway', ctorStart);
    const gatewayType = node('type_identifier', 'Gateway', gatewayTypeStart, gatewayTypeStart + 7);
    const gatewayNameStart = sourceText.indexOf('gateway', gatewayTypeStart);
    const gatewayName = node('identifier', 'gateway', gatewayNameStart, gatewayNameStart + 7);
    const gatewayParam = node('formal_parameter', 'Gateway gateway', gatewayTypeStart, gatewayNameStart + 7,
      [modifiers, gatewayType, gatewayName], { type: gatewayType, name: gatewayName });
    const intStart = sourceText.indexOf('int retries', gatewayNameStart);
    const intType = node('integral_type', 'int', intStart, intStart + 3);
    const retriesStart = intStart + 4;
    const retriesName = node('identifier', 'retries', retriesStart, retriesStart + 7);
    const retriesParam = node('formal_parameter', 'int retries', intStart, retriesStart + 7,
      [intType, retriesName], { type: intType, name: retriesName });
    const parameters = node('formal_parameters', '(Gateway gateway, int retries)',
      ctorStart + 3, retriesStart + 8, [gatewayParam, retriesParam]);
    const bodyStart = sourceText.indexOf('{}', retriesStart);
    const body = node('constructor_body', '{}', bodyStart, bodyStart + 2);
    const constructor = node('constructor_declaration', sourceText.slice(ctorStart, bodyStart + 2),
      ctorStart, bodyStart + 2, [ctorName, parameters, body], { name: ctorName, parameters });
    const classBodyStart = sourceText.indexOf('{', classStart);
    const classBody = node('class_body', sourceText.slice(classBodyStart), classBodyStart, sourceText.length, [constructor]);
    const klass = node('class_declaration', sourceText.slice(classStart), classStart, sourceText.length,
      [className, classBody], { name: className, body: classBody });
    const packageNode = node('package_declaration', 'package com.acme;', 0, 17);
    const root = node('program', sourceText, 0, sourceText.length, [packageNode, klass]);
    const result = parseJavaSource({
      path: 'src/Pay.java', content: sourceText, byteLength: Buffer.byteLength(sourceText),
    }, createTreeSitterJavaBackend(parser(root)));
    expect(result.declarations.find(item => item.kind === 'constructorDeclaration')).toMatchObject({
      signature: 'Pay(Gateway,int)', parameterNames: ['gateway', 'retries'],
      parameterAnnotations: [['@Inject'], []],
    });
    expect(result.diagnostics).toEqual([]);
  });

  it('maps interface extends clauses to interface relations, not superclass', () => {
    const sourceText = 'interface Combined extends Readable, Writable {}';
    const name = node('identifier', 'Combined', 10, 18);
    const first = node('type_identifier', 'Readable', 27, 35);
    const second = node('type_identifier', 'Writable', 37, 45);
    const list = node('type_list', 'Readable, Writable', 27, 45, [first, second]);
    const extendsClause = node('extends_interfaces', 'extends Readable, Writable', 19, 45, [list]);
    const body = node('interface_body', '{}', 46, 48);
    const declaration = node('interface_declaration', sourceText, 0, sourceText.length,
      [name, extendsClause, body], { name, body });
    const root = node('program', sourceText, 0, sourceText.length, [declaration]);
    const result = parseJavaSource({
      path: 'src/Combined.java', content: sourceText, byteLength: Buffer.byteLength(sourceText),
    }, createTreeSitterJavaBackend(parser(root)));
    expect(result.declarations[0]).toMatchObject({
      kind: 'interfaceDeclaration', interfaces: ['Readable', 'Writable'],
      superTypes: ['Readable', 'Writable'],
    });
    expect(result.declarations[0]?.superClass).toBeUndefined();
    expect(result.diagnostics).toEqual([]);
  });

  it('converts Tree-sitter UTF-8 byte offsets into JavaScript UTF-16 offsets', () => {
    const prefix = '// 注释🙂 ';
    const sourceText = `${prefix}class A {}`;
    const byteStart = new TextEncoder().encode(prefix).byteLength;
    const byteLength = new TextEncoder().encode(sourceText).byteLength;
    const className = node('identifier', 'A', byteStart + 6, byteStart + 7);
    const klass = node('class_declaration', 'class A {}', byteStart, byteLength, [className], { name: className });
    const root = node('program', sourceText, 0, byteLength, [klass]);
    const result = parseJavaSource({
      path: 'src/Unicode.java', content: sourceText, byteLength,
    }, createTreeSitterJavaBackend(parser(root)));

    expect(result.declarations[0]?.range.startOffset).toBe(prefix.length);
    expect(result.declarations[0]?.range.endOffset).toBe(sourceText.length);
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
  it('releases the Tree-sitter tree after successful mapping', () => {
    let deleted = 0;
    const root = node('program', '', 0, 0);
    const backend = createTreeSitterJavaBackend({
      parse: () => ({ rootNode: root, delete: () => { deleted += 1; } }),
    });
    expect(backend.parse('', 'src/Empty.java').kind).toBe('compilationUnit');
    expect(deleted).toBe(1);
  });

  it('releases the Tree-sitter tree when mapping rejects invalid syntax', () => {
    let deleted = 0;
    const root = node('compilation_unit', '', 0, 0);
    const backend = createTreeSitterJavaBackend({
      parse: () => ({ rootNode: root, delete: () => { deleted += 1; } }),
    });
    expect(() => backend.parse('', 'src/Invalid.java')).toThrow(/Unexpected Java grammar root/);
    expect(deleted).toBe(1);
  });

});


  it('preserves full annotation expressions while retaining normalized annotation names', () => {
    const sourceText = '@RequestMapping("/api") class Controller {}'
    const annotationText = '@RequestMapping("/api")'
    const annotationNameStart = sourceText.indexOf('RequestMapping')
    const annotationName = node('identifier', 'RequestMapping', annotationNameStart, annotationNameStart + 'RequestMapping'.length)
    const annotation = node('annotation', annotationText, 0, annotationText.length, [annotationName], { name: annotationName })
    const modifiers = node('modifiers', annotationText, 0, annotationText.length, [annotation])
    const classNameStart = sourceText.indexOf('Controller')
    const className = node('identifier', 'Controller', classNameStart, classNameStart + 'Controller'.length)
    const bodyStart = sourceText.indexOf('{}')
    const body = node('class_body', '{}', bodyStart, bodyStart + 2)
    const klass = node('class_declaration', sourceText, 0, sourceText.length,
      [modifiers, className, body], { name: className, body })
    const root = node('program', sourceText, 0, sourceText.length, [klass])
    const result = parseJavaSource({
      path: 'src/Controller.java', content: sourceText, byteLength: Buffer.byteLength(sourceText),
    }, createTreeSitterJavaBackend(parser(root)))
    expect(result.declarations[0]).toMatchObject({
      annotations: ['RequestMapping'],
      annotationSources: ['@RequestMapping("/api")'],
    })
    expect(result.diagnostics).toEqual([])
  })


describe('Tree-sitter Java field access facts', () => {
  it('preserves field_access nodes as method-scoped data flow facts', () => {
    const sourceText = 'class A { void update() { this.status = next; } }'
    const at = (value: string, from = 0) => {
      const index = sourceText.indexOf(value, from)
      if (index < 0) throw new Error('Fixture text not found: ' + value)
      return index
    }
    const className = node('identifier', 'A', at('A'), at('A') + 1)
    const methodName = node('identifier', 'update', at('update'), at('update') + 6)
    const returnType = node('void_type', 'void', at('void'), at('void') + 4)
    const parameters = node('formal_parameters', '()', at('()'), at('()') + 2)
    const fieldText = 'this.status'
    const fieldStart = at(fieldText)
    const fieldNameStart = fieldStart + 'this.'.length
    const fieldName = node('identifier', 'status', fieldNameStart, fieldNameStart + 'status'.length)
    const field = node('field_access', fieldText, fieldStart, fieldStart + fieldText.length, [fieldName])
    const assignmentText = 'this.status = next'
    const assignmentStart = at(assignmentText)
    const assignment = node('assignment_expression', assignmentText, assignmentStart,
      assignmentStart + assignmentText.length, [field])
    const bodyStart = at('{', at('update'))
    const bodyEnd = sourceText.lastIndexOf('}')
    const body = node('block', sourceText.slice(bodyStart, bodyEnd + 1), bodyStart, bodyEnd + 1, [assignment])
    const method = node('method_declaration', sourceText.slice(at('void'), bodyEnd + 1),
      at('void'), bodyEnd + 1, [returnType, methodName, parameters, body],
      { name: methodName, type: returnType, parameters })
    const classBodyStart = sourceText.indexOf('{')
    const classBody = node('class_body', sourceText.slice(classBodyStart), classBodyStart,
      sourceText.length, [method])
    const klass = node('class_declaration', sourceText, 0, sourceText.length,
      [className, classBody], { name: className, body: classBody })
    const result = parseJavaSource({
      path: 'src/A.java', content: sourceText, byteLength: Buffer.byteLength(sourceText),
    }, createTreeSitterJavaBackend(parser(node('program', sourceText, 0, sourceText.length, [klass]))))
    expect(result.diagnostics, JSON.stringify(result.diagnostics)).toEqual([])
    expect(result.dataFlowFacts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kind: 'field-access', syntaxType: 'field_access', expression: 'this.status',
        declarationId: result.declarations.find(item => item.name === 'update')?.id,
      }),
      expect.objectContaining({
        kind: 'assignment', syntaxType: 'assignment_expression', expression: 'this.status = next',
      }),
      expect.objectContaining({
        kind: 'identifier-candidate', syntaxType: 'identifier', expression: 'status',
      }),
    ]))
    expect(result.dataFlowFacts).not.toContain(expect.objectContaining({
      syntaxType: 'identifier', expression: 'update',
    }))
  })
})


describe('Tree-sitter anonymous Java class ownership', () => {
  it('does not attach anonymous class methods to the enclosing source type', () => {
    const sourceText = 'class Outer { Object create() { return new Runnable() { public void run() { work(); } }; } }'
    const at = (value: string, from = 0) => {
      const index = sourceText.indexOf(value, from)
      if (index < 0) throw new Error('Missing fixture text: ' + value)
      return index
    }
    const outerName = node('identifier', 'Outer', at('Outer'), at('Outer') + 5)
    const createName = node('identifier', 'create', at('create'), at('create') + 6)
    const returnType = node('type_identifier', 'Object', at('Object'), at('Object') + 6)
    const createParams = node('formal_parameters', '()', at('()', at('create')), at('()', at('create')) + 2)
    const runnableType = node('type_identifier', 'Runnable', at('Runnable'), at('Runnable') + 8)
    const runName = node('identifier', 'run', at('run'), at('run') + 3)
    const voidType = node('void_type', 'void', at('void'), at('void') + 4)
    const runParams = node('formal_parameters', '()', at('()', at('run')), at('()', at('run')) + 2)
    const invocationName = node('identifier', 'work', at('work'), at('work') + 4)
    const invocationArgs = node('argument_list', '()', at('()', at('work')), at('()', at('work')) + 2)
    const invocation = node('method_invocation', 'work()', at('work'), at('work') + 6,
      [invocationName, invocationArgs], { name: invocationName, arguments: invocationArgs })
    const runBody = node('block', '{ work(); }', at('{', at('run')), sourceText.indexOf('}', at('run')) + 1, [invocation])
    const runMethod = node('method_declaration', sourceText.slice(at('public'), runBody.endIndex),
      at('public'), runBody.endIndex, [voidType, runName, runParams, runBody],
      { name: runName, type: voidType, parameters: runParams, body: runBody })
    const anonymousBodyStart = at('{', at('Runnable'))
    const anonymousBodyEnd = sourceText.indexOf('};', anonymousBodyStart) + 1
    const anonymousBody = node('class_body', sourceText.slice(anonymousBodyStart, anonymousBodyEnd),
      anonymousBodyStart, anonymousBodyEnd, [runMethod])
    const creationStart = at('new Runnable')
    const creationEnd = anonymousBodyEnd
    const creation = node('object_creation_expression', sourceText.slice(creationStart, creationEnd),
      creationStart, creationEnd, [runnableType, anonymousBody], { type: runnableType })
    const returnStart = at('return')
    const returnStatement = node('return_statement', sourceText.slice(returnStart, creationEnd),
      returnStart, creationEnd, [creation])
    const createBodyStart = at('{', at('create'))
    const createBody = node('block', sourceText.slice(createBodyStart, sourceText.indexOf('}', anonymousBodyEnd) + 1),
      createBodyStart, sourceText.indexOf('}', anonymousBodyEnd) + 1, [returnStatement])
    const createMethod = node('method_declaration', sourceText.slice(at('Object'), createBody.endIndex),
      at('Object'), createBody.endIndex, [returnType, createName, createParams, createBody],
      { name: createName, type: returnType, parameters: createParams, body: createBody })
    const outerBodyStart = sourceText.indexOf('{')
    const outerBody = node('class_body', sourceText.slice(outerBodyStart), outerBodyStart,
      sourceText.length, [createMethod])
    const outer = node('class_declaration', sourceText, 0, sourceText.length,
      [outerName, outerBody], { name: outerName, body: outerBody })
    const parsed = parseJavaSource({ path: 'src/Outer.java', content: sourceText,
      byteLength: Buffer.byteLength(sourceText) }, createTreeSitterJavaBackend(parser(
      node('program', sourceText, 0, sourceText.length, [outer]))))
    expect(parsed.diagnostics).toEqual([])
    expect(parsed.declarations.map(item => item.name)).toEqual(['Outer', 'create'])
    expect(parsed.callSites).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'work', callerDeclarationId: null }),
    ]))
  })
})


describe('Tree-sitter Java nested and local type ownership', () => {
  it('preserves interface member type owner identity and qualified name', () => {
    const sourceText = 'interface Contract { class Payload {} }'
    const nameAt = sourceText.indexOf('Contract')
    const nestedAt = sourceText.indexOf('Payload')
    const outerName = node('identifier', 'Contract', nameAt, nameAt + 8)
    const nestedName = node('identifier', 'Payload', nestedAt, nestedAt + 7)
    const nestedBodyAt = sourceText.indexOf('{}', nestedAt)
    const nestedBody = node('class_body', '{}', nestedBodyAt, nestedBodyAt + 2)
    const nestedType = node('class_declaration', sourceText.slice(nestedAt, nestedBodyAt + 2), nestedAt, nestedBodyAt + 2,
      [nestedName, nestedBody], { name: nestedName, body: nestedBody })
    const interfaceBodyAt = sourceText.indexOf('{')
    const interfaceBody = node('interface_body', sourceText.slice(interfaceBodyAt), interfaceBodyAt, sourceText.length, [nestedType])
    const contract = node('interface_declaration', sourceText, 0, sourceText.length,
      [outerName, interfaceBody], { name: outerName, body: interfaceBody })
    const parsed = parseJavaSource({ path: 'src/Contract.java', content: sourceText,
      byteLength: Buffer.byteLength(sourceText) }, createTreeSitterJavaBackend(parser(
      node('program', sourceText, 0, sourceText.length, [contract]))))
    expect(parsed.diagnostics).toEqual([])
    const outer = parsed.declarations.find(item => item.name === 'Contract')
    const nested = parsed.declarations.find(item => item.name === 'Payload')
    expect(outer).toBeDefined()
    expect(nested).toMatchObject({ qualifiedName: 'Contract.Payload', ownerId: outer?.id })
    expect(nested?.range).toMatchObject({ startOffset: nestedAt, endOffset: nestedBodyAt + 2 })
  })
})


describe('Tree-sitter Java local type ownership', () => {
  it('retains local class source range inside its enclosing executable', () => {
    const sourceText = 'class Outer { void build() { class Local {} } }'
    const at = (value: string, from = 0) => {
      const index = sourceText.indexOf(value, from)
      if (index < 0) throw new Error('Missing fixture text: ' + value)
      return index
    }
    const outerName = node('identifier', 'Outer', at('Outer'), at('Outer') + 5)
    const methodName = node('identifier', 'build', at('build'), at('build') + 5)
    const voidType = node('void_type', 'void', at('void'), at('void') + 4)
    const parameters = node('formal_parameters', '()', at('()', at('build')), at('()', at('build')) + 2)
    const localName = node('identifier', 'Local', at('Local'), at('Local') + 5)
    const localBodyAt = at('{}', at('Local'))
    const localBody = node('class_body', '{}', localBodyAt, localBodyAt + 2)
    const localType = node('class_declaration', sourceText.slice(at('class Local'), localBodyAt + 2),
      at('class Local'), localBodyAt + 2, [localName, localBody], { name: localName, body: localBody })
    const methodBodyAt = at('{', at('build'))
    const methodBodyEnd = sourceText.indexOf('}', localBodyAt) + 1
    const methodBody = node('block', sourceText.slice(methodBodyAt, methodBodyEnd), methodBodyAt, methodBodyEnd, [localType])
    const method = node('method_declaration', sourceText.slice(at('void'), methodBodyEnd), at('void'), methodBodyEnd,
      [voidType, methodName, parameters, methodBody], { name: methodName, type: voidType, parameters, body: methodBody })
    const outerBodyAt = sourceText.indexOf('{')
    const outerBody = node('class_body', sourceText.slice(outerBodyAt), outerBodyAt, sourceText.length, [method])
    const outer = node('class_declaration', sourceText, 0, sourceText.length,
      [outerName, outerBody], { name: outerName, body: outerBody })
    const parsed = parseJavaSource({ path: 'src/Outer.java', content: sourceText,
      byteLength: Buffer.byteLength(sourceText) }, createTreeSitterJavaBackend(parser(
      node('program', sourceText, 0, sourceText.length, [outer]))))
    expect(parsed.diagnostics).toEqual([])
    const outerDeclaration = parsed.declarations.find(item => item.name === 'Outer')
    const methodDeclaration = parsed.declarations.find(item => item.name === 'build')
    const localDeclaration = parsed.declarations.find(item => item.name === 'Local')
    expect(localDeclaration).toMatchObject({ qualifiedName: 'Outer.Local', ownerId: outerDeclaration?.id })
    expect(localDeclaration?.range.startOffset).toBeGreaterThan(methodDeclaration?.range.startOffset ?? -1)
    expect(localDeclaration?.range.endOffset).toBeLessThanOrEqual(methodDeclaration?.range.endOffset ?? -1)
  })
})

describe('Anonymous class constructor call ownership', () => {
  it('keeps constructor calls inside anonymous bodies unowned by the enclosing method', () => {
    const sourceText = 'class Outer { Object create() { return new Runnable() { public void run() { new Helper(); } }; } }'
    const at = (value: string, from = 0) => { const index = sourceText.indexOf(value, from); if (index < 0) throw new Error('Missing fixture text: ' + value); return index }
    const outerName = node('identifier', 'Outer', at('Outer'), at('Outer') + 5)
    const createName = node('identifier', 'create', at('create'), at('create') + 6)
    const returnType = node('type_identifier', 'Object', at('Object'), at('Object') + 6)
    const createParams = node('formal_parameters', '()', at('()', at('create')), at('()', at('create')) + 2)
    const runnableType = node('type_identifier', 'Runnable', at('Runnable'), at('Runnable') + 8)
    const runName = node('identifier', 'run', at('run'), at('run') + 3)
    const voidType = node('void_type', 'void', at('void'), at('void') + 4)
    const runParams = node('formal_parameters', '()', at('()', at('run')), at('()', at('run')) + 2)
    const helperType = node('type_identifier', 'Helper', at('Helper'), at('Helper') + 6)
    const helperArgsAt = at('()', at('Helper'))
    const helperArgs = node('argument_list', '()', helperArgsAt, helperArgsAt + 2)
    const helperCreationAt = at('new Helper')
    const helperCreation = node('object_creation_expression', 'new Helper()', helperCreationAt, helperCreationAt + 12, [helperType, helperArgs], { type: helperType, arguments: helperArgs })
    const runBodyAt = at('{', at('run'))
    const runBodyEnd = sourceText.indexOf('}', helperCreationAt) + 1
    const runBody = node('block', sourceText.slice(runBodyAt, runBodyEnd), runBodyAt, runBodyEnd, [helperCreation])
    const runMethod = node('method_declaration', sourceText.slice(at('public'), runBodyEnd), at('public'), runBodyEnd,
      [voidType, runName, runParams, runBody], { name: runName, type: voidType, parameters: runParams, body: runBody })
    const anonymousBodyAt = at('{', at('Runnable'))
    const anonymousBodyEnd = sourceText.indexOf('};', anonymousBodyAt) + 1
    const anonymousBody = node('class_body', sourceText.slice(anonymousBodyAt, anonymousBodyEnd), anonymousBodyAt, anonymousBodyEnd, [runMethod])
    const creationAt = at('new Runnable')
    const creation = node('object_creation_expression', sourceText.slice(creationAt, anonymousBodyEnd), creationAt, anonymousBodyEnd, [runnableType, anonymousBody], { type: runnableType })
    const returnAt = at('return')
    const returned = node('return_statement', sourceText.slice(returnAt, anonymousBodyEnd), returnAt, anonymousBodyEnd, [creation])
    const createBodyAt = at('{', at('create'))
    const createBodyEnd = sourceText.lastIndexOf('}')
    const createBody = node('block', sourceText.slice(createBodyAt, createBodyEnd + 1), createBodyAt, createBodyEnd + 1, [returned])
    const createMethod = node('method_declaration', sourceText.slice(at('Object'), createBodyEnd + 1), at('Object'), createBodyEnd + 1,
      [returnType, createName, createParams, createBody], { name: createName, type: returnType, parameters: createParams, body: createBody })
    const outerBodyAt = sourceText.indexOf('{')
    const outerBody = node('class_body', sourceText.slice(outerBodyAt), outerBodyAt, sourceText.length, [createMethod])
    const outer = node('class_declaration', sourceText, 0, sourceText.length, [outerName, outerBody], { name: outerName, body: outerBody })
    const parsed = parseJavaSource({ path: 'src/Outer.java', content: sourceText, byteLength: Buffer.byteLength(sourceText) },
      createTreeSitterJavaBackend(parser(node('program', sourceText, 0, sourceText.length, [outer]))))
    expect(parsed.callSites).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'objectCreationExpression', name: 'Helper', callerDeclarationId: null })]))
  })
})

describe('Java method reference extraction', () => {
  it('keeps bound method and constructor references separate from executed call sites', () => {
    const sourceText = 'class Sample { void register() { this::work; Type::new; } }'
    const at = (value: string, from = 0): number => {
      const index = sourceText.indexOf(value, from)
      if (index < 0) throw new Error('Missing fixture text: ' + value)
      return index
    }
    const methodRef = (receiverText: string, targetText: string, from: number) => {
      const receiverAt = at(receiverText, from)
      const targetAt = at(targetText, receiverAt + receiverText.length)
      const receiver = node('this', receiverText, receiverAt, receiverAt + receiverText.length)
      const target = node('identifier', targetText, targetAt, targetAt + targetText.length)
      const end = targetAt + targetText.length
      return node('method_reference', sourceText.slice(receiverAt, end), receiverAt, end, [receiver, target],
        { object: receiver, name: target })
    }
    const first = methodRef('this', 'work', at('this::work'))
    const second = methodRef('Type', 'new', at('Type::new'))
    const methodNameAt = at('register')
    const methodName = node('identifier', 'register', methodNameAt, methodNameAt + 8)
    const voidAt = at('void')
    const returnType = node('void_type', 'void', voidAt, voidAt + 4)
    const paramsAt = at('()', methodNameAt)
    const params = node('formal_parameters', '()', paramsAt, paramsAt + 2)
    const bodyAt = at('{', paramsAt)
    const bodyEnd = sourceText.lastIndexOf('}')
    const body = node('block', sourceText.slice(bodyAt, bodyEnd), bodyAt, bodyEnd, [first, second])
    const method = node('method_declaration', sourceText.slice(voidAt, bodyEnd), voidAt, bodyEnd,
      [returnType, methodName, params, body], { name: methodName, type: returnType, parameters: params, body })
    const classNameAt = at('Sample')
    const className = node('identifier', 'Sample', classNameAt, classNameAt + 6)
    const classBodyAt = at('{', classNameAt)
    const classBody = node('class_body', sourceText.slice(classBodyAt), classBodyAt, sourceText.length, [method])
    const declaration = node('class_declaration', sourceText, 0, sourceText.length, [className, classBody],
      { name: className, body: classBody })
    const parsed = parseJavaSource({ path: 'src/Sample.java', content: sourceText, byteLength: Buffer.byteLength(sourceText) },
      createTreeSitterJavaBackend(parser(node('program', sourceText, 0, sourceText.length, [declaration]))))
    expect(parsed.diagnostics).toEqual([])
    expect(parsed.callSites).toEqual([])
    expect(parsed.methodReferences).toEqual([
      expect.objectContaining({ kind: 'method', receiver: 'this', name: 'work', callerDeclarationId: expect.any(String) }),
      expect.objectContaining({ kind: 'constructor', receiver: 'Type', name: 'new', callerDeclarationId: expect.any(String) }),
    ])
  })
})

describe('Java qualified and generic method references', () => {
  it('preserves super, enclosing-instance, static-type and parameterized receivers verbatim', () => {
    const sourceText = 'class Child extends Base { void register() { super::work; Outer.this::work; Type::staticWork; Type<String>::convert; } }'
    const at = (value: string, from = 0): number => {
      const index = sourceText.indexOf(value, from)
      if (index < 0) throw new Error('Missing fixture text: ' + value)
      return index
    }
    const specs = [
      { receiverText: 'super', receiverType: 'super', target: 'work' },
      { receiverText: 'Outer.this', receiverType: 'field_access', target: 'work' },
      { receiverText: 'Type', receiverType: 'type_identifier', target: 'staticWork' },
      { receiverText: 'Type<String>', receiverType: 'generic_type', target: 'convert' },
    ]
    const references = specs.map(spec => {
      const start = at(spec.receiverText, sourceText.indexOf('void register'))
      const targetStart = at(spec.target, start + spec.receiverText.length + 2)
      const receiver = node(spec.receiverType, spec.receiverText, start, start + spec.receiverText.length)
      const target = node('identifier', spec.target, targetStart, targetStart + spec.target.length)
      return node('method_reference', sourceText.slice(start, targetStart + spec.target.length),
        start, targetStart + spec.target.length, [receiver, target], { object: receiver, name: target })
    })
    const methodNameAt = at('register')
    const methodName = node('identifier', 'register', methodNameAt, methodNameAt + 8)
    const voidAt = at('void')
    const returnType = node('void_type', 'void', voidAt, voidAt + 4)
    const paramsAt = at('()', methodNameAt)
    const params = node('formal_parameters', '()', paramsAt, paramsAt + 2)
    const bodyAt = at('{', paramsAt)
    const bodyEnd = sourceText.lastIndexOf('}')
    const body = node('block', sourceText.slice(bodyAt, bodyEnd), bodyAt, bodyEnd, references)
    const method = node('method_declaration', sourceText.slice(voidAt, bodyEnd), voidAt, bodyEnd,
      [returnType, methodName, params, body], { name: methodName, type: returnType, parameters: params, body })
    const classNameAt = at('Child')
    const className = node('identifier', 'Child', classNameAt, classNameAt + 5)
    const classBodyAt = sourceText.indexOf('{')
    const classBody = node('class_body', sourceText.slice(classBodyAt), classBodyAt, sourceText.length, [method])
    const declaration = node('class_declaration', sourceText, 0, sourceText.length,
      [className, classBody], { name: className, body: classBody })
    const parsed = parseJavaSource({ path: 'src/Child.java', content: sourceText,
      byteLength: Buffer.byteLength(sourceText) }, createTreeSitterJavaBackend(parser(
      node('program', sourceText, 0, sourceText.length, [declaration]))))
    expect(parsed.diagnostics).toEqual([])
    expect(parsed.callSites).toEqual([])
    expect(parsed.methodReferences?.map(reference => ({
      receiver: reference.receiver, name: reference.name, kind: reference.kind,
    }))).toEqual([
      { receiver: 'super', name: 'work', kind: 'method' },
      { receiver: 'Outer.this', name: 'work', kind: 'method' },
      { receiver: 'Type', name: 'staticWork', kind: 'method' },
      { receiver: 'Type<String>', name: 'convert', kind: 'method' },
    ])
    expect(parsed.methodReferences?.every(reference => reference.callerDeclarationId !== null)).toBe(true)
  })
})

describe('Explicit Java constructor invocation extraction', () => {
  it.each([
    { sourceText: 'class Child extends Base { Child() { super(1); } }', target: 'super', receiver: null, argument: '1' },
    { sourceText: 'class Child { Child() { this(1); } }', target: 'this', receiver: null, argument: '1' },
    { sourceText: 'class Child extends Base { Child(Outer outer) { outer.super(1); } }', target: 'super', receiver: 'outer', argument: '1' },
  ])('models $target constructor delegation without treating it as a method call', fixture => {
    const start = fixture.sourceText.indexOf(fixture.receiver ? 'outer.super' : fixture.target + '(')
    const end = fixture.sourceText.indexOf(')', start) + 1
    const constructorAt = fixture.sourceText.indexOf(fixture.target, start)
    const constructor = node(fixture.target, fixture.target, constructorAt, constructorAt + fixture.target.length)
    const receiver = fixture.receiver
      ? node('identifier', fixture.receiver, start, start + fixture.receiver.length)
      : null
    const argumentAt = fixture.sourceText.indexOf(fixture.argument, constructorAt + fixture.target.length)
    const argument = node('decimal_integer_literal', fixture.argument, argumentAt, argumentAt + 1)
    const args = node('argument_list', fixture.sourceText.slice(fixture.sourceText.indexOf('(', constructorAt), end),
      fixture.sourceText.indexOf('(', constructorAt), end, [argument])
    const children = receiver ? [receiver, constructor, args] : [constructor, args]
    const invocation = node('explicit_constructor_invocation', fixture.sourceText.slice(start, end),
      start, end, children, { object: receiver, constructor, arguments: args })
    const ctorNameAt = fixture.sourceText.indexOf('Child(')
    const ctorName = node('identifier', 'Child', ctorNameAt, ctorNameAt + 5)
    const paramsStart = fixture.sourceText.indexOf('(', ctorNameAt)
    const paramsEnd = fixture.sourceText.indexOf(')', paramsStart) + 1
    const params = node('formal_parameters', fixture.sourceText.slice(paramsStart, paramsEnd),
      paramsStart, paramsEnd)
    const bodyStart = fixture.sourceText.indexOf('{', paramsEnd)
    const bodyEnd = fixture.sourceText.lastIndexOf('}')
    const body = node('constructor_body', fixture.sourceText.slice(bodyStart, bodyEnd),
      bodyStart, bodyEnd, [invocation])
    const declaration = node('constructor_declaration', fixture.sourceText.slice(ctorNameAt, bodyEnd),
      ctorNameAt, bodyEnd, [ctorName, params, body], { name: ctorName, parameters: params, body })
    const classNameAt = fixture.sourceText.indexOf('Child')
    const className = node('identifier', 'Child', classNameAt, classNameAt + 5)
    const classBodyStart = fixture.sourceText.indexOf('{')
    const classBody = node('class_body', fixture.sourceText.slice(classBodyStart),
      classBodyStart, fixture.sourceText.length, [declaration])
    const type = node('class_declaration', fixture.sourceText, 0, fixture.sourceText.length,
      [className, classBody], { name: className, body: classBody })
    const parsed = parseJavaSource({ path: 'src/Child.java', content: fixture.sourceText,
      byteLength: Buffer.byteLength(fixture.sourceText) }, createTreeSitterJavaBackend(parser(
      node('program', fixture.sourceText, 0, fixture.sourceText.length, [type]))))
    expect(parsed.diagnostics).toEqual([])
    expect(parsed.callSites).toEqual([
      expect.objectContaining({
        kind: 'explicitConstructorInvocation',
        name: fixture.target,
        receiver: fixture.receiver,
        callerDeclarationId: expect.any(String),
        argumentCount: 1,
        argumentExpressions: ['1'],
      }),
    ])
  })
})

describe('Nested calls in explicit Java constructor arguments', () => {
  it('retains argument call sites alongside the constructor delegation', () => {
    const sourceText = 'class Child extends Base { Child() { super(factory()); } }'
    const at = (value: string, from = 0) => {
      const index = sourceText.indexOf(value, from)
      if (index < 0) throw new Error('Missing fixture text: ' + value)
      return index
    }
    const invocationAt = at('super')
    const invocationEnd = sourceText.indexOf(')', invocationAt) + 1
    const superName = node('super', 'super', invocationAt, invocationAt + 5)
    const argumentStart = at('factory()', invocationAt)
    const factoryName = node('identifier', 'factory', argumentStart, argumentStart + 7)
    const factoryArgs = node('argument_list', '()', argumentStart + 7, argumentStart + 9)
    const nestedCall = node('method_invocation', 'factory()', argumentStart, argumentStart + 9,
      [factoryArgs], { name: factoryName, arguments: factoryArgs })
    const outerArgsStart = sourceText.indexOf('(', invocationAt)
    const outerArgs = node('argument_list', sourceText.slice(outerArgsStart, invocationEnd),
      outerArgsStart, invocationEnd, [nestedCall])
    const explicit = node('explicit_constructor_invocation', sourceText.slice(invocationAt, invocationEnd),
      invocationAt, invocationEnd, [superName, outerArgs], { constructor: superName, arguments: outerArgs })
    const ctorAt = at('Child()')
    const ctorName = node('identifier', 'Child', ctorAt, ctorAt + 5)
    const params = node('formal_parameters', '()', ctorAt + 5, ctorAt + 7)
    const bodyAt = sourceText.indexOf('{', ctorAt + 7)
    const body = node('constructor_body', sourceText.slice(bodyAt, sourceText.lastIndexOf('}')),
      bodyAt, sourceText.lastIndexOf('}'), [explicit])
    const constructor = node('constructor_declaration', sourceText.slice(ctorAt, sourceText.lastIndexOf('}')),
      ctorAt, sourceText.lastIndexOf('}'), [ctorName, params, body],
      { name: ctorName, parameters: params, body })
    const className = node('identifier', 'Child', at('Child'), at('Child') + 5)
    const classBodyAt = sourceText.indexOf('{')
    const classBody = node('class_body', sourceText.slice(classBodyAt), classBodyAt, sourceText.length, [constructor])
    const type = node('class_declaration', sourceText, 0, sourceText.length,
      [className, classBody], { name: className, body: classBody })
    const parsed = parseJavaSource({ path: 'src/Child.java', content: sourceText,
      byteLength: Buffer.byteLength(sourceText) }, createTreeSitterJavaBackend(parser(
      node('program', sourceText, 0, sourceText.length, [type]))))
    expect(parsed.diagnostics).toEqual([])
    expect(parsed.callSites).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'explicitConstructorInvocation', name: 'super', callerDeclarationId: expect.any(String) }),
      expect.objectContaining({ kind: 'methodInvocation', name: 'factory', callerDeclarationId: expect.any(String) }),
    ]))
  })
})

describe('Explicit constructor invocation placement', () => {
  function parseConstructor(sourceText: string, bodyChildren: ReturnType<typeof node>[]) {
    const at = (value: string, from = 0) => {
      const index = sourceText.indexOf(value, from)
      if (index < 0) throw new Error('Missing fixture text: ' + value)
      return index
    }
    const ctorAt = at('C()')
    const ctorName = node('identifier', 'C', ctorAt, ctorAt + 1)
    const params = node('formal_parameters', '()', ctorAt + 1, ctorAt + 3)
    const bodyAt = sourceText.indexOf('{', ctorAt + 3)
    const bodyEnd = sourceText.lastIndexOf('}') 
    const body = node('constructor_body', sourceText.slice(bodyAt, bodyEnd),
      bodyAt, bodyEnd, bodyChildren)
    const constructor = node('constructor_declaration', sourceText.slice(ctorAt, bodyEnd),
      ctorAt, bodyEnd, [ctorName, params, body], { name: ctorName, parameters: params, body })
    const classNameAt = at('C')
    const className = node('identifier', 'C', classNameAt, classNameAt + 1)
    const classBodyAt = sourceText.indexOf('{')
    const classBody = node('class_body', sourceText.slice(classBodyAt),
      classBodyAt, sourceText.length, [constructor])
    const type = node('class_declaration', sourceText, 0, sourceText.length,
      [className, classBody], { name: className, body: classBody })
    return parseJavaSource({ path: 'src/C.java', content: sourceText,
      byteLength: Buffer.byteLength(sourceText) }, createTreeSitterJavaBackend(parser(
      node('program', sourceText, 0, sourceText.length, [type]))))
  }

  it('ignores comments when deciding whether delegation is the first statement', () => {
    const sourceText = 'class C extends B { C() { /* note */ super(); } }'
    const commentAt = sourceText.indexOf('/* note */')
    const invocationAt = sourceText.indexOf('super()')
    const target = node('super', 'super', invocationAt, invocationAt + 5)
    const argsAt = sourceText.indexOf('()', invocationAt)
    const args = node('argument_list', '()', argsAt, argsAt + 2)
    const invocation = node('explicit_constructor_invocation', 'super()', invocationAt, argsAt + 2,
      [target, args], { constructor: target, arguments: args })
    const parsed = parseConstructor(sourceText, [
      node('block_comment', '/* note */', commentAt, commentAt + 9),
      invocation,
    ])
    expect(parsed.diagnostics).toEqual([])
    expect(parsed.callSites).toEqual([expect.objectContaining({
      kind: 'explicitConstructorInvocation', name: 'super', callerDeclarationId: expect.any(String),
    })])
  })

  it('diagnoses delegation after an earlier constructor-body statement', () => {
    const sourceText = 'class C extends B { C() { work(); super(); } }'
    const statementAt = sourceText.indexOf('work();')
    const statement = node('expression_statement', 'work();', statementAt, statementAt + 7)
    const invocationAt = sourceText.indexOf('super()')
    const target = node('super', 'super', invocationAt, invocationAt + 5)
    const argsAt = sourceText.indexOf('()', invocationAt)
    const args = node('argument_list', '()', argsAt, argsAt + 2)
    const invocation = node('explicit_constructor_invocation', 'super()', invocationAt, argsAt + 2,
      [target, args], { constructor: target, arguments: args })
    const parsed = parseConstructor(sourceText, [statement, invocation])
    expect(parsed.diagnostics).toEqual([expect.objectContaining({
      code: 'INVALID_CONSTRUCTOR_INVOCATION_POSITION',
      range: expect.objectContaining({ startOffset: invocationAt }),
    })])
    expect(parsed.callSites).toEqual([expect.objectContaining({
      kind: 'explicitConstructorInvocation', name: 'super',
    })])
  })
})

