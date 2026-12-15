import { describe, expect, it } from 'vitest'
import type { JavaParsedSource } from '../src/parser.js'
import type { JavaFieldAccessFact } from '../src/field-access-flow.js'
import type { JavaFieldReferenceWrite } from '../src/field-reference-flow.js'
import { analyzeJavaFieldReferenceFlow } from '../src/field-reference-diagnostics-flow.js'

const makeSource = (fieldIds: string[], withAccess = false): JavaParsedSource => ({
  path: 'src/Service.java',
  parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
  packageName: 'p',
  imports: [],
  callSites: [],
  diagnostics: [],
  declarations: [
    { id: 'type', kind: 'classDeclaration', name: 'Service', ownerId: null,
      qualifiedName: 'p.Service', signature: null, type: null, modifiers: [],
      annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 10 } },
    { id: 'writer', kind: 'methodDeclaration', name: 'writer', ownerId: 'type',
      qualifiedName: 'p.Service.writer', signature: '()', type: 'void', modifiers: [],
      annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 10, endOffset: 40, startLine: 2, endLine: 4 } },
    { id: 'reader', kind: 'methodDeclaration', name: 'reader', ownerId: 'type',
      qualifiedName: 'p.Service.reader', signature: '()', type: 'void', modifiers: [],
      annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 45, endOffset: 80, startLine: 5, endLine: 8 } },
    ...fieldIds.map(id => ({ id, kind: 'fieldDeclaration' as const, name: 'token',
      ownerId: 'type', qualifiedName: 'p.Service.token', signature: null, type: 'Object',
      modifiers: [], annotations: [], isStatic: false, isAbstract: false,
      isDefault: false, isVarargs: false,
      range: { startOffset: 5, endOffset: 9, startLine: 1, endLine: 1 } })),
  ],
  ...(withAccess ? { dataFlowFacts: [{
    id: 'missing-access', declarationId: 'reader', kind: 'field-access' as const,
    syntaxType: 'field_access', expression: 'this.token',
    range: { startOffset: 60, endOffset: 70, startLine: 6, endLine: 6 },
  }] } : {}),
})

const access = (overrides: Partial<JavaFieldAccessFact> = {}): JavaFieldAccessFact => ({
  id: 'missing-access', declarationId: 'reader', methodName: 'reader',
  methodQualifiedName: 'p.Service.reader', ownerQualifiedName: 'p.Service',
  fieldDeclarationId: 'field-token', receiverExpression: 'this', fieldName: 'token',
  access: 'read', sourcePath: 'src/Service.java', startLine: 6, endLine: 6,
  confidence: 'declared-on-current-class', evidence: 'tree-sitter-field-access',
  ...overrides,
})

const write = (): JavaFieldReferenceWrite => ({
  id: 'assignment->missing-access', sourcePath: 'src/Service.java', declarationId: 'writer',
  methodQualifiedName: 'p.Service.writer', ownerQualifiedName: 'p.Service',
  fieldDeclarationId: 'field-token', receiverExpression: 'this', fieldName: 'token',
  sourceVariable: 'value', sourceAllocationSiteId: 'allocation-value',
  objectIdentity: 'allocation-site-only', writeLine: 3, writeStartOffset: 20,
  writeEndOffset: 30, supersession: 'none-observed', confidence: 'candidate',
  evidence: 'simple-local-reference-assignment-and-live-allocation-binding',
  limitations: ['allocation-site-may-represent-multiple-runtime-objects', 'field-receiver-identity-and-runtime-write-order-unresolved'],
})

describe('analyzeJavaFieldReferenceFlow', () => {
  it('preserves missing-field diagnostics and excludes invalid read/write links', () => {
    const result = analyzeJavaFieldReferenceFlow(
      [makeSource([], true)], [write()], [access()],
    )
    expect(result.diagnostics).toMatchObject([{ reason: 'missing-field', fieldName: 'token', accessId: 'missing-access', startOffset: 60, endOffset: 70 }])
    expect(result.writes).toEqual([])
    expect(result.reads.links).toEqual([])
  })

  it('preserves ambiguous-field candidates without linking to either declaration', () => {
    const result = analyzeJavaFieldReferenceFlow(
      [makeSource(['field-a', 'field-b'], true)],
      [write()], [access()],
    )
    expect(result.diagnostics).toMatchObject([{
      accessId: 'missing-access', startOffset: 60, endOffset: 70,
      reason: 'ambiguous-field',
      candidateFieldDeclarationIds: ['field-a', 'field-b'],
    }])
    expect(result.writes).toEqual([])
    expect(result.reads.links).toEqual([])
  })

  it('does not suppress a separate access with the same owner, receiver, and field name', () => {
    const result = analyzeJavaFieldReferenceFlow(
      [makeSource([], true)],
      [{ ...write(), id: 'assignment->valid-second-access' }],
      [access({ id: 'valid-second-access' })],
    )
    expect(result.diagnostics).toMatchObject([{ accessId: 'missing-access' }])
    expect(result.writes).toHaveLength(1)
    expect(result.reads.links).toMatchObject([{
      writeId: 'assignment->valid-second-access',
      readId: 'valid-second-access',
    }])
  })

  it('retains candidate links for a uniquely declared accessible field', () => {
    const result = analyzeJavaFieldReferenceFlow(
      [makeSource(['field-token'])],
      [write()], [access()],
    )
    expect(result.diagnostics).toEqual([])
    expect(result.writes).toHaveLength(1)
    expect(result.reads.links).toMatchObject([{
      writeId: 'assignment->missing-access', readId: 'missing-access',
      fieldDeclarationId: 'field-token', confidence: 'candidate',
    }])
  })
})
