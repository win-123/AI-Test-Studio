/** Host face: authenticated API test routes; all network execution and secret access stay in Host. */
import { createHash, randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { mkdir, open, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises'
import { basename, isAbsolute, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { Language, Parser } from 'web-tree-sitter'
import { wasmURL } from '@2h2d/tree-sitter-wasms'
import type {} from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ConnectionFetchMethod } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-storage-domain'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-credentials'
import { validateRequirement, validateScenario } from '@ai-test-studio/domain'
import { ApiReplayExecutor, replayHttpRequest, isValidApiResponseAssertion, isValidApiVariableExtraction } from '@ai-test-studio/api-replay'
import type { ApiReplayStep, ReplayPolicy, ReplayRequest } from '@ai-test-studio/api-replay'
import type { ExecutionEvent, ExecutionInput, Requirement, TestScenario } from '@ai-test-studio/domain'
import { createTreeSitterJavaBackend } from '@ai-test-studio/java-analysis'
import type { JavaParserBackend } from '@ai-test-studio/java-analysis'
import { handleJavaAnalysisRequest } from './java-analysis-host.js'
import { handleJavaClassFileScanRequest, handleJavaClassFileVerificationRequest } from './java-class-file-host.js'
import { resolveApiFindingSource } from './api-finding-source.js'
import { resolveApiCorrectionExecutionProvenance } from './api-correction-execution-provenance.js'
import { resolveApiRequestAssetRevision } from './api-request-asset-revision.js'
import { buildApiRequestAssetRestoreDraft } from './api-request-asset-restore-draft.js'
import { buildApiWorkflowRequestAssetReferences, resolveApiWorkflowRequestReference, resolveApiWorkflowRequestReferencesForSteps } from './api-workflow-request-reference.js'
import { resolveNextApiRequestAssetRevision } from './api-request-asset-next-revision.js'
import { resolveApiRequestAssetDeletion } from './api-request-asset-delete.js'
import { resolveApiWorkflowAssetRevision, resolveNextApiWorkflowRevision } from './api-workflow-asset-revision.js'
import { resolveApiExecutionHistorySnapshots, sanitizeApiExecutionHistorySnapshot } from './api-execution-history-snapshots.js'
import { paginateApiExecutionHistory, selectApiExecutionHistoryPruneCandidates } from './api-execution-history-retention.js'
import { createApiExecutionRecoveryOnce, createInterruptedApiExecutionEvents, persistAbandonedApiExecutionRecovery, shouldMarkApiExecutionInterrupted } from './api-execution-recovery.js'
import { persistApiAssetRevisionBatch, persistApiAssetRevisionOperations, type ApiAssetRevisionOperation, type ApiAssetRepairSnapshot } from './api-asset-revision-persistence.js'
import { handleJavaCoverageRequest } from './java-coverage-host.js'
import { handleJavaTestDraftExportRequest } from './java-test-draft-export-host.js'
import { handleJavaTestDraftGenerationRequest } from './java-test-draft-generation-host.js'
import { createAsyncMutationLock, hasUnavailableSecretReference, redactKnownSecretValues } from './secret-protection.js'
import { getEvidenceOpenFlags, readBoundedEvidence } from './evidence-file.js'
import { apiTestStudioDomain, apiRequestAssetRecordSchema, apiWorkflowAssetRecordSchema, apiTestFindingRecordSchema, apiImportBatchReceiptSchema, executionRecordSchema, containsSecretReference } from './domain-store.js'
import { projectRecordSchema, requirementRecordSchema, scenarioRecordSchema } from './domain-store.js'
import type { StoredApiRequestAsset, StoredApiWorkflowAsset, StoredEnvironment, StoredProject, StoredRun, StoredSecret, StoredScenario } from './domain-store.js'
import { detectPerformanceRuntimes, generateJMeterPlan, generateK6Script, runPerformanceProcess } from '@ai-test-studio/performance-engine'
import { analyzePerformanceOutput, evaluatePerformanceQualityGate } from '@ai-test-studio/performance-engine'
import type { PerformanceMetrics, PerformanceScenario } from '@ai-test-studio/performance-engine'
import { buildRequirementAnalysisPrompt, parseRequirementAnalysisOutput, requirementAnalysisRecordSchema, validateAnalysisEvidence } from './requirement-analysis.js'
import { buildTestCaseGenerationPrompt, parseGeneratedTestCases, validateGeneratedTestCases } from './case-generation.js'
import { buildUiAutomationGenerationPrompt, parseGeneratedUiAutomationSteps, uiAutomationAssetSchema, uiAutomationRunSchema } from './ui-automation.js'
import { executeUiAutomationAsset, getUiAutomationBrowserStatus, isAllowedUiAutomationUrl, startUiAutomationRecording, stopUiAutomationRecording, UI_AUTOMATION_EXECUTOR_ID, UI_AUTOMATION_EXECUTOR_VERSION } from './ui-automation-executor.js'

export const name = 'ai-test-studio'
export const inject = ['connection', 'credentials', 'storageDomain', 'agents']

const MAX_REQUEST_BYTES = 1024 * 1024
const SECRET_PREFIX = 'secret-'
const SENSITIVE_FIELD = /(authorization|proxy-authorization|cookie|token|api[_-]?key|client[_-]?secret|password|passwd|secret|session[_-]?id)/i
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'])
let activeRequirementAnalyses = 0
const activeRequirementIds = new Set<string>()
const MAX_CONCURRENT_REQUIREMENT_ANALYSES = 2
let activeCaseGenerations = 0
const activeCaseGenerationRequirementIds = new Set<string>()
const MAX_CONCURRENT_CASE_GENERATIONS = 2
let activeUiStepGenerations = 0
const activeUiStepGenerationScenarioIds = new Set<string>()
const activeUiRecordingProjects = new Map<string, string>()
const activePerformanceRuns = new Map<string, AbortController>()
const activeUiAutomationRuns = new Map<string, { projectId: string; controller: AbortController }>()
const completedPerformanceRuns = new Map<string, Awaited<ReturnType<typeof runPerformanceProcess>>>()
const performanceRunLogs = new Map<string, { nextId: number; events: Array<{ id: number; stream: 'stdout' | 'stderr' | 'system'; text: string; at: string }> }>()
const MAX_PERFORMANCE_LOG_EVENTS = 500
const MAX_CONCURRENT_PERFORMANCE_RUNS = 2
const MAX_CONCURRENT_UI_STEP_GENERATIONS = 2

// Serialize persisted secret-reference mutations with secret deletion in this Host process.
const withSecretReferenceMutationLock = createAsyncMutationLock()
// Serialize request-asset read/validate/write cycles so concurrent imports cannot reuse a revision.
const withApiRequestAssetMutationLock = createAsyncMutationLock()
// Fail closed for projects whose rollback could not be durably journaled.
const apiAssetRepairJournalUnavailableProjects = new Set<string>()
// Serialize workflow restoration commits so their pinned request drafts and workflow stay atomic against other restorations.
const withApiWorkflowRestoreMutationLock = createAsyncMutationLock()
// Keep JaCoCo imports and project deletion ordered so reports cannot be orphaned by a concurrent import.
const withJavaCoverageMutationLock = createAsyncMutationLock()
// Run persisted execution recovery once per Host process, not once per plugin apply().
let recoverApiExecutionsOnce: (() => Promise<void>) | undefined

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord { return !!value && typeof value === 'object' && !Array.isArray(value) }
type StoredJsonValue = NonNullable<StoredRun['apiWorkflowRequestSnapshots']>[number]['snapshot']
function isStoredJsonValue(value: unknown): value is StoredJsonValue {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return true
  if (typeof value === 'number') return Number.isFinite(value)
  if (Array.isArray(value)) return value.every(isStoredJsonValue)
  return isRecord(value) && Object.values(value).every(isStoredJsonValue)
}
function redactText(body: string, knownSecrets: Iterable<string> = []): string {
  try {
    const parsed: unknown = JSON.parse(body)
    const visit = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(visit)
      if (!isRecord(value)) return value
      const output: JsonRecord = Object.create(null) as JsonRecord
      for (const [key, item] of Object.entries(value)) output[key] = SENSITIVE_FIELD.test(key) ? '[REDACTED]' : visit(item)
      return output
    }
    return redactKnownSecretValues(JSON.stringify(visit(parsed), null, 2), knownSecrets)
  } catch {
    const redacted = body
      .replace(/((?:proxy-)?authorization\s*[:=]\s*)(?:bearer|basic)\s+[^\r\n,;]+/ig, '$1[REDACTED]')
      .replace(/((?:set-cookie|cookie)\s*[:=]\s*)[^\r\n]+/ig, '$1[REDACTED]')
      .replace(/\b(?:bearer|basic)\s+[A-Za-z0-9._~+\/-]+=*/ig, '[REDACTED]')
      .replace(/((?:access_token|refresh_token|api[_-]?key|client[_-]?secret|password|passwd|secret|token)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^&\s,;]+)/ig, '$1[REDACTED]')
    return redactKnownSecretValues(redacted, knownSecrets)
  }
}
function redactEvent(event: ExecutionEvent, knownSecrets: Iterable<string> = []): JsonRecord {
  const data = isRecord(event.data) ? { ...event.data } : undefined
  if (data && typeof data.responseBody === 'string') data.responseBody = redactText(data.responseBody, knownSecrets)
  if (data && isRecord(data.responseHeaders)) {
    const headers: JsonRecord = Object.create(null) as JsonRecord
    for (const [key, value] of Object.entries(data.responseHeaders)) headers[key] = SENSITIVE_FIELD.test(key) ? '[REDACTED]' : value
    data.responseHeaders = headers
  }
  if (data && Array.isArray(data.assertions)) {
    data.assertions = data.assertions.map(item => {
      if (!isRecord(item)) return item
      const finalPath = typeof item.path === 'string' ? item.path.split(/[.[]/).filter(Boolean).at(-1)?.replace(/\]$/, '') : ''
      return finalPath && SENSITIVE_FIELD.test(finalPath) ? { ...item, actual: '[REDACTED]', ...(item.expected !== undefined ? { expected: '[REDACTED]' } : {}) } : item
    })
  }
  const message = event.message ? redactKnownSecretValues(event.message.replace(/(https?:\/\/[^\s?]+)\?[^\s]*/g, '$1?[REDACTED_QUERY]'), knownSecrets) : undefined
  const sanitized = { ...event, ...(message ? { message } : {}), ...(data ? { data } : {}) }
  return JSON.parse(redactKnownSecretValues(JSON.stringify(sanitized), knownSecrets)) as JsonRecord
}
function hostPolicy(): ReplayPolicy {
  return {
    allowedOrigins: (process.env.AI_TEST_STUDIO_ALLOWED_ORIGINS ?? '').split(',').map(value => value.trim()).filter(Boolean),
    allowHttp: process.env.AI_TEST_STUDIO_ALLOW_HTTP === 'true',
    timeoutMs: 15_000,
    maxResponseBytes: 2 * 1024 * 1024,
    maxRedirects: 2,
  }
}
async function readJson(request: Request): Promise<unknown> {
  if (request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() !== 'application/json') throw new Error('Expected application/json.')
  const length = Number(request.headers.get('content-length') ?? 0)
  if (Number.isFinite(length) && length > MAX_REQUEST_BYTES) throw new Error('Request body too large.')
  const text = await request.text()
  if (new TextEncoder().encode(text).byteLength > MAX_REQUEST_BYTES) throw new Error('Request body too large.')
  return JSON.parse(text) as unknown
}
function validStep(value: unknown): value is ApiReplayStep {
  if (!isRecord(value) || typeof value.id !== 'string' || value.id.length > 128 || (value.stepId !== undefined && (typeof value.stepId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.stepId))) || typeof value.method !== 'string' || !METHODS.has(value.method.toUpperCase()) || typeof value.url !== 'string' || value.url.length > 8192) return false
  try { new URL(value.url.replace(/\$\{([A-Za-z_][A-Za-z0-9_.-]*)\}/g, (_match, name: string) => name === 'baseUrl' ? 'https://workflow-placeholder.invalid' : 'workflow-placeholder')) } catch { return false }
  if (value.body !== undefined && (typeof value.body !== 'string' || value.body.length > MAX_REQUEST_BYTES)) return false
  if (value.expectedStatus !== undefined && (!Number.isInteger(value.expectedStatus) || Number(value.expectedStatus) < 100 || Number(value.expectedStatus) > 599)) return false
  if (value.assertions !== undefined && (!Array.isArray(value.assertions) || value.assertions.length > 50 || !value.assertions.every(isValidApiResponseAssertion))) return false
  if (value.extract !== undefined && (!Array.isArray(value.extract) || value.extract.length > 50 || !value.extract.every(isValidApiVariableExtraction))) return false
  if (value.headers !== undefined) {
    if (!isRecord(value.headers) || Object.keys(value.headers).length > 80) return false
    for (const [key, item] of Object.entries(value.headers)) {
      if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]{1,128}$/.test(key)) return false
      if (typeof item === 'string') { if (item.length > 16_384) return false }
      else if (!isRecord(item) || typeof item.$secret !== 'string' || item.$secret.length > 128) return false
    }
  }
  return true
}
function matchesApiRequestAssetStep(step: ApiReplayStep, asset: { request: unknown }): boolean {
  if (!isRecord(asset.request)) return false
  const request = asset.request
  if (step.id !== request.id || step.method !== request.method || step.url !== request.url) return false
  const expectedHeaders: JsonRecord = Object.create(null) as JsonRecord
  const redactedHeaderNames = new Set<string>()
  if (Array.isArray(request.headers)) {
    for (const header of request.headers) {
      if (!isRecord(header) || typeof header.name !== 'string' || typeof header.value !== 'string') continue
      if (header.redacted === true) {
        redactedHeaderNames.add(header.name.toLowerCase())
        continue
      }
      const secret = /^\{\{secret:([a-z0-9-]+)\}\}$/.exec(header.value)
      expectedHeaders[header.name] = secret ? { $secret: secret[1] } : header.value
    }
  }
  const suppliedHeaders = step.headers ?? {}
  const headerKeys = Object.keys(expectedHeaders)
  if (headerKeys.some(key => JSON.stringify(suppliedHeaders[key]) !== JSON.stringify(expectedHeaders[key]))) return false
  for (const [key, value] of Object.entries(suppliedHeaders)) {
    if (Object.prototype.hasOwnProperty.call(expectedHeaders, key)) continue
    if (!redactedHeaderNames.has(key.toLowerCase()) || !isRecord(value)
      || typeof value.$secret !== 'string' || !/^[a-z0-9-]{1,80}$/.test(value.$secret)) return false
  }
  const expectedBody = isRecord(request.body) && typeof request.body.text === 'string' && request.body.text ? request.body.text : undefined
  if (step.body !== expectedBody) return false
  const expectedStatus = isRecord(request.expectedResponse) && typeof request.expectedResponse.status === 'number' && request.expectedResponse.status ? request.expectedResponse.status : undefined
  return step.expectedStatus === expectedStatus
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']'
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return '{' + Object.keys(record).sort().filter(key => record[key] !== undefined)
      .map(key => JSON.stringify(key) + ':' + canonicalJson(record[key])).join(',') + '}'
  }
  return JSON.stringify(value) ?? 'null'
}

function jsonError(message: string, status = 400): Response { return Response.json({ error: message }, { status, headers: { 'cache-control': 'no-store' } }) }
function apiAssetRepairBlockResponse(projectId: string): Response | null {
  return apiAssetRepairJournalUnavailableProjects.has(projectId) ? jsonError("API request asset mutations are blocked because an incomplete rollback could not be durably recorded. Keep this Host process running and manually reconcile this project's current assets and revision history before retrying; restarting would discard the in-memory safety block.", 503) : null
}

function uiAssetIdentity(asset: { assetId?: string | undefined; id: string }): string { return asset.assetId ?? asset.id }


export async function apply(ctx: Context): Promise<void> {
  const domain = await ctx.storageDomain.open(apiTestStudioDomain)
  // Register cleanup immediately: startup recovery can fail before routes exist.
  ctx.effect(() => () => domain.close(), 'ai-test-studio: durable domain')
  const projects = domain.table('projects')
  const requirements = domain.table('requirements')
  const scenarios = domain.table('scenarios')
  const scenario_history = domain.table('scenario_history')
  const recordScenarioHistory = async (scenario: StoredScenario, action: 'created' | 'updated' | 'submitted' | 'approved' | 'rejected' | 'restored') => {
    const exists = [...scenario_history.entries()].some(([, item]) => item.scenarioId === scenario.id && item.version === scenario.version)
    if (exists) return
    const id = `sh-${randomUUID()}`
    await scenario_history.put(id, { id, projectId: scenario.projectId, scenarioId: scenario.id, version: scenario.version, action, changedAt: scenario.updatedAt, snapshot: scenario })
  }
  const ui_automation_assets = domain.table('ui_automation_assets')
  const ui_automation_runs = domain.table('ui_automation_runs')
  const requirement_analyses = domain.table('requirement_analyses')
  const environments = domain.table('environments')
  const secrets = domain.table('secrets')
  const executions = domain.table('executions')
  const java_coverage_reports = domain.table('java_coverage_reports')
  const api_request_assets = domain.table('api_request_assets')
  const api_request_asset_history = domain.table('api_request_asset_history')
  const api_asset_repair_journal = domain.table('api_asset_repair_journal')
  const api_import_batches = domain.table('api_import_batches')
  const api_workflow_assets = domain.table('api_workflow_assets')
  const api_workflow_asset_history = domain.table('api_workflow_asset_history')
  const api_test_findings = domain.table('api_test_findings')
  const recordApiAssetRepairJournal = async (projectId: string, snapshots: ApiAssetRepairSnapshot[], error: unknown) => {
    const journalId = `api-repair-${randomUUID()}`
    const now = new Date().toISOString()
    const journal = {
      id: journalId, projectId, status: 'needs_repair' as const,
      operations: snapshots as never, createdAt: now, updatedAt: now,
      lastError: error instanceof Error ? error.message.slice(0, 2000) : 'Unknown rollback failure',
    }
    try {
      await api_asset_repair_journal.put(journalId, journal)
    } catch (firstJournalError) {
      try {
        await api_asset_repair_journal.put(journalId, journal)
      } catch (secondJournalError) {
        apiAssetRepairJournalUnavailableProjects.add(projectId)
        throw new AggregateError(
          [error, firstJournalError, secondJournalError],
          'API rollback was incomplete and its repair journal could not be persisted after retry; project mutations are blocked for this Host process.',
        )
      }
    }
    apiAssetRepairJournalUnavailableProjects.add(projectId)
  }
  // Complete one shared recovery pass before registering routes. Re-running
  // this scan for another plugin instance in the same Host would incorrectly
  // mark executions started by the first instance as abandoned.
  if (!recoverApiExecutionsOnce) {
    recoverApiExecutionsOnce = createApiExecutionRecoveryOnce(async () => {
      const candidateIds = [...executions.entries()]
        .filter(([, record]) => record.status === 'running')
        .map(([id]) => id)
      await persistAbandonedApiExecutionRecovery(
        candidateIds,
        id => executions.get(id),
        (id, record) => executions.put(id, record),
        new Date().toISOString(),
      )
    })
  }
  await recoverApiExecutionsOnce()
  // Repair interrupted API asset batch compensation before exposing any routes.
  // Replaying the before-images is idempotent and restores both current and
  // immutable history tables to the state that preceded the failed batch.
  for (const [journalId, entry] of api_asset_repair_journal.entries()) {
    if (entry.status !== 'needs_repair') continue
    for (const operation of [...entry.operations].reverse()) {
      const table = operation.table === 'assets' ? api_request_assets
        : operation.table === 'history' ? api_request_asset_history
          : operation.table === 'workflow_assets' ? api_workflow_assets
            : operation.table === 'workflow_history' ? api_workflow_asset_history : api_import_batches
      if (operation.existed) await table.put(operation.id, operation.previous as never)
      else await table.delete(operation.id)
    }
    await api_asset_repair_journal.put(journalId, {
      ...entry,
      status: 'repaired',
      updatedAt: new Date().toISOString(),
    })
    apiAssetRepairJournalUnavailableProjects.delete(entry.projectId)
  }
  const redactStoredValue = async <T>(value: T): Promise<T> => {
    const knownSecrets = new Set<string>()
    try {
      for (const [, secret] of secrets.entries()) {
        const credential = await ctx.credentials.readRecord(credentialKey(name, `${SECRET_PREFIX}${secret.id}`))
        if (credential?.kind === 'api-key' && typeof credential.key === 'string') knownSecrets.add(credential.key)
      }
    } catch {
      throw new Error('Unable to verify stored secret values before returning historical execution data.')
    }
    try {
      const serialized = JSON.stringify(value)
      if (serialized === undefined) throw new Error('Stored execution data is not JSON serializable.')
      return JSON.parse(redactText(serialized, knownSecrets)) as T
    } catch {
      throw new Error('Unable to safely redact historical execution data.')
    }
  }
  const register = (path: string, methods: readonly ConnectionFetchMethod[], fetch: (request: Request) => Promise<Response>) =>
    ctx.connection.fetch.register({ path, methods, requestBody: 'buffered', fetch })

  let javaParserBackend: JavaParserBackend | null = null
  let javaParserInitializationFailed = false
  ctx.effect(async () => {
    let parser: Parser | null = null
    try {
      await Parser.init()
      const language = await Language.load(fileURLToPath(wasmURL('java')))
      parser = new Parser()
      parser.setLanguage(language)
      javaParserBackend = createTreeSitterJavaBackend(parser)
    } catch {
      parser?.delete()
      javaParserInitializationFailed = true
    }
    return () => {
      javaParserBackend = null
      parser?.delete()
    }
  }, 'ai-test-studio: Java Tree-sitter parser lifecycle')

  ctx.effect(() => register('/api/test-studio/projects/java-analysis', ['POST'], request =>
    handleJavaAnalysisRequest(request, {
      getProject: id => projects.get(id),
      getParserBackend: () => javaParserBackend,
      isParserInitializationFailed: () => javaParserInitializationFailed,
    }),
  ), 'ai-test-studio: workspace-confined Java source analysis')

  ctx.effect(() => register('/api/test-studio/projects/java-class-files/verify', ['POST'], request =>
    handleJavaClassFileVerificationRequest(request, {
      getProject: id => projects.get(id),
      getReport: id => java_coverage_reports.get(id),
    }),
  ), 'ai-test-studio: correlate JaCoCo report with authorized class-file evidence')

  ctx.effect(() => register('/api/test-studio/projects/java-class-files/scan', ['POST'], request =>
    handleJavaClassFileScanRequest(request, {
      getProject: id => projects.get(id),
    }),
  ), 'ai-test-studio: scan authorized Java build output without executing bytecode')

  ctx.effect(() => register('/api/test-studio/java/test-drafts/generate', ['POST'], request =>
    handleJavaTestDraftGenerationRequest(request, {
      getProject: id => projects.get(id),
      getParserBackend: () => javaParserBackend,
      isParserInitializationFailed: () => javaParserInitializationFailed,
    }),
  ), 'ai-test-studio: generate Java JUnit drafts from authorized source evidence')

  ctx.effect(() => register('/api/test-studio/java/test-drafts/export', ['POST'], request =>
    handleJavaTestDraftExportRequest(request, {
      getProject: id => projects.get(id),
    }),
  ), 'ai-test-studio: workspace-confined Java test draft export')

  ctx.effect(() => register('/api/test-studio/projects/java-coverage', ['GET', 'POST'], request =>
    withJavaCoverageMutationLock(() => handleJavaCoverageRequest(request, {
      getProject: id => projects.get(id),
      listReports: projectId => [...java_coverage_reports.entries()]
        .map(([, record]) => record).filter(record => record.projectId === projectId)
        .sort((a, b) => b.importedAt.localeCompare(a.importedAt)),
      saveReport: async record => { await java_coverage_reports.put(record.id, record) },
    })),
  ), 'ai-test-studio: project-scoped JaCoCo runtime coverage import')


  ctx.effect(() => register('/api/test-studio/projects', ['GET', 'POST'], async request => {
    if (request.method === 'GET') {
      const items = [...projects.entries()].map(([, project]) => project)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      return Response.json({ projects: items }, { headers: { 'cache-control': 'no-store' } })
    }
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 160
        || (value.description !== undefined && typeof value.description !== 'string')) return jsonError('Project name and description are invalid.')
      const id = typeof value.id === 'string' && /^[a-z0-9-]{1,80}$/.test(value.id) ? value.id : `p-${randomUUID()}`
      const current = projects.get(id)
      const now = new Date().toISOString()
      const candidate: StoredProject = {
        id, name: value.name.trim(), ...(typeof value.description === 'string' && value.description.trim() ? { description: value.description.trim() } : {}),
        ...(current?.workspacePath ? { workspacePath: current.workspacePath } : {}),
        ...(current?.defaultEnvironmentRef ? { defaultEnvironmentRef: current.defaultEnvironmentRef } : {}),
        createdAt: current?.createdAt ?? now, updatedAt: now,
      }
      const parsed = projectRecordSchema.safeParse(candidate)
      if (!parsed.success) return jsonError('Project record failed validation.')
      await projects.put(id, parsed.data)
      return Response.json({ project: parsed.data }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to save project.') }
  }), 'ai-test-studio: project listing and management')


  // The renderer obtains this path from the Desktop native directory picker.
  // Host canonicalizes and verifies it before persisting it as this project's
  // workspace authorization boundary.
  ctx.effect(() => register('/api/test-studio/projects/workspace', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string'
        || typeof value.workspacePath !== 'string' || !value.workspacePath.trim()
        || value.workspacePath.length > 4096) return jsonError('Project id and selected workspace path are required.')
      const project = projects.get(value.projectId)
      if (!project) return jsonError('Project was not found.', 404)
      const canonicalPath = await realpath(value.workspacePath)
      const info = await stat(canonicalPath)
      if (!info.isDirectory() || resolve(canonicalPath, '..') === canonicalPath) {
        return jsonError('Select a non-root directory as the project workspace.', 422)
      }
      if (project.workspacePath && project.workspacePath !== canonicalPath) {
        const hasAssets = [...ui_automation_assets.entries()].some(([, asset]) => asset.projectId === project.id)
        const hasRuns = [...ui_automation_runs.entries()].some(([, run]) => run.projectId === project.id)
        if (hasAssets || hasRuns) return jsonError('This project already has UI automation history. Create a new project to change its workspace.', 409)
      }
      const updated = { ...project, workspacePath: canonicalPath, updatedAt: new Date().toISOString() }
      const parsed = projectRecordSchema.safeParse(updated)
      if (!parsed.success) return jsonError('Selected workspace path failed project validation.')
      await projects.put(project.id, parsed.data)
      return Response.json({ project: parsed.data }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to authorize project workspace.', 422) }
  }), 'ai-test-studio: selected project workspace authorization')

  ctx.effect(() => register('/api/test-studio/projects/delete', ['POST'], async request => {
    return withJavaCoverageMutationLock(async () => {
      try {
        const value = await readJson(request)
        if (!isRecord(value) || typeof value.id !== 'string') return jsonError('Project id is required.')
        if (!projects.get(value.id)) return jsonError('Project was not found.', 404)
        const hasRequirements = [...requirements.entries()].some(([, item]) => item.projectId === value.id)
        const hasScenarios = [...scenarios.entries()].some(([, item]) => item.projectId === value.id)
        const hasUiAssets = [...ui_automation_assets.entries()].some(([, item]) => item.projectId === value.id)
        const hasApiAssets = [...api_request_assets.entries()].some(([, item]) => item.projectId === value.id)
        const hasApiWorkflows = [...api_workflow_assets.entries()].some(([, item]) => item.projectId === value.id)
        if (hasRequirements || hasScenarios || hasUiAssets || hasApiAssets || hasApiWorkflows) return jsonError('Delete or reassign this project’s requirements, scenarios, UI automation assets, API request assets, and API workflows before deleting the project.', 409)
        // JaCoCo reports are derived runtime evidence. Remove them with their owning project.
        for (const [reportId, report] of java_coverage_reports.entries()) {
          if (report.projectId === value.id) await java_coverage_reports.delete(reportId)
        }
        await projects.delete(value.id)
        return Response.json({ deleted: true }, { headers: { 'cache-control': 'no-store' } })
      } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to delete project.') }
    })
  }), 'ai-test-studio: project deletion')

  ctx.effect(() => register('/api/test-studio/assets', ['GET'], async request => {
    try {
      const projectId = new URL(request.url).searchParams.get('projectId')
      if (!projectId || !projects.get(projectId)) return jsonError('A valid projectId is required.', 404)
      const projectRequirements = [...requirements.entries()].map(([, item]) => item).filter(item => item.projectId === projectId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      const projectScenarios = [...scenarios.entries()].map(([, item]) => item).filter(item => item.projectId === projectId)
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      return Response.json({ requirements: projectRequirements, scenarios: projectScenarios }, { headers: { 'cache-control': 'no-store' } })
    } catch { return jsonError('Unable to read project assets.', 500) }
  }), 'ai-test-studio: project assets')

  ctx.effect(() => register('/api/test-studio/api-request-assets', ['GET', 'POST', 'DELETE'], async request => {
    try {
      if (request.method === 'GET') {
        // Share the mutation queue so readers cannot observe an import while its
        // history and current-asset records are being committed or compensated.
        return await withApiRequestAssetMutationLock(async () => {
          const params = new URL(request.url).searchParams
          const projectId = params.get('projectId')
          const collectionId = params.get('collectionId')
          const assetId = params.get('assetId')
          if (!projectId || !projects.get(projectId)) return jsonError('A valid projectId is required.', 404)
          if (assetId) {
            const asset = api_request_assets.get(assetId)
            if (asset && asset.projectId !== projectId) return jsonError('API request asset was not found.', 404)
            const revisions = [...api_request_asset_history.entries()].map(([, item]) => item)
              .filter(item => item.projectId === projectId && item.assetId === assetId)
              .sort((a, b) => b.version - a.version)
            if (!asset && revisions.length === 0) return jsonError('API request asset history was not found.', 404)
            return Response.json({ revisions }, { headers: { 'cache-control': 'no-store' } })
          }
          const assets = [...api_request_assets.entries()].map(([, item]) => item)
            .filter(item => item.projectId === projectId && (!collectionId || item.collectionId === collectionId))
            .sort((a, b) => a.name.localeCompare(b.name))
          return Response.json({ assets }, { headers: { 'cache-control': 'no-store' } })
        })
      }
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || !projects.get(value.projectId)) return jsonError('A valid projectId is required.', 404)
      if (apiAssetRepairJournalUnavailableProjects.has(value.projectId)) {
        return jsonError("API request asset mutations are blocked because an incomplete rollback could not be durably recorded. Keep this Host process running and manually reconcile this project's current assets and revision history before retrying; restarting would discard the in-memory safety block.", 503)
      }
      return await withApiRequestAssetMutationLock(async () => {
      const repairBlock = apiAssetRepairBlockResponse(value.projectId as string)
      if (repairBlock) return repairBlock
      let batchReceiptId: string | undefined
      let batchDigest: string | undefined
      if (request.method === 'POST' && value.batchId !== undefined) {
        if (typeof value.batchId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(value.batchId)) {
          return jsonError('batchId must be a 1–128 character idempotency key.')
        }
        const { batchId, ...payload } = value
        batchDigest = createHash('sha256').update(canonicalJson(payload)).digest('hex')
        batchReceiptId = 'api-import-' + createHash('sha256')
          .update(JSON.stringify([value.projectId, batchId])).digest('hex')
        const existingReceipt = api_import_batches.get(batchReceiptId)
        if (existingReceipt) {
          if (existingReceipt.projectId !== value.projectId || existingReceipt.batchId !== batchId
            || existingReceipt.payloadDigest !== batchDigest) {
            return jsonError('This batchId was already used with different import content.', 409)
          }
          const replayed = existingReceipt.results.map(result => {
            const matches = [...api_request_asset_history.entries()].map(([, item]) => item)
              .filter(item => item.projectId === value.projectId && item.assetId === result.assetId && item.version === result.version)
            return matches.length === 1 ? matches[0]?.snapshot : undefined
          })
          if (replayed.some(item => item === undefined)) {
            return jsonError('The committed import batch receipt exists but its immutable result snapshots are unavailable or ambiguous.', 409)
          }
          return Response.json({ assets: replayed }, { headers: { 'cache-control': 'no-store' } })
        }
      }
      if (request.method === 'DELETE') {
        if (typeof value.id !== 'string') return jsonError('API request asset id is required.')
        if (!Number.isInteger(value.expectedVersion) || Number(value.expectedVersion) < 1) {
          return jsonError('A positive expectedVersion is required to delete an API request asset.')
        }
        const current = api_request_assets.get(value.id)
        const referenced = current ? [...api_workflow_assets.entries()].some(([, workflow]) =>
          workflow.projectId === value.projectId && workflow.requestAssetRefs.some(ref => ref.id === current.id)) : false
        const deletion = resolveApiRequestAssetDeletion(current, value.projectId as string, value.id, Number(value.expectedVersion), referenced)
        if (deletion.status === 'missing') return jsonError('API request asset was not found.', 404)
        if (deletion.status === 'conflict') return jsonError('The API request asset changed since it was loaded. Reload it before deleting.', 409)
        if (deletion.status === 'referenced') {
          return jsonError('This request asset is referenced by a saved API workflow. Delete or revise the workflow before deleting the request.', 409)
        }
        if (deletion.status !== 'available') return jsonError('A valid API request asset version is required.')
        await persistApiAssetRevisionOperations([
          { table: api_request_assets, repairTable: 'assets', action: 'delete', id: deletion.id, value: current },
        ], (snapshots, error) => recordApiAssetRepairJournal(value.projectId as string, snapshots, error))
        // Immutable api_request_asset_history rows are deliberately retained for audit and restore.
        return Response.json({ deleted: true }, { headers: { 'cache-control': 'no-store' } })
      }
      if (typeof value.collectionId !== 'string' || !/^[a-z0-9-]{1,100}$/.test(value.collectionId)
        || !['har', 'openapi', 'manual'].includes(String(value.sourceType))
        || !Array.isArray(value.requests) || value.requests.length < 1 || value.requests.length > 200) {
        return jsonError('A collection, source type and 1–200 requests are required.')
      }
      const sourceMetadata = isRecord(value.sourceMetadata) ? value.sourceMetadata : {}
      if (JSON.stringify(sourceMetadata).length > 4096) return jsonError('API import source metadata is too large.')
      if (redactText(JSON.stringify(sourceMetadata)) !== JSON.stringify(sourceMetadata)) return jsonError('Sensitive values are not allowed in API import source metadata.')
      const now = new Date().toISOString()
      const saved = []
      const changed = []
      const seen = new Set<string>()
      for (const candidate of value.requests) {
        if (!isRecord(candidate) || typeof candidate.id !== 'string' || !/^[a-z0-9-]{1,100}$/.test(candidate.id)
          || typeof candidate.name !== 'string' || !candidate.name.trim() || candidate.name.length > 240
          || !['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].includes(String(candidate.method))
          || typeof candidate.url !== 'string' || candidate.url.length > 4096
          || !Array.isArray(candidate.headers) || candidate.headers.length > 80
          || (candidate.body !== undefined && JSON.stringify(candidate.body).length > 65_536)) return jsonError('An API request asset failed schema validation.')
        if (seen.has(candidate.id)) return jsonError('Duplicate API request ids are not allowed.')
        seen.add(candidate.id)
        let requestUrl: URL
        try { requestUrl = new URL(candidate.url) } catch { return jsonError('API request URLs must be absolute HTTP(S) URLs.') }
        if (!['http:', 'https:'].includes(requestUrl.protocol) || requestUrl.username || requestUrl.password) return jsonError('API request URLs must use HTTP(S) and cannot embed credentials.')
        for (const [key, item] of requestUrl.searchParams) {
          if (SENSITIVE_FIELD.test(key) && item !== '[REDACTED]' && !/^\{\{secret:[a-z0-9-]{1,80}\}\}$/.test(item)) return jsonError('Sensitive URL query values must be redacted.')
        }
        if (Array.isArray(candidate.query)) {
          if (candidate.query.length > 100) return jsonError('An API request has too many query parameters.')
          for (const parameter of candidate.query) {
            if (!isRecord(parameter) || typeof parameter.name !== 'string' || typeof parameter.value !== 'string') return jsonError('An API request query parameter is invalid.')
            if (SENSITIVE_FIELD.test(parameter.name) && parameter.value !== '[REDACTED]') return jsonError('Sensitive query parameter values must be redacted.')
          }
        }
        if (isRecord(candidate.body) && typeof candidate.body.text === 'string' && redactText(candidate.body.text) !== candidate.body.text) return jsonError('Sensitive request body values must be redacted before saving.')
        if (isRecord(candidate.body) && Array.isArray(candidate.body.params)) {
          for (const parameter of candidate.body.params) {
            if (!isRecord(parameter) || typeof parameter.name !== 'string' || typeof parameter.value !== 'string') return jsonError('An API request body parameter is invalid.')
            if (SENSITIVE_FIELD.test(parameter.name) && parameter.value !== '[REDACTED]') return jsonError('Sensitive body parameter values must be redacted.')
          }
        }
        for (const header of candidate.headers) {
          if (!isRecord(header) || typeof header.name !== 'string' || typeof header.value !== 'string' || header.name.length > 128 || header.value.length > 16_384) return jsonError('An API request header is invalid.')
          if (SENSITIVE_FIELD.test(header.name) && header.value !== '[REDACTED]'
            && !/^\{\{secret:[a-z0-9-]{1,80}\}\}$/.test(header.value)) {
            return jsonError('Sensitive API headers must be redacted or represented by a secret reference.')
          }
        }
        const id = candidate.id
        const current = api_request_assets.get(id)
        if (current && (current.projectId !== value.projectId || current.collectionId !== value.collectionId)) return jsonError('An API request asset cannot move between projects or collections.', 409)
        if (candidate.expectedVersion !== undefined
          && (typeof candidate.expectedVersion !== 'number' || !Number.isInteger(candidate.expectedVersion) || candidate.expectedVersion < 0)) {
          return jsonError('The expected API request asset version must be a non-negative integer.')
        }
        const nextRevision = resolveNextApiRequestAssetRevision(
          current,
          [...api_request_asset_history.entries()].map(([, item]) => item),
          value.projectId as string,
          id,
          value.collectionId as string,
          candidate.expectedVersion as number | undefined,
        )
        if (nextRevision.status === 'conflict') {
          return jsonError('The API request asset changed since it was loaded. Reload its latest revision before saving.', 409)
        }
        if (nextRevision.status !== 'available') {
          return jsonError('The API request asset history is missing, ambiguous, or inconsistent; save was rejected to protect revision identity.', 409)
        }
        let draftProvenance: { derivedFromFindingId: string; derivedFromRequestAssetId: string; derivedFromRequestAssetVersion: number } | undefined
        if (candidate.derivedFromFindingId !== undefined) {
          if (typeof candidate.derivedFromFindingId !== 'string' || typeof candidate.derivedFromRequestAssetId !== 'string'
            || !Number.isInteger(candidate.derivedFromRequestAssetVersion)) return jsonError('Correction draft provenance is incomplete.')
          if (current && (current.derivedFromFindingId !== candidate.derivedFromFindingId
            || current.derivedFromRequestAssetId !== candidate.derivedFromRequestAssetId
            || current.derivedFromRequestAssetVersion !== candidate.derivedFromRequestAssetVersion)) return jsonError('A correction draft cannot be detached from or reassigned to its source finding.', 409)
          const finding = api_test_findings.get(candidate.derivedFromFindingId)
          if (!finding || finding.projectId !== value.projectId || finding.requestAssetId !== candidate.derivedFromRequestAssetId
            || finding.requestAssetVersion !== candidate.derivedFromRequestAssetVersion) return jsonError('Correction draft provenance does not match its source finding.', 409)
          const sourceRevision = [...api_request_asset_history.entries()].map(([, item]) => item)
            .find(item => item.projectId === value.projectId && item.assetId === finding.requestAssetId && item.version === finding.requestAssetVersion)
          if (!sourceRevision) return jsonError('The source request revision for this correction draft is unavailable.', 409)
          draftProvenance = { derivedFromFindingId: finding.id, derivedFromRequestAssetId: finding.requestAssetId, derivedFromRequestAssetVersion: finding.requestAssetVersion as number }
        } else if (candidate.derivedFromRequestAssetId !== undefined || candidate.derivedFromRequestAssetVersion !== undefined) {
          return jsonError('Correction draft source metadata must be complete.')
        }
        // Replaying an identical import without a stale explicit version is a
        // no-op: do not create another immutable revision for the same payload.
        // Explicit stale expectedVersion values remain conflicts, even if content matches.
        if (current && (candidate.expectedVersion === undefined || candidate.expectedVersion === current.version)) {
          const incomingRequest = { ...candidate }
          delete incomingRequest.expectedVersion
          const existingRequest = { ...(current.request as Record<string, unknown>) }
          delete existingRequest.expectedVersion
          const sameProvenance = current.derivedFromFindingId === draftProvenance?.derivedFromFindingId
            && current.derivedFromRequestAssetId === draftProvenance?.derivedFromRequestAssetId
            && current.derivedFromRequestAssetVersion === draftProvenance?.derivedFromRequestAssetVersion
          if (current.name === candidate.name.trim()
            && current.sourceType === value.sourceType
            && JSON.stringify(current.sourceMetadata) === JSON.stringify(sourceMetadata)
            && JSON.stringify(existingRequest) === JSON.stringify(incomingRequest)
            && sameProvenance) {
            saved.push(current)
            continue
          }
        }
        const record = {
          id, collectionId: value.collectionId, projectId: value.projectId,
          name: candidate.name.trim(), request: candidate,
          sourceType: value.sourceType as 'har' | 'openapi' | 'manual',
          sourceMetadata: sourceMetadata as Record<string, unknown>,
          ...(draftProvenance ?? {}),
          version: nextRevision.version,
          createdAt: nextRevision.createdAt ?? now, updatedAt: now,
        }
        const parsed = apiRequestAssetRecordSchema.safeParse(record)
        if (!parsed.success) return jsonError('API request asset failed durable record validation.')
        saved.push(parsed.data)
        changed.push(parsed.data)
      }
      const revisionWrites = changed.map(item => {
        const historyId = 'api-history-' + randomUUID()
        return {
          assetId: item.id,
          historyId,
          asset: item,
          history: {
            id: historyId, projectId: item.projectId, assetId: item.id,
            version: item.version, changedAt: item.updatedAt, snapshot: item,
          },
        }
      })
      const additionalOperations: ApiAssetRevisionOperation[] = []
      if (batchReceiptId && batchDigest) {
        const parsedReceipt = apiImportBatchReceiptSchema.safeParse({
          id: batchReceiptId,
          projectId: value.projectId,
          batchId: value.batchId,
          payloadDigest: batchDigest,
          results: saved.map(item => ({ assetId: item.id, version: item.version })),
          createdAt: now,
        })
        if (!parsedReceipt.success) return jsonError('The API import batch receipt failed durable validation.')
        additionalOperations.push({
          table: api_import_batches,
          repairTable: 'import_batches',
          id: batchReceiptId,
          value: parsedReceipt.data,
        })
      }
      await persistApiAssetRevisionBatch(
        revisionWrites,
        api_request_assets,
        api_request_asset_history,
        (snapshots, error) => recordApiAssetRepairJournal(value.projectId as string, snapshots, error),
        additionalOperations,
      )
      return Response.json({ assets: saved }, { headers: { 'cache-control': 'no-store' } })
      })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to manage API request assets.') }
  }), 'ai-test-studio: durable project API request collections')

  ctx.effect(() => register('/api/test-studio/api-request-assets/restore', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || typeof value.assetId !== 'string'
        || !Number.isInteger(value.version) || Number(value.version) < 1) {
        return jsonError('projectId, assetId and a positive historical version are required.')
      }
      if (!projects.get(value.projectId)) return jsonError('A valid projectId is required.', 404)
      // Resolve the immutable source and publish its independent draft under the
      // same queue used by request-asset reads, imports, deletes and history writes.
      return await withApiRequestAssetMutationLock(async () => {
        const repairBlock = apiAssetRepairBlockResponse(value.projectId as string)
        if (repairBlock) return repairBlock
        const sourceResolution = resolveApiRequestAssetRevision(
          [...api_request_asset_history.entries()].map(([, item]) => item),
          value.projectId as string, value.assetId as string, Number(value.version),
        )
        if (sourceResolution.status === 'missing') return jsonError('The requested historical API request revision is unavailable.', 404)
        if (sourceResolution.status === 'ambiguous') return jsonError('The requested historical API request revision is ambiguous; restoration was rejected.', 409)
        if (sourceResolution.status !== 'available') return jsonError('The historical request snapshot identity is invalid.', 422)
        const parsedSource = apiRequestAssetRecordSchema.safeParse(sourceResolution.snapshot)
        if (!parsedSource.success) return jsonError('The historical request snapshot failed durable record validation.', 422)
        const source = parsedSource.data
        const id = 'api-restore-' + randomUUID()
        const now = new Date().toISOString()
        const sourceRequest = isRecord(source.request) ? source.request : undefined
        if (!sourceRequest) return jsonError('The historical request snapshot body is invalid.', 422)
        const record = buildApiRequestAssetRestoreDraft({ ...source, request: sourceRequest }, id, now)
        if (!record) return jsonError('The historical request snapshot cannot be converted into an independent restore draft.', 422)
        const parsed = apiRequestAssetRecordSchema.safeParse(record)
        if (!parsed.success) return jsonError('Restored API request failed durable record validation.', 422)
        const historyId = 'api-history-' + randomUUID()
        await persistApiAssetRevisionOperations([
          {
            table: api_request_asset_history,
            repairTable: 'history',
            id: historyId,
            value: {
              id: historyId, projectId: parsed.data.projectId, assetId: id,
              version: 1, changedAt: now, snapshot: parsed.data,
            },
          },
          { table: api_request_assets, repairTable: 'assets', id, value: parsed.data },
        ], (snapshots, error) => recordApiAssetRepairJournal(value.projectId as string, snapshots, error))
        return Response.json({ asset: parsed.data, restoredFrom: { assetId: source.id, version: source.version } }, { status: 201, headers: { 'cache-control': 'no-store' } })
      })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to restore API request revision.') }
  }), 'ai-test-studio: restore historical API request as independent draft')

  ctx.effect(() => register('/api/test-studio/api-findings', ['GET', 'POST', 'PATCH'], async request => {
    try {
      if (request.method === 'GET') {
        const projectId = new URL(request.url).searchParams.get('projectId')
        if (!projectId || !projects.get(projectId)) return jsonError('A valid projectId is required.', 404)
        const findings = [...api_test_findings.entries()].map(([, item]) => item)
          .filter(item => item.projectId === projectId).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        return Response.json({ findings }, { headers: { 'cache-control': 'no-store' } })
      }
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || !projects.get(value.projectId)) return jsonError('A valid projectId is required.', 404)
      if (request.method === 'PATCH') {
        if (typeof value.id !== 'string') return jsonError('Finding id is required.')
        const current = api_test_findings.get(value.id)
        if (!current || current.projectId !== value.projectId) return jsonError('Finding was not found.', 404)
        if ((value.status !== undefined && !['open', 'resolved', 'ignored'].includes(String(value.status)))
          || (value.title !== undefined && (typeof value.title !== 'string' || !value.title.trim() || value.title.length > 240))
          || (value.description !== undefined && (typeof value.description !== 'string' || value.description.length > 4000))) return jsonError('Invalid finding edits.')
        const updated = { ...current,
          ...(typeof value.title === 'string' ? { title: value.title.trim() } : {}),
          ...(typeof value.description === 'string' ? { description: value.description } : {}),
          ...(typeof value.status === 'string' ? { status: value.status as 'open' | 'resolved' | 'ignored' } : {}),
          updatedAt: new Date().toISOString(),
        }
        const parsed = apiTestFindingRecordSchema.safeParse(updated)
        if (!parsed.success) return jsonError('Finding failed durable record validation.')
        await api_test_findings.put(parsed.data.id, parsed.data)
        return Response.json({ finding: parsed.data }, { headers: { 'cache-control': 'no-store' } })
      }
      if (typeof value.executionId !== 'string'
        || (value.requestId !== undefined && (typeof value.requestId !== 'string' || !value.requestId))
        || (value.requestId === undefined && (!Number.isInteger(value.stepIndex) || Number(value.stepIndex) < 0))
        || (value.stepId !== undefined && (typeof value.stepId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(value.stepId)))
        || (value.assertionId !== undefined && typeof value.assertionId !== 'string')) return jsonError('Execution id and request identity are required.')
      const run = executions.get(value.executionId)
      if (!run || run.projectId !== value.projectId) return jsonError('API execution was not found for this project.', 404)
      const stepEvents = (run.events as unknown[]).filter((event): event is JsonRecord => isRecord(event)
        && event.type === 'assertion' && isRecord(event.data)
        && typeof event.data.requestId === 'string')
      const matchingEvents = typeof value.requestId === 'string'
        ? stepEvents.filter(candidate => isRecord(candidate.data) && candidate.data.requestId === value.requestId
          && (value.stepId === undefined || candidate.data.stepId === value.stepId))
        : []
      if (matchingEvents.length > 1) return jsonError('The execution contains ambiguous events for this request identity.', 409)
      const event = typeof value.requestId === 'string' ? matchingEvents[0] : stepEvents[Number(value.stepIndex)]
      if (!event || !isRecord(event.data)) return jsonError('The selected execution request was not found.', 404)
      const data = event.data
      const assertions = Array.isArray(data.assertions) ? data.assertions.filter(isRecord) : []
      const assertion = typeof value.assertionId === 'string' ? assertions.find(item => item.id === value.assertionId && item.passed === false) : undefined
      const failed = data.passed === false || assertions.some(item => item.passed === false)
      if (!failed || (value.assertionId !== undefined && !assertion)) return jsonError('Only a failed step or failed assertion can become a finding.', 409)
      const requestAssetId = String(data.requestId)
      let sourceWorkflow: ReturnType<typeof api_workflow_assets.get> | undefined
      if (run.apiWorkflowAssetId && run.apiWorkflowAssetVersion) {
        const workflowSnapshot = [...api_workflow_asset_history.entries()].map(([, item]) => item)
          .find(item => item.projectId === run.projectId && item.assetId === run.apiWorkflowAssetId && item.version === run.apiWorkflowAssetVersion)
        sourceWorkflow = workflowSnapshot?.snapshot ?? api_workflow_assets.get(run.apiWorkflowAssetId)
        if (!sourceWorkflow || sourceWorkflow.projectId !== run.projectId || sourceWorkflow.version !== run.apiWorkflowAssetVersion) return jsonError('The source workflow revision is unavailable.', 409)
      }
      const source = resolveApiFindingSource(run, value.projectId as string, requestAssetId,
        typeof data.stepId === 'string' ? data.stepId : undefined, sourceWorkflow)
      if (!source) return jsonError('The failed step does not match its immutable workflow and request asset provenance.', 409)
      const requestAssetVersion = source.requestAssetVersion
      const requestSnapshot = [...api_request_asset_history.entries()].map(([, item]) => item)
        .find(item => item.projectId === run.projectId && item.assetId === requestAssetId && item.version === requestAssetVersion)
      if (!requestSnapshot) return jsonError('The source request asset revision is unavailable.', 409)
      const now = new Date().toISOString()
      const record = {
        id: 'api-finding-' + randomUUID(), projectId: run.projectId!, executionId: run.id,
        ...(source.apiWorkflowAssetId ? { apiWorkflowAssetId: source.apiWorkflowAssetId, apiWorkflowAssetVersion: source.apiWorkflowAssetVersion } : {}),
        requestAssetId, requestAssetVersion, stepIndex: source.stepIndex,
        ...(source.stepId ? { stepId: source.stepId } : {}),
        ...(assertion ? { assertionId: String(assertion.id) } : {}),
        title: typeof value.title === 'string' && value.title.trim() ? value.title.trim().slice(0, 240) : `API 步骤失败：${requestSnapshot.snapshot.name}`,
        description: typeof value.description === 'string' ? value.description.slice(0, 4000) : (assertion?.message as string | undefined) ?? run.message,
        ...(assertion?.actual !== undefined ? { actual: assertion.actual } : {}),
        ...(assertion?.expected !== undefined ? { expected: assertion.expected } : {}),
        status: 'open' as const, createdAt: now, updatedAt: now,
      }
      const parsed = apiTestFindingRecordSchema.safeParse(record)
      if (!parsed.success) return jsonError('API finding failed durable record validation.')
      await api_test_findings.put(parsed.data.id, parsed.data)
      return Response.json({ finding: parsed.data }, { status: 201, headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to manage API findings.') }
  }), 'ai-test-studio: durable API execution findings')

  ctx.effect(() => register('/api/test-studio/api-workflows/restore', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || typeof value.assetId !== 'string'
        || !Number.isInteger(value.version) || Number(value.version) < 1) {
        return jsonError('projectId, assetId and a positive historical workflow version are required.')
      }
      if (!projects.get(value.projectId)) return jsonError('A valid projectId is required.', 404)
      const matchingSources = [...api_workflow_asset_history.entries()].map(([, item]) => item)
        .filter(item => item.projectId === value.projectId && item.assetId === value.assetId && item.version === value.version)
      if (matchingSources.length === 0) return jsonError('The requested historical API workflow revision is unavailable.', 404)
      if (matchingSources.length !== 1) return jsonError('The requested historical API workflow revision is ambiguous; restoration was rejected.', 409)
      const source = matchingSources[0]
      if (!source) return jsonError('The requested historical API workflow revision is unavailable.', 404)
      const snapshot = source.snapshot
      if (!isRecord(snapshot) || snapshot.id !== value.assetId || snapshot.projectId !== value.projectId
        || snapshot.version !== value.version) return jsonError('The historical workflow snapshot identity is invalid.', 422)
      if (!Array.isArray(snapshot.steps) || !Array.isArray(snapshot.requestAssetRefs)
        || snapshot.steps.length < 1 || snapshot.steps.length > 100
        || snapshot.steps.length !== snapshot.requestAssetRefs.length) {
        return jsonError('The historical workflow snapshot has invalid step/reference structure.', 422)
      }
      const restoredBySource = new Map<string, { id: string; version: number }>()
      const restoredRequests: Array<{ id: string; record: unknown }> = []
      const restoredRequestById = new Map<string, unknown>()
      const restoredSteps: ApiReplayStep[] = []
      for (let index = 0; index < snapshot.steps.length; index += 1) {
        const originalStep = snapshot.steps[index]
        if (!isRecord(originalStep) || typeof originalStep.id !== 'string') {
          return jsonError('A historical workflow step has no valid request asset identity.', 422)
        }
        const referenceResolution = resolveApiWorkflowRequestReference(snapshot.requestAssetRefs, originalStep.id)
        if (referenceResolution.status === 'missing') {
          return jsonError('A historical workflow step has no matching request asset version reference.', 422)
        }
        if (referenceResolution.status === 'ambiguous') {
          return jsonError('A historical workflow step has ambiguous request asset references.', 422)
        }
        if (referenceResolution.status !== 'available') {
          return jsonError('A historical workflow step has an invalid request asset version reference.', 422)
        }
        const reference = referenceResolution.reference
        const sourceReferenceKey = reference.id + '@' + reference.version
        let restoredRef = restoredBySource.get(sourceReferenceKey)
        if (!restoredRef) {
          const requestRevision = resolveApiRequestAssetRevision(
            [...api_request_asset_history.entries()].map(([, item]) => item),
            value.projectId, reference.id, Number(reference.version),
          )
          if (requestRevision.status === 'missing') return jsonError('Missing historical request asset ' + reference.id + ' v' + reference.version + '; workflow restoration was not created.', 409)
          if (requestRevision.status === 'ambiguous') return jsonError('Historical request asset ' + reference.id + ' v' + reference.version + ' is ambiguous; workflow restoration was not created.', 409)
          if (requestRevision.status !== 'available') return jsonError('A referenced historical request snapshot has invalid identity.', 422)
          const parsedOriginalAsset = apiRequestAssetRecordSchema.safeParse(requestRevision.snapshot)
          if (!parsedOriginalAsset.success) return jsonError('A referenced historical request snapshot failed durable validation.', 422)
          const originalAsset = parsedOriginalAsset.data
          const id = 'api-restore-' + randomUUID()
          const now = new Date().toISOString()
          const originalRequest = originalAsset.request
          if (!isRecord(originalRequest)) return jsonError('A referenced historical request snapshot has an invalid request object.', 422)
          const restoredRequest = { ...originalRequest, id, name: String(originalRequest.name ?? originalAsset.name) + '（工作流恢复草稿）', reviewRequired: true }
          const candidate = {
            id, collectionId: originalAsset.collectionId, projectId: value.projectId,
            name: restoredRequest.name, request: restoredRequest, sourceType: 'manual' as const,
            sourceMetadata: { restoredFromAssetId: reference.id, restoredFromVersion: reference.version, restoredFromWorkflowId: value.assetId, restoredFromWorkflowVersion: value.version },
            version: 1, createdAt: now, updatedAt: now,
          }
          const parsed = apiRequestAssetRecordSchema.safeParse(candidate)
          if (!parsed.success) return jsonError('A referenced historical request failed durable validation.', 422)
          restoredRequests.push({ id, record: parsed.data })
          restoredRequestById.set(id, parsed.data)
          restoredRef = { id, version: 1 }
          restoredBySource.set(sourceReferenceKey, restoredRef)
        }
        const originalRequest = restoredRequestById.get(restoredRef.id)
        if (!isRecord(originalRequest) || !isRecord(originalRequest.request)) return jsonError('Unable to resolve restored request draft.', 422)
        const step = { ...originalStep, id: restoredRef.id } as unknown as ApiReplayStep
        if (!matchesApiRequestAssetStep(step, originalRequest as { request: unknown })) {
          return jsonError('Historical workflow step ' + (index + 1) + ' does not match its referenced request snapshot.', 409)
        }
        restoredSteps.push(step)
      }
      const now = new Date().toISOString()
      const workflowId = 'apiwf-restore-' + randomUUID()
      const candidate = {
        id: workflowId, projectId: value.projectId,
        name: snapshot.name + '（历史恢复草稿）',
        steps: restoredSteps,
        requestAssetRefs: buildApiWorkflowRequestAssetReferences(restoredSteps, () => 1),
        version: 1, createdAt: now, updatedAt: now,
      }
      const parsedWorkflow = apiWorkflowAssetRecordSchema.safeParse(candidate)
      if (!parsedWorkflow.success) return jsonError('Restored API workflow failed durable record validation.', 422)
      const restoreOperations: ApiAssetRevisionOperation[] = []
      for (const item of restoredRequests) {
        const record = item.record as StoredApiRequestAsset
        const historyId = 'api-history-' + randomUUID()
        restoreOperations.push(
          {
            table: api_request_asset_history,
            repairTable: 'history',
            id: historyId,
            value: {
              id: historyId, projectId: record.projectId, assetId: item.id, version: 1,
              changedAt: now, snapshot: record,
            },
          },
          { table: api_request_assets, repairTable: 'assets', id: item.id, value: record },
        )
      }
      const workflowHistoryId = 'api-workflow-history-' + randomUUID()
      restoreOperations.push(
        {
          table: api_workflow_asset_history,
          repairTable: 'workflow_history',
          id: workflowHistoryId,
          value: {
            id: workflowHistoryId, projectId: value.projectId, assetId: workflowId,
            version: 1, changedAt: now, snapshot: parsedWorkflow.data,
          },
        },
        { table: api_workflow_assets, repairTable: 'workflow_assets', id: workflowId, value: parsedWorkflow.data },
      )
      const restoreResult = await withApiWorkflowRestoreMutationLock(() => withApiRequestAssetMutationLock(async () => {
        const repairBlock = apiAssetRepairBlockResponse(value.projectId as string)
        if (repairBlock) return Promise.resolve(repairBlock)
        await persistApiAssetRevisionOperations(restoreOperations, (snapshots, error) => recordApiAssetRepairJournal(value.projectId as string, snapshots, error))
        return undefined
      }))
      if (restoreResult instanceof Response) return restoreResult
      return Response.json({
        workflow: parsedWorkflow.data,
        restoredFrom: { assetId: value.assetId, version: value.version },
        requestAssets: restoredRequests.map(item => item.record),
      }, { status: 201, headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to restore API workflow revision.') }
  }), 'ai-test-studio: restore historical API workflow and pinned request revisions as independent drafts')

  ctx.effect(() => register('/api/test-studio/api-workflows', ['GET', 'POST', 'DELETE'], async request => {
    try {
      if (request.method === 'GET') {
        // Workflow reads share the same lock order as writes and also acquire
        // the request-asset lock because workflow snapshots pin request revisions.
        return await withApiWorkflowRestoreMutationLock(() => withApiRequestAssetMutationLock(async () => {
          const params = new URL(request.url).searchParams
          const projectId = params.get('projectId')
          const assetId = params.get('assetId')
          if (!projectId || !projects.get(projectId)) return jsonError('A valid projectId is required.', 404)
          if (assetId) {
            const asset = api_workflow_assets.get(assetId)
            if (asset && asset.projectId !== projectId) return jsonError('API workflow was not found.', 404)
            const revisions = [...api_workflow_asset_history.entries()].map(([, item]) => item)
              .filter(item => item.projectId === projectId && item.assetId === assetId).sort((a, b) => b.version - a.version)
            if (!asset && revisions.length === 0) return jsonError('API workflow history was not found.', 404)
            return Response.json({ revisions }, { headers: { 'cache-control': 'no-store' } })
          }
          const workflows = [...api_workflow_assets.entries()].map(([, item]) => item)
            .filter(item => item.projectId === projectId).sort((a, b) => a.name.localeCompare(b.name))
          return Response.json({ workflows }, { headers: { 'cache-control': 'no-store' } })
        }))
      }
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || !projects.get(value.projectId)) return jsonError('A valid projectId is required.', 404)
      if (request.method === 'DELETE') {
        if (typeof value.id !== 'string') return jsonError('API workflow asset id is required.')
        return await withApiWorkflowRestoreMutationLock(() => withApiRequestAssetMutationLock(async () => {
          const repairBlock = apiAssetRepairBlockResponse(value.projectId as string)
          if (repairBlock) return repairBlock
          const current = api_workflow_assets.get(value.id as string)
          if (!current || current.projectId !== value.projectId) return jsonError('API workflow asset was not found.', 404)
          await persistApiAssetRevisionOperations([
            { table: api_workflow_assets, repairTable: 'workflow_assets', action: 'delete', id: current.id, value: current },
          ], (snapshots, error) => recordApiAssetRepairJournal(value.projectId as string, snapshots, error))
          return Response.json({ deleted: true }, { headers: { 'cache-control': 'no-store' } })
        }))
      }
      return await withApiWorkflowRestoreMutationLock(() => withApiRequestAssetMutationLock(async () => {
      const repairBlock = apiAssetRepairBlockResponse(value.projectId as string)
      if (repairBlock) return repairBlock
      if (!Number.isInteger(value.expectedVersion) || Number(value.expectedVersion) < 0) {
        return jsonError('A non-negative expectedVersion is required to save an API workflow.')
      }
      if (typeof value.name !== 'string' || !value.name.trim() || value.name.length > 240
        || !Array.isArray(value.steps) || value.steps.length < 1 || value.steps.length > 100 || !value.steps.every(validStep)) {
        return jsonError('A workflow name and 1–100 valid API steps are required.')
      }
      const workflowSteps = value.steps as ApiReplayStep[]
      const id = typeof value.id === 'string' && /^[a-z0-9-]{1,100}$/.test(value.id) ? value.id : `apiwf-${randomUUID()}`
      const current = api_workflow_assets.get(id)
      if (current && current.projectId !== value.projectId) return jsonError('An API workflow cannot move between projects.', 409)
      const workflowHistory = [...api_workflow_asset_history.entries()].map(([, item]) => item)
      const nextRevision = resolveNextApiWorkflowRevision(
        current,
        workflowHistory,
        value.projectId as string,
        id,
        Number(value.expectedVersion),
      )
      if (nextRevision.status === 'conflict') {
        return jsonError('The API workflow changed since it was loaded. Reload the workflow before saving.', 409)
      }
      if (nextRevision.status !== 'available') {
        return jsonError('The API workflow history is missing, ambiguous, or inconsistent; save was rejected to protect revision identity.', 409)
      }
      const refs = new Map<string, number>()
      const requestRevisions = [...api_request_asset_history.entries()].map(([, item]) => item)
      for (const step of workflowSteps) {
        const asset = api_request_assets.get(step.id)
        if (!asset || asset.projectId !== value.projectId) return jsonError('Every API workflow step must reference a saved request asset in this project.', 409)
        const revision = resolveApiRequestAssetRevision(requestRevisions, value.projectId, asset.id, asset.version)
        if (revision.status !== 'available') return jsonError('A request asset revision required by this workflow is missing, ambiguous, or invalid.', 409)
        if (!matchesApiRequestAssetStep(step, revision.snapshot as unknown as StoredApiRequestAsset)) {
          return jsonError('An API workflow step differs from its exact immutable request asset revision.', 409)
        }
        refs.set(asset.id, asset.version)
      }
      const now = new Date().toISOString()
      const candidate = {
        id, projectId: value.projectId, name: value.name.trim(), steps: workflowSteps,
        requestAssetRefs: [...refs].map(([assetId, version]) => ({ id: assetId, version })),
        version: nextRevision.version,
        createdAt: nextRevision.createdAt ?? now, updatedAt: now,
      }
      const parsed = apiWorkflowAssetRecordSchema.safeParse(candidate)
      if (!parsed.success) return jsonError('API workflow asset failed durable record validation.')
      const historyId = 'api-workflow-history-' + randomUUID()
      const historyRecord = {
        id: historyId, projectId: parsed.data.projectId, assetId: parsed.data.id,
        version: parsed.data.version, changedAt: parsed.data.updatedAt, snapshot: parsed.data,
      }
      await persistApiAssetRevisionOperations([
        { table: api_workflow_asset_history, repairTable: 'workflow_history', id: historyId, value: historyRecord },
        { table: api_workflow_assets, repairTable: 'workflow_assets', id, value: parsed.data },
      ], (snapshots, error) => recordApiAssetRepairJournal(value.projectId as string, snapshots, error))
      return Response.json({ workflow: parsed.data }, { headers: { 'cache-control': 'no-store' } })
      }))
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to manage API workflows.') }
  }), 'ai-test-studio: versioned multi-step API workflow assets')

  ctx.effect(() => register('/api/test-studio/requirements', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || typeof value.key !== 'string' || !value.key.trim()
        || typeof value.title !== 'string' || !value.title.trim()) return jsonError('Requirement project, key, and title are required.')
      if (!projects.get(value.projectId)) return jsonError('Project was not found.', 404)
      const id = typeof value.id === 'string' && /^[a-z0-9-]{1,80}$/.test(value.id) ? value.id : `r-${randomUUID()}`
      const current = requirements.get(id)
      if (current && current.projectId !== value.projectId) return jsonError('A requirement cannot be moved between projects.', 409)
      const normalizedKey = value.key.trim()
      const duplicate = [...requirements.entries()].some(([otherId, item]) => otherId !== id && item.projectId === value.projectId && item.key.toLowerCase() === normalizedKey.toLowerCase())
      if (duplicate) return jsonError('Requirement key already exists in this project.', 409)
      const now = new Date().toISOString()
      const candidate: unknown = {
        id, projectId: value.projectId, key: value.key.trim(), title: value.title.trim(),
        description: typeof value.description === 'string' ? value.description : '',
        priority: value.priority === 'low' || value.priority === 'medium' || value.priority === 'critical' ? value.priority : 'high',
        status: value.status === 'analysed' || value.status === 'covered' || value.status === 'deferred' ? value.status : 'identified',
        acceptanceCriteria: Array.isArray(value.acceptanceCriteria) ? value.acceptanceCriteria : [],
        sourceRefs: Array.isArray(value.sourceRefs) ? value.sourceRefs : [],
        createdAt: current?.createdAt ?? now, updatedAt: now,
      }
      const parsed = requirementRecordSchema.safeParse(candidate)
      if (!parsed.success) return jsonError('Requirement record failed validation.')
      const validation = validateRequirement(parsed.data as Requirement)
      if (!validation.valid) return jsonError(validation.issues.map(issue => issue.message).join('; '))
      await requirements.put(id, parsed.data)
      return Response.json({ requirement: parsed.data }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to save requirement.') }
  }), 'ai-test-studio: requirement management')

  ctx.effect(() => register('/api/test-studio/requirements/delete', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.id !== 'string') return jsonError('Requirement id is required.')
      const requirementId = value.id
      if (!requirements.get(requirementId)) return jsonError('Requirement was not found.', 404)
      if ([...scenarios.entries()].some(([, item]) => item.requirementIds.includes(requirementId))) return jsonError('Requirement is linked to one or more scenarios.', 409)
      for (const [analysisId, analysis] of requirement_analyses.entries()) {
        if (analysis.requirementId === requirementId) await requirement_analyses.delete(analysisId)
      }
      await requirements.delete(requirementId)
      return Response.json({ deleted: true }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to delete requirement.') }
  }), 'ai-test-studio: requirement deletion')

  ctx.effect(() => register('/api/test-studio/analysis/agents', ['GET'], async () => {
    const agents = ctx.agents.list()
      .filter(agent => agent.session.header.origin !== 'subagent')
      .flatMap(agent => {
        const selection = agent.model.current()
        return selection ? [{ id: String(agent.id), provider: String(selection.provider), model: String(selection.model), status: String(agent.status) }] : []
      })
    return Response.json({ agents }, { headers: { 'cache-control': 'no-store' } })
  }), 'ai-test-studio: available analysis models')

  ctx.effect(() => register('/api/test-studio/requirement-analyses', ['GET'], async request => {
    const requirementId = new URL(request.url).searchParams.get('requirementId')
    if (!requirementId) return jsonError('requirementId is required.')
    const requirement = requirements.get(requirementId)
    if (!requirement) return jsonError('Requirement was not found.', 404)
    const records = [...requirement_analyses.entries()].map(([, item]) => item)
      .filter(item => item.requirementId === requirementId)
      .sort((a, b) => b.version - a.version)
    return Response.json({ analyses: records }, { headers: { 'cache-control': 'no-store' } })
  }), 'ai-test-studio: requirement analysis history')

  ctx.effect(() => register('/api/test-studio/requirements/analyze', ['POST'], async request => {
    let handle: Awaited<ReturnType<typeof ctx.agents.create>> | undefined
    let slotClaimed = false
    let claimedRequirementId: string | undefined
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.requirementId !== 'string' || typeof value.agentId !== 'string') {
        return jsonError('requirementId and agentId are required.')
      }
      const requirement = requirements.get(value.requirementId)
      if (!requirement) return jsonError('Requirement was not found.', 404)
      const sourceAgent = ctx.agents.get(SessionId(value.agentId))
      const selection = sourceAgent?.model.current()
      if (!sourceAgent || sourceAgent.session.header.origin === 'subagent' || !selection) return jsonError('Selected model session is no longer available. Refresh the model list.', 409)
      if (activeRequirementIds.has(requirement.id)) return jsonError('This requirement is already being analyzed.', 409)
      if (activeRequirementAnalyses >= MAX_CONCURRENT_REQUIREMENT_ANALYSES) return jsonError('Too many requirement analyses are running. Try again shortly.', 429)
      activeRequirementAnalyses += 1
      activeRequirementIds.add(requirement.id)
      claimedRequirementId = requirement.id
      slotClaimed = true
      const sourceText = [
        requirement.key + ' — ' + requirement.title,
        requirement.description,
        ...requirement.acceptanceCriteria,
      ].filter(Boolean).join('\n')
      if (sourceText.length > 20_000) return jsonError('Requirement source exceeds the 20,000 character analysis limit.', 413)
      if (sourceText.trim().length < 8) return jsonError('Add a meaningful requirement description or acceptance criteria before analysis.')
      const safeRequirement = {
        key: redactText(requirement.key), title: redactText(requirement.title),
        description: redactText(requirement.description),
        acceptanceCriteria: requirement.acceptanceCriteria.map(value => redactText(value)),
      }
      const safeSourceText = [safeRequirement.key + ' — ' + safeRequirement.title, safeRequirement.description, ...safeRequirement.acceptanceCriteria].filter(Boolean).join('\n')
      const controller = new AbortController()
      const analysisSessionId = SessionId('tsa-' + randomUUID())
      const assistantMessages: string[] = []
      const disposeSessionEvents = ctx.on('session/event', (session, event) => {
        if (session.id !== analysisSessionId || event.type !== 'assistant/message') return
        const text = event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('')
        if (text) assistantMessages.push(text)
      })
      const abort = () => {
        controller.abort(request.signal.reason)
        handle?.agent.cancel({ kind: 'user' })
      }
      request.signal.addEventListener('abort', abort, { once: true })
      if (request.signal.aborted) abort()
      try {
        handle = await ctx.agents.create({
          sessionId: analysisSessionId,
          agentOptions: { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) },
          signal: controller.signal,
          meta: { cwd: process.cwd() },
        })
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: buildRequirementAnalysisPrompt({
            key: safeRequirement.key, title: safeRequirement.title, description: safeRequirement.description,
            acceptanceCriteria: safeRequirement.acceptanceCriteria,
          }) }],
          source: { kind: 'user' },
        }))
        await handle.agent.whenIdle()
        if (controller.signal.aborted) return jsonError('Requirement analysis was cancelled.', 499)
        const assistantText = assistantMessages.at(-1) ?? ''
        if (!assistantText.trim()) return jsonError('The selected model returned no analysis text.', 502)
        const result = parseRequirementAnalysisOutput(assistantText)
        const evidenceIssues = validateAnalysisEvidence(result, safeSourceText)
        if (evidenceIssues.length) return Response.json({ error: 'Analysis evidence validation failed.', issues: evidenceIssues }, { status: 422, headers: { 'cache-control': 'no-store' } })
        const latestRequirement = requirements.get(requirement.id)
      if (!latestRequirement) return jsonError('Requirement was deleted while analysis was running.', 409)
      if (latestRequirement.updatedAt !== requirement.updatedAt) return jsonError('Requirement changed while analysis was running. Refresh it and analyze again.', 409)
      const version = [...requirement_analyses.entries()].map(([, item]) => item)
          .filter(item => item.requirementId === requirement.id)
          .reduce((max, item) => Math.max(max, item.version), 0) + 1
        const now = new Date().toISOString()
        const record = requirementAnalysisRecordSchema.parse({
          id: 'ra-' + randomUUID(), projectId: requirement.projectId, requirementId: requirement.id,
          version, status: 'completed', model: { provider: selection.provider, name: selection.model },
          inputHash: createHash('sha256').update(safeSourceText).digest('hex'),
          sourceRefs: requirement.sourceRefs.map(reference => ({ ...reference, ...(reference.sourceId ? { sourceId: redactText(reference.sourceId) } : {}), ...(reference.locator ? { locator: redactText(reference.locator) } : {}), ...(reference.excerpt ? { excerpt: redactText(reference.excerpt) } : {}) })),
          result, createdAt: now, updatedAt: now,
        })
        await requirement_analyses.put(record.id, record)
        if (requirement.status === 'identified') await requirements.put(requirement.id, { ...requirement, status: 'analysed', updatedAt: now })
        return Response.json({ analysis: record }, { headers: { 'cache-control': 'no-store' } })
      } finally {
        request.signal.removeEventListener('abort', abort)
        disposeSessionEvents()
      }
    } catch (error) {
      return jsonError(error instanceof Error ? redactText(error.message).slice(0, 1000) : 'Requirement analysis failed.', 422)
    } finally {
      if (handle) await handle.dispose().catch(() => undefined)
      if (slotClaimed) activeRequirementAnalyses = Math.max(0, activeRequirementAnalyses - 1)
      if (claimedRequirementId) activeRequirementIds.delete(claimedRequirementId)
    }
  }), 'ai-test-studio: AI requirement analysis')

  ctx.effect(() => register('/api/test-studio/requirement-analyses/review', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.id !== 'string' || (value.status !== 'reviewed' && value.status !== 'rejected')) {
        return jsonError('Analysis id and review status (reviewed/rejected) are required.')
      }
      const current = requirement_analyses.get(value.id)
      if (!current) return jsonError('Analysis record was not found.', 404)
      if (value.note !== undefined && (typeof value.note !== 'string' || value.note.length > 2000)) return jsonError('Review note is invalid.')
      const status = value.status as 'reviewed' | 'rejected'
      const updated = { ...current, status, ...(typeof value.note === 'string' && value.note.trim() ? { reviewNote: value.note.trim() } : {}), updatedAt: new Date().toISOString() }
      await requirement_analyses.put(updated.id, updated)
      return Response.json({ analysis: updated }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to save analysis review.') }
  }), 'ai-test-studio: requirement analysis review')

  ctx.effect(() => register('/api/test-studio/requirements/generate-cases', ['POST'], async request => {
    let handle: Awaited<ReturnType<typeof ctx.agents.create>> | undefined
    let claimedRequirementId: string | undefined
    let slotClaimed = false
    let disposeSessionEvents: (() => void) | undefined
    let abort: (() => void) | undefined
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.requirementId !== 'string' || typeof value.agentId !== 'string') {
        return jsonError('requirementId and agentId are required.')
      }
      const requirement = requirements.get(value.requirementId)
      if (!requirement) return jsonError('Requirement was not found.', 404)
      const latestAnalysis = [...requirement_analyses.entries()].map(([, item]) => item)
        .filter(item => item.requirementId === requirement.id)
        .sort((a, b) => b.version - a.version)[0]
      if (!latestAnalysis || latestAnalysis.status !== 'reviewed') {
        return jsonError('Review and confirm the latest requirement analysis before generating test cases.', 409)
      }
      const currentSourceText = [
        redactText(requirement.key) + ' — ' + redactText(requirement.title),
        redactText(requirement.description),
        ...requirement.acceptanceCriteria.map(value => redactText(value)),
      ].filter(Boolean).join('\n')
      const currentInputHash = createHash('sha256').update(currentSourceText).digest('hex')
      if (latestAnalysis && latestAnalysis.inputHash !== currentInputHash) {
        return jsonError('The requirement changed after analysis. Re-analyze and review it before generating test cases.', 409)
      }
      const sourceAgent = ctx.agents.get(SessionId(value.agentId))
      const selection = sourceAgent?.model.current()
      if (!sourceAgent || sourceAgent.session.header.origin === 'subagent' || !selection) {
        return jsonError('Selected model session is no longer available. Refresh the model list.', 409)
      }
      if (activeCaseGenerationRequirementIds.has(requirement.id)) return jsonError('Test cases are already being generated for this requirement.', 409)
      if (activeCaseGenerations >= MAX_CONCURRENT_CASE_GENERATIONS) return jsonError('Too many test case generations are running. Try again shortly.', 429)
      if (latestAnalysis.result.testPoints.length === 0) return jsonError('The reviewed analysis has no test points to generate cases from.', 422)
      activeCaseGenerations += 1
      activeCaseGenerationRequirementIds.add(requirement.id)
      claimedRequirementId = requirement.id
      slotClaimed = true

      const controller = new AbortController()
      const generationSessionId = SessionId('tsc-' + randomUUID())
      const assistantMessages: string[] = []
      disposeSessionEvents = ctx.on('session/event', (session, event) => {
        if (session.id !== generationSessionId || event.type !== 'assistant/message') return
        const text = event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('')
        if (text) assistantMessages.push(text)
      })
      abort = () => {
        controller.abort(request.signal.reason)
        handle?.agent.cancel({ kind: 'user' })
      }
      request.signal.addEventListener('abort', abort, { once: true })
      if (request.signal.aborted) abort()
      try {
        handle = await ctx.agents.create({
          sessionId: generationSessionId,
          agentOptions: { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) },
          signal: controller.signal,
          meta: { cwd: process.cwd() },
        })
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: buildTestCaseGenerationPrompt({
            requirementKey: redactText(requirement.key),
            requirementTitle: redactText(requirement.title),
            analysisVersion: latestAnalysis.version,
            summary: redactText(latestAnalysis.result.summary),
            testPoints: latestAnalysis.result.testPoints.map(point => ({
              ...point,
              title: redactText(point.title),
              description: redactText(point.description),
              verificationMethod: redactText(point.verificationMethod),
              evidence: redactText(point.evidence),
            })),
            preconditions: latestAnalysis.result.preconditions.map(value => redactText(value)),
            acceptanceCriteria: latestAnalysis.result.acceptanceCriteria.map(item => ({
              criterion: redactText(item.criterion), certainty: item.certainty,
              ...(typeof item.evidence === 'string' ? { evidence: redactText(item.evidence) } : {}),
            })),
          }) }],
          source: { kind: 'user' },
        }))
        await handle.agent.whenIdle()
        if (controller.signal.aborted) return jsonError('Test case generation was cancelled.', 499)
        const assistantText = assistantMessages.at(-1) ?? ''
        if (!assistantText.trim()) return jsonError('The selected model returned no test case output.', 502)
        const generated = parseGeneratedTestCases(assistantText)
        const issues = validateGeneratedTestCases(generated, latestAnalysis.result.testPoints)
        if (issues.length) return Response.json({ error: 'Generated test cases failed traceability validation.', issues }, { status: 422, headers: { 'cache-control': 'no-store' } })
        const stillCurrent = [...requirement_analyses.entries()].map(([, item]) => item)
          .filter(item => item.requirementId === requirement.id)
          .sort((a, b) => b.version - a.version)[0]
        if (!stillCurrent || stillCurrent.id !== latestAnalysis.id || stillCurrent.status !== 'reviewed') {
          return jsonError('The reviewed analysis changed during generation. Reload it and try again.', 409)
        }
        // The requirement itself may change while the model is running without
        // creating a new analysis record. Re-hash the live source before returning
        // drafts so stale output can never be presented as current.
        const latestRequirement = requirements.get(requirement.id)
        if (!latestRequirement) return jsonError('The requirement was deleted during generation.', 409)
        const latestSourceText = [
          redactText(latestRequirement.key) + ' — ' + redactText(latestRequirement.title),
          redactText(latestRequirement.description),
          ...latestRequirement.acceptanceCriteria.map(value => redactText(value)),
        ].filter(Boolean).join('\n')
        const latestInputHash = createHash('sha256').update(latestSourceText).digest('hex')
        if (latestInputHash !== currentInputHash) {
          return jsonError('The requirement changed during generation. Re-analyze and review it before using these drafts.', 409)
        }
        return Response.json({
          summary: generated.summary,
          analysisId: latestAnalysis.id,
          analysisVersion: latestAnalysis.version,
          drafts: generated.cases.map(item => ({
            ...item,
            requirementId: requirement.id,
            sourceRefs: [{
              sourceType: 'agent',
              sourceId: latestAnalysis.id,
              locator: item.testPointIndexes.map(index => 'testPoints[' + index + ']').join(', '),
              excerpt: item.evidence,
            }],
          })),
        }, { headers: { 'cache-control': 'no-store' } })
      } finally {
        if (abort) request.signal.removeEventListener('abort', abort)
        disposeSessionEvents?.()
      }
    } catch (error) {
      return jsonError(error instanceof Error ? redactText(error.message).slice(0, 1000) : 'Test case generation failed.', 422)
    } finally {
      if (handle) await handle.dispose().catch(() => undefined)
      if (slotClaimed) activeCaseGenerations = Math.max(0, activeCaseGenerations - 1)
      if (claimedRequirementId) activeCaseGenerationRequirementIds.delete(claimedRequirementId)
    }
  }), 'ai-test-studio: AI test case generation')

  ctx.effect(() => register('/api/test-studio/scenarios', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || typeof value.title !== 'string' || !value.title.trim()) return jsonError('Scenario project and title are required.')
      if (!projects.get(value.projectId)) return jsonError('Project was not found.', 404)
      const id = typeof value.id === 'string' && /^[a-z0-9-]{1,80}$/.test(value.id) ? value.id : `c-${randomUUID()}`
      const current = scenarios.get(id)
      if (current && current.projectId !== value.projectId) return jsonError('A scenario cannot be moved between projects.', 409)
      const requirementIds = Array.isArray(value.requirementIds) ? value.requirementIds.filter((item): item is string => typeof item === 'string') : []
      if (Array.isArray(value.requirementIds) && requirementIds.length !== value.requirementIds.length) return jsonError('Scenario requirementIds must contain only strings.')
      for (const requirementId of requirementIds) {
        const requirement = requirements.get(requirementId)
        if (!requirement || requirement.projectId !== value.projectId) return jsonError(`Requirement is not part of this project: ${requirementId}`, 422)
      }
      const now = new Date().toISOString()
      const candidate: unknown = {
        id, projectId: value.projectId, requirementIds, title: value.title.trim(),
        description: typeof value.description === 'string' ? value.description : '',
        scenarioType: value.scenarioType === 'ui' || value.scenarioType === 'performance' || value.scenarioType === 'mixed' ? value.scenarioType : 'api',
        tags: Array.isArray(value.tags) ? value.tags : [],
        preconditions: Array.isArray(value.preconditions) ? value.preconditions : [],
        steps: Array.isArray(value.steps) ? value.steps : [],
        inputs: isRecord(value.inputs) ? value.inputs : {},
        assertions: Array.isArray(value.assertions) ? value.assertions : [],
        testDataRefs: Array.isArray(value.testDataRefs) ? value.testDataRefs : [],
        ...(typeof value.environmentRef === 'string' ? { environmentRef: value.environmentRef } : {}),
        ...(typeof value.executorRef === 'string' ? { executorRef: value.executorRef } : {}),
        assetRefs: Array.isArray(value.assetRefs) ? value.assetRefs : [],
        version: current ? current.version + 1 : 1,
        reviewStatus: 'draft',
        sourceRefs: Array.isArray(value.sourceRefs) ? value.sourceRefs : [],
        createdAt: current?.createdAt ?? now, updatedAt: now,
      }
      const parsed = scenarioRecordSchema.safeParse(candidate)
      if (!parsed.success) return jsonError('Scenario record failed validation.')
      const validation = validateScenario(parsed.data as TestScenario)
      if (!validation.valid) return jsonError(validation.issues.map(issue => issue.message).join('; '))
      const saved = await withSecretReferenceMutationLock(async () => {
        if (hasUnavailableSecretReference(parsed.data, secrets)) return false
        if (current) await recordScenarioHistory(current, 'updated')
        await scenarios.put(id, parsed.data)
        await recordScenarioHistory(parsed.data, current ? 'updated' : 'created')
        return true
      })
      if (!saved) return jsonError('Scenario references a secret that is not configured.', 422)
      return Response.json({ scenario: parsed.data }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to save scenario.') }
  }), 'ai-test-studio: scenario management')


  ctx.effect(() => register('/api/test-studio/scenarios/history', ['GET'], async request => {
    const url = new URL(request.url)
    const scenarioId = url.searchParams.get('scenarioId')
    const projectId = url.searchParams.get('projectId')
    if (!scenarioId || !projectId) return jsonError('scenarioId and projectId are required.')
    const scenario = scenarios.get(scenarioId)
    if (!scenario || scenario.projectId !== projectId) return jsonError('Scenario was not found in this project.', 404)
    const history = [...scenario_history.entries()].map(([, item]) => item)
      .filter(item => item.scenarioId === scenarioId && item.projectId === projectId)
      .sort((a, b) => b.version - a.version || b.changedAt.localeCompare(a.changedAt))
    return Response.json({ history }, { headers: { 'cache-control': 'no-store' } })
  }), 'ai-test-studio: scenario version history')

  ctx.effect(() => register('/api/test-studio/scenarios/restore', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.id !== 'string' || typeof value.projectId !== 'string'
        || typeof value.expectedVersion !== 'number' || typeof value.targetVersion !== 'number') {
        return jsonError('Scenario id, projectId, expectedVersion, and targetVersion are required.')
      }
      const current = scenarios.get(value.id)
      if (!current || current.projectId !== value.projectId) return jsonError('Scenario was not found in this project.', 404)
      if (current.version !== value.expectedVersion) return jsonError('Scenario version conflict. Reload before restoring.', 409)
      const target = [...scenario_history.entries()].map(([, item]) => item)
        .find(item => item.scenarioId === value.id && item.projectId === value.projectId && item.version === value.targetVersion)
      if (!target) return jsonError('The requested historical scenario version was not found.', 404)
      const restored = scenarioRecordSchema.safeParse({
        ...target.snapshot, id: current.id, projectId: current.projectId, version: current.version + 1,
        reviewStatus: 'draft', createdAt: current.createdAt, updatedAt: new Date().toISOString(),
      })
      if (!restored.success) return jsonError('Historical scenario snapshot failed validation.', 422)
      const validation = validateScenario(restored.data as TestScenario)
      if (!validation.valid) return jsonError(validation.issues.map(issue => issue.message).join('; '), 422)
      const saved = await withSecretReferenceMutationLock(async () => {
        if (hasUnavailableSecretReference(restored.data, secrets)) return false
        await recordScenarioHistory(current, 'restored')
        await scenarios.put(current.id, restored.data)
        await recordScenarioHistory(restored.data, 'restored')
        return true
      })
      if (!saved) return jsonError('Historical scenario references a secret that is not configured.', 422)
      return Response.json({ scenario: restored.data }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to restore scenario revision.') }
  }), 'ai-test-studio: scenario revision restore')

  ctx.effect(() => register('/api/test-studio/scenarios/review', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.id !== 'string' || typeof value.expectedVersion !== 'number'
        || !['in_review', 'approved', 'rejected'].includes(String(value.reviewStatus))) {
        return jsonError('Scenario id, expectedVersion, and reviewStatus are required.')
      }
      const current = scenarios.get(value.id)
      if (!current) return jsonError('Scenario was not found.', 404)
      if (current.version !== value.expectedVersion) return jsonError('Scenario version conflict. Reload before reviewing.', 409)
      const updated = { ...current, version: current.version + 1, reviewStatus: value.reviewStatus as 'in_review' | 'approved' | 'rejected', updatedAt: new Date().toISOString() }
      const parsed = scenarioRecordSchema.safeParse(updated)
      if (!parsed.success) return jsonError('Scenario review record failed validation.')
      const validation = validateScenario(parsed.data as TestScenario)
      if (!validation.valid) return jsonError(validation.issues.map(issue => issue.message).join('; '))
      const saved = await withSecretReferenceMutationLock(async () => {
        if (hasUnavailableSecretReference(parsed.data, secrets)) return false
        await recordScenarioHistory(current, value.reviewStatus === 'in_review' ? 'submitted' : value.reviewStatus as 'approved' | 'rejected')
        await scenarios.put(parsed.data.id, parsed.data)
        await recordScenarioHistory(parsed.data, value.reviewStatus === 'in_review' ? 'submitted' : value.reviewStatus as 'approved' | 'rejected')
        return true
      })
      if (!saved) return jsonError('Scenario references a secret that is not configured.', 422)
      return Response.json({ scenario: parsed.data }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to save scenario review.') }
  }), 'ai-test-studio: scenario review')

  ctx.effect(() => register('/api/test-studio/scenarios/delete', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.id !== 'string') return jsonError('Scenario id is required.')
      if (!scenarios.get(value.id)) return jsonError('Scenario was not found.', 404)
      if ([...ui_automation_assets.entries()].some(([, asset]) => asset.scenarioId === value.id)) return jsonError('Scenario is linked to one or more UI automation asset revisions.', 409)
      await scenarios.delete(value.id)
      return Response.json({ deleted: true }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to delete scenario.') }
  }), 'ai-test-studio: scenario deletion')


  // UI automation assets are immutable snapshots. Every edit or review action
  // appends a new record, preserving the exact revision used by a test run.
  ctx.effect(() => register('/api/test-studio/ui-automation/assets', ['GET', 'POST'], async request => {
    if (request.method === 'GET') {
    try {
      const url = new URL(request.url)
      const projectId = url.searchParams.get('projectId')
      const scenarioId = url.searchParams.get('scenarioId')
      if (!projectId || !projects.get(projectId)) return jsonError('A valid projectId is required.', 404)
      const items = [...ui_automation_assets.entries()].map(([, item]) => item)
        .filter(item => item.projectId === projectId && (!scenarioId || item.scenarioId === scenarioId))
        .map(item => ({ ...item, assetId: uiAssetIdentity(item) }))
        .sort((a, b) => a.assetId.localeCompare(b.assetId) || b.version - a.version)
      return Response.json({ assets: items }, { headers: { 'cache-control': 'no-store' } })
    } catch { return jsonError('Unable to read UI automation assets.', 500) }

    }

    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || typeof value.scenarioId !== 'string'
        || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 240
        || !Array.isArray(value.steps)) return jsonError('Project, scenario, name, and steps are required.')
      if (value.steps.length < 1 || value.steps.length > 500) return jsonError('UI automation assets must contain 1–500 steps.', 422)
      const stepIds = new Set<string>()
      for (const step of value.steps) {
        if (!isRecord(step) || typeof step.id !== 'string') continue
        if (stepIds.has(step.id)) return jsonError('UI automation step identifiers must be unique.', 422)
        stepIds.add(step.id)
      }
      const project = projects.get(value.projectId)
      const scenario = scenarios.get(value.scenarioId)
      if (!project) return jsonError('Project was not found.', 404)
      if (!scenario || scenario.projectId !== value.projectId || scenario.scenarioType !== 'ui') return jsonError('A UI scenario belonging to the selected project is required.', 404)
      if (scenario.reviewStatus !== 'approved') return jsonError('Approve the UI scenario before saving automation assets.', 409)
      const assetId = typeof value.assetId === 'string' && /^[a-z0-9-]{1,80}$/.test(value.assetId)
        ? value.assetId : `uia-${randomUUID()}`
      const revisions = [...ui_automation_assets.entries()].map(([, item]) => item).filter(item => uiAssetIdentity(item) === assetId)
      const latest = revisions.sort((a, b) => b.version - a.version)[0]
      if (latest && (latest.projectId !== value.projectId || latest.scenarioId !== value.scenarioId)) {
        return jsonError('A UI automation asset cannot be moved between projects or scenarios.', 409)
      }
      if (latest && value.expectedVersion !== latest.version) return jsonError('Asset version conflict. Reload the latest revision before saving.', 409)
      if (!latest && value.expectedVersion !== undefined && value.expectedVersion !== 0) return jsonError('New assets must start at version 1.', 409)
      const now = new Date().toISOString()
      const candidate = {
        assetId, id: `uiav-${randomUUID()}`, projectId: value.projectId, scenarioId: value.scenarioId,
        scenarioVersion: scenario.version, name: value.name.trim(), version: latest ? latest.version + 1 : 1,
        reviewStatus: 'draft', source: value.source === 'recording' || value.source === 'ai_generated' || value.source === 'imported' ? value.source : 'manual',
        steps: value.steps, createdAt: latest?.createdAt ?? now, updatedAt: now,
      }
      const parsed = uiAutomationAssetSchema.safeParse(candidate)
      if (!parsed.success) return jsonError('UI automation asset failed schema validation.')
      const saved = await withSecretReferenceMutationLock(async () => {
        for (const step of parsed.data.steps) {
          if (step.secretRef && !secrets.get(step.secretRef)) return false
        }
        await ui_automation_assets.put(parsed.data.id, parsed.data)
        return true
      })
      if (!saved) return jsonError('UI automation references a secret that is not configured.', 422)
      return Response.json({ asset: parsed.data }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to save UI automation asset.') }

  }), 'ai-test-studio: UI automation asset listing and versioning')

  ctx.effect(() => register('/api/test-studio/ui-automation/assets/item', ['GET'], async request => {
    try {
      const id = new URL(request.url).searchParams.get('id')
      if (!id) return jsonError('Asset revision id is required.')
      const asset = ui_automation_assets.get(id)
      if (!asset) return jsonError('UI automation asset revision was not found.', 404)
      return Response.json({ asset: { ...asset, assetId: uiAssetIdentity(asset) } }, { headers: { 'cache-control': 'no-store' } })
    } catch { return jsonError('Unable to read UI automation asset.', 500) }
  }), 'ai-test-studio: UI automation asset detail')


  ctx.effect(() => register('/api/test-studio/ui-automation/generate', ['POST'], async request => {
    let handle: Awaited<ReturnType<typeof ctx.agents.create>> | undefined
    let claimedScenarioId: string | undefined
    let slotClaimed = false
    let disposeSessionEvents: (() => void) | undefined
    let abort: (() => void) | undefined
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.scenarioId !== 'string' || typeof value.agentId !== 'string'
        || typeof value.instruction !== 'string' || !value.instruction.trim() || value.instruction.length > 5000
        || value.targetUrl !== undefined && (typeof value.targetUrl !== 'string' || value.targetUrl.length > 2048)) {
        return jsonError('scenarioId, agentId, and a bounded generation instruction are required.')
      }
      const scenario = scenarios.get(value.scenarioId)
      if (!scenario || scenario.scenarioType !== 'ui') return jsonError('A UI test scenario is required.', 404)
      if (scenario.reviewStatus !== 'approved') return jsonError('Approve the UI scenario before generating automation steps.', 409)
      const project = projects.get(scenario.projectId)
      if (!project) return jsonError('Project was not found.', 404)
      const policy = hostPolicy()
      if (value.targetUrl && !isAllowedUiAutomationUrl(value.targetUrl, policy.allowedOrigins, policy.allowHttp)) {
        return jsonError('The starting URL is not in the Desktop Host origin allowlist.', 403)
      }
      const sourceAgent = ctx.agents.get(SessionId(value.agentId))
      const selection = sourceAgent?.model.current()
      if (!sourceAgent || sourceAgent.session.header.origin === 'subagent' || !selection) {
        return jsonError('Selected model session is no longer available. Refresh the model list.', 409)
      }
      if (activeUiStepGenerationScenarioIds.has(scenario.id)) return jsonError('UI steps are already being generated for this scenario.', 409)
      if (activeUiStepGenerations >= MAX_CONCURRENT_UI_STEP_GENERATIONS) return jsonError('Too many UI step generations are running. Try again shortly.', 429)
      activeUiStepGenerations += 1
      activeUiStepGenerationScenarioIds.add(scenario.id)
      claimedScenarioId = scenario.id
      slotClaimed = true

      const controller = new AbortController()
      const generationSessionId = SessionId('tsu-' + randomUUID())
      const assistantMessages: string[] = []
      disposeSessionEvents = ctx.on('session/event', (session, event) => {
        if (session.id !== generationSessionId || event.type !== 'assistant/message') return
        const text = event.data.message.content.filter(block => block.type === 'text').map(block => block.text).join('')
        if (text) assistantMessages.push(text)
      })
      abort = () => {
        controller.abort(request.signal.reason)
        handle?.agent.cancel({ kind: 'user' })
      }
      request.signal.addEventListener('abort', abort, { once: true })
      if (request.signal.aborted) abort()
      try {
        handle = await ctx.agents.create({
          sessionId: generationSessionId,
          agentOptions: { provider: selection.provider, model: selection.model, ...(selection.reasoningEffort ? { reasoningEffort: selection.reasoningEffort } : {}) },
          signal: controller.signal,
          meta: { cwd: process.cwd() },
        })
        handle.agent.followup(createUserMessage({
          content: [{ type: 'text', text: buildUiAutomationGenerationPrompt({
            scenarioTitle: redactText(scenario.title),
            scenarioDescription: redactText(scenario.description),
            instruction: redactText(value.instruction),
            ...(typeof value.targetUrl === 'string' ? { targetUrl: redactText(value.targetUrl) } : {}),
            availableSecretIds: [...secrets.entries()].map(([, secret]) => secret.id),
          }) }],
          source: { kind: 'user' },
        }))
        await handle.agent.whenIdle()
        if (controller.signal.aborted) return jsonError('UI step generation was cancelled.', 499)
        const assistantText = assistantMessages.at(-1) ?? ''
        if (!assistantText.trim()) return jsonError('The selected model returned no UI step output.', 502)
        const steps = parseGeneratedUiAutomationSteps(assistantText)
        for (const step of steps) {
          if (step.kind === 'navigate' && (!step.url || !isAllowedUiAutomationUrl(step.url, policy.allowedOrigins, policy.allowHttp))) {
            return jsonError('Generated navigation URL is outside the Desktop Host origin allowlist. Refine the prompt or allow the intended origin.', 422)
          }
          if (step.secretRef && !secrets.get(step.secretRef)) return jsonError('Generated UI steps reference a secret that is not configured.', 422)
        }
        const latestScenario = scenarios.get(scenario.id)
        if (!latestScenario || latestScenario.version !== scenario.version || latestScenario.updatedAt !== scenario.updatedAt) {
          return jsonError('The UI scenario changed during generation. Reload it and generate again.', 409)
        }
        return Response.json({ steps, scenarioId: scenario.id, scenarioVersion: scenario.version }, { headers: { 'cache-control': 'no-store' } })
      } finally {
        if (abort) request.signal.removeEventListener('abort', abort)
        disposeSessionEvents?.()
      }
    } catch (error) {
      return jsonError(error instanceof Error ? redactText(error.message).slice(0, 1000) : 'UI step generation failed.', 422)
    } finally {
      if (handle) await handle.dispose().catch(() => undefined)
      if (slotClaimed) activeUiStepGenerations = Math.max(0, activeUiStepGenerations - 1)
      if (claimedScenarioId) activeUiStepGenerationScenarioIds.delete(claimedScenarioId)
    }
  }), 'ai-test-studio: AI-assisted UI step generation')



  ctx.effect(() => register('/api/test-studio/ui-automation/assets/review', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.assetId !== 'string'
        || !['in_review', 'approved', 'rejected'].includes(String(value.reviewStatus))) {
        return jsonError('Asset id and reviewStatus (in_review/approved/rejected) are required.')
      }
      const revisions = [...ui_automation_assets.entries()].map(([, item]) => item)
        .filter(item => uiAssetIdentity(item) === value.assetId).sort((a, b) => b.version - a.version)
      const latest = revisions[0]
      if (!latest) return jsonError('UI automation asset was not found.', 404)
      if (value.expectedVersion !== latest.version) return jsonError('Asset version conflict. Reload the latest revision before reviewing.', 409)
      if (latest.reviewStatus === 'approved') return jsonError('Approved revisions are immutable; create a new draft to make changes.', 409)
      const linkedScenario = scenarios.get(latest.scenarioId)
      if (!linkedScenario || linkedScenario.reviewStatus !== 'approved' || linkedScenario.version !== latest.scenarioVersion) return jsonError('The linked scenario is no longer approved or has changed. Save a new asset revision after reviewing it.', 409)
      const now = new Date().toISOString()
      const reviewed = {
        ...latest, assetId: uiAssetIdentity(latest), id: `uiav-${randomUUID()}`, version: latest.version + 1,
        reviewStatus: value.reviewStatus as 'in_review' | 'approved' | 'rejected', updatedAt: now,
      }
      const parsed = uiAutomationAssetSchema.safeParse(reviewed)
      if (!parsed.success) return jsonError('UI automation review record failed validation.')
      await withSecretReferenceMutationLock(() => ui_automation_assets.put(parsed.data.id, parsed.data))
      return Response.json({ asset: parsed.data }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to review UI automation asset.') }
  }), 'ai-test-studio: UI automation asset review')




  ctx.effect(() => register('/api/test-studio/ui-automation/record/start', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || typeof value.scenarioId !== 'string'
        || typeof value.startUrl !== 'string' || value.startUrl.length > 2048
        || value.captureTextValues !== undefined && typeof value.captureTextValues !== 'boolean') {
        return jsonError('Project, UI scenario, start URL, and optional captureTextValues flag are required.')
      }
      const project = projects.get(value.projectId)
      const scenario = scenarios.get(value.scenarioId)
      if (!project || !scenario || scenario.projectId !== project.id || scenario.scenarioType !== 'ui') {
        return jsonError('A UI scenario belonging to the selected project is required.', 404)
      }
      if (scenario.reviewStatus !== 'approved') return jsonError('Approve the UI scenario before recording an automation asset.', 409)
      if (!project.workspacePath) return jsonError('Select and authorize a workspace for this project before recording.', 409)
      const policy = hostPolicy()
      if (!policy.allowedOrigins.length || !isAllowedUiAutomationUrl(value.startUrl, policy.allowedOrigins, policy.allowHttp)) {
        return jsonError('Recording URL must match an explicitly configured Desktop Host origin.', 403)
      }
      const workspaceRoot = await realpath(project.workspacePath)
      if (!(await stat(workspaceRoot)).isDirectory()) return jsonError('The authorized project workspace is not a directory.', 409)
      const result = await startUiAutomationRecording({
        allowedOrigins: policy.allowedOrigins,
        allowHttp: policy.allowHttp ?? false,
        allowPrivateNetwork: process.env.AI_TEST_STUDIO_ALLOW_PRIVATE_NETWORK === 'true',
        startUrl: value.startUrl,
        captureTextValues: value.captureTextValues === true,
        onStopped: recordingId => activeUiRecordingProjects.delete(recordingId),
      })
      activeUiRecordingProjects.set(result.recordingId, project.id)
      return Response.json({ recordingId: result.recordingId, startedAt: result.startedAt }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Unable to start UI recording.'
      return jsonError(message, /already active/i.test(message) ? 409 : 422)
    }
  }), 'ai-test-studio: start local browser recording')

  ctx.effect(() => register('/api/test-studio/ui-automation/record/stop', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || typeof value.recordingId !== 'string') {
        return jsonError('Project and recording identifiers are required.')
      }
      if (activeUiRecordingProjects.get(value.recordingId) !== value.projectId) return jsonError('Recording session was not found for this project.', 404)
      activeUiRecordingProjects.delete(value.recordingId)
      const result = await stopUiAutomationRecording(value.recordingId)
      return Response.json(result, { headers: { 'cache-control': 'no-store' } })
    } catch (error) {
      return jsonError(error instanceof Error ? error.message : 'Unable to stop UI recording.', 422)
    }
  }), 'ai-test-studio: stop local browser recording and return steps')

  ctx.effect(() => register('/api/test-studio/ui-automation/browser/status', ['GET'], async () => {
    return Response.json(await getUiAutomationBrowserStatus(), { headers: { 'cache-control': 'no-store' } })
  }), 'ai-test-studio: Playwright browser prerequisite status')

  ctx.effect(() => register('/api/test-studio/ui-automation/execute', ['POST'], async request => {
    let abort: (() => void) | undefined
    const knownSecrets = new Set<string>()
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.assetRevisionId !== 'string' || value.captureTrace !== undefined && typeof value.captureTrace !== 'boolean'
        || value.runId !== undefined && (typeof value.runId !== 'string' || !/^uir-[a-f0-9-]{36}$/.test(value.runId))) return jsonError('assetRevisionId, an optional valid runId, and an optional captureTrace flag are required.')
      const asset = ui_automation_assets.get(value.assetRevisionId)
      if (!asset) return jsonError('UI automation asset revision was not found.', 404)
      if (asset.reviewStatus !== 'approved') return jsonError('Only an approved UI automation revision can be executed.', 409)
      const project = projects.get(asset.projectId)
      const scenario = scenarios.get(asset.scenarioId)
      if (!project || !scenario || scenario.projectId !== asset.projectId) return jsonError('The asset project or scenario no longer exists.', 409)
      if (scenario.reviewStatus !== 'approved' || scenario.version !== asset.scenarioVersion) return jsonError('The linked scenario is no longer approved or changed after this asset was reviewed. Create and review a new asset revision.', 409)
      if (!project.workspacePath) return jsonError('Select and authorize a workspace for this project before running UI automation.', 409)
      const policy = hostPolicy()
      if (!policy.allowedOrigins.length) return jsonError('UI automation is disabled: configure AI_TEST_STUDIO_ALLOWED_ORIGINS in the Desktop Host environment.', 403)
      const runId = typeof value.runId === 'string' ? value.runId : `uir-${randomUUID()}`
      if (activeUiAutomationRuns.has(runId) || ui_automation_runs.get(runId)) return jsonError('UI automation run id already exists.', 409)
      const controller = new AbortController()
      activeUiAutomationRuns.set(runId, { projectId: asset.projectId, controller })
      abort = () => controller.abort(request.signal.reason)
      request.signal.addEventListener('abort', abort, { once: true })
      if (request.signal.aborted) abort()
      let result: Awaited<ReturnType<typeof executeUiAutomationAsset>>
      try {
        result = await executeUiAutomationAsset(asset, {
          runId,
          workspaceRoot: project.workspacePath,
          allowedOrigins: policy.allowedOrigins,
          allowHttp: policy.allowHttp ?? false,
          allowPrivateNetwork: process.env.AI_TEST_STUDIO_ALLOW_PRIVATE_NETWORK === 'true',
          captureTrace: value.captureTrace === true,
          resolveSecret: async reference => {
            if (!/^[a-z0-9-]{1,80}$/.test(reference) || !secrets.get(reference)) throw new Error('UI automation secret reference is invalid or unavailable.')
            const record = await ctx.credentials.readRecord(credentialKey(name, `${SECRET_PREFIX}${reference}`))
            if (!record || record.kind !== 'api-key' || typeof record.key !== 'string') throw new Error('UI automation secret is not configured.')
            knownSecrets.add(record.key)
            return record.key
          },
          signal: controller.signal,
        })
      } finally {
        if (abort) request.signal.removeEventListener('abort', abort)
        activeUiAutomationRuns.delete(runId)
      }
      const safeResult = JSON.parse(redactKnownSecretValues(JSON.stringify(result), knownSecrets)) as typeof result
      const run = uiAutomationRunSchema.parse({
        ...safeResult, projectId: asset.projectId, scenarioId: asset.scenarioId,
        assetId: uiAssetIdentity(asset), assetRevisionId: asset.id, assetVersion: asset.version,
        assetSnapshot: { name: asset.name, version: asset.version, steps: asset.steps },
        executorId: UI_AUTOMATION_EXECUTOR_ID, executorVersion: UI_AUTOMATION_EXECUTOR_VERSION,
      })
      await ui_automation_runs.put(run.id, run)
      return Response.json({ run }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) {
      const message = redactKnownSecretValues(error instanceof Error ? error.message : 'UI automation execution failed.', knownSecrets)
      return jsonError(message, /too many UI automation runs/i.test(message) ? 429 : 422)
    } finally {
      if (abort) request.signal.removeEventListener('abort', abort)
    }
  }), 'ai-test-studio: local Playwright execution')

  ctx.effect(() => register('/api/test-studio/ui-automation/runs/cancel', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || typeof value.runId !== 'string'
        || !/^uir-[a-f0-9-]{36}$/.test(value.runId)) return jsonError('projectId and a valid UI automation runId are required.')
      const project = projects.get(value.projectId)
      if (!project) return jsonError('Project was not found.', 404)
      const active = activeUiAutomationRuns.get(value.runId)
      if (!active || active.projectId !== value.projectId) return jsonError('Active UI automation run was not found for this project.', 404)
      if (active.controller.signal.aborted) return jsonError('UI automation run cancellation was already requested.', 409)
      active.controller.abort(new DOMException('Cancelled by user.', 'AbortError'))
      return Response.json({ cancellationRequested: true, runId: value.runId }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) {
      return jsonError(error instanceof Error ? error.message : 'Unable to cancel UI automation run.')
    }
  }), 'ai-test-studio: project-scoped UI automation cancellation')

  ctx.effect(() => register('/api/test-studio/ui-automation/runs', ['GET'], async request => {
    try {
      const projectId = new URL(request.url).searchParams.get('projectId')
      if (!projectId || !projects.get(projectId)) return jsonError('A valid projectId is required.', 404)
      const candidates = [...ui_automation_runs.entries()].map(([id, value]) => ({
        id,
        projectId: isRecord(value) && typeof value.projectId === 'string' ? value.projectId : undefined,
        parsed: uiAutomationRunSchema.safeParse(value),
      })).filter(candidate => candidate.projectId === projectId)
      const runs = candidates.flatMap(({ parsed }) => parsed.success ? [parsed.data] : [])
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 100)
        .map(({ events: _events, ...summary }) => summary)
      const skippedCorruptRecords = candidates.filter(({ parsed }) => !parsed.success).length
      return Response.json({ runs: await redactStoredValue(runs), skippedCorruptRecords }, { headers: { 'cache-control': 'no-store' } })
    } catch { return jsonError('Unable to read UI automation run history.', 500) }
  }), 'ai-test-studio: UI automation run history')


  ctx.effect(() => register('/api/test-studio/ui-automation/evidence', ['GET'], async request => {
    try {
      const url = new URL(request.url)
      const runId = url.searchParams.get('runId')
      const evidencePath = url.searchParams.get('path')
      if (!runId || !evidencePath) return jsonError('runId and evidence path are required.')
      const run = ui_automation_runs.get(runId)
      if (!run) return jsonError('UI automation run was not found.', 404)
      const evidence = run.evidence.find(item => item.path === evidencePath && (item.kind === 'screenshot' || item.kind === 'trace'))
      if (!evidence || evidence.kind === 'screenshot' && !evidence.path.endsWith('.png')
        || evidence.kind === 'trace' && !evidence.path.endsWith('.zip')) return jsonError('Run evidence was not found.', 404)
      if (evidence.path.startsWith('/') || evidence.path.includes(String.fromCharCode(92)) || evidence.path.includes('%')
        || evidence.path.includes(':') || evidence.path.split('/').some(part => part === '..' || part === '.')) {
        return jsonError('Invalid evidence path.')
      }
      const project = projects.get(run.projectId)
      if (!project?.workspacePath) return jsonError('Project workspace is not available.', 409)
      const root = await realpath(project.workspacePath)
      const filePath = await realpath(resolve(root, evidence.path))
      const relativePath = relative(root, filePath)
      if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) return jsonError('Evidence path escaped the project workspace.', 403)
      // Node.js does not expose O_NOFOLLOW on Windows. Do not silently drop
      // the final-component symlink protection on platforms without this flag.
      const openFlags = getEvidenceOpenFlags(fsConstants.O_RDONLY, fsConstants.O_NOFOLLOW)
      if (openFlags === undefined) {
        return jsonError('Evidence downloads are unavailable because this platform cannot safely open files without following symlinks.', 501)
      }
      // Open the canonical path without following a final-component symlink.
      // Stat and read through the same handle to avoid a path replacement between checks.
      const handle = await open(filePath, openFlags)
      let bytes: Buffer
      try {
        const info = await handle.stat()
        const maxBytes = evidence.kind === 'trace' ? 50 * 1024 * 1024 : 5 * 1024 * 1024
        if (!info.isFile() || info.size > maxBytes) return jsonError('Evidence is unavailable or exceeds its size limit.', 413)
        // The helper reads at most maxBytes + 1 to detect concurrent file growth.
        bytes = await readBoundedEvidence(handle, maxBytes)
        if (bytes.length > maxBytes) return jsonError('Evidence is unavailable or exceeds its size limit.', 413)
      } finally {
        await handle.close()
      }
      const hasPngSignature = bytes.length >= 8
        && bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      const hasZipSignature = bytes.length >= 4
        && bytes[0] === 0x50 && bytes[1] === 0x4b
        && ([0x03, 0x05, 0x07].includes(bytes[2] ?? -1))
        && ([0x04, 0x06, 0x08].includes(bytes[3] ?? -1))
      if (evidence.kind === 'screenshot' && !hasPngSignature
        || evidence.kind === 'trace' && !hasZipSignature) {
        return jsonError('Evidence file content does not match its declared type.', 415)
      }
      return new Response(new Uint8Array(bytes), {
        headers: {
          'content-type': evidence.kind === 'trace' ? 'application/zip' : 'image/png',
          'content-length': String(bytes.byteLength),
          'content-disposition': evidence.kind === 'trace' ? 'attachment; filename="playwright-trace.zip"' : 'inline',
          'cache-control': 'no-store',
          'x-content-type-options': 'nosniff',
        },
      })
    } catch { return jsonError('Unable to read UI automation screenshot evidence.', 404) }
  }), 'ai-test-studio: workspace-confined screenshot evidence')

  ctx.effect(() => register('/api/test-studio/ui-automation/runs/item', ['GET'], async request => {
    try {
      const id = new URL(request.url).searchParams.get('id')
      if (!id) return jsonError('Run id is required.')
      const stored = ui_automation_runs.get(id)
      if (!stored) return jsonError('UI automation run was not found.', 404)
      const parsed = uiAutomationRunSchema.safeParse(stored)
      if (!parsed.success) return jsonError('UI automation run history is corrupt and cannot be displayed safely.', 409)
      return Response.json({ run: await redactStoredValue(parsed.data) }, { headers: { 'cache-control': 'no-store' } })
    } catch { return jsonError('Unable to read UI automation run.', 500) }
  }), 'ai-test-studio: UI automation run detail')

  ctx.effect(() => register('/api/test-studio/replay', ['POST'], async request => {
    const knownSecrets = new Set<string>()
    try {
      const value = await readJson(request)
      if (!validStep(value)) return jsonError('Invalid replay request schema.')
      const policy = hostPolicy()
      if (!policy.allowedOrigins.length) return jsonError('Replay is disabled: configure AI_TEST_STUDIO_ALLOWED_ORIGINS in the Desktop Host environment.', 403)
      const headers: Record<string, string> = Object.create(null) as Record<string, string>
      for (const [key, item] of Object.entries(value.headers ?? {})) {
        if (typeof item === 'string') headers[key] = item
        else {
          const secret = await ctx.credentials.readRecord(credentialKey(name, `${SECRET_PREFIX}${item.$secret}`))
          if (!secret || secret.kind !== 'api-key' || typeof secret.key !== 'string') return jsonError(`Secret is not configured: ${item.$secret}`, 422)
          knownSecrets.add(secret.key)
          headers[key] = secret.key
        }
      }
      const replay: ReplayRequest = { id: value.id, method: value.method, url: value.url, headers, ...(value.body !== undefined ? { body: value.body } : {}), ...(value.expectedStatus !== undefined ? { expectedStatus: value.expectedStatus } : {}) }
      const controller = new AbortController()
      const abort = () => controller.abort(request.signal.reason)
      request.signal.addEventListener('abort', abort, { once: true })
      if (request.signal.aborted) abort()
      try {
        const result = await replayHttpRequest(replay, policy, controller.signal)
        const safeResult = JSON.parse(redactKnownSecretValues(JSON.stringify(result), knownSecrets)) as typeof result
        return Response.json({ ...safeResult, bodyText: redactText(result.bodyText, knownSecrets) }, { headers: { 'cache-control': 'no-store' } })
      } finally { request.signal.removeEventListener('abort', abort) }
    } catch (error) { return jsonError(error instanceof Error ? redactKnownSecretValues(error.message, knownSecrets) : 'Replay failed.', 422) }
  }), 'ai-test-studio: single API replay')

  ctx.effect(() => register('/api/test-studio/state', ['GET'], async () => {
    try {
      const history = [...executions.entries()].map(([, run]) => {
        const { events: _events, ...summary } = run
        return summary
      }).sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 50)
      return Response.json({
        projects: [...projects.entries()].map(([, value]) => value),
        requirementCount: requirements.size,
        scenarioCount: scenarios.size,
        environments: [...environments.entries()].map(([, value]) => value),
        secrets: [...secrets.entries()].map(([, value]) => value),
        history,
      }, { headers: { 'cache-control': 'no-store' } })
    } catch { return jsonError('Unable to read AI Test Studio workspace state.', 500) }
  }), 'ai-test-studio: workspace state')

  ctx.effect(() => register('/api/test-studio/environments', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(value.id) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 120 || typeof value.baseUrl !== 'string' || value.baseUrl.length > 2048 || !isRecord(value.variables ?? {})) return jsonError('Invalid environment schema.')
      if (value.baseUrl) { const url = new URL(value.baseUrl); if (url.username || url.password || url.search || url.hash) return jsonError('Base URL must not contain credentials, query or fragment.') }
      const variables = (value.variables ?? {}) as Record<string, unknown>
      const safeVariables: StoredEnvironment['variables'] = Object.create(null) as StoredEnvironment['variables']
      for (const [key, item] of Object.entries(variables)) {
        if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,80}$/.test(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) return jsonError(`Invalid environment variable name: ${key}`)
        if (typeof item === 'string' && item.length <= 4096) safeVariables[key] = item
        else if (isRecord(item) && typeof item.$secret === 'string' && /^[a-z0-9-]{1,80}$/.test(item.$secret)) safeVariables[key] = { $secret: item.$secret }
        else return jsonError(`Invalid environment variable: ${key}`)
      }
      const environment: StoredEnvironment = { id: value.id, name: value.name.trim(), baseUrl: value.baseUrl, variables: safeVariables, updatedAt: new Date().toISOString() }
      const saved = await withSecretReferenceMutationLock(async () => {
        if (hasUnavailableSecretReference(environment.variables, secrets)) return false
        await environments.put(environment.id, environment)
        return true
      })
      if (!saved) return jsonError('Environment references a secret that is not configured.', 422)
      return Response.json({ environment }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to save environment.') }
  }), 'ai-test-studio: environment management')

  ctx.effect(() => register('/api/test-studio/environments/delete', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.id !== 'string') return jsonError('Environment id is required.')
      await environments.delete(value.id)
      return Response.json({ deleted: true }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to delete environment.') }
  }), 'ai-test-studio: environment deletion')

  ctx.effect(() => register('/api/test-studio/secrets', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.name !== 'string' || !value.name.trim() || value.name.length > 120 || typeof value.value !== 'string' || !value.value || value.value.length > 16_384) return jsonError('Secret name and value are required.')
      const id = typeof value.id === 'string' && /^[a-z0-9-]{1,80}$/.test(value.id) ? value.id : `s-${randomUUID()}`
      const key = credentialKey(name, `${SECRET_PREFIX}${id}`)
      const secret: StoredSecret = { id, name: value.name.trim(), updatedAt: new Date().toISOString() }
      await withSecretReferenceMutationLock(async () => {
        const previousCredential = await ctx.credentials.readRecord(key)
        await ctx.credentials.modifyRecord(key, () => Promise.resolve({ kind: 'api-key', key: value.value as string }))
        try {
          await secrets.put(id, secret)
        } catch (error) {
          try {
            await ctx.credentials.modifyRecord(key, () => Promise.resolve(previousCredential))
          } catch (rollbackError) {
            const recoveryError = new Error('Secret metadata write failed and credential rollback also failed; reconcile the credential and metadata records before retrying.')
            Object.defineProperty(recoveryError, 'cause', { value: { operationError: error, rollbackError } })
            throw recoveryError
          }
          throw error
        }
      })
      return Response.json({ secret }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to save secret.') }
  }), 'ai-test-studio: secure secret storage')

  ctx.effect(() => register('/api/test-studio/secrets/delete', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.id !== 'string' || !/^[a-z0-9-]{1,80}$/.test(value.id)) return jsonError('Valid secret id is required.')
      const secretId = value.id
      const deleted = await withSecretReferenceMutationLock(async () => {
        const referencedByEnvironment = [...environments.entries()].some(([, environment]) => containsSecretReference(environment.variables, secretId))
        const referencedByScenario = [...scenarios.entries()].some(([, scenario]) => containsSecretReference(scenario, secretId))
        const referencedByUiAsset = [...ui_automation_assets.entries()].some(([, asset]) =>
          asset.steps.some(step => step.secretRef === secretId) || containsSecretReference(asset, secretId))
        if (referencedByEnvironment || referencedByScenario || referencedByUiAsset) return false
        const key = credentialKey(name, `${SECRET_PREFIX}${secretId}`)
        const previousCredential = await ctx.credentials.readRecord(key)
        await ctx.credentials.modifyRecord(key, () => Promise.resolve(undefined))
        try {
          await secrets.delete(secretId)
        } catch (error) {
          try {
            await ctx.credentials.modifyRecord(key, () => Promise.resolve(previousCredential))
          } catch (rollbackError) {
            const recoveryError = new Error('Secret metadata write failed and credential rollback also failed; reconcile the credential and metadata records before retrying.')
            Object.defineProperty(recoveryError, 'cause', { value: { operationError: error, rollbackError } })
            throw recoveryError
          }
          throw error
        }
        return true
      })
      if (!deleted) return jsonError('This secret is still referenced by a saved environment, scenario, or UI automation asset. Remove those references before deleting the secret.', 409)
      return Response.json({ deleted: true }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to delete secret.') }
  }), 'ai-test-studio: secret deletion')

  ctx.effect(() => register('/api/test-studio/history', ['GET'], async request => {
    try {
      const url = new URL(request.url)
      const id = url.searchParams.get('id')
      if (!id) {
        const projectId = url.searchParams.get('projectId') ?? undefined
        if (projectId && !projects.get(projectId)) return jsonError('Project was not found.', 404)
        const rawLimit = url.searchParams.get('limit')
        const limit = rawLimit === null ? 20 : Number(rawLimit)
        const cursor = url.searchParams.get('cursor') ?? undefined
        const records = [...executions.entries()].map(([, item]) => item)
          .filter(item => !projectId || item.projectId === projectId)
        const page = paginateApiExecutionHistory(records, { limit, ...(cursor ? { cursor } : {}) })
        if (!page) return jsonError('Execution history page size or cursor is invalid.')
        const summaries = page.items.map(item => Object.fromEntries(
          Object.entries(item).filter(([key]) => !['events', 'apiWorkflowSnapshot', 'apiWorkflowRequestSnapshots'].includes(key)),
        ))
        return Response.json({
          runs: await redactStoredValue(summaries),
          page: { limit, total: records.length, hasMore: page.hasMore, ...(page.nextCursor ? { nextCursor: page.nextCursor } : {}) },
        }, { headers: { 'cache-control': 'no-store' } })
      }
      const run = executions.get(id)
      if (!run) return jsonError('Execution history was not found.', 404)
      const hasEmbeddedWorkflowSnapshots = run.apiWorkflowSnapshot !== undefined
        || run.apiWorkflowRequestSnapshots !== undefined
      const embeddedWorkflowRevisions = hasEmbeddedWorkflowSnapshots && isRecord(run.apiWorkflowSnapshot)
        && typeof run.apiWorkflowAssetId === 'string' && typeof run.apiWorkflowAssetVersion === 'number'
        && typeof run.projectId === 'string'
        ? [{ projectId: run.projectId, assetId: run.apiWorkflowAssetId, version: run.apiWorkflowAssetVersion, snapshot: run.apiWorkflowSnapshot }]
        : []
      const embeddedRequestRevisions = Array.isArray(run.apiWorkflowRequestSnapshots)
        ? run.apiWorkflowRequestSnapshots.flatMap(item => isRecord(item)
          && typeof item.id === 'string' && typeof item.version === 'number'
          && item.snapshot !== undefined && typeof run.projectId === 'string'
          ? [{ projectId: run.projectId, assetId: item.id, version: item.version, snapshot: item.snapshot }]
          : [])
        : []
      const resolvedSnapshots = hasEmbeddedWorkflowSnapshots
        ? resolveApiExecutionHistorySnapshots(run, embeddedWorkflowRevisions, embeddedRequestRevisions)
        : resolveApiExecutionHistorySnapshots(
          run,
          [...api_workflow_asset_history.entries()].map(([, item]) => item),
          [...api_request_asset_history.entries()].map(([, item]) => item),
        )
      if (resolvedSnapshots.status !== 'available') {
        return jsonError('The exact workflow or request asset revisions for this execution are unavailable, ambiguous, or invalid.', 409)
      }
      return Response.json(await redactStoredValue({
        run: { ...run, events: undefined }, events: run.events ?? [],
        ...(resolvedSnapshots.workflowSnapshot ? { workflowSnapshot: resolvedSnapshots.workflowSnapshot } : {}),
        requestAssetSnapshots: resolvedSnapshots.requestAssetSnapshots,
      }), { headers: { 'cache-control': 'no-store' } })
    } catch { return jsonError('Unable to read execution history.', 500) }
  }), 'ai-test-studio: execution history detail')

  ctx.effect(() => register('/api/test-studio/workflow', ['POST'], async request => {
    const knownSecrets = new Set<string>()
    const startedAt = new Date().toISOString()
    const started = Date.now()
    let interruptedExecution: {
      id: string
      projectId?: string
      scenarioId?: string
      scenarioVersion?: number
      apiAssetId?: string
      apiAssetVersion?: number
      apiWorkflowAssetId?: string
      apiWorkflowAssetVersion?: number
      comparisonOfExecutionId?: string
      derivedFromFindingId?: string
      derivedFromRequestAssetId?: string
      derivedFromRequestAssetVersion?: number
      apiWorkflowSnapshot?: StoredRun['apiWorkflowSnapshot']
      apiWorkflowRequestSnapshots?: StoredRun['apiWorkflowRequestSnapshots']
    } | undefined
    let executionEvents: JsonRecord[] = []
    let expectedExecutionSteps = 0
    let executionStartedPersisted = false
    try {
      const value = await readJson(request)
      if (!isRecord(value) || !Array.isArray(value.steps) || value.steps.length < 1 || value.steps.length > 100 || !value.steps.every(validStep)) return jsonError('Workflow must contain 1–100 valid API steps.')
      const requestedProjectId = typeof value.projectId === 'string' ? value.projectId : undefined
      const requestedScenarioId = typeof value.scenarioId === 'string' ? value.scenarioId : undefined
      const requestedApiAssetId = typeof value.apiAssetId === 'string' ? value.apiAssetId : undefined
      const requestedApiAssetVersion = typeof value.apiAssetVersion === 'number' ? value.apiAssetVersion : undefined
      const requestedApiWorkflowId = typeof value.apiWorkflowAssetId === 'string' ? value.apiWorkflowAssetId : undefined
      const requestedApiWorkflowVersion = typeof value.apiWorkflowAssetVersion === 'number' ? value.apiWorkflowAssetVersion : undefined
      const requestedComparisonExecutionId = typeof value.comparisonOfExecutionId === 'string' ? value.comparisonOfExecutionId : undefined
      const selectedApiWorkflowRevision = requestedApiWorkflowId && requestedProjectId && requestedApiWorkflowVersion !== undefined
        ? resolveApiWorkflowAssetRevision(
          [...api_workflow_asset_history.entries()].map(([, item]) => item),
          requestedProjectId,
          requestedApiWorkflowId,
          requestedApiWorkflowVersion,
        )
        : undefined
      if (requestedApiWorkflowId && (!selectedApiWorkflowRevision || selectedApiWorkflowRevision.status !== 'available')) {
        return jsonError('The selected API workflow revision is unavailable, ambiguous, invalid, or does not belong to this project.', 409)
      }
      const selectedApiWorkflow = selectedApiWorkflowRevision?.status === 'available'
        ? selectedApiWorkflowRevision.snapshot as unknown as StoredApiWorkflowAsset
        : undefined
      let selectedWorkflowRequestSnapshots: NonNullable<StoredRun['apiWorkflowRequestSnapshots']> = []
      if (selectedApiWorkflow) {
        if (JSON.stringify(value.steps) !== JSON.stringify(selectedApiWorkflow.steps)) return jsonError('Executed steps do not match the saved API workflow revision.', 409)
        const referenceSet = resolveApiWorkflowRequestReferencesForSteps(selectedApiWorkflow.requestAssetRefs, value.steps as ApiReplayStep[])
        if (referenceSet.status !== 'available') return jsonError('The saved API workflow has missing, duplicate, orphaned, or invalid request asset references.', 409)
        for (const ref of referenceSet.references) {
          const revision = resolveApiRequestAssetRevision(
            [...api_request_asset_history.entries()].map(([, item]) => item),
            selectedApiWorkflow.projectId, ref.id, ref.version,
          )
          if (revision.status !== 'available') return jsonError('A request asset revision referenced by this workflow is unavailable or ambiguous.', 409)
          const safeSnapshot: unknown = sanitizeApiExecutionHistorySnapshot(revision.snapshot, knownSecrets)
          if (!isStoredJsonValue(safeSnapshot)) throw new Error('A request snapshot contains unsupported or oversized data.')
          selectedWorkflowRequestSnapshots.push({ id: ref.id, version: ref.version, snapshot: safeSnapshot })
          const referencedSteps = (value.steps as ApiReplayStep[]).filter(step => step.id === ref.id)
          if (referencedSteps.length === 0 || referencedSteps.some(step => !matchesApiRequestAssetStep(step, revision.snapshot as unknown as StoredApiRequestAsset))) {
            return jsonError('A workflow step does not match its referenced immutable request asset revision.', 409)
          }
        }
      }
      const selectedApiWorkflowSnapshot = selectedApiWorkflow
        ? sanitizeApiExecutionHistorySnapshot(selectedApiWorkflow, knownSecrets)
        : undefined
      if (selectedApiWorkflow && !selectedApiWorkflowSnapshot) return jsonError('The workflow snapshot contains unsupported or oversized data.', 413)
      const boundedSnapshotSet = selectedApiWorkflowSnapshot
        ? sanitizeApiExecutionHistorySnapshot({ workflow: selectedApiWorkflowSnapshot, requests: selectedWorkflowRequestSnapshots }, knownSecrets)
        : undefined
      if (selectedApiWorkflowSnapshot && !boundedSnapshotSet) return jsonError('The selected API workflow and request snapshots exceed the 512 KiB execution-history limit. Reduce the saved request payload before running.', 413)
      const selectedApiAssetResolution = requestedApiAssetId && requestedProjectId && requestedApiAssetVersion !== undefined
        ? resolveApiRequestAssetRevision(
          [...api_request_asset_history.entries()].map(([, item]) => item),
          requestedProjectId, requestedApiAssetId, requestedApiAssetVersion,
        )
        : undefined
      if (requestedApiAssetId && (!selectedApiAssetResolution || selectedApiAssetResolution.status !== 'available')) {
        return jsonError('The selected API request asset revision is unavailable, ambiguous, or does not belong to this project.', 409)
      }
      const selectedApiAsset = selectedApiAssetResolution?.status === 'available'
        ? selectedApiAssetResolution.snapshot as unknown as StoredApiRequestAsset
        : undefined
      if (selectedApiAsset && (value.steps.length !== 1 || !matchesApiRequestAssetStep(value.steps[0] as ApiReplayStep, selectedApiAsset))) return jsonError('The executed API step does not match the selected request asset revision.', 409)
      const selectedProject = requestedProjectId ? projects.get(requestedProjectId) : undefined
      if (requestedProjectId && !selectedProject) return jsonError('Selected project was not found.', 404)
      const selectedScenario = requestedScenarioId ? scenarios.get(requestedScenarioId) : undefined
      if (requestedScenarioId && !selectedScenario) return jsonError('Selected API scenario was not found.', 404)
      if (selectedScenario && (!['api', 'mixed'].includes(selectedScenario.scenarioType) || selectedScenario.reviewStatus !== 'approved')) return jsonError('Select an approved API or mixed scenario.', 409)
      if (selectedScenario && selectedProject && selectedScenario.projectId !== selectedProject.id) return jsonError('Scenario does not belong to the selected project.', 409)
      const linkedProjectId = selectedScenario?.projectId ?? selectedProject?.id
      const comparisonRun = requestedComparisonExecutionId ? executions.get(requestedComparisonExecutionId) : undefined
      if (requestedComparisonExecutionId && (!comparisonRun || !linkedProjectId || comparisonRun.projectId !== linkedProjectId)) return jsonError('The comparison execution must belong to the same project.', 409)
      const correctionSourceFinding = selectedApiAsset?.derivedFromFindingId
        ? api_test_findings.get(selectedApiAsset.derivedFromFindingId)
        : undefined
      const correctionResolution = resolveApiCorrectionExecutionProvenance({
        asset: selectedApiAsset ? {
          projectId: selectedApiAsset.projectId,
          ...(selectedApiAsset.derivedFromFindingId !== undefined ? { derivedFromFindingId: selectedApiAsset.derivedFromFindingId } : {}),
          ...(selectedApiAsset.derivedFromRequestAssetId !== undefined ? { derivedFromRequestAssetId: selectedApiAsset.derivedFromRequestAssetId } : {}),
          ...(selectedApiAsset.derivedFromRequestAssetVersion !== undefined ? { derivedFromRequestAssetVersion: selectedApiAsset.derivedFromRequestAssetVersion } : {}),
        } : undefined,
        finding: correctionSourceFinding ? {
          id: correctionSourceFinding.id, projectId: correctionSourceFinding.projectId,
          requestAssetId: correctionSourceFinding.requestAssetId,
          requestAssetVersion: correctionSourceFinding.requestAssetVersion,
          executionId: correctionSourceFinding.executionId,
        } : undefined,
        comparisonExecution: comparisonRun ? { id: comparisonRun.id, ...(comparisonRun.projectId ? { projectId: comparisonRun.projectId } : {}) } : undefined,
      })
      if (!correctionResolution.valid) {
        const message = correctionResolution.reason === 'incomplete-source'
          ? 'The correction request asset has incomplete source provenance.'
          : 'The correction execution must reference its exact source finding, request revision, and original execution.'
        return jsonError(message, 409)
      }
      const correctionProvenance = correctionResolution.provenance
      const linkedProject = linkedProjectId ? projects.get(linkedProjectId) : undefined
      const environment = typeof value.environmentId === 'string' ? environments.get(value.environmentId) : undefined
      if (value.environmentId && !environment) return jsonError('Selected environment was not found.', 404)
      const suppliedVariables = isRecord(value.variables) ? value.variables : {}
      for (const [key, item] of Object.entries(suppliedVariables)) {
        if (!/^[A-Za-z_][A-Za-z0-9_.-]{0,80}$/.test(key) || ['__proto__', 'prototype', 'constructor'].includes(key)) return jsonError(`Invalid workflow variable name: ${key}`)
        if (typeof item !== 'string' && !(isRecord(item) && typeof item.$secret === 'string' && /^[a-z0-9-]{1,80}$/.test(item.$secret))) return jsonError(`Invalid workflow variable: ${key}`)
      }
      const variables: Record<string, unknown> = { ...(environment?.variables ?? {}), ...suppliedVariables }
      if (environment?.baseUrl) variables.baseUrl = environment.baseUrl.replace(/\/$/, '')
      const executionId = `api-${randomUUID()}`
      expectedExecutionSteps = value.steps.length
      interruptedExecution = {
        id: executionId,
        ...(linkedProjectId ? { projectId: linkedProjectId } : {}),
        ...(selectedScenario ? { scenarioId: selectedScenario.id, scenarioVersion: selectedScenario.version } : {}),
        ...(selectedApiAsset ? { apiAssetId: selectedApiAsset.id, apiAssetVersion: selectedApiAsset.version } : {}),
        ...(selectedApiWorkflow ? { apiWorkflowAssetId: selectedApiWorkflow.id, apiWorkflowAssetVersion: selectedApiWorkflow.version } : {}),
        ...(comparisonRun ? { comparisonOfExecutionId: comparisonRun.id } : {}),
        ...(correctionProvenance ?? {}),
        ...(selectedApiWorkflowSnapshot ? {
          apiWorkflowSnapshot: selectedApiWorkflowSnapshot,
          apiWorkflowRequestSnapshots: selectedWorkflowRequestSnapshots,
        } : {}),
      }
      const scenario: TestScenario = selectedScenario ? ({
        ...selectedScenario,
        steps: selectedScenario.steps.map(step => ({
          id: step.id,
          kind: step.kind,
          title: step.title,
          ...(step.instruction === undefined ? {} : { instruction: step.instruction }),
          ...(step.target === undefined ? {} : { target: step.target }),
          ...(step.input === undefined ? {} : { input: step.input }),
          ...(step.timeoutMs === undefined ? {} : { timeoutMs: step.timeoutMs }),
          ...(step.metadata === undefined ? {} : { metadata: step.metadata }),
        })),
      } as TestScenario) : ({
        id: executionId, projectId: linkedProjectId ?? 'local', requirementIds: [], title: typeof value.name === 'string' ? value.name.slice(0, 160) : 'API workflow',
        description: '', scenarioType: 'api', tags: [], preconditions: [], steps: [], inputs: variables,
        assertions: [], testDataRefs: [], assetRefs: [], version: 1, reviewStatus: 'approved', sourceRefs: [],
        createdAt: startedAt, updatedAt: startedAt,
      } as TestScenario)
      const input: ExecutionInput = { executionId, projectId: linkedProjectId ?? 'local', scenario, workspaceRoot: linkedProject?.workspacePath ?? process.cwd(), environment: {}, options: { apiRequests: value.steps } }
      const executor = new ApiReplayExecutor({
        getPolicy: () => Promise.resolve(hostPolicy()),
        resolveSecret: async reference => {
          if (!/^[a-z0-9-]{1,80}$/.test(reference)) throw new Error('Invalid secret reference.')
          const record = await ctx.credentials.readRecord(credentialKey(name, `${SECRET_PREFIX}${reference}`))
          if (!record || record.kind !== 'api-key' || typeof record.key !== 'string') throw new Error(`Secret is not configured: ${reference}`)
          knownSecrets.add(record.key)
          return record.key
        },
      })
      const validation = await executor.validate(input)
      if (!validation.valid) return jsonError(validation.issues.map(issue => issue.message).join('; '))
      const policy = hostPolicy()
      if (!policy.allowedOrigins.length) return jsonError('Workflow execution is disabled: configure AI_TEST_STUDIO_ALLOWED_ORIGINS in the Desktop Host environment.', 403)
      // Persist the running marker before prepare/execute can perform network I/O.
      // If this write fails, fail closed and do not send any request.
      const runningRun: StoredRun = {
        ...interruptedExecution,
        id: executionId,
        status: 'running',
        startedAt,
        finishedAt: startedAt,
        durationMs: 0,
        total: expectedExecutionSteps,
        passed: 0,
        failed: 0,
        message: 'Execution started',
        events: [],
      }
      await executions.put(runningRun.id, JSON.parse(JSON.stringify(runningRun)) as StoredRun)
      executionStartedPersisted = true
      const controller = new AbortController()
      const abort = () => controller.abort(request.signal.reason)
      request.signal.addEventListener('abort', abort, { once: true })
      if (request.signal.aborted) abort()
      try {
        const prepared = await executor.prepare(input, controller.signal)
        for await (const event of executor.execute(prepared, controller.signal)) executionEvents.push(redactEvent(event, knownSecrets))
      } finally { request.signal.removeEventListener('abort', abort) }
      const terminal = [...executionEvents].reverse().find(event => event.type === 'finished' || event.type === 'error')
      const summary = isRecord(terminal?.data) ? terminal.data : {}
      const status = typeof terminal?.status === 'string' ? terminal.status : 'error'
      const run: StoredRun = {
        ...(selectedApiWorkflowSnapshot ? { apiWorkflowSnapshot: selectedApiWorkflowSnapshot, apiWorkflowRequestSnapshots: selectedWorkflowRequestSnapshots } : {}),
        ...(linkedProjectId ? { projectId: linkedProjectId } : {}),
        ...(selectedScenario ? { scenarioId: selectedScenario.id, scenarioVersion: selectedScenario.version } : {}),
        ...(selectedApiAsset ? { apiAssetId: selectedApiAsset.id, apiAssetVersion: selectedApiAsset.version } : {}),
        ...(selectedApiWorkflow ? { apiWorkflowAssetId: selectedApiWorkflow.id, apiWorkflowAssetVersion: selectedApiWorkflow.version } : {}),
        ...(comparisonRun ? { comparisonOfExecutionId: comparisonRun.id } : {}),
        ...(correctionProvenance ?? {}),
        id: executionId, status, startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - started,
        total: typeof summary.total === 'number' ? summary.total : value.steps.length,
        passed: typeof summary.passed === 'number' ? summary.passed : 0,
        failed: typeof summary.failed === 'number' ? summary.failed : value.steps.length,
        message: typeof terminal?.message === 'string' ? redactKnownSecretValues(terminal.message, knownSecrets).slice(0, 2000) : 'Workflow finished',
        events: JSON.parse(JSON.stringify(executionEvents.filter(event => ['status', 'assertion', 'error', 'finished'].includes(String(event.type))).slice(0, 150).map(event => {
          if (isRecord(event.data) && typeof event.data.responseBody === 'string' && event.data.responseBody.length > 4_096) {
            return { ...event, data: { ...event.data, responseBody: `${event.data.responseBody.slice(0, 4_096)}\n[TRUNCATED]` } }
          }
          return event
        }))) as StoredRun['events'],
      }
      // Domain records are schema-validated and durable before this route succeeds.
      const durableRun = JSON.parse(JSON.stringify(run)) as StoredRun
      await executions.put(durableRun.id, durableRun)
      // Historical executions are evidence. Never prune them implicitly: opt-in
      // retention is available for constrained workspaces, while findings and
      // comparison chains remain protected even when pruning is enabled.
      if (process.env.AI_TEST_STUDIO_PRUNE_EXECUTION_HISTORY === 'true') {
        const configuredLimit = Number(process.env.AI_TEST_STUDIO_MAX_EXECUTION_HISTORY ?? 50)
        const maxRecords = Number.isSafeInteger(configuredLimit) && configuredLimit > 0 ? configuredLimit : 50
        const historyRecords = [...executions.entries()].map(([id, item]) => ({ id, startedAt: item.startedAt }))
        const protectedExecutionIds = new Set<string>()
        for (const [, finding] of api_test_findings.entries()) protectedExecutionIds.add(finding.executionId)
        for (const [, item] of executions.entries()) {
          if (item.comparisonOfExecutionId) protectedExecutionIds.add(item.comparisonOfExecutionId)
        }
        const pruneIds = selectApiExecutionHistoryPruneCandidates(historyRecords, {
          enabled: true, maxRecords, protectedIds: protectedExecutionIds,
        })
        for (const id of pruneIds) await executions.delete(id)
      }
      const { events: storedEvents = [], ...runSummary } = run
      return Response.json({ run: runSummary, events: storedEvents }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) {
      const message = error instanceof Error ? redactKnownSecretValues(error.message, knownSecrets) : 'Workflow execution failed.'
      // A later failure (for example, optional history pruning) must never
      // roll a successfully persisted terminal result back to interrupted.
      const persistedExecution = interruptedExecution && executionStartedPersisted
        ? executions.get(interruptedExecution.id)
        : undefined
      if (interruptedExecution && executionStartedPersisted && shouldMarkApiExecutionInterrupted(persistedExecution)) {
        const finishedAt = new Date().toISOString()
        const passedSteps = Math.min(expectedExecutionSteps, executionEvents.filter(event =>
          event.type === 'assertion' && isRecord(event.data) && event.data.passed === true,
        ).length)
        const interruptedRun: StoredRun = {
          ...interruptedExecution,
          id: interruptedExecution.id,
          status: 'interrupted',
          startedAt,
          finishedAt,
          durationMs: Math.max(0, Date.now() - started),
          total: expectedExecutionSteps,
          passed: passedSteps,
          failed: Math.max(1, expectedExecutionSteps - passedSteps),
          message: message.slice(0, 2000),
          events: createInterruptedApiExecutionEvents(executionEvents, message, finishedAt) as StoredRun['events'],
        }
        try { await executions.put(interruptedRun.id, JSON.parse(JSON.stringify(interruptedRun)) as StoredRun) }
        catch { /* Preserve the original execution error; the storage failure cannot be repaired here. */ }
      }
      return jsonError(message, 422)
    }
  }), 'ai-test-studio: API workflow execution')

  ctx.effect(() => register('/api/test-studio/performance/runtimes', ['GET'], async () => {
    return Response.json({ runtimes: detectPerformanceRuntimes() }, { headers: { 'cache-control': 'no-store' } })
  }), 'ai-test-studio: local performance runtime discovery')

  ctx.effect(() => register('/api/test-studio/performance/runs', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.projectId !== 'string' || !/^[a-z0-9-]{1,80}$/.test(value.projectId)
        || !['k6', 'jmeter'].includes(String(value.engine)) || typeof value.executablePath !== 'string'
        || !isAbsolute(value.executablePath) || value.approved !== true || typeof value.runId !== 'string'
        || !/^[a-zA-Z0-9-]{8,80}$/.test(value.runId) || !isRecord(value.scenario)) {
        return jsonError('A project, engine, absolute runtime path, run id, scenario and explicit approval are required.')
      }
      const runId = value.runId
      if (activePerformanceRuns.has(runId) || completedPerformanceRuns.has(runId)) return jsonError('Performance run id already exists.', 409)
      if (activePerformanceRuns.size >= MAX_CONCURRENT_PERFORMANCE_RUNS) return jsonError('Too many concurrent performance runs. Wait for an active run to finish.', 429)
      const executableName = basename(value.executablePath).toLowerCase()
      const executableMatchesEngine = value.engine === 'k6' ? /^k6(?:\.exe)?$/.test(executableName) : /^jmeter(?:\.exe)?$/.test(executableName)
      if (!executableMatchesEngine) return jsonError('Choose the executable that matches the selected performance engine.', 422)
      const project = projects.get(value.projectId)
      if (!project?.workspacePath) return jsonError('Select and authorize a project workspace before running performance tests.', 409)
      const policy = hostPolicy()
      if (!policy.allowedOrigins.length) return jsonError('Performance execution is disabled: configure AI_TEST_STUDIO_ALLOWED_ORIGINS in the Desktop Host environment.', 403)
      const scenario = value.scenario as unknown as PerformanceScenario
      if (!scenario || !Array.isArray(scenario.requests) || scenario.requests.length < 1 || scenario.requests.length > 100) return jsonError('Performance scenario must contain 1–100 requests.')
      if (scenario.qualityGate !== undefined && !isRecord(scenario.qualityGate)) return jsonError('Performance qualityGate must be an object.')
      try { evaluatePerformanceQualityGate(scenario.qualityGate, null) }
      catch (error) { return jsonError(error instanceof Error ? error.message : 'Invalid performance quality gate.', 422) }
      const parseDuration = (input: string): number => {
        const match = /^(\d+(?:\.\d+)?)(ms|s|m|h)$/.exec(input)
        if (!match) return Number.POSITIVE_INFINITY
        const amount = Number(match[1])
        return amount * (match[2] === 'ms' ? 0.001 : match[2] === 's' ? 1 : match[2] === 'm' ? 60 : 3600)
      }
      const stageDuration = (scenario.load?.stages ?? []).reduce((total, stage) => total + parseDuration(stage.duration), 0)
      const stagesExceedPolicy = (scenario.load?.stages ?? []).some(stage => !Number.isInteger(stage.target) || stage.target < 0 || stage.target > 500)
      if (!scenario.load || !Number.isInteger(scenario.load.virtualUsers) || scenario.load.virtualUsers < 1 || scenario.load.virtualUsers > 500
        || parseDuration(scenario.load.duration) > 600 || parseDuration(scenario.load.duration) <= 0
        || parseDuration(scenario.load.rampUp ?? '0s') > 600 || stageDuration > 600 || stagesExceedPolicy) {
        return jsonError('Host safety policy limits performance tests to 1–500 virtual users and at most 10 minutes.', 422)
      }
      const allowedOrigins = new Set(policy.allowedOrigins.map(origin => { try { return new URL(origin).origin } catch { return '' } }).filter(Boolean))
      for (const item of scenario.requests) {
        if (!item || typeof item.url !== 'string') return jsonError('Invalid performance request URL.')
        for (const [headerName, headerValue] of Object.entries(item.headers ?? {})) {
          if (SENSITIVE_FIELD.test(headerName) && typeof headerValue === 'string' && headerValue.length > 0) {
            return jsonError('Do not embed credentials in performance scripts. Secret injection must be configured through a protected runtime adapter.', 422)
          }
        }
        let target: URL
        try { target = new URL(item.url, scenario.baseUrl) } catch { return jsonError('Performance request URL is invalid.') }
        if (target.username || target.password || !['http:', 'https:'].includes(target.protocol)
          || target.protocol === 'http:' && !policy.allowHttp || !allowedOrigins.has(target.origin)) {
          return jsonError(`Performance target is not permitted by the Desktop Host origin policy: ${target.origin}`, 403)
        }
      }
      const generated = value.engine === 'k6' ? generateK6Script(scenario) : generateJMeterPlan(scenario)
      const root = await realpath(project.workspacePath)
      const artifactRoot = resolve(root, '.ai-test-studio', 'artifacts', 'performance', runId)
      await mkdir(artifactRoot, { recursive: true })
      const actualArtifactRoot = await realpath(artifactRoot)
      const artifactRelative = relative(root, actualArtifactRoot)
      if (!artifactRelative || artifactRelative.startsWith('..') || isAbsolute(artifactRelative)) return jsonError('Performance artifact path escaped the project workspace.', 403)
      const scriptPath = resolve(actualArtifactRoot, generated.fileName)
      await writeFile(scriptPath, generated.content, { encoding: 'utf8', mode: 0o600, flag: 'wx' })
      const controller = new AbortController()
      const abort = () => controller.abort(request.signal.reason)
      request.signal.addEventListener('abort', abort, { once: true })
      if (request.signal.aborted) abort()
      activePerformanceRuns.set(runId, controller)
      performanceRunLogs.set(runId, { nextId: 1, events: [] })
      try {
        const runtimeEnvironment = Object.fromEntries(
          ['PATH', 'JAVA_HOME', 'JRE_HOME', 'HOME', 'USERPROFILE', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL', 'SystemRoot']
            .flatMap(key => typeof process.env[key] === 'string' ? [[key, process.env[key] as string]] : []),
        )
        const result = await runPerformanceProcess({
          id: runId,
          engine: value.engine as 'k6' | 'jmeter',
          executablePath: value.executablePath,
          workspaceRoot: root,
          scriptPath,
          signal: controller.signal,
          timeoutMs: Math.min(600_000, Math.max(1_000, Number(value.timeoutMs) || 600_000)),
          environment: runtimeEnvironment,
          onOutput: event => {
            const log = performanceRunLogs.get(runId)
            if (!log) return
            log.events.push({ id: log.nextId++, stream: event.stream, text: redactText(String(event.text)).slice(0, 16_384), at: event.at })
            if (log.events.length > MAX_PERFORMANCE_LOG_EVENTS) log.events.splice(0, log.events.length - MAX_PERFORMANCE_LOG_EVENTS)
          },
        })
        const safeResult = { ...result, stdout: redactText(String(result.stdout)), stderr: redactText(String(result.stderr)) }
        let metrics: PerformanceMetrics | undefined
        const reportWarnings = [...generated.warnings]
        try {
          const artifactPath = value.engine === 'k6' ? result.artifacts.summaryPath : result.artifacts.resultsPath
          if (artifactPath) {
            const artifactText = await readFile(artifactPath, 'utf8')
            metrics = analyzePerformanceOutput(value.engine as 'k6' | 'jmeter', artifactText).metrics
          } else reportWarnings.push('The engine did not produce its expected summary artifact; raw process results were saved.')
        } catch (error) {
          reportWarnings.push(error instanceof Error ? error.message : 'Unable to parse performance result artifact.')
        }
        const qualityGate = evaluatePerformanceQualityGate(scenario.qualityGate, metrics)
        const outcome = qualityGate.status === 'failed' ? 'failed' : safeResult.status
        const report = {
          schemaVersion: 1,
          projectId: project.id,
          projectName: project.name,
          scenarioId: scenario.id,
          scenarioName: scenario.name,
          engine: value.engine,
          run: {
            id: safeResult.id, engine: safeResult.engine, status: safeResult.status,
            startedAt: safeResult.startedAt, finishedAt: safeResult.finishedAt,
            durationMs: safeResult.durationMs, exitCode: safeResult.exitCode,
            outputTruncated: safeResult.outputTruncated, message: safeResult.message,
            artifacts: safeResult.artifacts,
          },
          metrics: metrics ?? null,
          qualityGate,
          outcome,
          warnings: reportWarnings,
          savedAt: new Date().toISOString(),
        }
        await writeFile(resolve(actualArtifactRoot, 'report.json'), JSON.stringify(report, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' })
        const runLog = performanceRunLogs.get(typeof value.runId === 'string' ? value.runId : '')
        if (runLog) {
          runLog.events.push({ id: runLog.nextId++, stream: 'system', text: `Process ${safeResult.status}: ${safeResult.message}`, at: safeResult.finishedAt })
          if (runLog.events.length > MAX_PERFORMANCE_LOG_EVENTS) runLog.events.splice(0, runLog.events.length - MAX_PERFORMANCE_LOG_EVENTS)
        }
        completedPerformanceRuns.set(value.runId, safeResult)
        while (completedPerformanceRuns.size > 50) {
          const oldestId = completedPerformanceRuns.keys().next().value!
          completedPerformanceRuns.delete(oldestId)
          performanceRunLogs.delete(oldestId)
        }
        return Response.json({ run: safeResult, metrics: metrics ?? null, qualityGate, outcome, warnings: reportWarnings, report }, { headers: { 'cache-control': 'no-store' } })
      } finally {
        activePerformanceRuns.delete(value.runId)
        request.signal.removeEventListener('abort', abort)
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Performance execution failed.'
      return jsonError(message, /not permitted|origin policy/i.test(message) ? 403 : 422)
    }
  }), 'ai-test-studio: bounded local performance execution')

  ctx.effect(() => register('/api/test-studio/performance/runs/logs', ['GET'], async request => {
    const url = new URL(request.url)
    const runId = url.searchParams.get('runId')
    const after = Number(url.searchParams.get('after') ?? 0)
    if (!runId || !/^[a-zA-Z0-9-]{8,80}$/.test(runId) || !Number.isSafeInteger(after) || after < 0) {
      return jsonError('A valid run id and non-negative log cursor are required.')
    }
    const log = performanceRunLogs.get(runId)
    if (!log) return jsonError('Performance run log was not found.', 404)
    const events = log.events.filter(event => event.id > after)
    const nextCursor = events.length ? events[events.length - 1]!.id : after
    return Response.json({ events, nextCursor, active: activePerformanceRuns.has(runId), truncated: log.events.length > 0 && after < log.events[0]!.id - 1 }, { headers: { 'cache-control': 'no-store' } })
  }), 'ai-test-studio: bounded live performance logs')

  ctx.effect(() => register('/api/test-studio/performance/runs/cancel', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.runId !== 'string') return jsonError('Performance run id is required.')
      const controller = activePerformanceRuns.get(value.runId)
      if (!controller) return jsonError('Active performance run was not found.', 404)
      controller.abort(new Error('Cancelled by user.'))
      return Response.json({ cancelled: true, runId: value.runId }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to cancel performance run.') }
  }), 'ai-test-studio: performance run cancellation')

  ctx.effect(() => register('/api/test-studio/performance/runs/history', ['GET'], async request => {
    const url = new URL(request.url)
    const projectId = url.searchParams.get('projectId')
    if (!projectId || !/^[a-z0-9-]{1,80}$/.test(projectId)) return jsonError('A valid project id is required.')
    const project = projects.get(projectId)
    if (!project?.workspacePath) return jsonError('Select and authorize a project workspace before reading performance history.', 409)
    try {
      const root = await realpath(project.workspacePath)
      const directory = resolve(root, '.ai-test-studio', 'artifacts', 'performance')
      const actualDirectory = await realpath(directory)
      const relativeDirectory = relative(root, actualDirectory)
      if (!relativeDirectory || relativeDirectory.startsWith('..') || isAbsolute(relativeDirectory)) return jsonError('Performance history path escaped the selected workspace.', 403)
      const entries = await readdir(actualDirectory, { withFileTypes: true })
      const reports: JsonRecord[] = []
      for (const entry of entries.filter(item => item.isDirectory()).slice(0, 200)) {
        if (!entry.isDirectory() || !/^[a-zA-Z0-9-]{8,80}$/.test(entry.name)) continue
        try {
          const reportPath = resolve(actualDirectory, entry.name, 'report.json')
          const actualReportPath = await realpath(reportPath)
          const reportRelative = relative(actualDirectory, actualReportPath)
          if (!reportRelative || reportRelative.startsWith('..') || isAbsolute(reportRelative)) continue
          const reportInfo = await stat(actualReportPath)
          if (!reportInfo.isFile() || reportInfo.size > 256 * 1024) continue
          const report = JSON.parse(await readFile(actualReportPath, 'utf8')) as unknown
          if (isRecord(report) && report.projectId === projectId && report.schemaVersion === 1) reports.push(report)
        } catch { /* Ignore incomplete or unreadable report directories. */ }
      }
      reports.sort((a, b) => String(isRecord(b.run) ? b.run.startedAt : '').localeCompare(String(isRecord(a.run) ? a.run.startedAt : '')))
      return Response.json({ reports: await redactStoredValue(reports.slice(0, 50)) }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return Response.json({ reports: [] }, { headers: { 'cache-control': 'no-store' } })
      return jsonError(error instanceof Error ? error.message : 'Unable to read performance history.', 422)
    }
  }), 'ai-test-studio: durable performance report history')

  ctx.effect(() => register('/api/test-studio/reports', ['GET'], async request => {
    const projectId = new URL(request.url).searchParams.get('projectId')
    if (!projectId || !/^[a-z0-9-]{1,80}$/.test(projectId)) return jsonError('A valid project id is required.')
    const project = projects.get(projectId)
    if (!project) return jsonError('Project was not found.', 404)
    const reports: Array<Record<string, unknown>> = []
    const uiRunCandidates = [...ui_automation_runs.entries()].map(([id, value]) => ({
      id,
      projectId: isRecord(value) && typeof value.projectId === 'string' ? value.projectId : undefined,
      parsed: uiAutomationRunSchema.safeParse(value),
    })).filter(candidate => candidate.projectId === projectId)
    for (const { parsed } of uiRunCandidates) {
      if (!parsed.success) continue
      const run = parsed.data
      reports.push({ id: run.id, projectId, category: 'ui', status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt, durationMs: run.durationMs, title: 'UI automation', scenarioId: run.scenarioId, assetVersion: run.assetVersion, passed: run.passed, failed: run.failed, message: run.message })
    }
    const skippedCorruptUiRuns = uiRunCandidates.filter(candidate => !candidate.parsed.success).length
    const apiRunCandidates = [...executions.entries()].map(([id, value]) => ({
      id,
      projectId: isRecord(value) && typeof value.projectId === 'string' ? value.projectId : undefined,
      parsed: executionRecordSchema.safeParse(value),
    })).filter(candidate => candidate.projectId === projectId)
    for (const { parsed } of apiRunCandidates) {
      if (!parsed.success) continue
      const run = parsed.data
      reports.push({ id: run.id, projectId, category: 'api', status: run.status, startedAt: run.startedAt, finishedAt: run.finishedAt, durationMs: run.durationMs, title: run.scenarioId ? (scenarios.get(run.scenarioId)?.title ?? 'API scenario') : 'API workflow', scenarioId: run.scenarioId, scenarioVersion: run.scenarioVersion, total: run.total, passed: run.passed, failed: run.failed, message: run.message })
    }
    const skippedCorruptApiRuns = apiRunCandidates.filter(candidate => !candidate.parsed.success).length
    let skippedCorruptPerformanceReports = 0
    if (project.workspacePath) {
      try {
        const root = await realpath(project.workspacePath)
        const directory = resolve(root, '.ai-test-studio', 'artifacts', 'performance')
        const actualDirectory = await realpath(directory)
        const relativeDirectory = relative(root, actualDirectory)
        if (relativeDirectory && !relativeDirectory.startsWith('..') && !isAbsolute(relativeDirectory)) {
          const entries = await readdir(actualDirectory, { withFileTypes: true })
          for (const entry of entries.filter(item => item.isDirectory()).slice(0, 200)) {
            if (!/^[a-zA-Z0-9-]{8,80}$/.test(entry.name)) continue
            try {
              const actualPath = await realpath(resolve(actualDirectory, entry.name, 'report.json'))
              const relativePath = relative(actualDirectory, actualPath)
              if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) continue
              const info = await stat(actualPath)
              if (!info.isFile() || info.size > 256 * 1024) continue
              const report = JSON.parse(await readFile(actualPath, 'utf8')) as unknown
              if (!isRecord(report) || report.projectId !== projectId || report.schemaVersion !== 1 || !isRecord(report.run)
                || typeof report.run.id !== 'string' || typeof report.run.status !== 'string'
                || typeof report.run.startedAt !== 'string' || typeof report.run.durationMs !== 'number'
                || !Number.isFinite(report.run.durationMs) || report.run.durationMs < 0
                || typeof (report.outcome ?? report.run.status) !== 'string') {
                skippedCorruptPerformanceReports++
                continue
              }
              reports.push({ id: report.run.id, projectId, category: 'performance', status: report.outcome ?? report.run.status, startedAt: report.run.startedAt, finishedAt: report.run.finishedAt, durationMs: report.run.durationMs, title: typeof report.scenarioName === 'string' ? report.scenarioName : 'Performance test', engine: report.engine, metrics: report.metrics ?? null, qualityGate: report.qualityGate ?? null })
            } catch { skippedCorruptPerformanceReports++ /* Ignore incomplete or unsafe report files. */ }
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return jsonError(error instanceof Error ? error.message : 'Unable to read performance reports.', 422)
      }
    }
    reports.sort((a, b) => String(b.startedAt ?? '').localeCompare(String(a.startedAt ?? '')))
    try {
      const offset = Number(new URL(request.url).searchParams.get('offset') ?? 0)
      const limit = Number(new URL(request.url).searchParams.get('limit') ?? 100)
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) return jsonError('Report offset and limit are invalid.')
      return Response.json(await redactStoredValue({ reports: reports.slice(offset, offset + limit), total: reports.length, offset, limit, hasMore: offset + limit < reports.length, skippedCorruptUiRuns, skippedCorruptApiRuns, skippedCorruptPerformanceReports, availableCategories: ['ui', 'api', 'performance'], omittedCategories: [], note: 'Only validated UI and API execution records and structurally valid performance reports are included.' }), { headers: { 'cache-control': 'no-store' } })
    } catch {
      return jsonError('Unable to safely redact historical execution data.', 422)
    }
  }), 'ai-test-studio: unified project report center')

  ctx.effect(() => register('/api/test-studio/performance/runs/item', ['GET'], async request => {
    const runId = new URL(request.url).searchParams.get('runId')
    if (!runId) return jsonError('Performance run id is required.')
    const run = completedPerformanceRuns.get(runId)
    return run ? Response.json(await redactStoredValue({ run }), { headers: { 'cache-control': 'no-store' } }) : jsonError('Performance run was not found.', 404)
  }), 'ai-test-studio: performance run result')

}
