import { mkdtemp, rm } from 'node:fs/promises'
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

describe('AI Test Studio domain persistence across backend restart', () => {
  it('restores all business records with the JSON file backend', async () => {
    await verifyRestart('json', root => new JsonStorageBackend(join(root, 'json')))
  })

  it('restores all business records with the SQLite database backend', async () => {
    await verifyRestart('sqlite', root => new SqliteStorageBackend(new SqliteConfig({ path: join(root, 'studio.db') })))
  })
})
