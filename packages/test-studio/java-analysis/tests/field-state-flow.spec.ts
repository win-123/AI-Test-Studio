import { describe, expect, it } from 'vitest'
import type { JavaFieldAccessFact } from '../src/field-access-flow.js'
import { traceJavaFieldStateFlows } from '../src/field-state-flow.js'

const access = (overrides: Partial<JavaFieldAccessFact> & Pick<JavaFieldAccessFact, 'id' | 'declarationId' | 'methodQualifiedName' | 'access'>): JavaFieldAccessFact => ({
  id: overrides.id,
  declarationId: overrides.declarationId,
  methodName: 'unknown',
  methodQualifiedName: overrides.methodQualifiedName,
  ownerQualifiedName: overrides.ownerQualifiedName ?? 'com.acme.OrderService',
  ...(overrides.objectInstanceId === undefined ? {} : { objectInstanceId: overrides.objectInstanceId }),
  receiverExpression: 'this',
  fieldName: overrides.fieldName ?? 'status',
  access: overrides.access,
  sourcePath: 'src/OrderService.java',
  startLine: overrides.startLine ?? 10,
  endLine: overrides.endLine ?? overrides.startLine ?? 10,
  confidence: overrides.confidence ?? 'declared-on-current-class',
  ...(overrides.objectIdentity === undefined ? {} : { objectIdentity: overrides.objectIdentity }),
  evidence: overrides.confidence === 'resolved-local-allocation-site'
    ? 'local-allocation-site-and-field-declaration' : 'tree-sitter-field-access',
})

describe('traceJavaFieldStateFlows', () => {
  it('links same-class field writes to reads in another method as candidates', () => {
    expect(traceJavaFieldStateFlows([
      access({ id: 'setter-write', declarationId: 'setter', methodQualifiedName: 'OrderService.setStatus', access: 'write' }),
      access({ id: 'getter-read', declarationId: 'getter', methodQualifiedName: 'OrderService.getStatus', access: 'read', startLine: 22 }),
    ])).toEqual([{
      id: 'setter-write->getter-read',
      ownerQualifiedName: 'com.acme.OrderService',
      fieldName: 'status',
      writerDeclarationId: 'setter',
      writerMethod: 'OrderService.setStatus',
      writerPath: 'src/OrderService.java',
      writerLine: 10,
      readerDeclarationId: 'getter',
      readerMethod: 'OrderService.getStatus',
      readerPath: 'src/OrderService.java',
      readerLine: 22,
      relation: 'write-to-read-candidate',
      confidence: 'candidate',
      ordering: 'not-proven',
      evidence: 'same-owner-and-field-name',
      limitation: 'instance-identity-and-control-flow-unresolved',
    }])
  })

  it('does not link different owners, different fields, or the same method', () => {
    const writer = access({ id: 'w', declarationId: 'setter', methodQualifiedName: 'A.set', access: 'write' })
    expect(traceJavaFieldStateFlows([
      writer,
      access({ id: 'same-method', declarationId: 'setter', methodQualifiedName: 'A.set', access: 'read' }),
      access({ id: 'other-owner', declarationId: 'b', methodQualifiedName: 'B.get', access: 'read', ownerQualifiedName: 'com.acme.OtherService' }),
      access({ id: 'other-field', declarationId: 'c', methodQualifiedName: 'A.getOther', access: 'read', fieldName: 'other' }),
      access({ id: 'unresolved', declarationId: 'd', methodQualifiedName: 'A.unknown', access: 'read', confidence: 'syntax-only' }),
    ])).toEqual([])
  })

  it('supports constructor initialization as a write candidate for later method reads', () => {
    const links = traceJavaFieldStateFlows([
      access({ id: 'constructor-write', declarationId: 'constructor', methodQualifiedName: 'OrderService.OrderService', access: 'write', startLine: 4 }),
      access({ id: 'later-read', declarationId: 'find', methodQualifiedName: 'OrderService.find', access: 'read', startLine: 40 }),
    ])
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({
      writerMethod: 'OrderService.OrderService',
      readerMethod: 'OrderService.find',
      confidence: 'candidate',
      limitation: 'instance-identity-and-control-flow-unresolved',
    })
  })

  it('does not connect field accesses across distinct local allocation sites', () => {
    const links = traceJavaFieldStateFlows([
      access({ id: 'first-write', declarationId: 'caller', methodQualifiedName: 'Controller.update',
        access: 'write', confidence: 'resolved-local-allocation-site', objectInstanceId: 'allocation-a' }),
      access({ id: 'second-read', declarationId: 'caller', methodQualifiedName: 'Controller.update',
        access: 'read', confidence: 'resolved-local-allocation-site', objectInstanceId: 'allocation-b' }),
      access({ id: 'first-read', declarationId: 'reader', methodQualifiedName: 'Controller.inspect',
        access: 'read', confidence: 'resolved-local-allocation-site', objectInstanceId: 'allocation-a' }),
    ])
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({
      id: 'first-write->first-read',
      objectInstanceId: 'allocation-a',
      objectIdentity: 'allocation-site-only',
      evidence: 'same-local-allocation-site-and-field',
      limitation: 'allocation-site-may-represent-multiple-runtime-objects',
    })
  })

  it('connects accesses through different aliases of the same allocation identity', () => {
    const links = traceJavaFieldStateFlows([
      access({ id: 'write-through-a', declarationId: 'writer', methodQualifiedName: 'Controller.update',
        access: 'write', confidence: 'resolved-local-allocation-site', objectInstanceId: 'new-service' }),
      access({ id: 'read-through-b', declarationId: 'reader', methodQualifiedName: 'Controller.inspect',
        access: 'read', confidence: 'resolved-local-allocation-site', objectInstanceId: 'new-service' }),
    ])
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({
      id: 'write-through-a->read-through-b',
      objectInstanceId: 'new-service',
      objectIdentity: 'allocation-site-only',
      evidence: 'same-local-allocation-site-and-field',
      limitation: 'allocation-site-may-represent-multiple-runtime-objects',
    })
  })

  it('labels one allocation site as potentially representing multiple runtime objects', () => {
    const links = traceJavaFieldStateFlows([
      access({ id: 'loop-write', declarationId: 'writer', methodQualifiedName: 'Factory.buildMany',
        access: 'write', confidence: 'resolved-local-allocation-site', objectInstanceId: 'loop-allocation' }),
      access({ id: 'loop-read', declarationId: 'reader', methodQualifiedName: 'Factory.inspect',
        access: 'read', confidence: 'resolved-local-allocation-site', objectInstanceId: 'loop-allocation' }),
    ])
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({
      objectInstanceId: 'loop-allocation',
      objectIdentity: 'allocation-site-only',
      confidence: 'candidate',
      limitation: 'allocation-site-may-represent-multiple-runtime-objects',
    })
  })

  it('does not imply write-before-read ordering from source position', () => {
    const links = traceJavaFieldStateFlows([
      access({ id: 'early-read', declarationId: 'reader', methodQualifiedName: 'OrderService.read', access: 'read', startLine: 4 }),
      access({ id: 'later-write', declarationId: 'writer', methodQualifiedName: 'OrderService.write', access: 'write', startLine: 40 }),
    ])
    expect(links).toHaveLength(1)
    expect(links[0]).toMatchObject({
      id: 'later-write->early-read',
      confidence: 'candidate',
      ordering: 'not-proven',
      limitation: 'instance-identity-and-control-flow-unresolved',
    })
  })

  it('does not treat a read as a writer', () => {
    expect(traceJavaFieldStateFlows([
      access({ id: 'read-a', declarationId: 'a', methodQualifiedName: 'A.get', access: 'read' }),
      access({ id: 'read-b', declarationId: 'b', methodQualifiedName: 'A.find', access: 'read' }),
    ])).toEqual([])
  })
})
