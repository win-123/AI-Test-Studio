import { describe, expect, it } from 'vitest'
import type { JavaParsedSource } from '../src/parser.js'
import { extractJavaFieldAccessFacts } from '../src/field-access-flow.js'

const source: JavaParsedSource = {
  path: 'src/OrderService.java',
  parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
  packageName: 'com.acme', imports: [],
  declarations: [
    { id: 'class-order', kind: 'classDeclaration', name: 'OrderService', ownerId: null,
      qualifiedName: 'com.acme.OrderService', signature: null, type: null, modifiers: [],
      annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 0, endOffset: 200, startLine: 1, endLine: 12 } },
    { id: 'field-status', kind: 'fieldDeclaration', name: 'status', ownerId: 'class-order',
      qualifiedName: 'com.acme.OrderService.status', signature: null, type: 'String', modifiers: [],
      annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 10, endOffset: 20, startLine: 2, endLine: 2 } },
    { id: 'method-update', kind: 'methodDeclaration', name: 'update', ownerId: 'class-order',
      qualifiedName: 'com.acme.OrderService.update', signature: '()', type: 'void', modifiers: [],
      annotations: [], isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
      range: { startOffset: 30, endOffset: 100, startLine: 4, endLine: 8 } },
  ],
  callSites: [],
  dataFlowFacts: [
    { id: 'write-status', declarationId: 'method-update', kind: 'field-access',
      syntaxType: 'field_access', expression: 'this.status',
      range: { startOffset: 40, endOffset: 51, startLine: 5, endLine: 5 } },
    { id: 'assignment-status', declarationId: 'method-update', kind: 'assignment',
      syntaxType: 'assignment_expression', expression: 'this.status = next',
      range: { startOffset: 40, endOffset: 62, startLine: 5, endLine: 5 } },
    { id: 'read-status', declarationId: 'method-update', kind: 'field-access',
      syntaxType: 'field_access', expression: 'this.status',
      range: { startOffset: 70, endOffset: 81, startLine: 7, endLine: 7 } },
  ],
  diagnostics: [],
}

describe('extractJavaFieldAccessFacts', () => {
  it('distinguishes explicit field writes and reads and resolves this.field against the current class', () => {
    expect(extractJavaFieldAccessFacts([source])).toEqual([
      {
        id: 'write-status', declarationId: 'method-update',
        ownerQualifiedName: 'com.acme.OrderService', receiverExpression: 'this',
        fieldName: 'status', access: 'write', sourcePath: source.path,
        startLine: 5, endLine: 5, confidence: 'declared-on-current-class',
        evidence: 'tree-sitter-field-access',
      },
      {
        id: 'read-status', declarationId: 'method-update',
        ownerQualifiedName: 'com.acme.OrderService', receiverExpression: 'this',
        fieldName: 'status', access: 'read', sourcePath: source.path,
        startLine: 7, endLine: 7, confidence: 'declared-on-current-class',
        evidence: 'tree-sitter-field-access',
      },
    ])
  })

  it('does not claim a receiver type for an arbitrary object expression', () => {
    const external = {
      ...source,
      dataFlowFacts: [{
        id: 'external', declarationId: 'method-update', kind: 'field-access' as const,
        syntaxType: 'field_access', expression: 'request.status',
        range: { startOffset: 90, endOffset: 104, startLine: 8, endLine: 8 },
      }],
    }
    expect(extractJavaFieldAccessFacts([external])[0]).toMatchObject({
      receiverExpression: 'request', fieldName: 'status',
      confidence: 'syntax-only', access: 'read',
    })
  })
})
