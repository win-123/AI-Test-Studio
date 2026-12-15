import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import type { StorageBackend } from '@deepseek-ai/dsh-storage'
import { descriptorOf, DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { Config as SqliteConfig, SqliteStorageBackend } from '@deepseek-ai/dsh-storage-sqlite'
import { apiTestStudioDomain } from '../src/domain-store.js'

const roots: string[] = []
const openedBackends: StorageBackend[] = []
afterEach(async () => {
  for (const backend of openedBackends.splice(0)) await backend.close()
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

type BackendFactory = (root: string) => StorageBackend

async function openDomain(backendName: string, backend: StorageBackend) {
  openedBackends.push(backend)
  const ctx = new Context()
  await ctx.plugin(Storage)
  ctx.storage.backend.register(backendName, backend)
  const facility = new DomainFacility(ctx, { backend: backendName, routes: {} })
  return { backend, domain: await facility.open(apiTestStudioDomain) }
}

async function verifySecretReferencePersistence(label: string, createBackend: BackendFactory, jsonRoot?: string) {
  const root = await mkdtemp(join(tmpdir(), `ai-test-studio-secret-${label}-`))
  roots.push(root)
  const now = new Date('2026-01-02T03:04:05.000Z').toISOString()
  const opened = await openDomain(label, createBackend(root))
  await opened.domain.table('environments').put('secure-env', {
    id: 'secure-env', name: 'Secure environment', baseUrl: 'https://api.example.test',
    variables: { apiToken: { $secret: 'secret-ref-1' } }, updatedAt: now,
  })
  await opened.domain.table('secrets').put('secret-ref-1', {
    id: 'secret-ref-1', name: 'API token', updatedAt: now,
  })
  // The domain accepts only a reference and metadata; no secret value is supplied.
  await opened.domain.close()
  await opened.backend.close()

  if (jsonRoot) {
    const persistedEnvironment = JSON.parse(await readFile(join(root, jsonRoot, 'ai_test_studio', 'environments', 'secure-env.json'), 'utf8'))
    expect(persistedEnvironment.record.variables.apiToken).toEqual({ $secret: 'secret-ref-1' })
    expect(persistedEnvironment.record.variables.apiToken).not.toHaveProperty('value')
    const persistedSecret = JSON.parse(await readFile(join(root, jsonRoot, 'ai_test_studio', 'secrets', 'secret-ref-1.json'), 'utf8'))
    expect(persistedSecret.record).toEqual({ id: 'secret-ref-1', name: 'API token', updatedAt: now })
  }
  const env = await openDomain(`${label}-reopen`, createBackend(root))
  try {
    expect(env.domain.table('environments').get('secure-env')?.variables.apiToken)
      .toEqual({ $secret: 'secret-ref-1' })
    expect(env.domain.table('secrets').get('secret-ref-1')).not.toHaveProperty('value')
  } finally {
    await env.domain.close()
    await env.backend.close()
  }
}

async function verifyRestart(label: string, createBackend: BackendFactory) {
  const root = await mkdtemp(join(tmpdir(), `ai-test-studio-${label}-`))
  roots.push(root)
  const now = new Date('2026-01-02T03:04:05.000Z').toISOString()
  const first = await openDomain(label, createBackend(root))
  const domain = first.domain

  await domain.table('projects').put('project-1', {
    id: 'project-1', name: 'Payments', description: 'Payment workspace',
    createdAt: now, updatedAt: now,
  })
  await domain.table('requirements').put('req-1', {
    id: 'req-1', projectId: 'project-1', key: 'PAY-001', title: 'Create payment',
    description: 'A payment can be created.', priority: 'high', status: 'identified',
    acceptanceCriteria: ['A valid payment is created.'],
    sourceRefs: [{ sourceType: 'manual', locator: 'PAY-001' }],
    createdAt: now, updatedAt: now,
  })
  await domain.table('requirement_analyses').put('analysis-1', {
    id: 'analysis-1', projectId: 'project-1', requirementId: 'req-1', version: 1,
    status: 'completed', model: { provider: 'fixture', name: 'fixture-model' },
    inputHash: 'a'.repeat(64), sourceRefs: [],
    result: {
      summary: 'Payment creation flow', businessFlows: [], businessRules: [],
      preconditions: [], acceptanceCriteria: [], testPoints: [], ambiguities: [],
    },
    createdAt: now, updatedAt: now,
  })
  await domain.table('scenarios').put('case-1', {
    id: 'case-1', projectId: 'project-1', requirementIds: ['req-1'],
    title: 'Create payment', description: '', scenarioType: 'api',
    tags: ['smoke'], preconditions: [], steps: [{ id: 'step-1', kind: 'http_request', title: 'Create payment' }],
    inputs: {}, assertions: [], testDataRefs: [], assetRefs: [], version: 1,
    reviewStatus: 'approved', sourceRefs: [], createdAt: now, updatedAt: now,
  })
  await domain.table('environments').put('dev', {
    id: 'dev', name: 'Development', baseUrl: 'https://api.example.test',
    variables: { tenant: 'demo', apiToken: { $secret: 'secret-1' } }, updatedAt: now,
  })
  await domain.table('secrets').put('secret-1', { id: 'secret-1', name: 'API token', updatedAt: now })
  await domain.table('ui_automation_assets').put('asset-rev-1', {
    assetId: 'asset-1', id: 'asset-rev-1', projectId: 'project-1', scenarioId: 'case-1',
    scenarioVersion: 1, name: 'Payment browser flow', version: 1, reviewStatus: 'approved',
    source: 'manual',
    steps: [{ id: 'ui-step-1', kind: 'navigate', title: 'Open payment page', url: 'https://app.example.test/payments' }],
    createdAt: now, updatedAt: now,
  })
  await domain.table('ui_automation_runs').put('ui-run-1', {
    id: 'ui-run-1', projectId: 'project-1', scenarioId: 'case-1', assetId: 'asset-1',
    assetRevisionId: 'asset-rev-1', assetVersion: 1, executorId: 'playwright',
    executorVersion: '1.0.0', status: 'passed', startedAt: now, finishedAt: now,
    durationMs: 12, total: 1, passed: 1, failed: 0, message: '1/1 passed', evidence: [], events: [],
  })
  await domain.table('executions').put('api-run-1', {
    id: 'api-run-1', projectId: 'project-1', scenarioId: 'case-1', scenarioVersion: 1,
    apiAssetId: 'request-1', apiAssetVersion: 2, apiWorkflowAssetId: 'apiwf-1', apiWorkflowAssetVersion: 1,
    status: 'passed', startedAt: now, finishedAt: now, durationMs: 8,
    total: 1, passed: 1, failed: 0, message: '1/1 passed', events: [],
  })
  const apiRequest = {
    id: 'request-1', name: 'Get payment', method: 'GET', url: 'https://api.example.test/payments',
    headers: [], query: [], source: { format: 'har', entryIndex: 0 }, reviewRequired: false, warnings: [],
  }
  await domain.table('api_request_assets').put('request-1', {
    id: 'request-1', collectionId: 'api-project-1', projectId: 'project-1', name: 'Get payment',
    request: apiRequest, sourceType: 'har', sourceMetadata: { entryIndex: 0 },
    version: 2, createdAt: now, updatedAt: now,
  })
  await domain.table('api_request_asset_history').put('api-history-00000000-0000-4000-8000-000000000001', {
    id: 'api-history-00000000-0000-4000-8000-000000000001', projectId: 'project-1', assetId: 'request-1',
    version: 2, changedAt: now,
    snapshot: {
      id: 'request-1', collectionId: 'api-project-1', projectId: 'project-1', name: 'Get payment',
      request: apiRequest, sourceType: 'har', sourceMetadata: { entryIndex: 0 },
      version: 2, createdAt: now, updatedAt: now,
    },
  })
  const apiWorkflow = {
    id: 'apiwf-1', projectId: 'project-1', name: 'Payment API workflow',
    steps: [{ id: 'request-1', method: 'GET', url: 'https://api.example.test/payments' }],
    requestAssetRefs: [{ id: 'request-1', version: 2 }], version: 1, createdAt: now, updatedAt: now,
  }
  await domain.table('api_workflow_assets').put('apiwf-1', apiWorkflow)
  await domain.table('api_workflow_asset_history').put('api-workflow-history-00000000-0000-4000-8000-000000000002', {
    id: 'api-workflow-history-00000000-0000-4000-8000-000000000002', projectId: 'project-1',
    assetId: 'apiwf-1', version: 1, changedAt: now, snapshot: apiWorkflow,
  })
  await domain.table('api_test_findings').put('api-finding-00000000-0000-4000-8000-000000000003', {
    id: 'api-finding-00000000-0000-4000-8000-000000000003', projectId: 'project-1',
    executionId: 'api-run-1', apiWorkflowAssetId: 'apiwf-1', apiWorkflowAssetVersion: 1,
    requestAssetId: 'request-1', requestAssetVersion: 2, stepIndex: 0, assertionId: 'status-ok',
    title: 'Payment status assertion failed', description: 'Expected status 200.',
    actual: 500, expected: 200, status: 'open', createdAt: now, updatedAt: now,
  })
  await domain.table('api_request_assets').put('request-correction-1', {
    id: 'request-correction-1', collectionId: 'api-project-1', projectId: 'project-1',
    name: 'Corrected payment request',
    request: { id: 'request-correction-1', method: 'GET', url: 'https://api.example.test/payments' },
    sourceType: 'manual', sourceMetadata: {},
    derivedFromFindingId: 'api-finding-00000000-0000-4000-8000-000000000003',
    derivedFromRequestAssetId: 'request-1', derivedFromRequestAssetVersion: 2,
    version: 1, createdAt: now, updatedAt: now,
  })
  await domain.table('api_request_assets').put('api-restore-00000000-0000-4000-8000-000000000004', {
    id: 'api-restore-00000000-0000-4000-8000-000000000004', collectionId: 'api-project-1', projectId: 'project-1',
    name: 'Get payment（历史恢复草稿）',
    request: { id: 'api-restore-00000000-0000-4000-8000-000000000004', name: 'Get payment（历史恢复草稿）', method: 'GET', url: 'https://api.example.test/payments' },
    sourceType: 'manual', sourceMetadata: { restoredFromAssetId: 'request-1', restoredFromVersion: 2 },
    version: 1, createdAt: now, updatedAt: now,
  })
  const restoredApiWorkflow = {
    id: 'apiwf-restore-00000000-0000-4000-8000-000000000005', projectId: 'project-1',
    name: 'Payment API workflow（历史恢复草稿）',
    steps: [{ id: 'api-restore-00000000-0000-4000-8000-000000000004', method: 'GET', url: 'https://api.example.test/payments' }],
    requestAssetRefs: [{ id: 'api-restore-00000000-0000-4000-8000-000000000004', version: 1 }],
    version: 1, createdAt: now, updatedAt: now,
  }
  await domain.table('api_workflow_assets').put(restoredApiWorkflow.id, restoredApiWorkflow)
  await domain.table('api_workflow_asset_history').put('api-workflow-history-00000000-0000-4000-8000-000000000006', {
    id: 'api-workflow-history-00000000-0000-4000-8000-000000000006', projectId: 'project-1',
    assetId: restoredApiWorkflow.id, version: 1, changedAt: now, snapshot: restoredApiWorkflow,
  })
  await domain.table('executions').put('api-run-2', {
    id: 'api-run-2', projectId: 'project-1', comparisonOfExecutionId: 'api-run-1',
    status: 'passed', startedAt: now, finishedAt: now, durationMs: 9,
    total: 1, passed: 1, failed: 0, message: '1/1 passed', events: [],
  })
  await domain.table('java_coverage_reports').put('coverage-00000000-0000-4000-8000-000000000001', {
    id: 'coverage-00000000-0000-4000-8000-000000000001',
    projectId: 'project-1', reportName: 'payments-runtime', importedAt: now,
    report: {
      reportName: 'payments-runtime',
      counters: [],
      totals: { classes: null, methods: null, lines: { type: 'LINE', missed: 1, covered: 1, total: 2, percentage: 50 }, branches: null, instructions: null, complexity: null },
      packages: [],
      uncovered: { classes: [], methods: [], lines: [], branches: [] },
    },
  })

  await domain.close()
  await first.backend.close()

  const reopened = await openDomain(label, createBackend(root))
  try {
    const restored = reopened.domain
    expect(restored.table('projects').get('project-1')).toEqual({
      id: 'project-1', name: 'Payments', description: 'Payment workspace',
      createdAt: now, updatedAt: now,
    })
    expect(restored.table('requirements').get('req-1')?.projectId).toBe('project-1')
    expect(restored.table('requirement_analyses').get('analysis-1')?.requirementId).toBe('req-1')
    expect(restored.table('scenarios').get('case-1')?.requirementIds).toEqual(['req-1'])
    expect(restored.table('environments').get('dev')?.variables.apiToken).toEqual({ $secret: 'secret-1' })
    expect(restored.table('secrets').get('secret-1')).not.toHaveProperty('value')
    expect(restored.table('ui_automation_assets').get('asset-rev-1')?.assetId).toBe('asset-1')
    expect(restored.table('ui_automation_runs').get('ui-run-1')?.assetRevisionId).toBe('asset-rev-1')
    expect(restored.table('executions').get('api-run-1')?.scenarioVersion).toBe(1)
    expect(restored.table('api_request_assets').get('request-1')?.version).toBe(2)
    expect(restored.table('api_request_asset_history').get('api-history-00000000-0000-4000-8000-000000000001')?.snapshot.version).toBe(2)
    expect(restored.table('api_workflow_assets').get('apiwf-1')?.requestAssetRefs).toEqual([{ id: 'request-1', version: 2 }])
    expect(restored.table('api_workflow_asset_history').get('api-workflow-history-00000000-0000-4000-8000-000000000002')?.snapshot.version).toBe(1)
    expect(restored.table('api_test_findings').get('api-finding-00000000-0000-4000-8000-000000000003')?.requestAssetVersion).toBe(2)
    expect(restored.table('api_test_findings').get('api-finding-00000000-0000-4000-8000-000000000003')?.apiWorkflowAssetVersion).toBe(1)
    expect(restored.table('api_request_assets').get('request-correction-1')?.derivedFromFindingId).toBe('api-finding-00000000-0000-4000-8000-000000000003')
    expect(restored.table('api_request_assets').get('request-correction-1')?.derivedFromRequestAssetVersion).toBe(2)
    expect(restored.table('api_request_assets').get('api-restore-00000000-0000-4000-8000-000000000004')?.sourceMetadata)
      .toEqual({ restoredFromAssetId: 'request-1', restoredFromVersion: 2 })
    expect(restored.table('api_workflow_assets').get('apiwf-restore-00000000-0000-4000-8000-000000000005')?.requestAssetRefs)
      .toEqual([{ id: 'api-restore-00000000-0000-4000-8000-000000000004', version: 1 }])
    expect(restored.table('api_workflow_asset_history').get('api-workflow-history-00000000-0000-4000-8000-000000000006')?.snapshot.name)
      .toContain('历史恢复草稿')
    expect(restored.table('api_request_assets').get('request-1')?.version).toBe(2)
    expect(restored.table('executions').get('api-run-2')?.comparisonOfExecutionId).toBe('api-run-1')
    expect(restored.table('executions').get('api-run-1')?.apiWorkflowAssetVersion).toBe(1)
    expect(restored.table('java_coverage_reports').get('coverage-00000000-0000-4000-8000-000000000001')?.reportName)
      .toBe('payments-runtime')
    expect(restored.table('java_coverage_reports').get('coverage-00000000-0000-4000-8000-000000000001')?.report)
      .toMatchObject({ totals: { lines: { percentage: 50 } } })
    expect([...restored.table('projects').keys()]).toEqual(['project-1'])
  } finally {
    await reopened.domain.close()
    await reopened.backend.close()
  }
}


async function verifyLegacyTableMigration(
  label: string,
  createBackend: BackendFactory,
  version: 5 | 6,
  interruptAfterFirstCopy = false,
) {
  const root = await mkdtemp(join(tmpdir(), `ai-test-studio-legacy-${version}-${label}-`))
  roots.push(root)
  const legacyDescriptor = {
    name: 'ai_test_studio',
    version,
    tables: ['projects', 'requirements', 'requirementAnalyses', 'uiAutomationAssets', 'uiAutomationRuns', 'scenarios', 'environments', 'secrets', 'executions'],
    hasGlobal: false,
    layout: 'per-record' as const,
  }
  const now = new Date('2025-11-30T12:00:00.000Z').toISOString()
  const legacyBackend = createBackend(root)
  openedBackends.push(legacyBackend)
  const legacyUnit = await legacyBackend.kv!.open(legacyDescriptor)
  await legacyUnit.putRecord('projects', 'project-legacy', {
    id: 'project-legacy', name: `Legacy v${version} workspace`, description: 'Created by a historical schema',
    createdAt: now, updatedAt: now,
  })
  await legacyUnit.putRecord('requirementAnalyses', 'analysis-legacy', {
    id: 'analysis-legacy', projectId: 'project-legacy', requirementId: 'req-legacy', version: 1,
    status: 'completed', model: { provider: 'fixture', name: 'legacy-model' },
    inputHash: 'b'.repeat(64), sourceRefs: [],
    result: {
      summary: 'Legacy analysis', businessFlows: [], businessRules: [],
      preconditions: [], acceptanceCriteria: [], testPoints: [], ambiguities: [],
    },
    createdAt: now, updatedAt: now,
  })
  await legacyUnit.putRecord('uiAutomationAssets', 'asset-legacy', {
    assetId: 'asset-legacy', id: 'asset-legacy', projectId: 'project-legacy', scenarioId: 'case-legacy',
    scenarioVersion: 1, name: 'Legacy browser flow', version: 1, reviewStatus: 'approved',
    source: 'manual',
    steps: [{ id: 'ui-step-legacy', kind: 'navigate', title: 'Open legacy page', url: 'https://app.example.test/legacy' }],
    createdAt: now, updatedAt: now,
  })
  await legacyUnit.putRecord('uiAutomationRuns', 'ui-run-legacy', {
    id: 'ui-run-legacy', projectId: 'project-legacy', scenarioId: 'case-legacy', assetId: 'asset-legacy',
    assetRevisionId: 'asset-legacy', assetVersion: 1, executorId: 'playwright',
    executorVersion: '1.0.0', status: 'passed', startedAt: now, finishedAt: now,
    durationMs: 7, total: 1, passed: 1, failed: 0, message: '1/1 passed', evidence: [], events: [],
  })
  await legacyBackend.close()

  // Seed a partially migrated current-name record using the current v8 descriptor.
  // This is a separate unit open: v5/v6 never declared the snake_case table.
  const currentBackend = createBackend(root)
  openedBackends.push(currentBackend)
  const currentUnit = await currentBackend.kv!.open(descriptorOf(apiTestStudioDomain))
  await currentUnit.putRecord('requirement_analyses', 'analysis-legacy', {
    id: 'analysis-legacy', projectId: 'project-legacy', requirementId: 'req-current', version: 2,
    status: 'completed', model: { provider: 'fixture', name: 'current-model' },
    inputHash: 'c'.repeat(64), sourceRefs: [],
    result: {
      summary: 'Current analysis', businessFlows: [], businessRules: [],
      preconditions: [], acceptanceCriteria: [], testPoints: [], ambiguities: [],
    },
    createdAt: now, updatedAt: now,
  })
  await currentUnit.close()
  await currentBackend.close()

  if (interruptAfterFirstCopy) {
    const failingBackend = createBackend(root)
    const underlyingKv = failingBackend.kv!
    let migrationWrites = 0
    const interruptedBackend: StorageBackend = {
      kv: {
        open: async (descriptor) => {
          const unit = await underlyingKv.open(descriptor)
          return new Proxy(unit, {
            get(target, property) {
              if (property === 'putRecord') {
                return async (table: string, key: string, value: unknown) => {
                  if (['requirement_analyses', 'ui_automation_assets', 'ui_automation_runs'].includes(table)) {
                    migrationWrites += 1
                    if (migrationWrites === 2) throw new Error('injected migration write failure')
                  }
                  return target.putRecord(table, key, value)
                }
              }
              const member = Reflect.get(target, property, target)
              return typeof member === 'function' ? member.bind(target) : member
            },
          })
        },
      },
      close: () => failingBackend.close(),
    }
    openedBackends.push(interruptedBackend)
    const ctx = new Context()
    await ctx.plugin(Storage)
    ctx.storage.backend.register(label, interruptedBackend)
    const facility = new DomainFacility(ctx, { backend: label, routes: {} })
    await expect(facility.open(apiTestStudioDomain)).rejects.toThrow('injected migration write failure')
    await interruptedBackend.close()
  }

  const reopened = await openDomain(label, createBackend(root))
  try {
    const domain = reopened.domain
    expect(domain.table('projects').get('project-legacy')?.name).toBe(`Legacy v${version} workspace`)
    expect(domain.table('requirement_analyses').get('analysis-legacy')?.requirementId).toBe('req-current')
    expect(domain.table('ui_automation_assets').get('asset-legacy')?.assetId).toBe('asset-legacy')
    expect(domain.table('ui_automation_runs').get('ui-run-legacy')?.assetRevisionId).toBe('asset-legacy')
    await domain.close()
    await reopened.backend.close()

    // Migration is copy-forward: the historical source tables remain available for recovery/audit.
    const auditBackend = createBackend(root)
    openedBackends.push(auditBackend)
    const auditUnit = await auditBackend.kv!.open(descriptorOf(apiTestStudioDomain))
    try {
      const snapshot = await auditUnit.loadAll()
      expect(snapshot.tables.requirementAnalyses?.['analysis-legacy']).toMatchObject({
        id: 'analysis-legacy', requirementId: 'req-legacy',
      })
      expect(snapshot.tables.uiAutomationAssets?.['asset-legacy']).toMatchObject({
        id: 'asset-legacy', assetId: 'asset-legacy',
      })
      expect(snapshot.tables.uiAutomationRuns?.['ui-run-legacy']).toMatchObject({
        id: 'ui-run-legacy', status: 'passed',
      })
    } finally {
      await auditUnit.close()
      await auditBackend.close()
    }

    // Reopening must be idempotent: already copied keys are not duplicated or overwritten.
    const retried = await openDomain(label, createBackend(root))
    try {
      expect(retried.domain.table('requirement_analyses').size).toBe(1)
      expect(retried.domain.table('requirement_analyses').get('analysis-legacy')?.requirementId).toBe('req-current')
      expect(retried.domain.table('ui_automation_assets').size).toBe(1)
      expect(retried.domain.table('ui_automation_runs').size).toBe(1)
      expect(retried.domain.table('ui_automation_runs').get('ui-run-legacy')?.status).toBe('passed')
    } finally {
      await retried.domain.close()
      await retried.backend.close()
    }
  } finally {
    await reopened.domain.close()
    await reopened.backend.close()
  }
}

async function verifyApiHistorySurvivesAssetDeletion(label: string, createBackend: BackendFactory) {
  const root = await mkdtemp(join(tmpdir(), `ai-test-studio-history-delete-${label}-`))
  roots.push(root)
  const now = new Date('2026-12-12T00:00:00.000Z').toISOString()
  const first = await openDomain(label, createBackend(root))
  const asset = {
    id: 'request-kept-in-history', collectionId: 'collection-1', projectId: 'project-1',
    name: 'Historical request', request: { id: 'request-kept-in-history', method: 'GET', url: 'https://api.example.test/history' },
    sourceType: 'manual' as const, sourceMetadata: {}, version: 1, createdAt: now, updatedAt: now,
  }
  await first.domain.table('api_request_assets').put(asset.id, asset)
  await first.domain.table('api_request_asset_history').put('api-history-delete-check', {
    id: 'api-history-delete-check', projectId: asset.projectId, assetId: asset.id,
    version: 1, changedAt: now, snapshot: asset,
  })
  await first.domain.close()
  await first.backend.close()

  const reopened = await openDomain(`${label}-reopen`, createBackend(root))
  let reopenedClosed = false
  let reopenedBackendClosed = false
  try {
    await reopened.domain.table('api_request_assets').delete(asset.id)
    await reopened.domain.close()
    reopenedClosed = true
    await reopened.backend.close()
    reopenedBackendClosed = true
    const afterDelete = await openDomain(`${label}-after-delete`, createBackend(root))
    try {
      expect(afterDelete.domain.table('api_request_assets').get(asset.id)).toBeUndefined()
      expect(afterDelete.domain.table('api_request_asset_history').get('api-history-delete-check')?.snapshot)
        .toEqual(asset)
    } finally {
      await afterDelete.domain.close()
      await afterDelete.backend.close()
    }
  } finally {
    if (!reopenedClosed) await reopened.domain.close()
    if (!reopenedBackendClosed) await reopened.backend.close()
  }
}

describe('AI Test Studio domain persistence across backend restart', () => {
  it('restores all business records with the JSON file backend', async () => {
    await verifyRestart('json', root => new JsonStorageBackend(join(root, 'json')))
  })

  it('restores all business records with the SQLite database backend', async () => {
    await verifyRestart('sqlite', root => new SqliteStorageBackend(new SqliteConfig({ path: join(root, 'studio.db') })))
  })

  it('keeps immutable API request revisions readable after deleting the current asset (JSON)', async () => {
    await verifyApiHistorySurvivesAssetDeletion('json', root => new JsonStorageBackend(join(root, 'json')))
  })

  it('keeps immutable API request revisions readable after deleting the current asset (SQLite)', async () => {
    await verifyApiHistorySurvivesAssetDeletion('sqlite', root => new SqliteStorageBackend(new SqliteConfig({ path: join(root, 'studio.db') })))
  })

  it('persists secret references and metadata only in the JSON backend', async () => {
    await verifySecretReferencePersistence('secret-json', root => new JsonStorageBackend(join(root, 'json')), 'json')
  })

  it('persists secret references and metadata only in the SQLite backend', async () => {
    await verifySecretReferencePersistence('secret-sqlite', root => new SqliteStorageBackend(new SqliteConfig({ path: join(root, 'studio.db') })))
  })

  it('migrates v5 camelCase tables idempotently with the JSON backend', async () => {
    await verifyLegacyTableMigration('json-v5', root => new JsonStorageBackend(join(root, 'json')), 5)
  })

  it('migrates v5 camelCase tables idempotently with the SQLite backend', async () => {
    await verifyLegacyTableMigration('sqlite-v5', root => new SqliteStorageBackend(new SqliteConfig({ path: join(root, 'studio.db') })), 5)
  })

  it('migrates v6 camelCase tables idempotently with the JSON backend', async () => {
    await verifyLegacyTableMigration('json-v6', root => new JsonStorageBackend(join(root, 'json')), 6)
  })

  it('migrates v6 camelCase tables idempotently with the SQLite backend', async () => {
    await verifyLegacyTableMigration('sqlite-v6', root => new SqliteStorageBackend(new SqliteConfig({ path: join(root, 'studio.db') })), 6)
  })

  it('resumes an interrupted v6 camelCase migration with the JSON backend', async () => {
    await verifyLegacyTableMigration(
      'json-v6-interrupted',
      root => new JsonStorageBackend(join(root, 'json')),
      6,
      true,
    )
  })

  it('resumes an interrupted v6 camelCase migration with the SQLite backend', async () => {
    await verifyLegacyTableMigration(
      'sqlite-v6-interrupted',
      root => new SqliteStorageBackend(new SqliteConfig({ path: join(root, 'studio.db') })),
      6,
      true,
    )
  })
})
