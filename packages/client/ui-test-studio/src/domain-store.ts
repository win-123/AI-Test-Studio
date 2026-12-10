/** Durable AI Test Studio records, stored outside Session history. */
import { z } from 'zod'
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

export const executionRecordSchema = z.object({
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/).optional(),
  scenarioId: z.string().regex(/^[a-z0-9-]{1,80}$/).optional(),
  scenarioVersion: z.number().int().positive().optional(),
  coverageSnapshotId: z.string().regex(/^java-[a-z0-9-]{1,80}$/).optional(),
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
}).strict()
export type StoredRun = z.infer<typeof executionRecordSchema>

export const javaCoverageSnapshotSchema = z.object({
  id: z.string().regex(/^java-[a-z0-9-]{1,80}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  reportName: z.string().min(1).max(240),
  importedAt: z.string(),
  counters: z.array(z.object({
    type: z.enum(['INSTRUCTION', 'BRANCH', 'LINE', 'COMPLEXITY', 'METHOD', 'CLASS']),
    missed: z.number().int().nonnegative(),
    covered: z.number().int().nonnegative(),
    total: z.number().int().nonnegative(),
    percentage: z.number().min(0).max(100).nullable(),
  }).strict()).max(6),
  uncoveredMethodCount: z.number().int().nonnegative().max(1000000),
  uncoveredMethods: z.array(z.object({
    className: z.string().min(1).max(512),
    methodName: z.string().min(1).max(256),
    descriptor: z.string().max(2048),
  }).strict()).max(200),
  sourceFileCount: z.number().int().nonnegative().max(500),
  classFileCount: z.number().int().nonnegative().max(500),
  archiveEntryCount: z.number().int().nonnegative().max(10000),
  endpointCount: z.number().int().nonnegative().max(5000),
  apiCaseCount: z.number().int().nonnegative().max(5000),
  apiLinkStatusCounts: z.array(z.object({
    status: z.enum(['matched', 'ambiguous', 'method_unknown', 'unmatched']),
    count: z.number().int().nonnegative().max(5000),
  }).strict()).max(5),
}).strict()
export type StoredJavaCoverageSnapshot = z.infer<typeof javaCoverageSnapshotSchema>

export const javaCoverageComparisonSchema = z.object({
  id: z.string().regex(/^java-delta-[a-z0-9-]{1,80}$/),
  projectId: z.string().regex(/^[a-z0-9-]{1,80}$/),
  beforeSnapshotId: z.string().regex(/^java-[a-z0-9-]{1,80}$/),
  afterSnapshotId: z.string().regex(/^java-[a-z0-9-]{1,80}$/),
  beforeReportName: z.string().min(1).max(240),
  afterReportName: z.string().min(1).max(240),
  createdAt: z.string(),
  beforeUncoveredMethodCount: z.number().int().nonnegative().max(1000000),
  afterUncoveredMethodCount: z.number().int().nonnegative().max(1000000),
  counters: z.array(z.object({
    type: z.enum(['INSTRUCTION', 'BRANCH', 'LINE', 'COMPLEXITY', 'METHOD', 'CLASS']),
    beforeCovered: z.number().int().nonnegative().nullable(),
    afterCovered: z.number().int().nonnegative().nullable(),
    coveredDelta: z.number().int().nullable(),
    beforeTotal: z.number().int().nonnegative().nullable(),
    afterTotal: z.number().int().nonnegative().nullable(),
    totalDelta: z.number().int().nullable(),
    beforePercentage: z.number().min(0).max(100).nullable(),
    afterPercentage: z.number().min(0).max(100).nullable(),
    percentagePointDelta: z.number().min(-100).max(100).nullable(),
  }).strict()).max(6),
}).strict()
export type StoredJavaCoverageComparison = z.infer<typeof javaCoverageComparisonSchema>


/**
 * Version 7 adds Java white-box summaries; version 8 links API runs to snapshots; version 9 stores bounded snapshot comparisons.
 * Raw source, class bytes, archives, API URLs and credentials are never persisted here.
 * Older v1-v5 workspace records remain readable.
 */
export const apiTestStudioDomain = defineDomain({
  name: 'ai_test_studio',
  version: 9,
  compatibleVersions: [1, 2, 3, 4, 5, 6, 7, 8],
  layout: 'per-record',
  tables: {
    projects: domainTable<string, StoredProject>(projectRecordSchema),
    requirements: domainTable<string, StoredRequirement>(requirementRecordSchema),
    requirementAnalyses: domainTable<string, z.infer<typeof requirementAnalysisRecordSchema>>(requirementAnalysisRecordSchema),
    uiAutomationAssets: domainTable<string, z.infer<typeof uiAutomationAssetSchema>>(uiAutomationAssetSchema),
    uiAutomationRuns: domainTable<string, z.infer<typeof uiAutomationRunSchema>>(uiAutomationRunSchema),
    scenarios: domainTable<string, StoredScenario>(scenarioRecordSchema),
    environments: domainTable<string, StoredEnvironment>(environmentRecordSchema),
    secrets: domainTable<string, StoredSecret>(secretMetadataSchema),
    executions: domainTable<string, StoredRun>(executionRecordSchema),
    javaCoverageSnapshots: domainTable<string, StoredJavaCoverageSnapshot>(javaCoverageSnapshotSchema),
    javaCoverageComparisons: domainTable<string, StoredJavaCoverageComparison>(javaCoverageComparisonSchema),
  },
})
