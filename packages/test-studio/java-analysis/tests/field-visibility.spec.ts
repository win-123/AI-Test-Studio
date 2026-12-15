import { describe, expect, it } from 'vitest'
import type { JavaParsedSource } from '../src/parser.js'
import type { JavaFieldAccessFact } from '../src/field-access-flow.js'
import { analyzeJavaFieldAccessVisibilityDiagnostics } from '../src/field-visibility.js'

const makeSource = (path: string, pkg: string, typeId: string, typeName: string,
  superClass?: string, fieldModifiers: string[] = []) : JavaParsedSource => ({
  path, parser: { id: 'tree-sitter-java', grammarVersion: 'test' }, packageName: pkg,
  imports: [], callSites: [], diagnostics: [],
  declarations: [
    { id: typeId, kind: 'classDeclaration', name: typeName, ownerId: null,
      qualifiedName: pkg + '.' + typeName, signature: null, type: null,
      modifiers: [], annotations: [], isStatic: false, isAbstract: false,
      isDefault: false, isVarargs: false, ...(superClass ? { superClass } : {}),
      range: { startOffset: 0, endOffset: 100, startLine: 1, endLine: 8 } },
    { id: 'method-' + typeId, kind: 'methodDeclaration', name: 'read', ownerId: typeId,
      qualifiedName: pkg + '.' + typeName + '.read', signature: '()', type: 'void',
      modifiers: [], annotations: [], isStatic: false, isAbstract: false,
      isDefault: false, isVarargs: false,
      range: { startOffset: 10, endOffset: 80, startLine: 2, endLine: 7 } },
    { id: 'field-' + typeId, kind: 'fieldDeclaration', name: 'token', ownerId: typeId,
      qualifiedName: pkg + '.' + typeName + '.token', signature: null, type: 'String',
      modifiers: fieldModifiers, annotations: [], isStatic: false, isAbstract: false,
      isDefault: false, isVarargs: false,
      range: { startOffset: 5, endOffset: 9, startLine: 2, endLine: 2 } },
  ],
})
const access = (sourcePath: string, declarationId: string, receiverExpression = 'this',
  receiverType?: string): JavaFieldAccessFact => ({
  id: 'read-token', declarationId, methodName: 'read', methodQualifiedName: 'read',
  ownerQualifiedName: 'pkg.Child', fieldDeclarationId: 'field-parent',
  receiverExpression, ...(receiverType ? { receiverType } : {}),
  fieldName: 'token', access: 'read', sourcePath, startLine: 4, endLine: 4,
  confidence: 'syntax-only', evidence: 'tree-sitter-field-access',
})

describe('analyzeJavaFieldAccessVisibilityDiagnostics', () => {
  it('allows public cross-package access and rejects private superclass access', () => {
    const parent = makeSource('Parent.java', 'one', 'parent', 'Parent', undefined, ['public'])
    const child = makeSource('Child.java', 'two', 'child', 'Child', 'one.Parent')
    const publicAccess = access(child.path, 'method-child')
    expect(analyzeJavaFieldAccessVisibilityDiagnostics([parent, child], [publicAccess])).toEqual([])
    const privateParent = makeSource('Parent.java', 'one', 'parent', 'Parent', undefined, ['private'])
    expect(analyzeJavaFieldAccessVisibilityDiagnostics([privateParent, child], [publicAccess]))
      .toMatchObject([{ reason: 'inaccessible-field', fieldDeclarationId: 'field-parent' }])
  })

  it('allows protected cross-package access through this but does not guess arbitrary receiver type', () => {
    const parent = makeSource('Parent.java', 'one', 'parent', 'Parent', undefined, ['protected'])
    const child = makeSource('Child.java', 'two', 'child', 'Child', 'one.Parent')
    const thisAccess = access(child.path, 'method-child', 'this')
    expect(analyzeJavaFieldAccessVisibilityDiagnostics([parent, child], [thisAccess])).toEqual([])
    const unknownReceiver = access(child.path, 'method-child', 'other')
    expect(analyzeJavaFieldAccessVisibilityDiagnostics([parent, child], [unknownReceiver]))
      .toMatchObject([{ reason: 'unresolved-protected-receiver', confidence: 'unresolved' }])
  })


  it('applies the protected receiver constraint using the compile-time receiver type', () => {
    const parent = makeSource('Parent.java', 'one', 'parent', 'Parent', undefined, ['protected'])
    const child = makeSource('Child.java', 'two', 'child', 'Child', 'one.Parent')
    const baseTypedReceiver = access(child.path, 'method-child', 'parentRef', 'one.Parent')
    expect(analyzeJavaFieldAccessVisibilityDiagnostics([parent, child], [baseTypedReceiver]))
      .toMatchObject([{ reason: 'inaccessible-field', confidence: 'candidate' }])

    const childTypedReceiver = access(child.path, 'method-child', 'childRef', 'two.Child')
    expect(analyzeJavaFieldAccessVisibilityDiagnostics([parent, child], [childTypedReceiver])).toEqual([])
  })

  it('resolves inherited protected fields through wildcard imports', () => {
    const parent = makeSource('Parent.java', 'one', 'parent', 'Parent', undefined, ['protected'])
    const child = {
      ...makeSource('Child.java', 'two', 'child', 'Child', 'Parent'),
      imports: [{ name: 'one.*', isStatic: false, isWildcard: true }],
    }
    expect(analyzeJavaFieldAccessVisibilityDiagnostics([parent, child], [
      access(child.path, 'method-child', 'this'),
    ])).toEqual([])
  })

  it('allows package-private access only in the same package', () => {
    const parent = makeSource('Parent.java', 'one', 'parent', 'Parent')
    const samePackage = makeSource('Child.java', 'one', 'child', 'Child', 'Parent')
    const otherPackage = makeSource('Other.java', 'two', 'other', 'Other', 'one.Parent')
    expect(analyzeJavaFieldAccessVisibilityDiagnostics([parent, samePackage], [
      access(samePackage.path, 'method-child'),
    ])).toEqual([])
    expect(analyzeJavaFieldAccessVisibilityDiagnostics([parent, otherPackage], [
      access(otherPackage.path, 'method-other'),
    ])).toMatchObject([{ reason: 'inaccessible-field' }])
  })
})
