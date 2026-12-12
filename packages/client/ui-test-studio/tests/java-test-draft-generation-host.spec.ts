import { describe, expect, it } from 'vitest'
import { handleJavaTestDraftGenerationRequest } from '../src/java-test-draft-generation-host.js'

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
      projectId: 'project-1', paths: ['src/main/java/PaymentService.java'], recommendation: { ...recommendation, methodDescriptor: 'not-a-descriptor' },
    }), dependencies)
    expect(response.status).toBe(400)
  })

  it('rejects missing projects before parser access', async () => {
    const response = await handleJavaTestDraftGenerationRequest(post({
      projectId: 'missing', paths: ['src/main/java/PaymentService.java'], recommendation,
    }), dependencies)
    expect(response.status).toBe(404)
  })

  it('requires POST', async () => {
    const response = await handleJavaTestDraftGenerationRequest(new Request('http://localhost/generate'), dependencies)
    expect(response.status).toBe(405)
  })
})