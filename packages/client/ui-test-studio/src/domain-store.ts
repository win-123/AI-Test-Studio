/** Durable AI Test Studio records, stored outside Session history. */
import { z } from 'zod'
import type { JavaCoverageReport } from '@ai-test-studio/java-coverage'
import { defineDomain, domainTable } from '@deepseek-ai/dsh-storage-domain'
import { requirementAnalysisRecordSchema } from './requirement-analysis.js'
import { uiAutomationAssetSchema, uiAutomationRunSchema } from './ui-automation.js'

const secretReferenceSchema = z.object({ $secret: z.string().regex(/^[a-z0-9-]{1,80}$/) }).strict()
const environmentVariableSchema = z.union([z.string().max(4096), secretReferenceSchema])
const sourceReferenceSchema = z.object({
  sourceType: z.enum(['document', 'url', 'har', 'openapi', 'manual', 'agent']),
  sourceId: z.string().max(128).optional(),
  locator: z.string().max(512).optional(),
  excerpt: z.string().max(4000).optional(),
}).strict()

export const projectRecordSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  name: z.string().min(1).max(160),
  description: z.string().max(4000).optional(),
  workspacePath: z.string().max(4096).optional(),
  defaultEnvironmentRef: z.string().max(80).optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict()
export type StoredProject = z.infer<typeof projectRecordSchema>

export const requirementRecordSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  key: z.string().min(1).max(80),
  title: z.string().min(1).max(240),
  description: z.string().max(8000),
  priority: z.enum(['low', 'medium', 'high', 'critical']),
  status: z.enum(['identified', 'analysed', 'covered', 'deferred']),
  acceptanceCriteria: z.array(z.string().max(2000)).max(100),
  sourceRefs: z.array(sourceReferenceSchema).max(100),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict()
export type StoredRequirement = z.infer<typeof requirementRecordSchema>

const scenarioStepSchema = z.object({
  id: z.string().min(1).max(80),
  kind: z.enum(['navigate', 'click', 'fill', 'select', 'wait', 'http_request', 'assert', 'think', 'custom']),
  title: z.string().min(1).max(240),
  instruction: z.string().max(4000).optional(),
  target: z.string().max(2048).optional(),
  input: z.json().optional(),
  timeoutMs: z.number().int().positive().max(600_000).optional(),
  metadata: z.record(z.string(), z.json()).optional(),
}).strict()
const assertionSchema = z.object({
  id: z.string().min(1).max(80),
  subject: z.string().min(1).max(512),
  operator: z.enum(['equals', 'not_equals', 'contains', 'not_contains', 'matches', 'greater_than', 'less_than', 'exists', 'is_true', 'is_false']),
  expected: z.json().optional(),
  message: z.string().max(2000).optional(),
}).strict()

export const scenarioRecordSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  requirementIds: z.array(z.string().regex(/^[a-z0-9-]{1,80}$/)).max(500),
  title: z.string().min(1).max(240),
  description: z.string().max(8000),
  scenarioType: z.enum(['ui', 'api', 'performance', 'mixed']),
  tags: z.array(z.string().max(80)).max(100),
  preconditions: z.array(z.string().max(2000)).max(100),
  steps: z.array(scenarioStepSchema).max(1000),
  inputs: z.record(z.string(), z.json()),
  assertions: z.array(assertionSchema).max(1000),
  testDataRefs: z.array(z.string().max(128)).max(500),
  environmentRef: z.string().max(80).optional(),
  executorRef: z.string().max(128).optional(),
  assetRefs: z.array(z.string().max(128)).max(500),
  version: z.number().int().positive(),
  reviewStatus: z.enum(['draft', 'in_review', 'approved', 'rejected']),
  sourceRefs: z.array(sourceReferenceSchema).max(100),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict()
export type StoredScenario = z.infer<typeof scenarioRecordSchema>

export const scenarioHistoryRecordSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,120}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  scenarioId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  version: z.number().int().positive(),
  action: z.enum(['created', 'updated', 'submitted', 'approved', 'rejected', 'restored']),
  changedAt: z.string(),
  snapshot: scenarioRecordSchema,
}).strict()
export type StoredScenarioHistory = z.infer<typeof scenarioHistoryRecordSchema>

export const environmentRecordSchema = z.object({
  id: z.string().regex(/^[a-zA-Z0-9_-]{1,80}$/),
  name: z.string().min(1).max(120),
  baseUrl: z.string().max(2048),
  variables: z.record(z.string(), environmentVariableSchema),
  updatedAt: z.string(),
}).strict()
export interface StoredEnvironment { id: string; name: string; baseUrl: string; variables: Record<string, string | { $secret: string }>; updatedAt: string }

export const secretMetadataSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  name: z.string().min(1).max(120),
  updatedAt: z.string(),
}).strict()
export interface StoredSecret { id: string; name: string; updatedAt: string }

/** Find an exact secret reference anywhere in a persisted JSON-shaped record. */
export function containsSecretReference(value: unknown, secretId: string): boolean {
  if (Array.isArray(value)) return value.some(item => containsSecretReference(item, secretId))
  if (value === null || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  if (record.$secret === secretId || record.secretRef === secretId) return true
  return Object.values(record).some(item => containsSecretReference(item, secretId))
}

export const javaCoverageReportRecordSchema = z.object({
  id: z.string().regex(/^coverage-[a-f0-9-]{36}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  reportName: z.string().min(1).max(240),
  importedAt: z.string(),
  report: z.json().transform(value => value as unknown as JavaCoverageReport),
}).strict()
export type StoredJavaCoverageReport = z.infer<typeof javaCoverageReportRecordSchema>

export const apiRequestAssetRecordSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,100}$/),
  collectionId: z.string().regex(/^[a-z0-9-]{1,100}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  name: z.string().min(1).max(240),
  request: z.json(),
  sourceType: z.enum(['har', 'openapi', 'manual']),
  sourceMetadata: z.record(z.string(), z.json()),
  derivedFromFindingId: z.string().regex(/^api-finding-[a-f0-9-]{36}$/).optional(),
  derivedFromRequestAssetId: z.string().regex(/^[a-z0-9-]{1,100}$/).optional(),
  derivedFromRequestAssetVersion: z.number().int().positive().optional(),
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict()
export type StoredApiRequestAsset = z.infer<typeof apiRequestAssetRecordSchema>

export const apiRequestAssetHistoryRecordSchema = z.object({
  id: z.string().regex(/^api-history-[a-f0-9-]{36}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  assetId: z.string().regex(/^[a-z0-9-]{1,100}$/),
  version: z.number().int().positive(),
  changedAt: z.string(),
  snapshot: apiRequestAssetRecordSchema,
}).strict()
export type StoredApiRequestAssetHistory = z.infer<typeof apiRequestAssetHistoryRecordSchema>


export const apiImportBatchReceiptSchema = z.object({
  id: z.string().regex(/^api-import-[a-f0-9]{64}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  batchId: z.string().min(1).max(128),
  payloadDigest: z.string().regex(/^[a-f0-9]{64}$/),
  results: z.array(z.object({
    assetId: z.string().regex(/^[a-z0-9-]{1,100}$/),
    version: z.number().int().positive(),
  }).strict()).min(1).max(200),
  createdAt: z.string(),
}).strict()
export type StoredApiImportBatchReceipt = z.infer<typeof apiImportBatchReceiptSchema>

export const apiAssetRepairJournalRecordSchema = z.object({
  id: z.string().regex(/^api-repair-[a-f0-9-]{36}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  status: z.enum(['needs_repair', 'repaired']),
  operations: z.array(z.object({
    table: z.enum(['assets', 'history', 'workflow_assets', 'workflow_history', 'import_batches']),
    id: z.string().regex(/^[a-z0-9-]{1,120}$/),
    existed: z.boolean(),
    previous: z.json().optional(),
  }).strict()).min(1).max(400),
  createdAt: z.string(),
  updatedAt: z.string(),
  lastError: z.string().max(2000).optional(),
}).strict()
export type StoredApiAssetRepairJournal = z.infer<typeof apiAssetRepairJournalRecordSchema>

export const apiWorkflowAssetRecordSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]{1,100}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  name: z.string().min(1).max(240),
  steps: z.array(z.json()).min(1).max(100),
  requestAssetRefs: z.array(z.object({ id: z.string().regex(/^[a-z0-9-]{1,100}$/), version: z.number().int().positive() }).strict()).max(100),
  version: z.number().int().positive(),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict()
export type StoredApiWorkflowAsset = z.infer<typeof apiWorkflowAssetRecordSchema>

export const apiWorkflowAssetHistoryRecordSchema = z.object({
  id: z.string().regex(/^api-workflow-history-[a-f0-9-]{36}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  assetId: z.string().regex(/^[a-z0-9-]{1,100}$/),
  version: z.number().int().positive(),
  changedAt: z.string(),
  snapshot: apiWorkflowAssetRecordSchema,
}).strict()
export type StoredApiWorkflowAssetHistory = z.infer<typeof apiWorkflowAssetHistoryRecordSchema>

export const apiTestFindingRecordSchema = z.object({
  id: z.string().regex(/^api-finding-[a-f0-9-]{36}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  executionId: z.string().min(1).max(128),
  apiWorkflowAssetId: z.string().regex(/^[a-z0-9-]{1,100}$/).optional(),
  apiWorkflowAssetVersion: z.number().int().positive().optional(),
  requestAssetId: z.string().regex(/^[a-z0-9-]{1,100}$/),
  requestAssetVersion: z.number().int().positive(),
  stepIndex: z.number().int().nonnegative(),
  stepId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).optional(),
  assertionId: z.string().max(128).optional(),
  title: z.string().min(1).max(240),
  description: z.string().max(4000),
  actual: z.json().optional(),
  expected: z.json().optional(),
  status: z.enum(['open', 'resolved', 'ignored']),
  createdAt: z.string(),
  updatedAt: z.string(),
}).strict()
export type StoredApiTestFinding = z.infer<typeof apiTestFindingRecordSchema>

export const executionRecordSchema = z.object({
  apiWorkflowSnapshot: z.json().optional(),
  apiWorkflowRequestSnapshots: z.array(z.object({
    id: z.string().regex(/^[a-z0-9-]{1,100}$/),
    version: z.number().int().positive(),
    snapshot: z.json(),
  }).strict()).max(100).optional(),
  apiAssetId: z.string().regex(/^[a-z0-9-]{1,100}$/).optional(),
  apiAssetVersion: z.number().int().positive().optional(),
  apiWorkflowAssetId: z.string().regex(/^[a-z0-9-]{1,100}$/).optional(),
  apiWorkflowAssetVersion: z.number().int().positive().optional(),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/).optional(),
  scenarioId: z.string().regex(/^[a-z0-9-]{1,80}$/).optional(),
  scenarioVersion: z.number().int().positive().optional(),
  comparisonOfExecutionId: z.string().min(1).max(128).optional(),
  derivedFromFindingId: z.string().regex(/^api-finding-[a-f0-9-]{36}$/).optional(),
  derivedFromRequestAssetId: z.string().regex(/^[a-z0-9-]{1,100}$/).optional(),
  derivedFromRequestAssetVersion: z.number().int().positive().optional(),
  id: z.string().min(1).max(128),
  status: z.string().min(1).max(32),
  startedAt: z.string(),
  finishedAt: z.string(),
  durationMs: z.number().int().nonnegative(),
  total: z.number().int().nonnegative(),
  passed: z.number().int().nonnegative(),
  failed: z.number().int().nonnegative(),
  message: z.string().max(2000),
  events: z.array(z.json()).max(150),
}).strict().superRefine((record, context) => {
  const provenanceFields = [record.derivedFromFindingId, record.derivedFromRequestAssetId, record.derivedFromRequestAssetVersion]
  const supplied = provenanceFields.filter(value => value !== undefined).length
  if (supplied !== 0 && supplied !== provenanceFields.length) {
    context.addIssue({ code: 'custom', message: 'Correction execution provenance must include finding ID and source request asset ID/version.' })
  }
  if (supplied === provenanceFields.length && !record.comparisonOfExecutionId) {
    context.addIssue({ code: 'custom', message: 'A correction execution must reference its original execution.' })
  }
  const hasWorkflowSnapshot = record.apiWorkflowSnapshot !== undefined
  const hasRequestSnapshots = record.apiWorkflowRequestSnapshots !== undefined
  if (hasWorkflowSnapshot !== hasRequestSnapshots) {
    context.addIssue({ code: 'custom', message: 'Execution workflow and request snapshots must be stored together.' })
  }
  if (hasWorkflowSnapshot) {
    const workflow = record.apiWorkflowSnapshot
    if (!record.projectId || !record.apiWorkflowAssetId || !record.apiWorkflowAssetVersion
      || !workflow || typeof workflow !== 'object' || Array.isArray(workflow)
      || (workflow as Record<string, unknown>).id !== record.apiWorkflowAssetId
      || (workflow as Record<string, unknown>).projectId !== record.projectId
      || (workflow as Record<string, unknown>).version !== record.apiWorkflowAssetVersion) {
      context.addIssue({ code: 'custom', message: 'Execution workflow snapshot identity must match its pinned project, asset, and version.' })
    } else {
      const refs = (workflow as Record<string, unknown>).requestAssetRefs
      const snapshots = record.apiWorkflowRequestSnapshots ?? []
      if (!Array.isArray(refs) || refs.length !== snapshots.length
        || snapshots.some((snapshot, index) => {
          const ref = refs[index]
          return !ref || typeof ref !== 'object' || Array.isArray(ref)
            || (ref as Record<string, unknown>).id !== snapshot.id
            || (ref as Record<string, unknown>).version !== snapshot.version
            || !snapshot.snapshot || typeof snapshot.snapshot !== 'object' || Array.isArray(snapshot.snapshot)
            || (snapshot.snapshot as Record<string, unknown>).id !== snapshot.id
            || (snapshot.snapshot as Record<string, unknown>).projectId !== record.projectId
            || (snapshot.snapshot as Record<string, unknown>).version !== snapshot.version
        })) {
        context.addIssue({ code: 'custom', message: 'Execution request snapshots must exactly match every workflow-pinned request revision.' })
      }
    }
  }
})
export type StoredRun = z.infer<typeof executionRecordSchema>

/**
  * Version 15 adds durable API import batch idempotency receipts.
 * Version 14 adds durable repair journal entries for incomplete API asset batch rollback.
 * Version 13 adds project-scoped API findings plus correction draft and execution provenance.
 * Version 12 adds versioned API workflow assets and immutable workflow revisions.
 * Version 11 adds immutable API request asset revision snapshots.
 * Version 10 adds versioned, project-scoped API request assets.
 * Version 9 adds immutable scenario revision snapshots for audit and rollback review.
 */
export const apiTestStudioDomain = defineDomain({
  name: 'ai_test_studio',
  version: 15,
  compatibleVersions: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14],
  layout: 'per-record',
  legacyTables: {
    requirementAnalyses: 'requirement_analyses',
    uiAutomationAssets: 'ui_automation_assets',
    uiAutomationRuns: 'ui_automation_runs',
  },
  tables: {
    projects: domainTable<string, StoredProject>(projectRecordSchema),
    requirements: domainTable<string, StoredRequirement>(requirementRecordSchema),
    requirement_analyses: domainTable<string, z.infer<typeof requirementAnalysisRecordSchema>>(requirementAnalysisRecordSchema),
    ui_automation_assets: domainTable<string, z.infer<typeof uiAutomationAssetSchema>>(uiAutomationAssetSchema),
    ui_automation_runs: domainTable<string, z.infer<typeof uiAutomationRunSchema>>(uiAutomationRunSchema),
    scenarios: domainTable<string, StoredScenario>(scenarioRecordSchema),
    scenario_history: domainTable<string, StoredScenarioHistory>(scenarioHistoryRecordSchema),
    environments: domainTable<string, StoredEnvironment>(environmentRecordSchema),
    secrets: domainTable<string, StoredSecret>(secretMetadataSchema),
    executions: domainTable<string, StoredRun>(executionRecordSchema),
    java_coverage_reports: domainTable<string, StoredJavaCoverageReport>(javaCoverageReportRecordSchema),
    api_request_assets: domainTable<string, StoredApiRequestAsset>(apiRequestAssetRecordSchema),
    api_request_asset_history: domainTable<string, StoredApiRequestAssetHistory>(apiRequestAssetHistoryRecordSchema),
    api_asset_repair_journal: domainTable<string, StoredApiAssetRepairJournal>(apiAssetRepairJournalRecordSchema),
    api_import_batches: domainTable<string, StoredApiImportBatchReceipt>(apiImportBatchReceiptSchema),
    api_workflow_assets: domainTable<string, StoredApiWorkflowAsset>(apiWorkflowAssetRecordSchema),
    api_workflow_asset_history: domainTable<string, StoredApiWorkflowAssetHistory>(apiWorkflowAssetHistoryRecordSchema),
    api_test_findings: domainTable<string, StoredApiTestFinding>(apiTestFindingRecordSchema),
  },
})
