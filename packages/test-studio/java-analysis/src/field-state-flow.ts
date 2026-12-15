import type { JavaFieldAccessFact } from './field-access-flow.js'

export interface JavaFieldStateFlow {
  id: string
  ownerQualifiedName: string
  fieldName: string
  /** Static allocation-site key; it is not a unique runtime object identity. */
  objectInstanceId?: string
  objectIdentity?: 'allocation-site-only'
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
  ordering: 'not-proven'
  evidence: 'same-owner-and-field-name' | 'same-local-allocation-site-and-field'
  limitation: 'instance-identity-and-control-flow-unresolved' | 'aliasing-and-control-flow-unresolved' | 'allocation-site-may-represent-multiple-runtime-objects'
}

/**
 * Correlate field reads/writes by owner+field. When a receiver was resolved to
 * one local allocation site, include that allocation-site ID in the grouping
 * key so separate local instances of the same class are not cross-linked.
 * Relations deliberately carry no write-before-read guarantee: source offsets
 * alone cannot establish runtime order across branches, loops, or threads.
 */
export function traceJavaFieldStateFlows(
  accesses: readonly JavaFieldAccessFact[],
): JavaFieldStateFlow[] {
  const groups = new Map<string, JavaFieldAccessFact[]>()
  for (const item of accesses) {
    if (!item.ownerQualifiedName) continue
    if (item.confidence !== 'declared-on-current-class'
      && item.confidence !== 'resolved-local-object-instance') continue
    const key = JSON.stringify([
      item.ownerQualifiedName,
      item.fieldName,
      item.objectInstanceId ?? null,
    ])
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
        const instanceScoped = Boolean(writer.objectInstanceId && writer.objectInstanceId === reader.objectInstanceId)
        result.push({
          id: writer.id + '->' + reader.id,
          ownerQualifiedName: writer.ownerQualifiedName!,
          fieldName: writer.fieldName,
          ...(instanceScoped ? { objectInstanceId: writer.objectInstanceId, objectIdentity: 'allocation-site-only' as const } : {}),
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
          ordering: 'not-proven',
          evidence: instanceScoped ? 'same-local-allocation-site-and-field' : 'same-owner-and-field-name',
          limitation: instanceScoped ? 'allocation-site-may-represent-multiple-runtime-objects' : 'instance-identity-and-control-flow-unresolved',
        })
        if (result.length >= maxRelations) return result
      }
    }
  }
  return result
}
