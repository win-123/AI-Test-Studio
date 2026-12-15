import { describe, expect, it } from 'vitest'
import type { JavaParsedSource } from '../src/parser.js'
import { extractJavaDataFlowRelations } from '../src/data-flow.js'

const source: JavaParsedSource = {
  path: 'src/OrderService.java',
  parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
  packageName: 'com.acme', imports: [], declarations: [], callSites: [],
  dataFlowFacts: [
    {
      id: 'local', declarationId: 'load', kind: 'variable-declaration',
      syntaxType: 'variable_declarator', expression: 'normalized = orderId.trim()',
      range: { startOffset: 10, endOffset: 42, startLine: 2, endLine: 2 },
    },
    {
      id: 'assign', declarationId: 'load', kind: 'assignment',
      syntaxType: 'assignment_expression', expression: 'normalized = request.id()',
      range: { startOffset: 50, endOffset: 75, startLine: 3, endLine: 3 },
    },
    {
      id: 'return', declarationId: 'load', kind: 'return',
      syntaxType: 'return_statement', expression: 'return normalized;',
      range: { startOffset: 80, endOffset: 97, startLine: 4, endLine: 4 },
    },
  ],
  diagnostics: [],
}

describe('extractJavaDataFlowRelations', () => {
  it('extracts initializer, reassignment and return dependencies with source locations', () => {
    expect(extractJavaDataFlowRelations([source])).toEqual([
      {
        id: 'local', declarationId: 'load', kind: 'variable-initializer',
        targetIdentifier: 'normalized', sourceIdentifiers: ['orderId'],
        expression: 'orderId.trim()', sourcePath: source.path, startLine: 2, endLine: 2,
        evidence: 'tree-sitter-syntax',
      },
      {
        id: 'assign', declarationId: 'load', kind: 'variable-assignment',
        targetIdentifier: 'normalized', sourceIdentifiers: ['request'],
        expression: 'request.id()', sourcePath: source.path, startLine: 3, endLine: 3,
        evidence: 'tree-sitter-syntax',
      },
      {
        id: 'return', declarationId: 'load', kind: 'return-value',
        targetIdentifier: null, sourceIdentifiers: ['normalized'],
        expression: 'normalized', sourcePath: source.path, startLine: 4, endLine: 4,
        evidence: 'tree-sitter-syntax',
      },
    ])
  })

  it('ignores unsupported or malformed expressions rather than guessing a target', () => {
    const unsupported: JavaParsedSource = {
      ...source,
      dataFlowFacts: [{
        id: 'complex', declarationId: 'load', kind: 'variable-declaration',
        syntaxType: 'variable_declarator', expression: 'this.value += calculate(id)',
        range: { startOffset: 0, endOffset: 30, startLine: 1, endLine: 1 },
      }],
    }
    expect(extractJavaDataFlowRelations([unsupported])).toEqual([])
  })

  it('does not invent method ownership for facts outside a method declaration', () => {
    const outsideMethod: JavaParsedSource = {
      ...source,
      dataFlowFacts: [{
        id: 'field', declarationId: null, kind: 'variable-declaration',
        syntaxType: 'variable_declarator', expression: 'count = 1',
        range: { startOffset: 0, endOffset: 9, startLine: 1, endLine: 1 },
      }],
    }
    expect(extractJavaDataFlowRelations([outsideMethod])).toEqual([])
  })
})
