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

/**
 * Correlate a unique same-class this.field write with a read in another method.
 *
 * This is intentionally limited to explicit/implicit this receivers. It does
 * not equate arbitrary receiver expressions, static fields, or same-named
 * fields across classes. Even a unique match remains a candidate because the
 * enclosing this instance and runtime write/read ordering are not proven.
 */
export function traceJavaFieldReferenceReads(
  sources: readonly JavaParsedSource[],
  writes: readonly JavaFieldReferenceWrite[],
  accesses: readonly JavaFieldAccessFact[],
): JavaFieldReferenceRead[] {
  const output: JavaFieldReferenceRead[] = []
  const declarations = sources.flatMap(source => source.declarations)
  const supportedReceiver = (value: string): boolean =>
    value === 'this' || value === 'this (implicit)'

  for (const read of accesses) {
    if (read.access !== 'read' || !read.ownerQualifiedName || !supportedReceiver(read.receiverExpression)) continue
    const owner = declarations.find(item => item.kind === 'classDeclaration' || item.kind === 'recordDeclaration' || item.kind === 'enumDeclaration' || item.kind === 'interfaceDeclaration')
    const fieldDeclarations = declarations.filter(item =>
      item.kind === 'fieldDeclaration'
      && item.name === read.fieldName
      && declarations.some(type => type.id === item.ownerId && type.qualifiedName === read.ownerQualifiedName))
    if (fieldDeclarations.length !== 1 || fieldDeclarations[0]!.modifiers.includes('static')) continue
    const matchingWrites = writes.filter(write =>
      write.ownerQualifiedName === read.ownerQualifiedName
      && write.fieldName === read.fieldName
      && write.declarationId !== read.declarationId
      && supportedReceiver(write.receiverExpression))
    if (matchingWrites.length !== 1) continue
    const write = matchingWrites[0]!
    output.push({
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
  return output
}
