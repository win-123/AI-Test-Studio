import { describe, expect, it } from 'vitest'
import type { JavaParsedSource } from '../src/parser.js'
import { analyzeJavaFieldAccessResolutionDiagnostics, extractJavaFieldAccessFacts } from '../src/field-access-flow.js'

const source: JavaParsedSource = {
  path: 'src/OrderService.java',
  parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
  packageName: 'com.acme', imports: [],
  declarations: [
    { id: 'class-order', kind: 'classDeclaration', name: 'OrderService', ownerId: null,
      qualifiedName: 'com.acme.OrderService', signature: null, type: null, modifiers: [],
      annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 0, endOffset: 200, startLine: 1, endLine: 12 } },
    { id: 'field-status', kind: 'fieldDeclaration', name: 'status', ownerId: 'class-order',
      qualifiedName: 'com.acme.OrderService.status', signature: null, type: 'String', modifiers: [],
      annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 10, endOffset: 20, startLine: 2, endLine: 2 } },
    { id: 'method-update', kind: 'methodDeclaration', name: 'update', ownerId: 'class-order', parameterNames: [],
      qualifiedName: 'com.acme.OrderService.update', signature: '()', type: 'void', modifiers: [],
      annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 30, endOffset: 100, startLine: 4, endLine: 8 } },
  ],
  callSites: [],
  dataFlowFacts: [
    { id: 'write-status', declarationId: 'method-update', kind: 'field-access',
      syntaxType: 'field_access', expression: 'this.status',
      range: { startOffset: 40, endOffset: 51, startLine: 5, endLine: 5 } },
    { id: 'assignment-status', declarationId: 'method-update', kind: 'assignment',
      syntaxType: 'assignment_expression', expression: 'this.status = next',
      range: { startOffset: 40, endOffset: 62, startLine: 5, endLine: 5 } },
    { id: 'read-status', declarationId: 'method-update', kind: 'field-access',
      syntaxType: 'field_access', expression: 'this.status',
      range: { startOffset: 70, endOffset: 81, startLine: 7, endLine: 7 } },
  ],
  diagnostics: [],
}

describe('analyzeJavaFieldAccessResolutionDiagnostics', () => {
  it('reports missing, ambiguous, and cyclic superclass chains without guessing', () => {
    const type = (id: string, name: string, qualifiedName: string, superClass?: string) => ({
      id, kind: 'classDeclaration' as const, name, ownerId: null, qualifiedName,
      signature: null, type: null, modifiers: [], annotations: [], isStatic: false,
      isAbstract: false, isDefault: false, isVarargs: false,
      ...(superClass === undefined ? {} : { superClass }),
      range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 },
    })
    const missing: JavaParsedSource = {
      ...source, path: 'src/Missing.java',
      declarations: [type('missing', 'Missing', 'com.acme.Missing', 'AbsentBase')],
    }
    const cycle: JavaParsedSource = {
      ...source, path: 'src/Cycle.java',
      declarations: [
        type('cycle-a', 'CycleA', 'com.acme.CycleA', 'CycleB'),
        type('cycle-b', 'CycleB', 'com.acme.CycleB', 'CycleA'),
      ],
    }
    const ambiguous: JavaParsedSource = {
      ...source, path: 'src/Ambiguous.java',
      declarations: [type('ambiguous', 'Ambiguous', 'com.acme.Ambiguous', 'Base')],
    }
    const base = (id: string, pkg: string): JavaParsedSource => ({
      ...source, path: pkg + '/Base.java', packageName: pkg,
      declarations: [type(id, 'Base', pkg + '.Base')],
    })
    const diagnostics = analyzeJavaFieldAccessResolutionDiagnostics([
      missing, cycle, ambiguous, base('base-one', 'com.one'), base('base-two', 'com.two'),
    ])
    expect(diagnostics).toEqual(expect.arrayContaining([
      expect.objectContaining({ typeQualifiedName: 'com.acme.Missing', reason: 'missing-superclass' }),
      expect.objectContaining({ typeQualifiedName: 'com.acme.CycleA', reason: 'cyclic-superclass' }),
      expect.objectContaining({ typeQualifiedName: 'com.acme.Ambiguous', reason: 'ambiguous-superclass' }),
    ]))
  })
})

describe('superclass diagnostic source context', () => {
  it('uses each superclass declaration source imports while walking a multi-file chain', () => {
    const type = (id: string, name: string, qualifiedName: string, superClass?: string) => ({
      id, kind: 'classDeclaration' as const, name, ownerId: null, qualifiedName,
      signature: null, type: null, modifiers: [], annotations: [], isStatic: false,
      isAbstract: false, isDefault: false, isVarargs: false,
      ...(superClass === undefined ? {} : { superClass }),
      range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 },
    })
    const app: JavaParsedSource = {
      ...source, path: 'app/App.java', packageName: 'com.app',
      imports: [{ name: 'com.middle.Middle', isStatic: false, isWildcard: false, range: source.declarations[0]!.range }],
      declarations: [type('app', 'App', 'com.app.App', 'Middle')],
    }
    const middle: JavaParsedSource = {
      ...source, path: 'middle/Middle.java', packageName: 'com.middle',
      imports: [{ name: 'com.base.Base', isStatic: false, isWildcard: false, range: source.declarations[0]!.range }],
      declarations: [type('middle', 'Middle', 'com.middle.Middle', 'Base')],
    }
    const base: JavaParsedSource = {
      ...source, path: 'base/Base.java', packageName: 'com.base',
      declarations: [type('base', 'Base', 'com.base.Base')],
    }
    expect(analyzeJavaFieldAccessResolutionDiagnostics([app, middle, base])).toEqual([])
  })
})

describe('extractJavaFieldAccessFacts', () => {
  it('distinguishes explicit field writes and reads and resolves this.field against the current class', () => {
    expect(extractJavaFieldAccessFacts([source])).toEqual([
      {
        id: 'write-status', declarationId: 'method-update', methodName: 'update', methodQualifiedName: 'com.acme.OrderService.update',
        ownerQualifiedName: 'com.acme.OrderService', fieldDeclarationId: 'field-status', receiverExpression: 'this',
        fieldName: 'status', access: 'write', sourcePath: source.path,
        startLine: 5, endLine: 5, confidence: 'declared-on-current-class',
        evidence: 'tree-sitter-field-access',
      },
      {
        id: 'read-status', declarationId: 'method-update', methodName: 'update', methodQualifiedName: 'com.acme.OrderService.update',
        ownerQualifiedName: 'com.acme.OrderService', fieldDeclarationId: 'field-status', receiverExpression: 'this',
        fieldName: 'status', access: 'read', sourcePath: source.path,
        startLine: 7, endLine: 7, confidence: 'declared-on-current-class',
        evidence: 'tree-sitter-field-access',
      },
    ])
  })

  it('recognizes implicit field writes and reads when no local or parameter shadows the field', () => {
    const implicit = {
      ...source,
      dataFlowFacts: [
        { id: 'implicit-write', declarationId: 'method-update', kind: 'identifier-candidate' as const,
          syntaxType: 'identifier', expression: 'status',
          range: { startOffset: 40, endOffset: 46, startLine: 5, endLine: 5 } },
        { id: 'implicit-assignment', declarationId: 'method-update', kind: 'assignment' as const,
          syntaxType: 'assignment_expression', expression: 'status = next',
          range: { startOffset: 40, endOffset: 58, startLine: 5, endLine: 5 } },
        { id: 'implicit-read', declarationId: 'method-update', kind: 'identifier-candidate' as const,
          syntaxType: 'identifier', expression: 'status',
          range: { startOffset: 70, endOffset: 76, startLine: 7, endLine: 7 } },
      ],
    }
    expect(extractJavaFieldAccessFacts([implicit])).toMatchObject([
      { id: 'implicit-write', fieldName: 'status', receiverExpression: 'this (implicit)',
        access: 'write', evidence: 'tree-sitter-implicit-field-identifier',
        confidence: 'declared-on-current-class' },
      { id: 'implicit-read', fieldName: 'status', receiverExpression: 'this (implicit)',
        access: 'read', evidence: 'tree-sitter-implicit-field-identifier',
        confidence: 'declared-on-current-class' },
    ])
  })

  it('does not treat a parameter or local variable with a field name as an implicit field', () => {
    const parameterShadow = {
      ...source,
      declarations: source.declarations.map(item => item.id === 'method-update'
        ? { ...item, parameterNames: ['status'] } : item),
      dataFlowFacts: [{
        id: 'parameter-status', declarationId: 'method-update', kind: 'identifier-candidate' as const,
        syntaxType: 'identifier', expression: 'status',
        range: { startOffset: 40, endOffset: 46, startLine: 5, endLine: 5 },
      }],
    }
    const localShadow = {
      ...source,
      dataFlowFacts: [
        { id: 'local-status', declarationId: 'method-update', kind: 'variable-declaration' as const,
          syntaxType: 'variable_declarator', expression: 'String status = input',
          range: { startOffset: 35, endOffset: 58, startLine: 4, endLine: 4 } },
        { id: 'local-use', declarationId: 'method-update', kind: 'identifier-candidate' as const,
          syntaxType: 'identifier', expression: 'status',
          range: { startOffset: 70, endOffset: 76, startLine: 7, endLine: 7 } },
      ],
    }
    expect(extractJavaFieldAccessFacts([parameterShadow])).toEqual([])
    expect(extractJavaFieldAccessFacts([localShadow])).toEqual([])
  })

  it('resolves a method parameter receiver using the caller allocation identity', () => {
    const parameterSource = {
      ...source,
      declarations: source.declarations.map(item => item.id === 'method-update'
        ? { ...item, parameterNames: ['service'], parameterTypes: ['OrderService'] } : item),
      dataFlowFacts: [{
        id: 'parameter-field-read', declarationId: 'method-update', kind: 'field-access' as const,
        syntaxType: 'field_access', expression: 'service.status',
        range: { startOffset: 70, endOffset: 84, startLine: 7, endLine: 7 },
      }],
    }
    const parameterBinding = [{
      id: 'cross-method-service', variableName: 'service', declaredType: 'OrderService',
      allocatedType: 'OrderService', creationCallSiteId: 'caller-allocation',
      declarationId: 'method-update', methodName: 'com.acme.OrderService.update',
      sourcePath: source.path, startOffset: 30, endOffset: 100, startLine: 4, endLine: 8,
      bindingKind: 'parameter' as const,
      confidence: 'resolved-cross-method-parameter-binding' as const,
      evidence: 'resolved-call-argument-and-formal-parameter-type' as const,
    }]
    expect(extractJavaFieldAccessFacts([parameterSource], parameterBinding)).toMatchObject([{
      id: 'parameter-field-read', receiverExpression: 'service', receiverType: 'com.acme.OrderService',
      objectInstanceId: 'caller-allocation', confidence: 'resolved-local-allocation-site',
      objectIdentity: 'allocation-site-only',
    }])
  })



  it('resolves inherited fields using imports from each superclass source file', () => {
    const child: JavaParsedSource = {
      ...source,
      path: 'src/Child.java',
      imports: [{ name: 'com.middle.Middle', isStatic: false, isWildcard: false, range: source.declarations[0]!.range }],
      declarations: source.declarations.filter(item => item.id !== 'field-status').map(item =>
        item.id === 'class-order' ? { ...item, superClass: 'Middle' } : item),
      dataFlowFacts: [{
        id: 'multi-file-inherited-status', declarationId: 'method-update', kind: 'field-access',
        syntaxType: 'field_access', expression: 'this.status',
        range: { startOffset: 70, endOffset: 81, startLine: 7, endLine: 7 },
      }],
    }
    const middle: JavaParsedSource = {
      ...source, path: 'src/Middle.java', packageName: 'com.middle',
      imports: [{ name: 'com.base.Base', isStatic: false, isWildcard: false, range: source.declarations[0]!.range }],
      declarations: [{
        id: 'middle-class', kind: 'classDeclaration', name: 'Middle', ownerId: null,
        qualifiedName: 'com.middle.Middle', signature: null, type: null, modifiers: [],
        annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
        superClass: 'Base',
        range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 },
      }],
      dataFlowFacts: [],
    }
    const base: JavaParsedSource = {
      ...source, path: 'src/Base.java', packageName: 'com.base',
      declarations: [
        { id: 'base-class', kind: 'classDeclaration', name: 'Base', ownerId: null,
          qualifiedName: 'com.base.Base', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
        { id: 'base-status', kind: 'fieldDeclaration', name: 'status', ownerId: 'base-class',
          qualifiedName: 'com.base.Base.status', signature: null, type: 'String', modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 10, endOffset: 20, startLine: 2, endLine: 2 } },
      ],
      dataFlowFacts: [],
    }
    expect(extractJavaFieldAccessFacts([child, middle, base])).toMatchObject([{
      id: 'multi-file-inherited-status',
      ownerQualifiedName: 'com.base.Base',
      fieldDeclarationId: 'base-status',
      fieldName: 'status',
    }])
  })

  it('resolves explicit this.field access to an inherited declaration', () => {
    const base: JavaParsedSource = {
      path: 'src/BaseOrderService.java', parser: source.parser, packageName: 'com.acme', imports: [],
      declarations: [
        { id: 'base-class', kind: 'classDeclaration', name: 'BaseOrderService', ownerId: null,
          qualifiedName: 'com.acme.BaseOrderService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
        { id: 'base-field', kind: 'fieldDeclaration', name: 'status', ownerId: 'base-class',
          qualifiedName: 'com.acme.BaseOrderService.status', signature: null, type: 'String', modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 10, endOffset: 20, startLine: 2, endLine: 2 } },
      ],
      callSites: [], diagnostics: [],
    }
    const child: JavaParsedSource = {
      ...source,
      declarations: source.declarations.filter(item => item.id !== 'field-status').map(item =>
        item.id === 'class-order' ? { ...item, superClass: 'BaseOrderService' } : item),
      dataFlowFacts: [{
        id: 'explicit-inherited-status', declarationId: 'method-update', kind: 'field-access',
        syntaxType: 'field_access', expression: 'this.status',
        range: { startOffset: 70, endOffset: 81, startLine: 7, endLine: 7 },
      }],
    }
    expect(extractJavaFieldAccessFacts([base, child])).toMatchObject([{
      id: 'explicit-inherited-status',
      ownerQualifiedName: 'com.acme.BaseOrderService',
      fieldDeclarationId: 'base-field',
      receiverExpression: 'this',
      fieldName: 'status',
      access: 'read',
      confidence: 'syntax-only',
    }])
  })

  it('resolves an implicit inherited field to its declaring superclass across source files', () => {
    const base: JavaParsedSource = {
      path: 'src/BaseOrderService.java', parser: source.parser, packageName: 'com.acme', imports: [],
      declarations: [
        { id: 'class-base', kind: 'classDeclaration', name: 'BaseOrderService', ownerId: null,
          qualifiedName: 'com.acme.BaseOrderService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
        { id: 'field-base-status', kind: 'fieldDeclaration', name: 'status', ownerId: 'class-base',
          qualifiedName: 'com.acme.BaseOrderService.status', signature: null, type: 'String', modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 10, endOffset: 20, startLine: 2, endLine: 2 } },
      ],
      callSites: [], diagnostics: [],
    }
    const child: JavaParsedSource = {
      ...source,
      declarations: source.declarations.filter(item => item.id !== 'field-status').map(item => item.id === 'class-order'
        ? { ...item, superClass: 'BaseOrderService', superTypes: ['BaseOrderService'] } : item),
      dataFlowFacts: [{
        id: 'inherited-status-read', declarationId: 'method-update', kind: 'identifier-candidate',
        syntaxType: 'identifier', expression: 'status',
        range: { startOffset: 70, endOffset: 76, startLine: 7, endLine: 7 },
      }],
    }
    expect(extractJavaFieldAccessFacts([base, child])).toMatchObject([{
      id: 'inherited-status-read',
      ownerQualifiedName: 'com.acme.BaseOrderService',
      receiverExpression: 'this (implicit)',
      fieldName: 'status',
      access: 'read',
      confidence: 'syntax-only',
      evidence: 'tree-sitter-implicit-field-identifier',
    }])
  })

  it('prefers a subclass field when it shadows a superclass field', () => {
    const inherited = {
      ...source,
      declarations: source.declarations.filter(item => item.id !== 'field-status').map(item => item.id === 'class-order'
        ? { ...item, superClass: 'BaseOrderService' } : item),
      dataFlowFacts: [{
        id: 'shadowed-status-read', declarationId: 'method-update', kind: 'identifier-candidate' as const,
        syntaxType: 'identifier', expression: 'status',
        range: { startOffset: 70, endOffset: 76, startLine: 7, endLine: 7 },
      }],
    }
    expect(extractJavaFieldAccessFacts([inherited])).toMatchObject([{
      id: 'shadowed-status-read',
      ownerQualifiedName: 'com.acme.OrderService',
      confidence: 'declared-on-current-class',
    }])
  })

  it('does not guess an inherited field when the superclass cannot be resolved uniquely', () => {
    const child = {
      ...source,
      declarations: source.declarations.map(item => item.id === 'class-order'
        ? { ...item, superClass: 'BaseOrderService' } : item),
      dataFlowFacts: [{
        id: 'ambiguous-inherited-read', declarationId: 'method-update', kind: 'identifier-candidate' as const,
        syntaxType: 'identifier', expression: 'status',
        range: { startOffset: 70, endOffset: 76, startLine: 7, endLine: 7 },
      }],
    }
    const parent = (path: string, id: string): JavaParsedSource => ({
      path, parser: source.parser, packageName: id === 'base-a' ? 'com.one' : 'com.two', imports: [],
      declarations: [
        { id, kind: 'classDeclaration', name: 'BaseOrderService', ownerId: null,
          qualifiedName: (id === 'base-a' ? 'com.one.' : 'com.two.') + 'BaseOrderService',
          signature: null, type: null, modifiers: [], annotations: [], isStatic: false,
          isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
        { id: id + '-status', kind: 'fieldDeclaration', name: 'status', ownerId: id,
          qualifiedName: (id === 'base-a' ? 'com.one.' : 'com.two.') + 'BaseOrderService.status',
          signature: null, type: 'String', modifiers: [], annotations: [], isStatic: false,
          isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 10, endOffset: 20, startLine: 2, endLine: 2 } },
      ],
      callSites: [], diagnostics: [],
    })
    expect(extractJavaFieldAccessFacts([child, parent('a.java', 'base-a'), parent('b.java', 'base-b')])).toEqual([])
  })

  it('resolves multi-level inherited fields through wildcard imports without matching unrelated same-name types', () => {
    const type = (id: string, name: string, qualifiedName: string, superClass?: string) => ({
      id, kind: 'classDeclaration' as const, name, ownerId: null, qualifiedName,
      signature: null, type: null, modifiers: [], annotations: [], isStatic: false,
      isAbstract: false, isDefault: false, isVarargs: false,
      ...(superClass === undefined ? {} : { superClass }),
      range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 },
    })
    const field = {
      id: 'base-status', kind: 'fieldDeclaration' as const, name: 'status',
      ownerId: 'base-class', qualifiedName: 'com.base.BaseService.status',
      signature: null, type: 'String', modifiers: [], annotations: [],
      isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 10, endOffset: 20, startLine: 2, endLine: 2 },
    }
    const base: JavaParsedSource = {
      path: 'base/BaseService.java', parser: source.parser, packageName: 'com.base', imports: [],
      declarations: [type('base-class', 'BaseService', 'com.base.BaseService'), field],
      callSites: [], diagnostics: [],
    }
    const middle: JavaParsedSource = {
      path: 'middle/MiddleService.java', parser: source.parser, packageName: 'com.middle',
      imports: [{ name: 'com.base.*', isStatic: false, isWildcard: true, range: field.range }],
      declarations: [type('middle-class', 'MiddleService', 'com.middle.MiddleService', 'BaseService')],
      callSites: [], diagnostics: [],
    }
    const child: JavaParsedSource = {
      ...source,
      packageName: 'com.app',
      imports: [{ name: 'com.middle.*', isStatic: false, isWildcard: true, range: field.range }],
      declarations: source.declarations.filter(item => item.id !== 'field-status').map(item =>
        item.id === 'class-order' ? { ...item, superClass: 'MiddleService' } : item),
      dataFlowFacts: [{
        id: 'multi-level-status', declarationId: 'method-update', kind: 'identifier-candidate' as const,
        syntaxType: 'identifier', expression: 'status',
        range: { startOffset: 70, endOffset: 76, startLine: 7, endLine: 7 },
      }],
    }
    const unrelated: JavaParsedSource = {
      path: 'other/BaseService.java', parser: source.parser, packageName: 'com.other', imports: [],
      declarations: [type('other-base', 'BaseService', 'com.other.BaseService')],
      callSites: [], diagnostics: [],
    }
    expect(extractJavaFieldAccessFacts([child, middle, base, unrelated])).toMatchObject([{
      id: 'multi-level-status',
      ownerQualifiedName: 'com.base.BaseService',
      fieldName: 'status',
      receiverExpression: 'this (implicit)',
      confidence: 'syntax-only',
    }])
  })

  it('resolves super.field to the nearest superclass declaration and keeps this.field separate', () => {
    const base: JavaParsedSource = {
      path: 'src/BaseService.java', parser: source.parser, packageName: 'com.acme', imports: [],
      declarations: [
        { id: 'super-base', kind: 'classDeclaration', name: 'BaseService', ownerId: null,
          qualifiedName: 'com.acme.BaseService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
        { id: 'super-status', kind: 'fieldDeclaration', name: 'status', ownerId: 'super-base',
          qualifiedName: 'com.acme.BaseService.status', signature: null, type: 'String', modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 10, endOffset: 20, startLine: 2, endLine: 2 } },
      ],
      callSites: [], diagnostics: [],
    }
    const child: JavaParsedSource = {
      ...source,
      declarations: [...source.declarations,
        { id: 'child-status', kind: 'fieldDeclaration', name: 'status', ownerId: 'class-order',
          qualifiedName: 'com.acme.OrderService.status', signature: null, type: 'String', modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 15, endOffset: 25, startLine: 3, endLine: 3 } },
      ].map(item => item.id === 'class-order' ? { ...item, superClass: 'BaseService' } : item),
      dataFlowFacts: [
        { id: 'super-status-read', declarationId: 'method-update', kind: 'field-access',
          syntaxType: 'field_access', expression: 'super.status',
          range: { startOffset: 70, endOffset: 82, startLine: 7, endLine: 7 } },
        { id: 'this-status-read', declarationId: 'method-update', kind: 'field-access',
          syntaxType: 'field_access', expression: 'this.status',
          range: { startOffset: 85, endOffset: 96, startLine: 8, endLine: 8 } },
      ],
    }
    expect(extractJavaFieldAccessFacts([child, base])).toMatchObject([
      { id: 'super-status-read', ownerQualifiedName: 'com.acme.BaseService', fieldDeclarationId: 'super-status', receiverExpression: 'super' },
      { id: 'this-status-read', ownerQualifiedName: 'com.acme.OrderService', fieldDeclarationId: 'child-status', receiverExpression: 'this' },
    ])
  })

  it('does not mistake a method invocation name for an implicit field access', () => {
    const invokedName = {
      ...source,
      callSites: [{
        id: 'call-status', kind: 'methodInvocation' as const,
        callerDeclarationId: 'method-update', name: 'status', receiver: null, argumentCount: 0,
        nameRange: { startOffset: 50, endOffset: 56, startLine: 6, endLine: 6 },
        range: { startOffset: 50, endOffset: 58, startLine: 6, endLine: 6 },
      }],
      dataFlowFacts: [{
        id: 'method-name-status', declarationId: 'method-update', kind: 'identifier-candidate' as const,
        syntaxType: 'identifier', expression: 'status',
        range: { startOffset: 50, endOffset: 56, startLine: 6, endLine: 6 },
      }],
    }
    expect(extractJavaFieldAccessFacts([invokedName])).toEqual([])
  })

  it('resolves a local receiver only through a unique allocation site and declared field', () => {
    const withTargetType = {
      ...source,
      declarations: [...source.declarations,
        { id: 'class-audit', kind: 'classDeclaration' as const, name: 'AuditService', ownerId: null,
          qualifiedName: 'com.acme.AuditService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 } },
        { id: 'field-audit-status', kind: 'fieldDeclaration' as const, name: 'status', ownerId: 'class-audit',
          qualifiedName: 'com.acme.AuditService.status', signature: null, type: 'String', modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 220, endOffset: 230, startLine: 15, endLine: 15 } },
      ],
      dataFlowFacts: [{
        id: 'service-status', declarationId: 'method-update', kind: 'field-access' as const,
        syntaxType: 'field_access', expression: 'service.status',
        range: { startOffset: 90, endOffset: 104, startLine: 8, endLine: 8 },
      }],
    }
    const instances = [{
      id: 'allocation-service', variableName: 'service', declaredType: 'AuditService', allocatedType: 'AuditService',
      creationCallSiteId: 'new-audit', declarationId: 'method-update', methodName: 'update',
      sourcePath: source.path, startOffset: 30, endOffset: 200, startLine: 4, endLine: 4,
      bindingKind: 'allocation' as const,
      confidence: 'resolved-local-constructor-binding' as const,
      evidence: 'typed-variable-declarator-contains-object-creation' as const,
    }]
    expect(extractJavaFieldAccessFacts([withTargetType], instances)[0]).toMatchObject({
      id: 'service-status', receiverExpression: 'service', receiverType: 'com.acme.AuditService',
      objectInstanceId: 'new-audit', ownerQualifiedName: 'com.acme.AuditService',
      fieldName: 'status', confidence: 'resolved-local-allocation-site',
      evidence: 'local-allocation-site-and-field-declaration',
    })
  })

  it('resolves a live alias and stops resolving it after reassignment', () => {
    const withTargetType = {
      ...source,
      declarations: [...source.declarations,
        { id: 'class-audit', kind: 'classDeclaration' as const, name: 'AuditService', ownerId: null,
          qualifiedName: 'com.acme.AuditService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 } },
        { id: 'field-audit-status', kind: 'fieldDeclaration' as const, name: 'status', ownerId: 'class-audit',
          qualifiedName: 'com.acme.AuditService.status', signature: null, type: 'String', modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 220, endOffset: 230, startLine: 15, endLine: 15 } },
      ],
      dataFlowFacts: [
        { id: 'alias-status', declarationId: 'method-update', kind: 'field-access' as const,
          syntaxType: 'field_access', expression: 'copy.status',
          range: { startOffset: 90, endOffset: 102, startLine: 8, endLine: 8 } },
        { id: 'reassigned-status', declarationId: 'method-update', kind: 'field-access' as const,
          syntaxType: 'field_access', expression: 'copy.status',
          range: { startOffset: 170, endOffset: 182, startLine: 10, endLine: 10 } },
      ],
    }
    const instances = [{
      id: 'alias-copy', variableName: 'copy', declaredType: 'AuditService', allocatedType: 'AuditService',
      creationCallSiteId: 'new-audit', declarationId: 'method-update', methodName: 'update',
      sourcePath: source.path, startOffset: 80, endOffset: 150, startLine: 7, endLine: 9,
      bindingKind: 'alias' as const,
      confidence: 'resolved-local-alias-binding' as const,
      evidence: 'same-method-simple-identifier-assignment' as const,
    }]
    const facts = extractJavaFieldAccessFacts([withTargetType], instances)
    expect(facts).toHaveLength(1)
    expect(facts[0]).toMatchObject({
      id: 'alias-status', objectInstanceId: 'new-audit',
      confidence: 'resolved-local-allocation-site', objectIdentity: 'allocation-site-only',
    })
  })

  it('resolves an inherited field on a uniquely allocated local receiver', () => {
    const base: JavaParsedSource = {
      path: 'src/BaseService.java', parser: source.parser, packageName: 'com.acme', imports: [],
      declarations: [
        { id: 'base-service', kind: 'classDeclaration', name: 'BaseService', ownerId: null,
          qualifiedName: 'com.acme.BaseService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
        { id: 'base-status', kind: 'fieldDeclaration', name: 'status', ownerId: 'base-service',
          qualifiedName: 'com.acme.BaseService.status', signature: null, type: 'String', modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 10, endOffset: 20, startLine: 2, endLine: 2 } },
      ],
      callSites: [], diagnostics: [],
    }
    const child: JavaParsedSource = {
      ...source,
      dataFlowFacts: [{
        id: 'child-receiver-status', declarationId: 'method-update', kind: 'field-access',
        syntaxType: 'field_access', expression: 'service.status',
        range: { startOffset: 90, endOffset: 104, startLine: 8, endLine: 8 },
      }],
      declarations: [...source.declarations,
        { id: 'child-service', kind: 'classDeclaration', name: 'ChildService', ownerId: null,
          qualifiedName: 'com.acme.ChildService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          superClass: 'BaseService',
          range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 } },
      ],
    }
    const instances = [{
      id: 'child-instance', variableName: 'service', declaredType: 'ChildService',
      allocatedType: 'ChildService', creationCallSiteId: 'new-child',
      declarationId: 'method-update', methodName: 'update', sourcePath: source.path,
      startOffset: 30, endOffset: 200, startLine: 4, endLine: 4,
      bindingKind: 'allocation' as const,
      confidence: 'resolved-local-constructor-binding' as const,
      evidence: 'typed-variable-declarator-contains-object-creation' as const,
    }]
    expect(extractJavaFieldAccessFacts([child, base], instances)).toMatchObject([{
      id: 'child-receiver-status',
      receiverType: 'com.acme.ChildService',
      ownerQualifiedName: 'com.acme.BaseService',
      objectInstanceId: 'new-child',
      confidence: 'resolved-local-allocation-site',
    }])
  })


  it('resolves a hidden field against the receiver compile-time type, not allocation type', () => {
    const base: JavaParsedSource = {
      path: 'src/BaseService.java', parser: source.parser, packageName: 'com.acme', imports: [],
      declarations: [
        { id: 'base-service', kind: 'classDeclaration', name: 'BaseService', ownerId: null,
          qualifiedName: 'com.acme.BaseService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
        { id: 'base-status', kind: 'fieldDeclaration', name: 'status', ownerId: 'base-service',
          qualifiedName: 'com.acme.BaseService.status', signature: null, type: 'String', modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 10, endOffset: 20, startLine: 2, endLine: 2 } },
      ],
      callSites: [], diagnostics: [],
    }
    const child: JavaParsedSource = {
      ...source,
      dataFlowFacts: [{
        id: 'base-typed-status', declarationId: 'method-update', kind: 'field-access',
        syntaxType: 'field_access', expression: 'service.status',
        range: { startOffset: 90, endOffset: 104, startLine: 8, endLine: 8 },
      }],
      declarations: [...source.declarations,
        { id: 'child-service', kind: 'classDeclaration', name: 'ChildService', ownerId: null,
          qualifiedName: 'com.acme.ChildService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          superClass: 'BaseService',
          range: { startOffset: 210, endOffset: 300, startLine: 14, endLine: 20 } },
        { id: 'child-status', kind: 'fieldDeclaration', name: 'status', ownerId: 'child-service',
          qualifiedName: 'com.acme.ChildService.status', signature: null, type: 'String', modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 220, endOffset: 230, startLine: 15, endLine: 15 } },
      ],
    }
    const instances = [{
      id: 'base-typed-child-instance', variableName: 'service', declaredType: 'BaseService',
      allocatedType: 'ChildService', creationCallSiteId: 'new-child',
      declarationId: 'method-update', methodName: 'update', sourcePath: source.path,
      startOffset: 30, endOffset: 200, startLine: 4, endLine: 4,
      bindingKind: 'allocation' as const,
      confidence: 'resolved-local-constructor-binding' as const,
      evidence: 'typed-variable-declarator-contains-object-creation' as const,
    }]
    expect(extractJavaFieldAccessFacts([child, base], instances)).toMatchObject([{
      id: 'base-typed-status',
      receiverType: 'com.acme.BaseService',
      ownerQualifiedName: 'com.acme.BaseService',
      fieldDeclarationId: 'base-status',
      objectInstanceId: 'new-child',
      confidence: 'resolved-local-allocation-site',
    }])
  })

  it('does not claim a receiver type for an arbitrary object expression', () => {
    const external = {
      ...source,
      dataFlowFacts: [{
        id: 'external', declarationId: 'method-update', kind: 'field-access' as const,
        syntaxType: 'field_access', expression: 'request.status',
        range: { startOffset: 90, endOffset: 104, startLine: 8, endLine: 8 },
      }],
    }
    expect(extractJavaFieldAccessFacts([external])[0]).toMatchObject({
      receiverExpression: 'request', fieldName: 'status',
      confidence: 'syntax-only', access: 'read',
    })
  })
})
