import type { JavaFieldAccessFact } from './field-access-flow.js'

export interface JavaFieldStateFlow {
  id: string
  ownerQualifiedName: string
  fieldName: string
  writerDeclarationId: string
  writerMethod: string
  writerPath: string
  writerLine: number
  readerDeclarationId: string
  readerMethod: string
  readerPath: string
  readerLine: number
  relation: 'write-to-read-candidate'
  confidence: 'candidate'
  evidence: 'same-owner-and-field-name'
  limitation: 'instance-identity-and-control-flow-unresolved'
}

/**
 * Links explicit writes to reads only when both resolve to a field declared
 * on the same owner type. This is a static candidate, not proof that both
 * methods operate on the same object instance or execute in this order.
 */
export function traceJavaFieldStateFlows(
  accesses: readonly JavaFieldAccessFact[],
): JavaFieldStateFlow[] {
  const writers = accesses.filter(item =>
    item.access === 'write' || item.access === 'read-write')
  const readers = accesses.filter(item =>
    item.access === 'read' || item.access === 'read-write')
  const result: JavaFieldStateFlow[] = []
  for (const writer of writers) {
    if (writer.confidence !== 'declared-on-current-class' || !writer.ownerQualifiedName) continue
    for (const reader of readers) {
      if (reader.id === writer.id
        || reader.declarationId === writer.declarationId
        || reader.confidence !== 'declared-on-current-class'
        || reader.ownerQualifiedName !== writer.ownerQualifiedName
        || reader.fieldName !== writer.fieldName) continue
      result.push({
        id: writer.id + '->' + reader.id,
        ownerQualifiedName: writer.ownerQualifiedName,
        fieldName: writer.fieldName,
        writerDeclarationId: writer.declarationId,
        writerMethod: writer.methodQualifiedName,
        writerPath: writer.sourcePath,
        writerLine: writer.startLine,
        readerDeclarationId: reader.declarationId,
        readerMethod: reader.methodQualifiedName,
        readerPath: reader.sourcePath,
        readerLine: reader.startLine,
        relation: 'write-to-read-candidate',
        confidence: 'candidate',
        evidence: 'same-owner-and-field-name',
        limitation: 'instance-identity-and-control-flow-unresolved',
      })
    }
  }
  return result
}
