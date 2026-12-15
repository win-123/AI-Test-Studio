import type { JavaParsedSource } from './parser.js'
import type { JavaFieldAccessFact } from './field-access-flow.js'
import type { JavaObjectInstanceFact } from './object-instance-flow.js'

export interface JavaFieldReferenceWrite {
  id: string
  sourcePath: string
  declarationId: string
  methodQualifiedName: string
  ownerQualifiedName: string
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
          const laterLeft = laterExpression.slice(0, equalsIndex).replace(/[+\\-*/%&|^]\\s*$/, '').trim()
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
