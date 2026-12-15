import { describe, expect, it } from 'vitest'
import type { JavaFieldAccessFact } from '../src/field-access-flow.js'
import type { JavaFieldReferenceWrite } from '../src/field-reference-flow.js'
import type { JavaParsedSource } from '../src/parser.js'
import { analyzeJavaFieldReferenceReads, traceJavaFieldReferenceReads } from '../src/field-reference-read-flow.js'

const source = (modifiers: string[] = []): JavaParsedSource => ({
  path: 'src/OrderService.java',
  parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
  packageName: 'com.acme',
  imports: [],
  declarations: [
    {
      id: 'class-order', kind: 'classDeclaration', name: 'OrderService', ownerId: null,
      qualifiedName: 'com.acme.OrderService', signature: null, type: null, modifiers: [],
      annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 0, endOffset: 200, startLine: 1, endLine: 20 },
    },
    {
      id: 'field-audit', kind: 'fieldDeclaration', name: 'auditService', ownerId: 'class-order',
      qualifiedName: 'com.acme.OrderService.auditService', signature: null, type: 'AuditService',
      modifiers, annotations: [], isStatic: modifiers.includes('static'), isAbstract: false,
      isDefault: false, isVarargs: false,
      range: { startOffset: 10, endOffset: 30, startLine: 2, endLine: 2 },
    },
  ],
  callSites: [],
  diagnostics: [],
})

const write = (overrides: Partial<JavaFieldReferenceWrite> = {}): JavaFieldReferenceWrite => ({
  id: 'write-audit-field',
  sourcePath: 'src/OrderService.java',
  declarationId: 'store',
  methodQualifiedName: 'OrderService.store',
  ownerQualifiedName: 'com.acme.OrderService',
  receiverExpression: 'this',
  fieldName: 'auditService',
  sourceVariable: 'service',
  sourceAllocationSiteId: 'new-audit-service',
  objectIdentity: 'allocation-site-only',
  writeLine: 10,
  writeStartOffset: 40,
  writeEndOffset: 75,
  supersession: 'none-observed',
  confidence: 'candidate',
  evidence: 'simple-local-reference-assignment-and-live-allocation-binding',
  limitations: ['allocation-site-may-represent-multiple-runtime-objects', 'field-receiver-identity-and-runtime-write-order-unresolved'],
  ...overrides,
})

const read = (overrides: Partial<JavaFieldAccessFact> = {}): JavaFieldAccessFact => ({
  id: 'read-audit-field',
  declarationId: 'inspect',
  methodName: 'inspect',
  methodQualifiedName: 'OrderService.inspect',
  ownerQualifiedName: 'com.acme.OrderService',
  receiverExpression: 'this',
  fieldName: 'auditService',
  access: 'read',
  sourcePath: 'src/OrderService.java',
  startLine: 30,
  endLine: 30,
  confidence: 'declared-on-current-class',
  evidence: 'tree-sitter-field-access',
  ...overrides,
})

describe('traceJavaFieldReferenceReads', () => {
  it('links one same-class this.field write to a read as an allocation-site candidate', () => {
    expect(traceJavaFieldReferenceReads([source()], [write()], [read()])).toEqual([{
      id: 'write-audit-field->read-audit-field',
      writeId: 'write-audit-field',
      readId: 'read-audit-field',
      sourcePath: 'src/OrderService.java',
      writerDeclarationId: 'store',
      readerDeclarationId: 'inspect',
      ownerQualifiedName: 'com.acme.OrderService',
      fieldName: 'auditService',
      sourceAllocationSiteId: 'new-audit-service',
      objectIdentity: 'allocation-site-only',
      confidence: 'candidate',
      evidence: 'unique-instance-field-declaration-write-and-read',
      limitations: [
        'enclosing-this-instance-identity-unresolved',
        'field-write-read-order-and-control-flow-unresolved',
        'allocation-site-may-represent-multiple-runtime-objects',
      ],
    }])
  })

  it('does not correlate a write that may be overwritten later in its method', () => {
    expect(traceJavaFieldReferenceReads([source()], [
      write({ supersession: 'possible-later-overwrite' }),
    ], [read()])).toEqual([])
  })

  it('accepts implicit this on both sides but never upgrades the relation to resolved', () => {
    expect(traceJavaFieldReferenceReads([source()], [
      write({ receiverExpression: 'this (implicit)' }),
    ], [read({ receiverExpression: 'this (implicit)' })])).toMatchObject([{
      confidence: 'candidate',
      limitations: ['enclosing-this-instance-identity-unresolved'],
    }])
  })

  it('rejects static fields using their declaration modifiers', () => {
    expect(traceJavaFieldReferenceReads([source(['static'])], [write()], [read()])).toEqual([])
  })

  it('does not correlate reads across different declaring owners or fields', () => {
    expect(traceJavaFieldReferenceReads([source()], [write()], [
      read({ ownerQualifiedName: 'com.acme.OtherService' }),
      read({ fieldName: 'repository' }),
    ])).toEqual([])
  })

  it('does not infer receiver identity for arbitrary object receivers', () => {
    expect(traceJavaFieldReferenceReads([source()], [
      write({ receiverExpression: 'other' }),
    ], [read({ receiverExpression: 'other' })])).toEqual([])
  })

  it('does not choose between multiple possible field writes', () => {
    expect(traceJavaFieldReferenceReads([source()], [
      write(),
      write({ id: 'second-write', declarationId: 'replace', sourceAllocationSiteId: 'other-allocation' }),
    ], [read()])).toEqual([])
  })

  it('does not connect a write and read in the same method', () => {
    expect(traceJavaFieldReferenceReads([source()], [write()], [
      read({ declarationId: 'store' }),
    ])).toEqual([])
  })

  it('does not treat write-only or read-write accesses as pure reads', () => {
    expect(traceJavaFieldReferenceReads([source()], [write()], [
      read({ access: 'write' }),
      read({ id: 'compound', access: 'read-write' }),
    ])).toEqual([])
  })
})


describe('analyzeJavaFieldReferenceReads', () => {
  it('retains multiple writer candidates with an explicit ambiguity reason', () => {
    const result = analyzeJavaFieldReferenceReads([source()], [
      write(),
      write({ id: 'write-second', declarationId: 'replace', sourceAllocationSiteId: 'second-allocation' }),
    ], [read()])
    expect(result.links).toEqual([])
    expect(result.unresolved).toMatchObject([{
      readId: 'read-audit-field',
      candidateWriteIds: ['write-audit-field', 'write-second'],
      reason: 'multiple-candidate-writers',
      confidence: 'unresolved',
    }])
  })

  it('distinguishes writes that were all possibly superseded', () => {
    const result = analyzeJavaFieldReferenceReads([source()], [
      write({ supersession: 'possible-later-overwrite' }),
    ], [read()])
    expect(result.unresolved).toMatchObject([{
      candidateWriteIds: ['write-audit-field'],
      reason: 'only-superseded-writers',
    }])
  })

  it('reports when no candidate writer exists', () => {
    const result = analyzeJavaFieldReferenceReads([source()], [], [read()])
    expect(result.unresolved).toMatchObject([{
      candidateWriteIds: [],
      reason: 'no-candidate-writer',
    }])
  })

  it('retains unsupported receiver reads instead of silently dropping them', () => {
    const result = analyzeJavaFieldReferenceReads([source()], [write()], [
      read({ receiverExpression: 'other' }),
    ])
    expect(result.unresolved).toMatchObject([{
      reason: 'unsupported-receiver',
      confidence: 'unresolved',
    }])
  })


  it('classifies overloaded constructors as alternative initialization candidates', () => {
    const constructor = (id: string, signature: string) => ({
      id, kind: 'constructorDeclaration' as const, name: 'OrderService',
      ownerId: 'class-order', qualifiedName: 'com.acme.OrderService.OrderService' + signature,
      signature, type: null, modifiers: [], annotations: [], isStatic: false,
      isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 0, endOffset: 20, startLine: 1, endLine: 2 },
    })
    const parsed = {
      ...source(),
      declarations: [...source().declarations, constructor('ctor-empty', '()'), constructor('ctor-service', '(AuditService)')],
    }
    const result = analyzeJavaFieldReferenceReads([parsed], [
      write({ id: 'ctor-write-a', declarationId: 'ctor-empty' }),
      write({ id: 'ctor-write-b', declarationId: 'ctor-service', sourceAllocationSiteId: 'second-site' }),
    ], [read()])
    expect(result.unresolved).toMatchObject([{
      candidateWriteIds: ['ctor-write-a', 'ctor-write-b'],
      candidateWriterDeclarationIds: ['ctor-empty', 'ctor-service'],
      candidateWriterKinds: ['constructor', 'constructor'],
      writerGroupKind: 'constructor-overloads',
      conflictId: 'com.acme.OrderService#auditService:ctor-empty|ctor-service',
      reason: 'multiple-candidate-writers',
    }])
  })

  it('classifies constructor initialization combined with a method write', () => {
    const ctor = {
      id: 'ctor-order', kind: 'constructorDeclaration' as const, name: 'OrderService',
      ownerId: 'class-order', qualifiedName: 'com.acme.OrderService.OrderService',
      signature: '()', type: null, modifiers: [], annotations: [], isStatic: false,
      isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 0, endOffset: 20, startLine: 1, endLine: 2 },
    }
    const result = analyzeJavaFieldReferenceReads([{
      ...source(), declarations: [...source().declarations, ctor],
    }], [
      write({ id: 'ctor-write', declarationId: 'ctor-order' }),
      write({ id: 'method-write', declarationId: 'store' }),
    ], [read()])
    expect(result.unresolved).toMatchObject([{
      candidateWriterKinds: ['constructor', 'method'],
      writerGroupKind: 'constructor-and-method-writes',
      conflictId: 'com.acme.OrderService#auditService:ctor-order|store',
    }])
  })


  it('links a subclass implicit read to a superclass writer from another source file', () => {
    const base: JavaParsedSource = {
      path: 'src/BaseOrderService.java',
      parser: source().parser,
      packageName: 'com.acme',
      imports: [],
      declarations: [
        {
          id: 'class-base', kind: 'classDeclaration', name: 'BaseOrderService', ownerId: null,
          qualifiedName: 'com.acme.BaseOrderService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 },
        },
        {
          id: 'base-field-audit', kind: 'fieldDeclaration', name: 'auditService', ownerId: 'class-base',
          qualifiedName: 'com.acme.BaseOrderService.auditService', signature: null, type: 'AuditService',
          modifiers: [], annotations: [], isStatic: false, isAbstract: false, isDefault: false,
          isVarargs: false, range: { startOffset: 10, endOffset: 30, startLine: 2, endLine: 2 },
        },
        {
          id: 'base-store', kind: 'methodDeclaration', name: 'store', ownerId: 'class-base',
          qualifiedName: 'com.acme.BaseOrderService.store', signature: '()', type: 'void',
          modifiers: [], annotations: [], isStatic: false, isAbstract: false, isDefault: false,
          isVarargs: false, range: { startOffset: 35, endOffset: 90, startLine: 4, endLine: 7 },
        },
      ],
      callSites: [], diagnostics: [],
    }
    const child: JavaParsedSource = {
      ...source(),
      path: 'src/OrderService.java',
      declarations: source().declarations.filter(item => item.id !== 'field-audit').map(item =>
        item.id === 'class-order' ? { ...item, superClass: 'BaseOrderService' } : item),
    }
    const inheritedWrite = write({
      id: 'base-write-audit',
      sourcePath: base.path,
      declarationId: 'base-store',
      ownerQualifiedName: 'com.acme.BaseOrderService',
      methodQualifiedName: 'com.acme.BaseOrderService.store',
    })
    const inheritedRead = read({
      id: 'child-read-audit',
      sourcePath: child.path,
      ownerQualifiedName: 'com.acme.BaseOrderService',
      receiverExpression: 'this (implicit)',
    })
    const result = analyzeJavaFieldReferenceReads([base, child], [inheritedWrite], [inheritedRead])
    expect(result.links).toMatchObject([{
      writeId: 'base-write-audit',
      readId: 'child-read-audit',
      writerDeclarationId: 'base-store',
      readerDeclarationId: 'inspect',
      ownerQualifiedName: 'com.acme.BaseOrderService',
      fieldName: 'auditService',
      confidence: 'candidate',
    }])
    expect(result.unresolved).toEqual([])
  })

  it('links a superclass writer to a subclass super.field read by declaration identity', () => {
    const base = source()
    const baseSource: JavaParsedSource = {
      ...base,
      path: 'src/BaseService.java',
      declarations: [
        { ...base.declarations[0]!, id: 'class-base', name: 'BaseService',
          qualifiedName: 'com.acme.BaseService' },
        { ...base.declarations[1]!, id: 'base-field-audit', ownerId: 'class-base',
          qualifiedName: 'com.acme.BaseService.auditService' },
        {
          id: 'base-store', kind: 'methodDeclaration', name: 'store', ownerId: 'class-base',
          qualifiedName: 'com.acme.BaseService.store', signature: '()', type: 'void',
          modifiers: [], annotations: [], isStatic: false, isAbstract: false, isDefault: false,
          isVarargs: false, range: { startOffset: 35, endOffset: 90, startLine: 4, endLine: 7 },
        },
      ],
    }
    const childSource: JavaParsedSource = {
      ...source(),
      declarations: source().declarations.map(item => item.id === 'class-order'
        ? { ...item, superClass: 'BaseService' } : item),
    }
    const inheritedWriter = write({
      id: 'base-writer', sourcePath: baseSource.path, declarationId: 'base-store',
      ownerQualifiedName: 'com.acme.BaseService', fieldDeclarationId: 'base-field-audit',
      receiverExpression: 'this (implicit)',
    })
    const superRead = read({
      id: 'child-super-read', sourcePath: 'src/ChildService.java',
      ownerQualifiedName: 'com.acme.BaseService', fieldDeclarationId: 'base-field-audit',
      receiverExpression: 'super',
    })
    const result = analyzeJavaFieldReferenceReads([baseSource, childSource], [inheritedWriter], [superRead])
    expect(result.links).toMatchObject([{
      writeId: 'base-writer',
      readId: 'child-super-read',
      ownerQualifiedName: 'com.acme.BaseService',
      fieldDeclarationId: 'base-field-audit',
      evidence: 'unique-instance-field-declaration-write-and-read',
    }])
    expect(result.unresolved).toEqual([])
  })

  it('requires matching declaration identity when the read has a resolved field id', () => {
    const result = analyzeJavaFieldReferenceReads([source()], [
      write({ fieldDeclarationId: 'different-field-declaration' }),
    ], [read({ fieldDeclarationId: 'field-audit' })])
    expect(result.links).toEqual([])
    expect(result.unresolved).toMatchObject([{
      fieldDeclarationId: 'field-audit',
      candidateWriteIds: [],
      reason: 'no-candidate-writer',
    }])
  })

  it('carries the resolved declaration identity into a read-write candidate link', () => {
    const result = analyzeJavaFieldReferenceReads([source()], [
      write({ fieldDeclarationId: 'field-audit' }),
    ], [read({ fieldDeclarationId: 'field-audit' })])
    expect(result.links).toMatchObject([{
      fieldDeclarationId: 'field-audit',
      writeId: 'write-audit-field',
      readId: 'read-audit-field',
    }])
  })


  it('does not create a read link for a private inherited field accessed from a subclass', () => {
    const parent: JavaParsedSource = {
      ...source(['private']),
      path: 'src/BaseService.java',
      declarations: [
        { id: 'base-class', kind: 'classDeclaration', name: 'BaseService', ownerId: null,
          qualifiedName: 'com.acme.BaseService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
        { id: 'base-field', kind: 'fieldDeclaration', name: 'auditService', ownerId: 'base-class',
          qualifiedName: 'com.acme.BaseService.auditService', signature: null, type: 'AuditService',
          modifiers: ['private'], annotations: [], isStatic: false, isAbstract: false,
          isDefault: false, isVarargs: false,
          range: { startOffset: 10, endOffset: 30, startLine: 2, endLine: 2 } },
      ],
    }
    const child: JavaParsedSource = {
      ...source(),
      declarations: [
        { id: 'child-class', kind: 'classDeclaration', name: 'ChildService', ownerId: null,
          qualifiedName: 'com.acme.ChildService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          superClass: 'BaseService',
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
        { id: 'child-read', kind: 'methodDeclaration', name: 'inspect', ownerId: 'child-class',
          qualifiedName: 'com.acme.ChildService.inspect', signature: '()', type: 'void',
          modifiers: [], annotations: [], isStatic: false, isAbstract: false, isDefault: false,
          isVarargs: false,
          range: { startOffset: 30, endOffset: 80, startLine: 3, endLine: 6 } },
      ],
    }
    const result = analyzeJavaFieldReferenceReads([parent, child], [
      write({ fieldDeclarationId: 'base-field', ownerQualifiedName: 'com.acme.BaseService' }),
    ], [read({
      id: 'private-inherited-read', sourcePath: child.path, declarationId: 'child-read',
      ownerQualifiedName: 'com.acme.BaseService', fieldDeclarationId: 'base-field',
      receiverExpression: 'this',
    })])
    expect(result.links).toEqual([])
    expect(result.unresolved).toMatchObject([{
      readId: 'private-inherited-read',
      fieldDeclarationId: 'base-field',
      reason: 'inaccessible-field',
      confidence: 'unresolved',
    }])
  })


  it('reports static field reads as unsupported', () => {
    const result = analyzeJavaFieldReferenceReads([source(['static'])], [write()], [read()])
    expect(result.unresolved).toMatchObject([{
      reason: 'static-field-not-supported',
    }])
  })
})
