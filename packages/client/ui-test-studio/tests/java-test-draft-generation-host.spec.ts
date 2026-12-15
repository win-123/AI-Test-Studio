import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { handleJavaTestDraftGenerationRequest } from '../src/java-test-draft-generation-host.js'
import { createJavaSourceFingerprint } from '../src/java-source-fingerprint.js'

function post(body: unknown): Request {
  return new Request('http://localhost/api/test-studio/java/test-drafts/generate', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })
}
const dependencies = {
  getProject: (id: string) => id === 'project-1' ? { id, workspacePath: '/workspace' } : undefined,
  getParserBackend: () => null,
  isParserInitializationFailed: () => false,
}
const recommendation = {
  id: 'java-gap:refund', target: 'com.example.PaymentService.refund', methodName: 'refund',
  methodDescriptor: '()V', objective: 'Cover refund', suggestedChecks: ['Normal input'],
  rationale: 'Evidence-backed', evidence: ['JaCoCo METHOD counter'], confidence: 'evidence-backed',
  status: 'draft', callChains: [], entryPoints: [], unresolvedDependencies: [], testScenarios: [],
}

describe('Java JUnit draft generation Host boundary', () => {
  it('rejects requests without a valid evidence-backed recommendation', async () => {
    const response = await handleJavaTestDraftGenerationRequest(post({
      projectId: 'project-1', paths: ['src/main/java/PaymentService.java'], sourceFingerprint: '0'.repeat(64), recommendation: { ...recommendation, methodDescriptor: 'not-a-descriptor' },
    }), dependencies)
    expect(response.status).toBe(400)
  })

  it('rejects missing projects before parser access', async () => {
    const response = await handleJavaTestDraftGenerationRequest(post({
      projectId: 'missing', paths: ['src/main/java/PaymentService.java'], sourceFingerprint: '0'.repeat(64), recommendation,
    }), dependencies)
    expect(response.status).toBe(404)
  })

  it('rejects stale source evidence before parsing or generating a draft', async () => {
    const workspace = await mkdtemp(join(tmpdir(), 'ai-test-studio-java-'))
    try {
      const sourcePath = join(workspace, 'src/main/java/PaymentService.java')
      await mkdir(join(workspace, 'src/main/java'), { recursive: true })
      await writeFile(sourcePath, 'package com.example; class PaymentService { void refund() {} }', 'utf8')
      const parser = { id: 'test-parser', grammarVersion: 'test' } as never
      const sourceFingerprint = createJavaSourceFingerprint([{
        path: 'src/main/java/PaymentService.java',
        content: 'package com.example; class PaymentService { void refund() {} }',
      }])
      const response = await handleJavaTestDraftGenerationRequest(post({
        projectId: 'project-1',
        paths: ['src/main/java/PaymentService.java'],
        sourceFingerprint: '0'.repeat(64) === sourceFingerprint ? 'f'.repeat(64) : '0'.repeat(64),
        recommendation,
      }), {
        ...dependencies,
        getProject: id => id === 'project-1' ? { id, workspacePath: workspace } : undefined,
        getParserBackend: () => parser,
      })
      expect(response.status).toBe(409)
      expect((await response.json()).error).toMatch(/source changed after analysis/i)
    } finally {
      await rm(workspace, { recursive: true, force: true })
    }
  })

  it('requires POST', async () => {
    const response = await handleJavaTestDraftGenerationRequest(new Request('http://localhost/generate'), dependencies)
    expect(response.status).toBe(405)
  })
})