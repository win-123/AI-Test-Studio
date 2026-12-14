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
  const groups = new Map<string, JavaFieldAccessFact[]>()
  for (const item of accesses) {
    if (item.confidence !== 'declared-on-current-class' || !item.ownerQualifiedName) continue
    const key = JSON.stringify([item.ownerQualifiedName, item.fieldName])
    const group = groups.get(key) ?? []
    group.push(item)
    groups.set(key, group)
  }
  const result: JavaFieldStateFlow[] = []
  const maxRelations = 10_000
  for (const group of groups.values()) {
    const writers = group.filter(item => item.access === 'write' || item.access === 'read-write')
    const readers = group.filter(item => item.access === 'read' || item.access === 'read-write')
    for (const writer of writers) {
      for (const reader of readers) {
        if (reader.id === writer.id || reader.declarationId === writer.declarationId) continue
        result.push({
          id: writer.id + '->' + reader.id,
          ownerQualifiedName: writer.ownerQualifiedName!,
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
        if (result.length >= maxRelations) return result
      }
    }
  }
  return result
}
