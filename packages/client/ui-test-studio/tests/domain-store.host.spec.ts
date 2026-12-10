import { validateImportedJaCoCoReport } from '../src/client/java-coverage-validation.js'
import { validateScenario } from '@ai-test-studio/domain'
import type { TestScenario } from '@ai-test-studio/domain'
import { describe, expect, it } from 'vitest'
import {
  environmentRecordSchema,
  executionRecordSchema,
  projectRecordSchema,
  requirementRecordSchema,
  scenarioRecordSchema,
  apiTestStudioDomain,
  secretMetadataSchema,
  javaCoverageSnapshotSchema,
} from '../src/domain-store.js'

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

  it('opens v1-v7 workspaces while adding Java evidence snapshots and execution links', () => {
    expect(apiTestStudioDomain.version).toBe(8)
    expect(apiTestStudioDomain.compatibleVersions).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(Object.keys(apiTestStudioDomain.tables)).toContain('uiAutomationAssets')
    expect(Object.keys(apiTestStudioDomain.tables)).toContain('uiAutomationRuns')
    expect(Object.keys(apiTestStudioDomain.tables)).toContain('javaCoverageSnapshots')
  })

  it('persists bounded Java white-box summaries without raw source or class content', () => {
    const snapshot = {
      id: 'java-snapshot-1', projectId: 'project-1', reportName: 'jacoco.xml', importedAt: new Date(0).toISOString(),
      counters: [{ type: 'LINE', missed: 2, covered: 8, total: 10, percentage: 80 }],
      uncoveredMethodCount: 1, uncoveredMethods: [{ className: 'com.example.Payments', methodName: 'create', descriptor: '()V' }],
      sourceFileCount: 2, classFileCount: 3, archiveEntryCount: 20, endpointCount: 1, apiCaseCount: 1,
      apiLinkStatusCounts: [{ status: 'matched', count: 1 }],
    }
    expect(javaCoverageSnapshotSchema.safeParse(snapshot).success).toBe(true)
    expect(javaCoverageSnapshotSchema.safeParse({ ...snapshot, rawSource: 'class Secret {}' }).success).toBe(false)
    expect(javaCoverageSnapshotSchema.safeParse({ ...snapshot, uncoveredMethods: Array.from({ length: 201 }, () => snapshot.uncoveredMethods[0]) }).success).toBe(false)
    expect(javaCoverageSnapshotSchema.safeParse({ ...snapshot, apiLinkStatusCounts: [{ status: 'linked', count: 1 }] }).success).toBe(false)
    expect(javaCoverageSnapshotSchema.safeParse({ ...snapshot, counters: [{ ...snapshot.counters[0], total: 99 }] }).success).toBe(false)
    expect(javaCoverageSnapshotSchema.safeParse({ ...snapshot, counters: [snapshot.counters[0], snapshot.counters[0]] }).success).toBe(false)
  })

  it('accepts optional project and scenario links on API execution records while keeping legacy records valid', () => {
    const base = { id: 'api-run-1', status: 'passed', startedAt: new Date(0).toISOString(), finishedAt: new Date(1).toISOString(), durationMs: 1, total: 1, passed: 1, failed: 0, message: '1/1 passed', events: [] }
    expect(executionRecordSchema.safeParse(base).success).toBe(true)
    expect(executionRecordSchema.safeParse({ ...base, projectId: 'project-1', scenarioId: 'case-1', scenarioVersion: 2 }).success).toBe(true)
    expect(executionRecordSchema.safeParse({ ...base, projectId: 'project-1', coverageSnapshotId: 'java-snapshot-1' }).success).toBe(true)
    expect(executionRecordSchema.safeParse({ ...base, coverageSnapshotId: '../outside' }).success).toBe(false)
    expect(executionRecordSchema.safeParse({ ...base, projectId: '../outside' }).success).toBe(false)
    expect(executionRecordSchema.safeParse({ ...base, scenarioVersion: 0 }).success).toBe(false)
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

describe('normalized JaCoCo report validation', () => {
  const validReport = {
    counters: [
      { type: 'LINE', missed: 2, covered: 8, total: 10, percentage: 80 },
      { type: 'BRANCH', missed: 0, covered: 0, total: 0, percentage: null },
    ],
  }

  it('accepts consistent counters and unavailable zero-total percentages', () => {
    expect(validateImportedJaCoCoReport(validReport)).toEqual([])
  })

  it('rejects duplicate counter types and inconsistent totals', () => {
    expect(validateImportedJaCoCoReport({ counters: [validReport.counters[0], validReport.counters[0]] })[0]).toContain('duplicate')
    expect(validateImportedJaCoCoReport({ counters: [{ ...validReport.counters[0], total: 9 }] })[0]).toContain('covered plus missed')
  })

  it('rejects out-of-range and mathematically inconsistent percentages', () => {
    expect(validateImportedJaCoCoReport({ counters: [{ ...validReport.counters[0], percentage: 120 }] })[0]).toContain('0–100')
    expect(validateImportedJaCoCoReport({ counters: [{ ...validReport.counters[0], percentage: 70 }] })[0]).toContain('does not match')
  })

  it('rejects unsafe integer values and oversized counter collections', () => {
    expect(validateImportedJaCoCoReport({ counters: [{ ...validReport.counters[0], covered: Number.MAX_SAFE_INTEGER + 1 }] })[0]).toContain('covered')
    expect(validateImportedJaCoCoReport({ counters: Array.from({ length: 7 }, () => validReport.counters[0]) })[0]).toContain('six')
  })
})
