import type { JavaParsedSource } from './parser.js'
import type { JavaFieldAccessFact } from './field-access-flow.js'
import type { JavaFieldReferenceWrite } from './field-reference-flow.js'
import { analyzeJavaFieldAccessVisibilityDiagnostics } from './field-visibility.js'

export interface JavaFieldReferenceRead {
  id: string
  writeId: string
  readId: string
  sourcePath: string
  writerDeclarationId: string
  readerDeclarationId: string
  ownerQualifiedName: string
  fieldName: string
  fieldDeclarationId?: string
  sourceAllocationSiteId: string
  objectIdentity: 'allocation-site-only'
  confidence: 'candidate'
  evidence: 'unique-instance-field-declaration-write-and-read'
  limitations: readonly [
    'enclosing-this-instance-identity-unresolved',
    'field-write-read-order-and-control-flow-unresolved',
    'allocation-site-may-represent-multiple-runtime-objects'
  ]
}

export type JavaFieldReferenceReadUnresolvedReason =
  | 'field-declaration-missing-or-ambiguous'
  | 'static-field-not-supported'
  | 'no-candidate-writer'
  | 'multiple-candidate-writers'
  | 'only-superseded-writers'
  | 'unsupported-receiver'
  | 'inaccessible-field'
  | 'unresolved-protected-receiver'

export interface JavaFieldReferenceReadUnresolved {
  id: string
  readId: string
  sourcePath: string
  readerDeclarationId: string
  ownerQualifiedName: string | null
  fieldName: string
  fieldDeclarationId?: string
  candidateWriteIds: string[]
  candidateWriterDeclarationIds: string[]
  candidateWriterKinds: ('constructor' | 'method' | 'unknown')[]
  writerGroupKind: 'constructor-overloads' | 'constructor-and-method-writes' | 'multiple-writer-methods' | 'unknown-writer-kinds' | null
  conflictId: string | null
  reason: JavaFieldReferenceReadUnresolvedReason
  confidence: 'unresolved'
  limitation: 'enclosing-this-instance-identity-and-runtime-write-order-unresolved'
}

export interface JavaFieldReferenceReadAnalysis {
  links: JavaFieldReferenceRead[]
  unresolved: JavaFieldReferenceReadUnresolved[]
}

/**
 * Analyze same-class instance-field reads. Ambiguous or unsupported relations
 * are retained as structured unresolved evidence rather than silently dropped.
 * Every emitted link remains a candidate, never a runtime-proven value flow.
 */
export function analyzeJavaFieldReferenceReads(
  sources: readonly JavaParsedSource[],
  writes: readonly JavaFieldReferenceWrite[],
  accesses: readonly JavaFieldAccessFact[],
): JavaFieldReferenceReadAnalysis {
  const links: JavaFieldReferenceRead[] = []
  const unresolved: JavaFieldReferenceReadUnresolved[] = []
  const declarations = sources.flatMap(source => source.declarations)
  const supportedReceiver = (value: string): boolean =>
    value === 'this' || value === 'this (implicit)' || value === 'super'
  const visibilityByAccessId = new Map(analyzeJavaFieldAccessVisibilityDiagnostics(sources, accesses)
    .map(item => [item.id.slice(0, item.id.lastIndexOf(':visibility:')), item] as const))

  for (const read of accesses) {
    if (read.access !== 'read') continue
    const base = {
      id: 'read-analysis:' + read.id,
      readId: read.id,
      sourcePath: read.sourcePath,
      readerDeclarationId: read.declarationId,
      ownerQualifiedName: read.ownerQualifiedName ?? null,
      fieldName: read.fieldName,
      ...(read.fieldDeclarationId === undefined ? {} : { fieldDeclarationId: read.fieldDeclarationId }),
    }
    const report = (
      reason: JavaFieldReferenceReadUnresolvedReason,
      candidateWriteIds: string[] = [],
    ) => unresolved.push({
      ...base,
      candidateWriteIds: candidateWriteIds.sort(),
      candidateWriterDeclarationIds: [],
      candidateWriterKinds: [],
      writerGroupKind: null,
      conflictId: null,
      reason,
      confidence: 'unresolved',
      limitation: 'enclosing-this-instance-identity-and-runtime-write-order-unresolved',
    })

    const visibility = visibilityByAccessId.get(read.id)
    if (visibility) {
      report(visibility.reason)
      continue
    }

    if (!read.ownerQualifiedName || !supportedReceiver(read.receiverExpression)) {
      report('unsupported-receiver')
      continue
    }
    const fieldDeclarations = declarations.filter(item =>
      item.kind === 'fieldDeclaration'
      && (read.fieldDeclarationId !== undefined
        ? item.id === read.fieldDeclarationId
        : item.name === read.fieldName
          && declarations.some(type => type.id === item.ownerId && type.qualifiedName === read.ownerQualifiedName)))
    if (fieldDeclarations.length !== 1) {
      report('field-declaration-missing-or-ambiguous')
      continue
    }
    if (fieldDeclarations[0]!.modifiers.includes('static')) {
      report('static-field-not-supported')
      continue
    }

    const sameFieldWrites = writes.filter(write =>
      (read.fieldDeclarationId !== undefined
        ? write.fieldDeclarationId === read.fieldDeclarationId
        : write.ownerQualifiedName === read.ownerQualifiedName && write.fieldName === read.fieldName)
      && write.declarationId !== read.declarationId
      && supportedReceiver(write.receiverExpression))
    const liveWrites = sameFieldWrites.filter(write => write.supersession === 'none-observed')
    if (liveWrites.length === 0) {
      report(sameFieldWrites.length > 0 ? 'only-superseded-writers' : 'no-candidate-writer',
        sameFieldWrites.map(write => write.id))
      continue
    }
    if (liveWrites.length !== 1) {
      const writerIds = [...new Set(liveWrites.map(write => write.declarationId))].sort()
      const writerKinds = writerIds.map(id => {
        const declaration = declarations.find(item => item.id === id)
        return declaration?.kind === 'constructorDeclaration' ? 'constructor' as const
          : declaration?.kind === 'methodDeclaration' ? 'method' as const : 'unknown' as const
      })
      const constructors = writerKinds.filter(kind => kind === 'constructor').length
      const methods = writerKinds.filter(kind => kind === 'method').length
      const writerGroupKind = constructors > 1 && methods === 0 ? 'constructor-overloads' as const
        : constructors > 0 && methods > 0 ? 'constructor-and-method-writes' as const
          : methods > 1 && constructors === 0 ? 'multiple-writer-methods' as const
            : 'unknown-writer-kinds' as const
      const conflictId = read.ownerQualifiedName + '#' + read.fieldName + ':' + writerIds.join('|')
      unresolved.push({
        id: 'read-analysis:' + read.id,
        readId: read.id,
        sourcePath: read.sourcePath,
        readerDeclarationId: read.declarationId,
        ownerQualifiedName: read.ownerQualifiedName,
        fieldName: read.fieldName,
        ...(read.fieldDeclarationId === undefined ? {} : { fieldDeclarationId: read.fieldDeclarationId }),
        candidateWriteIds: liveWrites.map(write => write.id).sort(),
        candidateWriterDeclarationIds: writerIds,
        candidateWriterKinds: writerKinds,
        writerGroupKind,
        conflictId,
        reason: 'multiple-candidate-writers',
        confidence: 'unresolved',
        limitation: 'enclosing-this-instance-identity-and-runtime-write-order-unresolved',
      })
      continue
    }

    const write = liveWrites[0]!
    links.push({
      id: write.id + '->' + read.id,
      writeId: write.id,
      readId: read.id,
      sourcePath: read.sourcePath,
      writerDeclarationId: write.declarationId,
      readerDeclarationId: read.declarationId,
      ownerQualifiedName: read.ownerQualifiedName,
      fieldName: read.fieldName,
      ...(read.fieldDeclarationId === undefined ? {} : { fieldDeclarationId: read.fieldDeclarationId }),
      sourceAllocationSiteId: write.sourceAllocationSiteId,
      objectIdentity: 'allocation-site-only',
      confidence: 'candidate',
      evidence: 'unique-instance-field-declaration-write-and-read',
      limitations: [
        'enclosing-this-instance-identity-unresolved',
        'field-write-read-order-and-control-flow-unresolved',
        'allocation-site-may-represent-multiple-runtime-objects',
      ],
    })
  }
  return { links, unresolved }
}

/** Backward-compatible links-only projection; use analyzeJavaFieldReferenceReads to retain ambiguity. */
export function traceJavaFieldReferenceReads(
  sources: readonly JavaParsedSource[],
  writes: readonly JavaFieldReferenceWrite[],
  accesses: readonly JavaFieldAccessFact[],
): JavaFieldReferenceRead[] {
  return analyzeJavaFieldReferenceReads(sources, writes, accesses).links
}
