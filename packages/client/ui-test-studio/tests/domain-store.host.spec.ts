import { validateScenario } from '@ai-test-studio/domain'
import { resolveApiWorkflowStepIndex } from '../src/api-finding-provenance.js'
import type { TestScenario } from '@ai-test-studio/domain'
import { describe, expect, it } from 'vitest'
import {
  environmentRecordSchema,
  executionRecordSchema,
  apiRequestAssetRecordSchema,
  apiTestFindingRecordSchema,
  apiImportBatchReceiptSchema,
  projectRecordSchema,
  requirementRecordSchema,
  scenarioRecordSchema,
  apiTestStudioDomain,
  secretMetadataSchema,
  containsSecretReference,
} from '../src/domain-store.js'

describe('API finding workflow provenance', () => {
  it('resolves request IDs to original workflow positions instead of event offsets', () => {
    const workflowSteps = [
      { id: 'request-login' },
      { id: 'request-create-payment' },
      { id: 'request-confirm-payment' },
    ]
    // A renderer may submit the second assertion event's offset. The durable
    // step position is always resolved from the saved workflow and request ID.
    expect(resolveApiWorkflowStepIndex(workflowSteps, 'request-create-payment')).toBe(1)
    expect(resolveApiWorkflowStepIndex(workflowSteps, 'request-confirm-payment')).toBe(2)
    expect(resolveApiWorkflowStepIndex(workflowSteps, 'request-not-in-workflow')).toBe(-1)
    expect(resolveApiWorkflowStepIndex([{ id: 'request-duplicate' }, { id: 'request-duplicate' }], 'request-duplicate')).toBe(-1)
  })
})

describe('AI Test Studio durable records', () => {
  it('accepts projects and rejects empty names or malformed identifiers', () => {
    const now = new Date(0).toISOString()
    expect(projectRecordSchema.safeParse({ id: 'project-1', name: 'Payments', description: 'Payment service', createdAt: now, updatedAt: now }).success).toBe(true)
    expect(projectRecordSchema.safeParse({ id: '../outside', name: 'Payments', createdAt: now, updatedAt: now }).success).toBe(false)
    expect(projectRecordSchema.safeParse({ id: 'project-1', name: ' ', createdAt: now, updatedAt: now }).success).toBe(false)
  })

  it('accepts requirements with traceable source references and bounded acceptance criteria', () => {
    const now = new Date(0).toISOString()
    const requirement = {
      id: 'req-1', projectId: 'project-1', key: 'PAY-001', title: 'Create payment',
      description: 'The user can create a payment.', priority: 'high', status: 'identified',
      acceptanceCriteria: ['A valid payment is created.'],
      sourceRefs: [{ sourceType: 'manual', locator: 'PAY-001' }],
      createdAt: now, updatedAt: now,
    }
    expect(requirementRecordSchema.safeParse(requirement).success).toBe(true)
    expect(requirementRecordSchema.safeParse({ ...requirement, acceptanceCriteria: Array.from({ length: 101 }, () => 'criterion') }).success).toBe(false)
  })

  it('accepts structured scenario records and validates JSON payloads', () => {
    const now = new Date(0).toISOString()
    const scenario: TestScenario = {
      id: 'case-1', projectId: 'project-1', requirementIds: ['req-1'], title: 'Create payment',
      description: '', scenarioType: 'api', tags: [], preconditions: [], inputs: {},
      steps: [{ id: 'step-1', kind: 'http_request', title: 'Create payment' }],
      assertions: [], testDataRefs: [], assetRefs: [], version: 1, reviewStatus: 'draft',
      sourceRefs: [], createdAt: now, updatedAt: now,
    }
    expect(scenarioRecordSchema.safeParse(scenario).success).toBe(true)
    const duplicateSteps = { ...scenario, steps: [...scenario.steps, scenario.steps[0]!] }
    expect(scenarioRecordSchema.safeParse(duplicateSteps).success).toBe(true)
    expect(validateScenario(duplicateSteps).valid).toBe(false)
    expect(scenarioRecordSchema.safeParse({ ...scenario, inputs: { token: undefined } }).success).toBe(false)
  })

  it('opens v1-v12 workspaces while adding API findings and correction provenance', () => {
    expect(apiTestStudioDomain.version).toBe(15)
    expect(apiTestStudioDomain.compatibleVersions).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14])
    expect(Object.keys(apiTestStudioDomain.tables)).toContain('api_import_batches')
    expect(Object.keys(apiTestStudioDomain.tables)).toContain('requirement_analyses')
    expect(Object.keys(apiTestStudioDomain.tables)).toContain('ui_automation_assets')
    expect(Object.keys(apiTestStudioDomain.tables)).toContain('ui_automation_runs')
    expect(Object.keys(apiTestStudioDomain.tables).every(name => /^[a-z][a-z0-9_]*$/.test(name))).toBe(true)
  })


  it('validates durable import receipts without persisting request payloads or secrets', () => {
    const receipt = {
      id: 'api-import-' + 'a'.repeat(64),
      projectId: 'project-1',
      batchId: 'batch-001',
      payloadDigest: 'b'.repeat(64),
      results: [{ assetId: 'request-1', version: 2 }],
      createdAt: new Date(0).toISOString(),
    }
    expect(apiImportBatchReceiptSchema.safeParse(receipt).success).toBe(true)
    expect(apiImportBatchReceiptSchema.safeParse({
      ...receipt, payload: { headers: { authorization: 'Bearer secret-value' } },
    }).success).toBe(false)
    expect(apiImportBatchReceiptSchema.safeParse({
      ...receipt, results: [{ assetId: '../outside', version: 0 }],
    }).success).toBe(false)
  })

  it('accepts optional project and scenario links on API execution records while keeping legacy records valid', () => {
    const base = { id: 'api-run-1', status: 'passed', startedAt: new Date(0).toISOString(), finishedAt: new Date(1).toISOString(), durationMs: 1, total: 1, passed: 1, failed: 0, message: '1/1 passed', events: [] }
    expect(executionRecordSchema.safeParse(base).success).toBe(true)
    expect(executionRecordSchema.safeParse({ ...base, projectId: 'project-1', scenarioId: 'case-1', scenarioVersion: 2 }).success).toBe(true)
    expect(executionRecordSchema.safeParse({ ...base, projectId: '../outside' }).success).toBe(false)
    expect(executionRecordSchema.safeParse({ ...base, scenarioVersion: 0 }).success).toBe(false)
    expect(executionRecordSchema.safeParse({ ...base, projectId: 'project-1', comparisonOfExecutionId: 'api-run-before' }).success).toBe(true)
    const correctionProvenance = {
      derivedFromFindingId: 'api-finding-00000000-0000-4000-8000-000000000001',
      derivedFromRequestAssetId: 'request-source-1',
      derivedFromRequestAssetVersion: 3,
    }
    expect(executionRecordSchema.safeParse({
      ...base, projectId: 'project-1', apiAssetId: 'request-correction-1', apiAssetVersion: 1,
      comparisonOfExecutionId: 'api-run-before', ...correctionProvenance,
    }).success).toBe(true)
    expect(executionRecordSchema.safeParse({ ...base, derivedFromFindingId: correctionProvenance.derivedFromFindingId }).success).toBe(false)
    expect(executionRecordSchema.safeParse({ ...base, ...correctionProvenance }).success).toBe(false)
    expect(executionRecordSchema.safeParse({ ...base, derivedFromRequestAssetId: 'request-source-1', derivedFromRequestAssetVersion: 3 }).success).toBe(false)
    expect(executionRecordSchema.safeParse({ ...base, comparisonOfExecutionId: '' }).success).toBe(false)
  })

  it('validates API finding provenance and immutable correction request links', () => {
    const now = new Date(0).toISOString()
    const finding = {
      id: 'api-finding-00000000-0000-4000-8000-000000000001',
      projectId: 'project-1', executionId: 'api-run-1',
      apiWorkflowAssetId: 'apiwf-1', apiWorkflowAssetVersion: 1,
      requestAssetId: 'request-1', requestAssetVersion: 2, stepIndex: 1,
      assertionId: 'status-ok', title: 'Status assertion failed',
      description: 'Expected status 200.', actual: 500, expected: 200,
      status: 'open', createdAt: now, updatedAt: now,
    }
    expect(apiTestFindingRecordSchema.safeParse(finding).success).toBe(true)
    expect(apiTestFindingRecordSchema.safeParse({ ...finding, stepIndex: -1 }).success).toBe(false)
    expect(apiTestFindingRecordSchema.safeParse({ ...finding, status: 'unknown' }).success).toBe(false)
    const draft = {
      id: 'request-correction-1', collectionId: 'api-project-1', projectId: 'project-1',
      name: 'Corrected request', request: { id: 'request-correction-1', method: 'GET', url: 'https://api.example.test' },
      sourceType: 'manual', sourceMetadata: {},
      derivedFromFindingId: finding.id, derivedFromRequestAssetId: finding.requestAssetId,
      derivedFromRequestAssetVersion: finding.requestAssetVersion,
      version: 1, createdAt: now, updatedAt: now,
    }
    expect(apiRequestAssetRecordSchema.safeParse(draft).success).toBe(true)
    expect(apiRequestAssetRecordSchema.safeParse({ ...draft, derivedFromRequestAssetVersion: 0 }).success).toBe(false)
  })

  it('accepts environment values and secret references without storing secret material', () => {
    expect(environmentRecordSchema.safeParse({
      id: 'dev', name: 'Development', baseUrl: 'https://api.example.com',
      variables: { tenant: 'demo', apiToken: { $secret: 's-token-1' } }, updatedAt: new Date(0).toISOString(),
    }).success).toBe(true)
    expect(environmentRecordSchema.safeParse({
      id: 'dev', name: 'Development', baseUrl: '', variables: { apiToken: { $secret: '../outside' } }, updatedAt: new Date(0).toISOString(),
    }).success).toBe(false)
  })

  it('finds secret references in nested persisted records without matching unrelated values', () => {
    expect(containsSecretReference({ variables: { token: { $secret: 's-token-1' } } }, 's-token-1')).toBe(true)
    expect(containsSecretReference([{ headers: { authorization: { $secret: 's-token-1' } } }], 's-token-1')).toBe(true)
    expect(containsSecretReference({ note: 's-token-1', token: { $secret: 's-token-2' } }, 's-token-1')).toBe(false)
    expect(containsSecretReference({ token: { $secret: 's-token-1-extra' } }, 's-token-1')).toBe(false)
  })

  it('stores secret metadata only, never a value field', () => {
    expect(secretMetadataSchema.safeParse({ id: 's-token-1', name: 'API Token', updatedAt: new Date(0).toISOString() }).success).toBe(true)
    expect(secretMetadataSchema.safeParse({ id: 's-token-1', name: 'API Token', value: 'plaintext', updatedAt: new Date(0).toISOString() }).success).toBe(false)
  })

  it('bounds persisted execution event volume and validates summary fields', () => {
    const base = { id: 'run-1', status: 'passed', startedAt: new Date(0).toISOString(), finishedAt: new Date(1).toISOString(), durationMs: 1, total: 1, passed: 1, failed: 0, message: '1/1 passed' }
    expect(executionRecordSchema.safeParse({ ...base, events: [{ type: 'finished' }] }).success).toBe(true)
    expect(executionRecordSchema.safeParse({ ...base, events: Array.from({ length: 151 }, () => ({ type: 'log' })) }).success).toBe(false)
  })
})
