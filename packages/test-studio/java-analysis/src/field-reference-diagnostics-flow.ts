import type { JavaParsedSource } from './parser.js'
import type { JavaFieldAccessFact } from './field-access-flow.js'
import { analyzeJavaFieldNameDiagnostics, type JavaFieldNameDiagnostic } from './field-name-diagnostics.js'
import {
  analyzeJavaFieldReferenceWriteConflicts,
  type JavaFieldReferenceWrite,
  type JavaFieldReferenceWriteConflict,
} from './field-reference-flow.js'
import {
  analyzeJavaFieldReferenceReads,
  type JavaFieldReferenceReadAnalysis,
} from './field-reference-read-flow.js'

export interface JavaFieldReferenceFlowAnalysis {
  /** Candidate writes with any name/visibility-invalid access removed. */
  writes: JavaFieldReferenceWrite[]
  /** Candidate read links and unresolved read evidence after invalid accesses are removed. */
  reads: JavaFieldReferenceReadAnalysis
  /** Name and visibility diagnostics remain available even when their accesses are excluded. */
  diagnostics: JavaFieldNameDiagnostic[]
  writeConflicts: JavaFieldReferenceWriteConflict[]
}

/**
 * Compose field name/visibility diagnostics with reference read/write analysis.
 *
 * An access with a missing, ambiguous, unresolved, or inaccessible field is
 * excluded from candidate data-flow links. Diagnostics are retained separately
 * so callers do not lose the reason the access was excluded. Matching is
 * uses exact parser access identities where available. Legacy diagnostics
 * without an access identity fall back to declaration + receiver + field.
 */
export function analyzeJavaFieldReferenceFlow(
  sources: readonly JavaParsedSource[],
  writes: readonly JavaFieldReferenceWrite[],
  accesses: readonly JavaFieldAccessFact[],
): JavaFieldReferenceFlowAnalysis {
  const diagnostics = analyzeJavaFieldNameDiagnostics(sources)
  const invalidAccessIds = new Set(diagnostics.flatMap(item => item.accessId ? [item.accessId] : []))
  const invalidFallback = new Set(diagnostics.filter(item => !item.accessId).map(item =>
    [item.sourcePath, item.declarationId, item.receiverExpression, item.fieldName].join('\u0000')))
  const isInvalid = (sourcePath: string, declarationId: string, receiver: string, fieldName: string) =>
    invalidFallback.has([sourcePath, declarationId, receiver, fieldName].join('\u0000'))

  const safeAccesses = accesses.filter(access => !invalidAccessIds.has(access.id) && !isInvalid(
    access.sourcePath, access.declarationId, access.receiverExpression, access.fieldName))
  const safeWrites = writes.filter(write => {
    const linkedAccessId = write.id.split('->').at(-1)
    return !(linkedAccessId && invalidAccessIds.has(linkedAccessId)) && !isInvalid(
      write.sourcePath, write.declarationId, write.receiverExpression, write.fieldName)
  })
  const reads = analyzeJavaFieldReferenceReads(sources, safeWrites, safeAccesses)
  return {
    writes: safeWrites,
    reads,
    diagnostics,
    writeConflicts: analyzeJavaFieldReferenceWriteConflicts(sources, safeWrites),
  }
}
