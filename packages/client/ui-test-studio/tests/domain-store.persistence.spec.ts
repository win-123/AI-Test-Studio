import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import Storage from '@deepseek-ai/dsh-storage'
import type { StorageBackend } from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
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
    status: 'passed', startedAt: now, finishedAt: now, durationMs: 8,
    total: 1, passed: 1, failed: 0, message: '1/1 passed', events: [],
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
    expect([...restored.table('projects').keys()]).toEqual(['project-1'])
  } finally {
    await reopened.domain.close()
    await reopened.backend.close()
  }
}


async function verifyV5Compatibility(label: string, createBackend: BackendFactory) {
  const root = await mkdtemp(join(tmpdir(), `ai-test-studio-v5-${label}-`))
  roots.push(root)
  const legacyDescriptor = {
    name: 'ai_test_studio',
    version: 5,
    tables: ['projects', 'requirements', 'requirement_analyses', 'ui_automation_assets', 'ui_automation_runs', 'scenarios', 'environments', 'secrets', 'executions'],
    hasGlobal: false,
    layout: 'per-record' as const,
  }
  const now = new Date('2025-11-30T12:00:00.000Z').toISOString()
  const legacyBackend = createBackend(root)
  openedBackends.push(legacyBackend)
  const legacyUnit = await legacyBackend.kv!.open(legacyDescriptor)
  await legacyUnit.putRecord('projects', 'project-legacy', {
    id: 'project-legacy', name: 'Legacy workspace', description: 'Created by v5',
    createdAt: now, updatedAt: now,
  })
  // v5 API execution history predates the optional project/scenario references.
  await legacyUnit.putRecord('executions', 'run-legacy', {
    id: 'run-legacy', status: 'passed', startedAt: now, finishedAt: now,
    durationMs: 4, total: 1, passed: 1, failed: 0, message: '1/1 passed', events: [],
  })
  await legacyBackend.close()

  const reopened = await openDomain(label, createBackend(root))
  try {
    expect(reopened.domain.table('projects').get('project-legacy')?.name).toBe('Legacy workspace')
    expect(reopened.domain.table('executions').get('run-legacy')).toEqual({
      id: 'run-legacy', status: 'passed', startedAt: now, finishedAt: now,
      durationMs: 4, total: 1, passed: 1, failed: 0, message: '1/1 passed', events: [],
    })
    // Opening a compatible old version is read-compatible, not an eager rewrite.
    await reopened.domain.close()
    const checkBackend = createBackend(root)
    openedBackends.push(checkBackend)
    const checkUnit = await checkBackend.kv!.open(legacyDescriptor)
    const snapshot = await checkUnit.loadAll()
    expect(snapshot.tables.projects?.['project-legacy']).toMatchObject({ name: 'Legacy workspace' })
    expect(snapshot.tables.executions?.['run-legacy']).not.toHaveProperty('projectId')
    await checkUnit.close()
    await checkBackend.close()
    await reopened.backend.close()

    // The first post-upgrade write stamps the new version without dropping
    // untouched compatible records; verify the result survives another restart.
    const upgraded = await openDomain(label, createBackend(root))
    try {
      await upgraded.domain.table('projects').put('project-new', {
        id: 'project-new', name: 'New workspace', createdAt: now, updatedAt: now,
      })
    } finally {
      await upgraded.domain.close()
      await upgraded.backend.close()
    }

    const afterWrite = await openDomain(label, createBackend(root))
    try {
      expect(afterWrite.domain.table('projects').get('project-legacy')?.name).toBe('Legacy workspace')
      expect(afterWrite.domain.table('projects').get('project-new')?.name).toBe('New workspace')
      expect(afterWrite.domain.table('executions').get('run-legacy')).toEqual({
        id: 'run-legacy', status: 'passed', startedAt: now, finishedAt: now,
        durationMs: 4, total: 1, passed: 1, failed: 0, message: '1/1 passed', events: [],
      })
    } finally {
      await afterWrite.domain.close()
      await afterWrite.backend.close()
    }
  } finally {
    await reopened.domain.close()
    await reopened.backend.close()
  }
}

describe('AI Test Studio domain persistence across backend restart', () => {
  it('restores all business records with the JSON file backend', async () => {
    await verifyRestart('json', root => new JsonStorageBackend(join(root, 'json')))
  })

  it('restores all business records with the SQLite database backend', async () => {
    await verifyRestart('sqlite', root => new SqliteStorageBackend(new SqliteConfig({ path: join(root, 'studio.db') })))
  })

  it('persists secret references and metadata only in the JSON backend', async () => {
    await verifySecretReferencePersistence('secret-json', root => new JsonStorageBackend(join(root, 'json')), 'json')
  })

  it('persists secret references and metadata only in the SQLite backend', async () => {
    await verifySecretReferencePersistence('secret-sqlite', root => new SqliteStorageBackend(new SqliteConfig({ path: join(root, 'studio.db') })))
  })

  it('opens v5 workspace records without rewriting them in the JSON backend', async () => {
    await verifyV5Compatibility('json', root => new JsonStorageBackend(join(root, 'json')))
  })

  it('opens v5 workspace records without rewriting them in the SQLite backend', async () => {
    await verifyV5Compatibility('sqlite', root => new SqliteStorageBackend(new SqliteConfig({ path: join(root, 'studio.db') })))
  })
})
