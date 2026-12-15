import { describe, expect, it } from 'vitest'
import type { JavaCallGraph } from '../src/call-graph.js'
import type { JavaDeclaration, JavaParsedSource } from '../src/parser.js'
import { mapJavaCallArgumentsToParameters } from '../src/parameter-flow.js'

function declaration(
  id: string, name: string, ownerId: string | null, parameterNames: string[], signature: string,
): JavaDeclaration {
  return {
    id, kind: 'methodDeclaration', name, ownerId, qualifiedName: `com.acme.${name}`,
    signature, type: 'void', parameterTypes: signature.slice(signature.indexOf('(') + 1, signature.lastIndexOf(')')).split(',').filter(Boolean), parameterNames, modifiers: ['public'], annotations: [],
    isStatic: false, isAbstract: false, isDefault: false, isVarargs: false,
    range: { startOffset: 0, endOffset: 20, startLine: 1, endLine: 2 },
  }
}

const source: JavaParsedSource = {
  path: 'src/OrderService.java',
  parser: { id: 'tree-sitter-java', grammarVersion: 'test' },
  packageName: 'com.acme', imports: [],
  declarations: [
    declaration('caller', 'load', 'service', ['orderId'], 'load(String)'),
    declaration('target', 'findById', 'repository', ['id'], 'findById(String)'),
  ],
  callSites: [{
    id: 'call-find', kind: 'methodInvocation', callerDeclarationId: 'caller',
    name: 'findById', receiver: 'repository', argumentCount: 1,
    argumentTypes: [null], argumentExpressions: ['orderId.trim()'],
    range: { startOffset: 10, endOffset: 30, startLine: 1, endLine: 1 },
  }],
  diagnostics: [],
}

const graph: JavaCallGraph = {
  nodes: [
    { id: 'caller', path: source.path, kind: 'methodDeclaration', name: 'load', qualifiedName: 'com.acme.load', signature: 'load(String)' },
    { id: 'target', path: source.path, kind: 'methodDeclaration', name: 'findById', qualifiedName: 'com.acme.findById', signature: 'findById(String)' },
  ],
  edges: [{
    id: 'call-find', sourceId: 'caller', callSiteId: 'call-find', targetId: 'target',
    resolution: 'resolved', reason: 'same-type-match',
  }],
  resolvedCount: 1, unresolvedCount: 0, ambiguousCount: 0,
}

describe('mapJavaCallArgumentsToParameters', () => {
  it('maps source argument expressions to target parameter names and types', () => {
    expect(mapJavaCallArgumentsToParameters([source], graph)).toEqual([{
      confidence: 'resolved',
      edgeId: 'call-find', callSiteId: 'call-find',
      sourceDeclarationId: 'caller', targetDeclarationId: 'target',
      sourceQualifiedName: 'com.acme.load', targetQualifiedName: 'com.acme.findById',
      sourcePath: source.path, targetPath: source.path,
      bindings: [{
        index: 0, parameterName: 'id', parameterType: 'String',
        argumentExpression: 'orderId.trim()', argumentType: null, evidence: 'source-expression',
      }],
    }])
  })

  it('keeps positional evidence when expression text is unavailable', () => {
    const withoutExpression: JavaParsedSource = {
      ...source, callSites: [{ ...source.callSites[0]!, argumentExpressions: undefined }],
    }
    expect(mapJavaCallArgumentsToParameters([withoutExpression], graph)[0]?.bindings[0]).toMatchObject({
      parameterName: 'id', argumentExpression: null, evidence: 'argument-position-only',
    })
  })


  it('keeps a unique target as a candidate when argument type evidence is insufficient', () => {
    const candidateGraph: JavaCallGraph = {
      ...graph,
      edges: [{
        ...graph.edges[0]!, targetId: null, candidateTargetId: 'target',
        resolution: 'unresolved', reason: 'insufficient-argument-type-information',
      }],
      resolvedCount: 0, unresolvedCount: 1,
    }
    expect(mapJavaCallArgumentsToParameters([source], candidateGraph)[0]).toMatchObject({
      confidence: 'candidate',
      targetDeclarationId: 'target',
      bindings: [{ argumentExpression: 'orderId.trim()', parameterName: 'id', evidence: 'source-expression' }],
    })
  })

  it('does not infer parameter flow from unresolved or ambiguous calls', () => {
    const unresolved: JavaCallGraph = {
      ...graph,
      edges: [{ ...graph.edges[0]!, targetId: null, resolution: 'unresolved' }],
      resolvedCount: 0, unresolvedCount: 1,
    }
    expect(mapJavaCallArgumentsToParameters([source], unresolved)).toEqual([])
  })
})
