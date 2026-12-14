import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { JavaParserBackend, JavaSyntaxNode } from '@ai-test-studio/java-analysis'
import { handleJavaAnalysisRequest } from '../src/java-analysis-host.js'
import {
  JavaWorkspaceAuthorizationError,
  resolveAuthorizedJavaWorkspace,
} from '../src/java-analysis-host.js'

const roots: string[] = []

async function createWorkspace(): Promise<string> {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ai-test-studio-java-host-'))
  const canonical = await realpath(root)
  roots.push(canonical)
  return canonical
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('resolveAuthorizedJavaWorkspace', () => {
  it('requires a workspace that was explicitly authorized', async () => {
    await expect(resolveAuthorizedJavaWorkspace(undefined))
      .rejects.toBeInstanceOf(JavaWorkspaceAuthorizationError)
    await expect(resolveAuthorizedJavaWorkspace(undefined))
      .rejects.toThrow('Authorize a project workspace before Java analysis.')
  })

  it('accepts the unchanged canonical non-root workspace directory', async () => {
    const root = await createWorkspace()
    await expect(resolveAuthorizedJavaWorkspace(root)).resolves.toBe(root)
  })

  it('rejects a workspace whose canonical path changed after authorization', async () => {
    if (process.platform === 'win32') return
    const root = await createWorkspace()
    const alias = path.join(os.tmpdir(), `ai-test-studio-java-alias-${process.pid}-${Date.now()}`)
    roots.push(alias)
    await symlink(root, alias, 'dir')
    await expect(resolveAuthorizedJavaWorkspace(alias))
      .rejects.toThrow('The authorized workspace path changed after authorization.')
  })

  it('rejects filesystem roots as project workspaces', async () => {
    const filesystemRoot = path.parse(process.cwd()).root
    await expect(resolveAuthorizedJavaWorkspace(filesystemRoot))
      .rejects.toThrow('The authorized workspace is no longer a valid non-root directory.')
  })

  it('rejects a workspace that was removed after authorization', async () => {
    const root = await createWorkspace()
    await rm(root, { recursive: true, force: true })
    await expect(resolveAuthorizedJavaWorkspace(root))
      .rejects.toThrow('The authorized workspace is no longer available.')
  })
})


function javaFixtureBackend(): JavaParserBackend {
  const source = 'class PaymentService { void run() { charge(); } @GetMapping("/charge") void charge() { persist(); } void persist() {} }'
  const runStart = source.indexOf('void run')
  const runBodyStart = source.indexOf('{', runStart)
  const runEnd = source.indexOf('}', runBodyStart) + 1
  const callStart = source.indexOf('charge();')
  const targetStart = source.indexOf('void charge')
  const targetEnd = source.indexOf('}', targetStart) + 1
  const persistStart = source.indexOf('void persist')
  const persistEnd = source.indexOf('}', persistStart) + 1
  const persistCallStart = source.indexOf('persist();')
  const method = (name: string, start: number, end: number, children: JavaSyntaxNode[] = [], annotationSources: string[] = []): JavaSyntaxNode => ({
    kind: 'methodDeclaration', name, parameterTypes: [], type: 'void',
    ...(annotationSources.length ? { annotationSources } : {}),
    range: { startOffset: start, endOffset: end, startLine: 1, endLine: 1 },
    children,
  })
  const root: JavaSyntaxNode = {
    kind: 'compilationUnit',
    range: { startOffset: 0, endOffset: source.length, startLine: 1, endLine: 1 },
    children: [{
      kind: 'classDeclaration', name: 'PaymentService',
      range: { startOffset: 0, endOffset: source.length, startLine: 1, endLine: 1 },
      children: [
        method('run', runStart, runEnd, [{
          kind: 'methodInvocation', name: 'charge', argumentCount: 0, argumentTypes: [],
          range: { startOffset: callStart, endOffset: callStart + 'charge()'.length, startLine: 1, endLine: 1 },
        }]),
        method('charge', targetStart, targetEnd, [{
          kind: 'methodInvocation', name: 'persist', argumentCount: 0, argumentTypes: [],
          range: { startOffset: persistCallStart, endOffset: persistCallStart + 'persist()'.length, startLine: 1, endLine: 1 },
        }, {
          kind: 'other', syntaxType: 'variable_declarator', syntaxText: 'normalized = orderId.trim()',
          range: { startOffset: persistCallStart + 1, endOffset: persistCallStart + 24, startLine: 1, endLine: 1 },
        }, {
          kind: 'other', syntaxType: 'return_statement', syntaxText: 'return normalized;',
          range: { startOffset: persistCallStart + 25, endOffset: persistCallStart + 43, startLine: 1, endLine: 1 },
        }], ['@GetMapping("/charge")']),
        method('persist', persistStart, persistEnd),
      ],
    }],
  }
  return {
    id: 'fixture-tree-sitter-java',
    grammarVersion: 'fixture-1',
    parse: () => root,
  }
}

function javaAnalysisRequest(body: unknown): Request {
  return new Request('http://localhost/api/test-studio/projects/java-analysis', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('Java analysis HTTP route', () => {
  it('validates request shape, content type, and project existence', async () => {
    const dependencies = {
      getProject: () => undefined,
      getParserBackend: () => javaFixtureBackend(),
      isParserInitializationFailed: () => false,
    }
    const invalid = await handleJavaAnalysisRequest(javaAnalysisRequest({ projectId: 'p1', paths: [] }), dependencies)
    expect(invalid.status).toBe(400)
    const missing = await handleJavaAnalysisRequest(javaAnalysisRequest({ projectId: 'missing', paths: ['A.java'] }), dependencies)
    expect(missing.status).toBe(404)
    const wrongContentType = await handleJavaAnalysisRequest(new Request('http://localhost/api/test-studio/projects/java-analysis', {
      method: 'POST', body: '{}',
    }), dependencies)
    expect(wrongContentType.status).toBe(422)
  })

  it('distinguishes parser-not-ready from parser-initialization failure', async () => {
    const base = {
      getProject: () => ({ id: 'p1', workspacePath: undefined }),
      getParserBackend: () => null,
    }
    const pending = await handleJavaAnalysisRequest(javaAnalysisRequest({ projectId: 'p1', paths: ['A.java'] }), {
      ...base, isParserInitializationFailed: () => false,
    })
    expect(pending.status).toBe(503)
    expect(await pending.json()).toMatchObject({ error: 'Java parser runtime is not ready.' })
    const failed = await handleJavaAnalysisRequest(javaAnalysisRequest({ projectId: 'p1', paths: ['A.java'] }), {
      ...base, isParserInitializationFailed: () => true,
    })
    expect(failed.status).toBe(503)
    expect(await failed.json()).toMatchObject({ error: 'Java parser runtime could not be initialized in this Host environment.' })
  })

  it('rejects projects without a previously authorized workspace', async () => {
    const response = await handleJavaAnalysisRequest(javaAnalysisRequest({ projectId: 'p1', paths: ['A.java'] }), {
      getProject: () => ({ id: 'p1' }),
      getParserBackend: () => javaFixtureBackend(),
      isParserInitializationFailed: () => false,
    })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ error: 'Authorize a project workspace before Java analysis.' })
  })

  it('loads selected Java sources and returns parser output plus resolved call graph', async () => {
    const root = await createWorkspace()
    const source = 'class PaymentService { void run() { charge(); } void charge() {} }'
    await writeFile(path.join(root, 'PaymentService.java'), source)
    const response = await handleJavaAnalysisRequest(javaAnalysisRequest({
      projectId: 'payments', paths: ['PaymentService.java'],
    }), {
      getProject: () => ({ id: 'payments', workspacePath: root }),
      getParserBackend: () => javaFixtureBackend(),
      isParserInitializationFailed: () => false,
    })
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('no-store')
    const result = await response.json()
    expect(result).toMatchObject({
      projectId: 'payments',
      parser: { id: 'fixture-tree-sitter-java', grammarVersion: 'fixture-1' },
      files: [{ path: 'PaymentService.java', declarations: [{ name: 'PaymentService' }, { name: 'run' }, { name: 'charge' }] }],
      callGraph: { resolvedCount: 1, unresolvedCount: 0, ambiguousCount: 0 },
    })
    expect(result.callGraph.edges[0]).toMatchObject({ resolution: 'resolved', reason: 'same-type-match' })
    expect(result.endpoints).toMatchObject([{ httpMethod: 'GET', path: '/charge', qualifiedName: 'PaymentService.charge', sourcePath: 'PaymentService.java', callChain: { nodes: [{ name: 'charge' }, { name: 'persist' }], edges: [{ resolution: 'resolved' }] } }])
    expect(result.endpoints[0]?.callChain.dataFlowRelations).toMatchObject([{ kind: 'variable-initializer', targetIdentifier: 'normalized', sourceIdentifiers: ['orderId'] }, { kind: 'return-value', sourceIdentifiers: ['normalized'] }])
    expect(result.endpoints[0]?.callChain.crossMethodObjectFlows).toEqual([])
    expect(result.endpoints[0]?.callChain.springDependencyFacts).toEqual([])
  })

  it('never reads a path that escapes the selected workspace', async () => {
    const root = await createWorkspace()
    const response = await handleJavaAnalysisRequest(javaAnalysisRequest({
      projectId: 'payments', paths: ['../outside.java'],
    }), {
      getProject: () => ({ id: 'payments', workspacePath: root }),
      getParserBackend: () => javaFixtureBackend(),
      isParserInitializationFailed: () => false,
    })
    expect(response.status).toBe(200)
    const result = await response.json()
    expect(result.files).toEqual([])
    expect(result.diagnostics[0]).toMatchObject({ code: 'INVALID_RELATIVE_PATH', path: '../outside.java' })
  })
})
