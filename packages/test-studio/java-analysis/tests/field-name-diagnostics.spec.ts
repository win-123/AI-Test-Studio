import { describe, expect, it } from 'vitest'
import type { JavaParsedSource } from '../src/parser.js'
import { analyzeJavaFieldNameDiagnostics } from '../src/field-name-diagnostics.js'

const make = (path: string, pkg: string, id: string, name: string,
  superClass?: string, fieldIds: string[] = ['field']): JavaParsedSource => ({
  path, parser: { id: 'tree-sitter-java', grammarVersion: 'test' }, packageName: pkg,
  imports: [], callSites: [], diagnostics: [],
  declarations: [
    { id, kind: 'classDeclaration', name, ownerId: null, qualifiedName: pkg + '.' + name,
      signature: null, type: null, modifiers: [], annotations: [], isStatic: false,
      isAbstract: false, isDefault: false, isVarargs: false,
      ...(superClass ? { superClass } : {}),
      range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
    { id: 'method-' + id, kind: 'methodDeclaration', name: 'read', ownerId: id,
      qualifiedName: pkg + '.' + name + '.read', signature: '()', type: 'void',
      modifiers: [], annotations: [], isStatic: false, isAbstract: false,
      isDefault: false, isVarargs: false,
      range: { startOffset: 10, endOffset: 80, startLine: 2, endLine: 7 } },
    ...fieldIds.map((fieldId, index) => ({
      id: fieldId, kind: 'fieldDeclaration' as const, name: 'token', ownerId: id,
      qualifiedName: pkg + '.' + name + '.token' + index, signature: null, type: 'String',
      modifiers: [], annotations: [], isStatic: false, isAbstract: false,
      isDefault: false, isVarargs: false,
      range: { startOffset: 5 + index, endOffset: 9 + index, startLine: 2, endLine: 2 },
    })),
  ],
  dataFlowFacts: [{ id: 'access-' + id, declarationId: 'method-' + id, kind: 'field-access',
    syntaxType: 'field_access', expression: 'this.token',
    range: { startOffset: 30, endOffset: 40, startLine: 4, endLine: 4 } }],
})
describe('analyzeJavaFieldNameDiagnostics', () => {
  it('distinguishes missing and ambiguous declarations', () => {
    const missing = make('Missing.java', 'p', 'missing', 'Missing', undefined, [])
    const ambiguous = make('Ambiguous.java', 'p', 'ambiguous', 'Ambiguous', undefined, ['a', 'b'])
    expect(analyzeJavaFieldNameDiagnostics([missing])).toMatchObject([{ reason: 'missing-field' }])
    expect(analyzeJavaFieldNameDiagnostics([ambiguous])).toMatchObject([{ reason: 'ambiguous-field', candidateFieldDeclarationIds: ['a', 'b'] }])
  })
  it('resolves multi-character Java field names without treating them as malformed identifiers', () => {
    const parsed = make('Session.java', 'p', 'session', 'Session')
    parsed.declarations.find(item => item.id === 'field')!.name = 'sessionToken'
    parsed.dataFlowFacts = [{
      id: 'session-token-read', declarationId: 'method-session', kind: 'field-access',
      syntaxType: 'field_access', expression: 'this.sessionToken',
      range: { startOffset: 30, endOffset: 48, startLine: 4, endLine: 4 },
    }]
    expect(analyzeJavaFieldNameDiagnostics([parsed])).toEqual([])
  })
  it('uses the first declaring type for this and super field hiding', () => {
    const parent = make('Parent.java', 'p', 'parent', 'Parent')
    const child = make('Child.java', 'p', 'child', 'Child', 'Parent')
    child.dataFlowFacts = [{ id: 'super-read', declarationId: 'method-child', kind: 'field-access',
      syntaxType: 'field_access', expression: 'super.token',
      range: { startOffset: 30, endOffset: 41, startLine: 4, endLine: 4 } }]
    expect(analyzeJavaFieldNameDiagnostics([parent, child])).toEqual([])
  })
  it('does not report a missing field when the first matching declaration is private', () => {
    const parent = make('Parent.java', 'p1', 'parent', 'Parent')
    parent.declarations.find(item => item.id === 'field')!.modifiers = ['private']
    const child = make('Child.java', 'p2', 'child', 'Child', 'p1.Parent', [])
    child.dataFlowFacts = [{ id: 'private-super', declarationId: 'method-child', kind: 'field-access',
      syntaxType: 'field_access', expression: 'super.token',
      range: { startOffset: 30, endOffset: 41, startLine: 4, endLine: 4 } }]
    expect(analyzeJavaFieldNameDiagnostics([parent, child])).toMatchObject([
      { reason: 'inaccessible-field', candidateFieldDeclarationIds: ['field'] },
    ])
  })
})
