import { describe, expect, it } from 'vitest'
import type { JavaFieldAccessFact } from '../src/field-access-flow.js'
import type { JavaParsedSource } from '../src/parser.js'
import type { JavaObjectInstanceFact } from '../src/object-instance-flow.js'
import { analyzeJavaFieldReferenceWriteConflicts, traceJavaFieldReferenceWrites } from '../src/field-reference-flow.js'

const source: JavaParsedSource = {
  path: 'src/OrderService.java',
  parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
  packageName: 'com.acme',
  imports: [],
  declarations: [{
    id: 'method-store', kind: 'methodDeclaration', name: 'store', ownerId: 'class-order',
    qualifiedName: 'com.acme.OrderService.store', signature: '(AuditService)', type: 'void',
    parameterNames: ['service'], parameterTypes: ['AuditService'], modifiers: [], annotations: [],
    isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
    range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 },
  }],
  callSites: [],
  dataFlowFacts: [{
    id: 'store-service-assignment', declarationId: 'method-store', kind: 'assignment',
    syntaxType: 'assignment_expression', expression: 'this.auditService = service',
    range: { startOffset: 40, endOffset: 75, startLine: 5, endLine: 5 },
  }],
  diagnostics: [],
}

const fieldAccess: JavaFieldAccessFact = {
  id: 'audit-service-write', declarationId: 'method-store', methodName: 'store',
  methodQualifiedName: 'com.acme.OrderService.store', ownerQualifiedName: 'com.acme.OrderService',
  receiverExpression: 'this', fieldName: 'auditService', access: 'write',
  sourcePath: source.path, startLine: 5, endLine: 5,
  confidence: 'declared-on-current-class', evidence: 'tree-sitter-field-access',
}

const instance: JavaObjectInstanceFact = {
  id: 'parameter-service', variableName: 'service', declaredType: 'AuditService',
  allocatedType: 'AuditService', creationCallSiteId: 'caller-new-audit',
  declarationId: 'method-store', methodName: 'store', sourcePath: source.path,
  startOffset: 20, endOffset: 90, startLine: 3, endLine: 7,
  bindingKind: 'parameter', confidence: 'resolved-cross-method-parameter-binding',
  evidence: 'resolved-call-argument-and-formal-parameter-type',
}

describe('traceJavaFieldReferenceWrites', () => {
  it('records a candidate allocation-site reference stored in this.field', () => {
    expect(traceJavaFieldReferenceWrites([source], [fieldAccess], [instance])).toEqual([{
      id: 'store-service-assignment->audit-service-write',
      sourcePath: source.path,
      declarationId: 'method-store',
      methodQualifiedName: 'com.acme.OrderService.store',
      ownerQualifiedName: 'com.acme.OrderService',
      receiverExpression: 'this',
      fieldName: 'auditService',
      sourceVariable: 'service',
      sourceAllocationSiteId: 'caller-new-audit',
      objectIdentity: 'allocation-site-only',
      writeLine: 5,
      writeStartOffset: 40,
      writeEndOffset: 75,
      supersession: 'none-observed',
      confidence: 'candidate',
      evidence: 'simple-local-reference-assignment-and-live-allocation-binding',
      limitations: ['allocation-site-may-represent-multiple-runtime-objects', 'field-receiver-identity-and-runtime-write-order-unresolved'],
    }])
  })


  it('does not record a private inherited field write from a subclass', () => {
    const base: JavaParsedSource = {
      ...source,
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
      ...source,
      declarations: [
        { id: 'child-class', kind: 'classDeclaration', name: 'ChildService', ownerId: null,
          qualifiedName: 'com.acme.ChildService', signature: null, type: null, modifiers: [],
          annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
          superClass: 'com.acme.BaseService',
          range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
        { ...source.declarations[0]!, ownerId: 'child-class', qualifiedName: 'com.acme.ChildService.store' },
      ],
      dataFlowFacts: source.dataFlowFacts,
    }
    const access = {
      ...fieldAccess,
      fieldDeclarationId: 'base-field',
      ownerQualifiedName: 'com.acme.BaseService',
      receiverExpression: 'this',
    }
    expect(traceJavaFieldReferenceWrites([base, child], [access], [instance])).toEqual([])
  })


  it('does not propagate a variable after its binding has expired', () => {
    expect(traceJavaFieldReferenceWrites([source], [fieldAccess], [{
      ...instance, endOffset: 40,
    }])).toEqual([])
  })

  it('does not choose between multiple possible allocation sites', () => {
    expect(traceJavaFieldReferenceWrites([source], [fieldAccess], [
      instance,
      { ...instance, id: 'other', creationCallSiteId: 'other-allocation' },
    ])).toEqual([])
  })

  it('does not infer a stored reference from a complex expression', () => {
    const complex = {
      ...source,
      dataFlowFacts: [{
        ...source.dataFlowFacts![0]!,
        expression: 'this.auditService = resolve(service)',
      }],
    }
    expect(traceJavaFieldReferenceWrites([complex], [fieldAccess], [instance])).toEqual([])
  })

  it('marks an earlier reference write when a later assignment may overwrite it', () => {
    const reassigned = {
      ...source,
      dataFlowFacts: [
        source.dataFlowFacts![0]!,
        {
          id: 'clear-audit-service', declarationId: 'method-store', kind: 'assignment' as const,
          syntaxType: 'assignment_expression', expression: 'this.auditService = null',
          range: { startOffset: 80, endOffset: 105, startLine: 7, endLine: 7 },
        },
      ],
    }
    const writes = traceJavaFieldReferenceWrites([reassigned], [fieldAccess], [instance])
    expect(writes).toHaveLength(1)
    expect(writes[0]).toMatchObject({
      supersession: 'possible-later-overwrite',
      confidence: 'candidate',
    })
  })

  it('marks a previous reference write when a later identifier assignment replaces it', () => {
    const reassigned = {
      ...source,
      dataFlowFacts: [
        source.dataFlowFacts![0]!,
        {
          id: 'replace-audit-service', declarationId: 'method-store', kind: 'assignment' as const,
          syntaxType: 'assignment_expression', expression: 'this.auditService = replacement',
          range: { startOffset: 80, endOffset: 112, startLine: 7, endLine: 7 },
        },
      ],
    }
    expect(traceJavaFieldReferenceWrites([reassigned], [fieldAccess], [instance])[0])
      .toMatchObject({ supersession: 'possible-later-overwrite' })
  })

  it('requires matching field-write evidence for the assignment', () => {
    expect(traceJavaFieldReferenceWrites([source], [{
      ...fieldAccess, access: 'read',
    }], [instance])).toEqual([])
  })
})


describe('analyzeJavaFieldReferenceWriteConflicts', () => {
  const candidate = (id: string, declarationId: string): import('../src/field-reference-flow.js').JavaFieldReferenceWrite => ({
    id,
    sourcePath: source.path,
    declarationId,
    methodQualifiedName: 'com.acme.OrderService.' + declarationId,
    ownerQualifiedName: 'com.acme.OrderService',
    receiverExpression: 'this',
    fieldName: 'auditService',
    sourceVariable: 'service',
    sourceAllocationSiteId: 'allocation-' + id,
    objectIdentity: 'allocation-site-only',
    writeLine: 5,
    writeStartOffset: 40,
    writeEndOffset: 75,
    supersession: 'none-observed',
    confidence: 'candidate',
    evidence: 'simple-local-reference-assignment-and-live-allocation-binding',
    limitations: ['allocation-site-may-represent-multiple-runtime-objects', 'field-receiver-identity-and-runtime-write-order-unresolved'],
  })

  it('reports constructor and method writers without claiming runtime order', () => {
    const declarations = [
      ...source.declarations,
      {
        id: 'ctor-order', kind: 'constructorDeclaration' as const, name: 'OrderService',
        ownerId: 'class-order', qualifiedName: 'com.acme.OrderService.OrderService',
        signature: '()', type: null, modifiers: [], annotations: [], isStatic: false,
        isAbstract: false, isDefault: false, isVarargs: false,
        range: { startOffset: 0, endOffset: 20, startLine: 1, endLine: 2 },
      },
    ]
    const conflicts = analyzeJavaFieldReferenceWriteConflicts([
      { ...source, declarations },
    ], [candidate('ctor-write', 'ctor-order'), candidate('method-write', 'method-store')])
    expect(conflicts).toMatchObject([{
      ownerQualifiedName: 'com.acme.OrderService',
      fieldName: 'auditService',
      writerDeclarationIds: ['ctor-order', 'method-store'],
      writerKinds: ['constructor', 'method'],
      kind: 'constructor-and-method-writes',
      confidence: 'candidate',
      limitation: 'cross-method-invocation-order-and-control-flow-unresolved',
    }])
  })

  it('does not report a conflict for a single writer declaration', () => {
    expect(analyzeJavaFieldReferenceWriteConflicts([source], [
      candidate('write-a', 'method-store'),
      candidate('write-b', 'method-store'),
    ])).toEqual([])
  })

  it('reports multiple ordinary method writers as an unresolved conflict', () => {
    const declarations = [
      ...source.declarations,
      { ...source.declarations[0]!, id: 'method-replace', name: 'replace', qualifiedName: 'com.acme.OrderService.replace' },
    ]
    expect(analyzeJavaFieldReferenceWriteConflicts([{ ...source, declarations }], [
      candidate('write-a', 'method-store'),
      candidate('write-b', 'method-replace'),
    ])).toMatchObject([{
      writerDeclarationIds: ['method-replace', 'method-store'],
      writerKinds: ['method', 'method'],
      kind: 'multiple-writer-methods',
    }])
  })

  it('keeps distinct field declaration identities in separate conflict groups', () => {
    const conflicts = analyzeJavaFieldReferenceWriteConflicts([source], [
      { ...candidate('write-base', 'method-store'), fieldDeclarationId: 'base-field-id' },
      { ...candidate('write-child', 'method-replace'), fieldDeclarationId: 'child-field-id' },
    ])
    expect(conflicts).toEqual([])
  })

  it('keeps different owners and fields in separate conflict groups', () => {
    expect(analyzeJavaFieldReferenceWriteConflicts([source], [
      candidate('write-a', 'method-store'),
      candidate('write-b', 'method-replace'),
    ])).toHaveLength(1)
    expect(analyzeJavaFieldReferenceWriteConflicts([source], [
      candidate('write-a', 'method-store'),
      { ...candidate('write-b', 'method-replace'), fieldName: 'repository' },
    ])).toEqual([])
  })
})
