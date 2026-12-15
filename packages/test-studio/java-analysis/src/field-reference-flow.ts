import type { JavaParsedSource } from './parser.js'
import type { JavaFieldAccessFact } from './field-access-flow.js'
import type { JavaObjectInstanceFact } from './object-instance-flow.js'
import { analyzeJavaFieldAccessVisibilityDiagnostics } from './field-visibility.js'

export interface JavaFieldReferenceWrite {
  id: string
  sourcePath: string
  declarationId: string
  methodQualifiedName: string
  ownerQualifiedName: string
  /** Stable declaration identity copied from the resolved field access. */
  fieldDeclarationId?: string
  receiverExpression: string
  fieldName: string
  sourceVariable: string
  sourceAllocationSiteId: string
  objectIdentity: 'allocation-site-only'
  writeLine: number
  writeStartOffset: number
  writeEndOffset: number
  /** Later same-method writes may supersede this assignment; source order is not execution order. */
  supersession: 'none-observed' | 'possible-later-overwrite'
  confidence: 'candidate'
  evidence: 'simple-local-reference-assignment-and-live-allocation-binding'
  limitations: readonly ['allocation-site-may-represent-multiple-runtime-objects', 'field-receiver-identity-and-runtime-write-order-unresolved']
}

/**
 * Identify simple local object references assigned into fields.
 *
 * This records a candidate write provenance only. It does not infer that later
 * field reads observe this value: receiver identity, control flow, concurrency,
 * and runtime object identity are outside this static evidence.
 */
export function traceJavaFieldReferenceWrites(
  sources: readonly JavaParsedSource[],
  fieldAccesses: readonly JavaFieldAccessFact[],
  instances: readonly JavaObjectInstanceFact[],
): JavaFieldReferenceWrite[] {
  const output: JavaFieldReferenceWrite[] = []
  const blockedAccessIds = new Set(analyzeJavaFieldAccessVisibilityDiagnostics(sources, fieldAccesses)
    .map(item => item.id.slice(0, item.id.lastIndexOf(':visibility:'))))
  for (const source of sources) {
    for (const assignment of source.dataFlowFacts ?? []) {
      if (assignment.kind !== 'assignment' || !assignment.declarationId) continue
      const match = assignment.expression.trim().replace(/;$/, '').match(/^(.+?)\s*=\s*([A-Za-z_$][\w$]*)$/)
      if (!match) continue
      const left = match[1]!.trim()
      const variable = match[2]!
      const fieldMatch = left.match(/^(?:(this|super|[A-Za-z_$][\w$]*)\.)?([A-Za-z_$][\w$]*)$/)
      if (!fieldMatch) continue
      const receiver = fieldMatch[1] ?? 'this (implicit)'
      const fieldName = fieldMatch[2]!
      if (receiver === 'super') continue

      const writes = fieldAccesses.filter(access =>
        access.sourcePath === source.path
        && access.declarationId === assignment.declarationId
        && access.fieldName === fieldName
        && access.access === 'write'
        && access.startLine >= assignment.range.startLine
        && access.endLine <= assignment.range.endLine
        && (receiver === 'this'
          ? access.receiverExpression === 'this'
          : receiver === 'this (implicit)'
            ? access.receiverExpression === 'this (implicit)'
            : access.receiverExpression === receiver))
      if (writes.length !== 1) continue
      const access = writes[0]!
      if (blockedAccessIds.has(access.id)) continue
      const matching = instances.filter(instance =>
        instance.sourcePath === source.path
        && instance.declarationId === assignment.declarationId
        && instance.variableName === variable
        && instance.startOffset <= assignment.range.startOffset
        && assignment.range.startOffset < instance.endOffset)
      const allocationSites = new Map(matching.map(item => [item.creationCallSiteId, item]))
      if (allocationSites.size !== 1) continue
      const instance = [...allocationSites.values()][0]!
      if (!access.ownerQualifiedName) continue
      output.push({
        id: assignment.id + '->' + access.id,
        sourcePath: source.path,
        declarationId: assignment.declarationId,
        methodQualifiedName: access.methodQualifiedName,
        ownerQualifiedName: access.ownerQualifiedName,
        ...(access.fieldDeclarationId === undefined ? {} : { fieldDeclarationId: access.fieldDeclarationId }),
        receiverExpression: access.receiverExpression,
        fieldName,
        sourceVariable: variable,
        sourceAllocationSiteId: instance.creationCallSiteId,
        objectIdentity: 'allocation-site-only',
        writeLine: assignment.range.startLine,
        writeStartOffset: assignment.range.startOffset,
        writeEndOffset: assignment.range.endOffset,
        supersession: (source.dataFlowFacts ?? []).some(later => {
          if (later.kind !== 'assignment' || later.declarationId !== assignment.declarationId
            || later.range.startOffset <= assignment.range.startOffset) return false
          const laterExpression = later.expression.trim().replace(/;$/, '')
          const equalsIndex = laterExpression.indexOf('=')
          if (equalsIndex < 0) return false
          const laterLeft = laterExpression.slice(0, equalsIndex).replace(/[+\-*/%&|^]\s*$/, '').trim()
          return laterLeft === left
        }) ? 'possible-later-overwrite' : 'none-observed',
        confidence: 'candidate',
        evidence: 'simple-local-reference-assignment-and-live-allocation-binding',
        limitations: ['allocation-site-may-represent-multiple-runtime-objects', 'field-receiver-identity-and-runtime-write-order-unresolved'],
      })
    }
  }
  return output
}


export interface JavaFieldReferenceWriteConflict {
  id: string
  ownerQualifiedName: string
  fieldName: string
  fieldDeclarationId?: string
  writerDeclarationIds: string[]
  writerKinds: ('constructor' | 'method' | 'unknown')[]
  candidateWriteIds: string[]
  kind: 'constructor-and-method-writes' | 'multiple-writer-methods'
  confidence: 'candidate'
  limitation: 'cross-method-invocation-order-and-control-flow-unresolved'
}

/**
 * Report fields with candidate writes from multiple declarations.
 * This describes a static conflict surface, not a claim that every writer
 * executes or that any particular write wins at runtime.
 */
export function analyzeJavaFieldReferenceWriteConflicts(
  sources: readonly JavaParsedSource[],
  writes: readonly JavaFieldReferenceWrite[],
): JavaFieldReferenceWriteConflict[] {
  const declarations = new Map(sources.flatMap(source => source.declarations).map(item => [item.id, item]))
  const groups = new Map<string, JavaFieldReferenceWrite[]>()
  for (const write of writes) {
    const key = write.fieldDeclarationId !== undefined
      ? 'field-id:' + write.fieldDeclarationId
      : write.ownerQualifiedName + '#' + write.fieldName
    const group = groups.get(key) ?? []
    group.push(write)
    groups.set(key, group)
  }

  const conflicts: JavaFieldReferenceWriteConflict[] = []
  for (const group of groups.values()) {
    const writers = [...new Map(group.map(write => [write.declarationId, write])).values()]
      .sort((left, right) => left.declarationId.localeCompare(right.declarationId))
    if (writers.length < 2) continue
    const writerKinds = writers.map(write => {
      const declaration = declarations.get(write.declarationId)
      return declaration?.kind === 'constructorDeclaration' ? 'constructor' as const
        : declaration?.kind === 'methodDeclaration' ? 'method' as const : 'unknown' as const
    })
    const hasConstructor = writerKinds.includes('constructor')
    const hasMethod = writerKinds.includes('method')
    conflicts.push({
      id: (writers[0]!.fieldDeclarationId ?? writers[0]!.ownerQualifiedName + '#' + writers[0]!.fieldName)
        + ':' + writers.map(item => item.declarationId).sort().join('|'),
      ownerQualifiedName: writers[0]!.ownerQualifiedName,
      fieldName: writers[0]!.fieldName,
      ...(writers[0]!.fieldDeclarationId === undefined ? {} : { fieldDeclarationId: writers[0]!.fieldDeclarationId }),
      writerDeclarationIds: writers.map(item => item.declarationId).sort(),
      writerKinds,
      candidateWriteIds: group.map(item => item.id).sort(),
      kind: hasConstructor && hasMethod ? 'constructor-and-method-writes' : 'multiple-writer-methods',
      confidence: 'candidate',
      limitation: 'cross-method-invocation-order-and-control-flow-unresolved',
    })
  }
  return conflicts
}
