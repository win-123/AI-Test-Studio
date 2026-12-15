import type { JavaParsedSource } from './parser.js'
import type { JavaFieldAccessFact } from './field-access-flow.js'
import type { JavaFieldReferenceWrite } from './field-reference-flow.js'

export interface JavaFieldReferenceRead {
  id: string
  writeId: string
  readId: string
  sourcePath: string
  writerDeclarationId: string
  readerDeclarationId: string
  ownerQualifiedName: string
  fieldName: string
  sourceAllocationSiteId: string
  objectIdentity: 'allocation-site-only'
  confidence: 'candidate'
  evidence: 'unique-same-class-this-field-write-and-read'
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

export interface JavaFieldReferenceReadUnresolved {
  id: string
  readId: string
  sourcePath: string
  readerDeclarationId: string
  ownerQualifiedName: string | null
  fieldName: string
  candidateWriteIds: string[]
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
    value === 'this' || value === 'this (implicit)'

  for (const read of accesses) {
    if (read.access !== 'read') continue
    const base = {
      id: 'read-analysis:' + read.id,
      readId: read.id,
      sourcePath: read.sourcePath,
      readerDeclarationId: read.declarationId,
      ownerQualifiedName: read.ownerQualifiedName ?? null,
      fieldName: read.fieldName,
    }
    const report = (
      reason: JavaFieldReferenceReadUnresolvedReason,
      candidateWriteIds: string[] = [],
    ) => unresolved.push({
      ...base,
      candidateWriteIds: candidateWriteIds.sort(),
      reason,
      confidence: 'unresolved',
      limitation: 'enclosing-this-instance-identity-and-runtime-write-order-unresolved',
    })

    if (!read.ownerQualifiedName || !supportedReceiver(read.receiverExpression)) {
      report('unsupported-receiver')
      continue
    }
    const fieldDeclarations = declarations.filter(item =>
      item.kind === 'fieldDeclaration'
      && item.name === read.fieldName
      && declarations.some(type => type.id === item.ownerId && type.qualifiedName === read.ownerQualifiedName))
    if (fieldDeclarations.length !== 1) {
      report('field-declaration-missing-or-ambiguous')
      continue
    }
    if (fieldDeclarations[0]!.modifiers.includes('static')) {
      report('static-field-not-supported')
      continue
    }

    const sameFieldWrites = writes.filter(write =>
      write.ownerQualifiedName === read.ownerQualifiedName
      && write.fieldName === read.fieldName
      && write.declarationId !== read.declarationId
      && supportedReceiver(write.receiverExpression))
    const liveWrites = sameFieldWrites.filter(write => write.supersession === 'none-observed')
    if (liveWrites.length === 0) {
      report(sameFieldWrites.length > 0 ? 'only-superseded-writers' : 'no-candidate-writer',
        sameFieldWrites.map(write => write.id))
      continue
    }
    if (liveWrites.length !== 1) {
      report('multiple-candidate-writers', liveWrites.map(write => write.id))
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
      sourceAllocationSiteId: write.sourceAllocationSiteId,
      objectIdentity: 'allocation-site-only',
      confidence: 'candidate',
      evidence: 'unique-same-class-this-field-write-and-read',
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
