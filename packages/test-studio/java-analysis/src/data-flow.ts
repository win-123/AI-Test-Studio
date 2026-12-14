import type { JavaDataFlowFact, JavaParsedSource } from './parser.js'

export interface JavaDataFlowRelation {
  id: string
  declarationId: string
  kind: 'variable-initializer' | 'variable-assignment' | 'return-value'
  targetIdentifier: string | null
  sourceIdentifiers: string[]
  expression: string
  sourcePath: string
  startLine: number
  endLine: number
  evidence: 'tree-sitter-syntax'
}

const NON_VARIABLE_IDENTIFIERS = new Set([
  'this', 'super', 'null', 'true', 'false', 'new', 'return', 'throw',
  'instanceof', 'var', 'byte', 'short', 'int', 'long', 'float', 'double',
  'boolean', 'char', 'void',
])

function identifiers(expression: string): string[] {
  const values: string[] = []
  const pattern = /[A-Za-z_$][\w$]*/g
  for (const match of expression.matchAll(pattern)) {
    const index = match.index ?? 0
    const previous = expression.slice(0, index).trimEnd()
    const rest = expression.slice(index + match[0].length).trimStart()
    if (NON_VARIABLE_IDENTIFIERS.has(match[0]) || previous.endsWith('.') || rest.startsWith('(')) continue
    if (!values.includes(match[0])) values.push(match[0])
  }
  return values
}

/**
 * Produces lexical identifier dependencies from Tree-sitter statement facts.
 * This is source-level evidence only: it does not model scopes, aliasing,
 * control-flow reachability, field resolution, or runtime values.
 */
export function extractJavaDataFlowRelations(
  sources: readonly JavaParsedSource[],
): JavaDataFlowRelation[] {
  const relations: JavaDataFlowRelation[] = []
  for (const source of sources) {
    for (const fact of source.dataFlowFacts ?? []) {
      if (!fact.declarationId) continue
      const expression = fact.expression.trim().replace(/;$/, '').trim()
      let kind: JavaDataFlowRelation['kind']
      let targetIdentifier: string | null = null
      let valueExpression = expression

      if (fact.kind === 'return') {
        kind = 'return-value'
        valueExpression = expression.replace(/^return\b/, '').trim()
      } else {
        const assignment = expression.match(/^([A-Za-z_$][\w$]*)\s*=\s*([\s\S]+)$/)
        if (!assignment) continue
        targetIdentifier = assignment[1] ?? null
        valueExpression = assignment[2] ?? ''
        kind = fact.kind === 'variable-declaration' ? 'variable-initializer' : 'variable-assignment'
      }

      relations.push({
        id: fact.id, declarationId: fact.declarationId, kind, targetIdentifier,
        sourceIdentifiers: identifiers(valueExpression), expression: valueExpression,
        sourcePath: source.path, startLine: fact.range.startLine, endLine: fact.range.endLine,
        evidence: 'tree-sitter-syntax',
      })
    }
  }
  return relations
}
