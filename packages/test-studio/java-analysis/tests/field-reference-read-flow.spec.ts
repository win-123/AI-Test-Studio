import { describe, expect, it } from 'vitest'
import type { JavaFieldAccessFact } from '../src/field-access-flow.js'
import type { JavaFieldReferenceWrite } from '../src/field-reference-flow.js'
import { traceJavaFieldReferenceReads } from '../src/field-reference-read-flow.js'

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
    expect(traceJavaFieldReferenceReads([write()], [read()])).toEqual([{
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
      evidence: 'unique-same-class-this-field-write-and-read',
      limitations: [
        'enclosing-this-instance-identity-unresolved',
        'field-write-read-order-and-control-flow-unresolved',
        'allocation-site-may-represent-multiple-runtime-objects',
      ],
    }])
  })

  it('accepts implicit this on both sides but never upgrades the relation to resolved', () => {
    expect(traceJavaFieldReferenceReads([
      write({ receiverExpression: 'this (implicit)' }),
    ], [read({ receiverExpression: 'this (implicit)' })])).toMatchObject([{
      confidence: 'candidate',
      limitations: ['enclosing-this-instance-identity-unresolved'],
    }])
  })

  it('does not correlate reads across different declaring owners or fields', () => {
    expect(traceJavaFieldReferenceReads([write()], [
      read({ ownerQualifiedName: 'com.acme.OtherService' }),
      read({ fieldName: 'repository' }),
    ])).toEqual([])
  })

  it('does not infer receiver identity for arbitrary object receivers or static fields', () => {
    expect(traceJavaFieldReferenceReads([
      write({ receiverExpression: 'other' }),
    ], [read({ receiverExpression: 'other' })])).toEqual([])
  })

  it('does not choose between multiple possible field writes', () => {
    expect(traceJavaFieldReferenceReads([
      write(),
      write({ id: 'second-write', declarationId: 'replace', sourceAllocationSiteId: 'other-allocation' }),
    ], [read()])).toEqual([])
  })

  it('does not connect a write and read in the same method', () => {
    expect(traceJavaFieldReferenceReads([write()], [
      read({ declarationId: 'store' }),
    ])).toEqual([])
  })

  it('does not treat write-only or read-write accesses as pure reads', () => {
    expect(traceJavaFieldReferenceReads([write()], [
      read({ access: 'write' }),
      read({ id: 'compound', access: 'read-write' }),
    ])).toEqual([])
  })
})
