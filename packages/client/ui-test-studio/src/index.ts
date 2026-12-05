/** Host face: authenticated API test routes; all network execution and secret access stay in Host. */
import { createHash, randomUUID } from 'node:crypto'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import type { ConnectionFetchMethod } from '@deepseek-ai/dsh-client-connection'
import type {} from '@deepseek-ai/dsh-storage-domain'
import { credentialKey } from '@deepseek-ai/dsh-credentials'
import type {} from '@deepseek-ai/dsh-credentials'
import { validateRequirement, validateScenario } from '@ai-test-studio/domain'
import { ApiReplayExecutor, replayHttpRequest } from '@ai-test-studio/api-replay'
import type { ApiReplayStep, ReplayPolicy, ReplayRequest } from '@ai-test-studio/api-replay'
import type { ExecutionEvent, ExecutionInput, Requirement, TestScenario } from '@ai-test-studio/domain'
import { apiTestStudioDomain } from './domain-store.js'
import { projectRecordSchema, requirementRecordSchema, scenarioRecordSchema } from './domain-store.js'
import type { StoredEnvironment, StoredProject, StoredRun, StoredSecret } from './domain-store.js'
import { buildRequirementAnalysisPrompt, parseRequirementAnalysisOutput, requirementAnalysisRecordSchema, validateAnalysisEvidence } from './requirement-analysis.js'
import { buildTestCaseGenerationPrompt, parseGeneratedTestCases, validateGeneratedTestCases } from './case-generation.js'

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

type JsonRecord = Record<string, unknown>

function isRecord(value: unknown): value is JsonRecord { return !!value && typeof value === 'object' && !Array.isArray(value) }
function redactText(body: string): string {
  try {
    const parsed: unknown = JSON.parse(body)
    const visit = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(visit)
      if (!isRecord(value)) return value
      const output: JsonRecord = Object.create(null) as JsonRecord
      for (const [key, item] of Object.entries(value)) output[key] = SENSITIVE_FIELD.test(key) ? '[REDACTED]' : visit(item)
      return output
    }
    return JSON.stringify(visit(parsed), null, 2)
  } catch {
    return body
      .replace(/((?:proxy-)?authorization\s*[:=]\s*)(?:bearer|basic)\s+[^\r\n,;]+/ig, '$1[REDACTED]')
      .replace(/((?:set-cookie|cookie)\s*[:=]\s*)[^\r\n]+/ig, '$1[REDACTED]')
      .replace(/\b(?:bearer|basic)\s+[A-Za-z0-9._~+\/-]+=*/ig, '[REDACTED]')
      .replace(/((?:access_token|refresh_token|api[_-]?key|client[_-]?secret|password|passwd|secret|token)\s*[=:]\s*)(?:"[^"]*"|'[^']*'|[^&\s,;]+)/ig, '$1[REDACTED]')
  }
}
function redactEvent(event: ExecutionEvent): JsonRecord {
  const data = isRecord(event.data) ? { ...event.data } : undefined
  if (data && typeof data.responseBody === 'string') data.responseBody = redactText(data.responseBody)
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
  const message = event.message?.replace(/(https?:\/\/[^\s?]+)\?[^\s]*/g, '$1?[REDACTED_QUERY]')
  return { ...event, ...(message ? { message } : {}), ...(data ? { data } : {}) }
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
  if (!isRecord(value) || typeof value.id !== 'string' || value.id.length > 128 || typeof value.method !== 'string' || !METHODS.has(value.method.toUpperCase()) || typeof value.url !== 'string' || value.url.length > 8192) return false
  try { new URL(value.url.replace(/\$\{baseUrl\}/g, 'https://workflow-placeholder.invalid')) } catch { return false }
  if (value.body !== undefined && (typeof value.body !== 'string' || value.body.length > MAX_REQUEST_BYTES)) return false
  if (value.expectedStatus !== undefined && (!Number.isInteger(value.expectedStatus) || Number(value.expectedStatus) < 100 || Number(value.expectedStatus) > 599)) return false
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
function jsonError(message: string, status = 400): Response { return Response.json({ error: message }, { status, headers: { 'cache-control': 'no-store' } }) }

export async function apply(ctx: Context): Promise<void> {
  const domain = await ctx.storageDomain.open(apiTestStudioDomain)
  const projects = domain.table('projects')
  const requirements = domain.table('requirements')
  const scenarios = domain.table('scenarios')
  const requirementAnalyses = domain.table('requirementAnalyses')
  const environments = domain.table('environments')
  const secrets = domain.table('secrets')
  const executions = domain.table('executions')
  ctx.effect(() => () => domain.close(), 'ai-test-studio: durable domain')
  const register = (path: string, methods: readonly ConnectionFetchMethod[], fetch: (request: Request) => Promise<Response>) =>
    ctx.connection.fetch.register({ path, methods, requestBody: 'buffered', fetch })


  ctx.effect(() => register('/api/test-studio/projects', ['GET'], async () => {
    const items = [...projects.entries()].map(([, project]) => project)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
    return Response.json({ projects: items }, { headers: { 'cache-control': 'no-store' } })
  }), 'ai-test-studio: project listing')

  ctx.effect(() => register('/api/test-studio/projects', ['POST'], async request => {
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
  }), 'ai-test-studio: project management')

  ctx.effect(() => register('/api/test-studio/projects/delete', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.id !== 'string') return jsonError('Project id is required.')
      if (!projects.get(value.id)) return jsonError('Project was not found.', 404)
      const hasRequirements = [...requirements.entries()].some(([, item]) => item.projectId === value.id)
      const hasScenarios = [...scenarios.entries()].some(([, item]) => item.projectId === value.id)
      if (hasRequirements || hasScenarios) return jsonError('Delete or reassign this project’s requirements and scenarios before deleting the project.', 409)
      await projects.delete(value.id)
      return Response.json({ deleted: true }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to delete project.') }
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
      for (const [analysisId, analysis] of requirementAnalyses.entries()) {
        if (analysis.requirementId === requirementId) await requirementAnalyses.delete(analysisId)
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
    const records = [...requirementAnalyses.entries()].map(([, item]) => item)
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
        acceptanceCriteria: requirement.acceptanceCriteria.map(redactText),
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
      const version = [...requirementAnalyses.entries()].map(([, item]) => item)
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
        await requirementAnalyses.put(record.id, record)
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
      const current = requirementAnalyses.get(value.id)
      if (!current) return jsonError('Analysis record was not found.', 404)
      if (value.note !== undefined && (typeof value.note !== 'string' || value.note.length > 2000)) return jsonError('Review note is invalid.')
      const status = value.status as 'reviewed' | 'rejected'
      const updated = { ...current, status, ...(typeof value.note === 'string' && value.note.trim() ? { reviewNote: value.note.trim() } : {}), updatedAt: new Date().toISOString() }
      await requirementAnalyses.put(updated.id, updated)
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
      const latestAnalysis = [...requirementAnalyses.entries()].map(([, item]) => item)
        .filter(item => item.requirementId === requirement.id)
        .sort((a, b) => b.version - a.version)[0]
      if (!latestAnalysis || latestAnalysis.status !== 'reviewed') {
        return jsonError('Review and confirm the latest requirement analysis before generating test cases.', 409)
      }
      const currentSourceText = [
        redactText(requirement.key) + ' — ' + redactText(requirement.title),
        redactText(requirement.description),
        ...requirement.acceptanceCriteria.map(redactText),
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
            preconditions: latestAnalysis.result.preconditions.map(redactText),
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
        const stillCurrent = [...requirementAnalyses.entries()].map(([, item]) => item)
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
          ...latestRequirement.acceptanceCriteria.map(redactText),
        ].filter(Boolean).join('\\n')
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
      await scenarios.put(id, parsed.data)
      return Response.json({ scenario: parsed.data }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to save scenario.') }
  }), 'ai-test-studio: scenario management')

  ctx.effect(() => register('/api/test-studio/scenarios/delete', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.id !== 'string') return jsonError('Scenario id is required.')
      if (!scenarios.get(value.id)) return jsonError('Scenario was not found.', 404)
      await scenarios.delete(value.id)
      return Response.json({ deleted: true }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to delete scenario.') }
  }), 'ai-test-studio: scenario deletion')

  ctx.effect(() => register('/api/test-studio/replay', ['POST'], async request => {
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
        return Response.json({ ...result, bodyText: redactText(result.bodyText) }, { headers: { 'cache-control': 'no-store' } })
      } finally { request.signal.removeEventListener('abort', abort) }
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Replay failed.', 422) }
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
      await environments.put(environment.id, environment)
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
      await ctx.credentials.modifyRecord(key, () => Promise.resolve({ kind: 'api-key', key: value.value as string }))
      const secret: StoredSecret = { id, name: value.name.trim(), updatedAt: new Date().toISOString() }
      await secrets.put(id, secret)
      return Response.json({ secret }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to save secret.') }
  }), 'ai-test-studio: secure secret storage')

  ctx.effect(() => register('/api/test-studio/secrets/delete', ['POST'], async request => {
    try {
      const value = await readJson(request)
      if (!isRecord(value) || typeof value.id !== 'string' || !/^[a-z0-9-]{1,80}$/.test(value.id)) return jsonError('Valid secret id is required.')
      await ctx.credentials.modifyRecord(credentialKey(name, `${SECRET_PREFIX}${value.id}`), () => Promise.resolve(undefined))
      await secrets.delete(value.id)
      return Response.json({ deleted: true }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Unable to delete secret.') }
  }), 'ai-test-studio: secret deletion')

  ctx.effect(() => register('/api/test-studio/history', ['GET'], async request => {
    try {
      const id = new URL(request.url).searchParams.get('id')
      if (!id) return jsonError('Execution id is required.')
      const run = executions.get(id)
      if (!run) return jsonError('Execution history was not found.', 404)
      return Response.json({ run: { ...run, events: undefined }, events: run.events ?? [] }, { headers: { 'cache-control': 'no-store' } })
    } catch { return jsonError('Unable to read execution history.', 500) }
  }), 'ai-test-studio: execution history detail')

  ctx.effect(() => register('/api/test-studio/workflow', ['POST'], async request => {
    const startedAt = new Date().toISOString()
    const started = Date.now()
    try {
      const value = await readJson(request)
      if (!isRecord(value) || !Array.isArray(value.steps) || value.steps.length < 1 || value.steps.length > 100 || !value.steps.every(validStep)) return jsonError('Workflow must contain 1–100 valid API steps.')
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
      const scenario = {
        id: executionId, projectId: 'local', requirementIds: [], title: typeof value.name === 'string' ? value.name.slice(0, 160) : 'API workflow',
        description: '', scenarioType: 'api', tags: [], preconditions: [], steps: [], inputs: variables,
        assertions: [], testDataRefs: [], assetRefs: [], version: 1, reviewStatus: 'approved', sourceRefs: [],
        createdAt: startedAt, updatedAt: startedAt,
      } as TestScenario
      const input: ExecutionInput = { executionId, projectId: 'local', scenario, workspaceRoot: process.cwd(), environment: {}, options: { apiRequests: value.steps } }
      const executor = new ApiReplayExecutor({
        getPolicy: () => Promise.resolve(hostPolicy()),
        resolveSecret: async reference => {
          if (!/^[a-z0-9-]{1,80}$/.test(reference)) throw new Error('Invalid secret reference.')
          const record = await ctx.credentials.readRecord(credentialKey(name, `${SECRET_PREFIX}${reference}`))
          if (!record || record.kind !== 'api-key' || typeof record.key !== 'string') throw new Error(`Secret is not configured: ${reference}`)
          return record.key
        },
      })
      const policy = hostPolicy()
      if (!policy.allowedOrigins.length) return jsonError('Workflow execution is disabled: configure AI_TEST_STUDIO_ALLOWED_ORIGINS in the Desktop Host environment.', 403)
      const validation = await executor.validate(input)
      if (!validation.valid) return jsonError(validation.issues.map(issue => issue.message).join('; '))
      const controller = new AbortController()
      const abort = () => controller.abort(request.signal.reason)
      request.signal.addEventListener('abort', abort, { once: true })
      if (request.signal.aborted) abort()
      const events: JsonRecord[] = []
      try {
        const prepared = await executor.prepare(input, controller.signal)
        for await (const event of executor.execute(prepared, controller.signal)) events.push(redactEvent(event))
      } finally { request.signal.removeEventListener('abort', abort) }
      const terminal = [...events].reverse().find(event => event.type === 'finished' || event.type === 'error')
      const summary = isRecord(terminal?.data) ? terminal.data : {}
      const status = typeof terminal?.status === 'string' ? terminal.status : 'error'
      const run: StoredRun = {
        id: executionId, status, startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - started,
        total: typeof summary.total === 'number' ? summary.total : value.steps.length,
        passed: typeof summary.passed === 'number' ? summary.passed : 0,
        failed: typeof summary.failed === 'number' ? summary.failed : value.steps.length,
        message: typeof terminal?.message === 'string' ? terminal.message.slice(0, 2000) : 'Workflow finished',
        events: JSON.parse(JSON.stringify(events.filter(event => ['status', 'assertion', 'error', 'finished'].includes(String(event.type))).slice(0, 150).map(event => {
          if (isRecord(event.data) && typeof event.data.responseBody === 'string' && event.data.responseBody.length > 4_096) {
            return { ...event, data: { ...event.data, responseBody: `${event.data.responseBody.slice(0, 4_096)}\n[TRUNCATED]` } }
          }
          return event
        }))) as StoredRun['events'],
      }
      // Domain records are schema-validated and durable before this route succeeds.
      const durableRun = JSON.parse(JSON.stringify(run)) as StoredRun
      await executions.put(durableRun.id, durableRun)
      const oldRuns = [...executions.entries()].map(([id, item]) => ({ id, startedAt: item.startedAt }))
        .sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(50)
      for (const old of oldRuns) await executions.delete(old.id)
      const { events: storedEvents = [], ...runSummary } = run
      return Response.json({ run: runSummary, events: storedEvents }, { headers: { 'cache-control': 'no-store' } })
    } catch (error) { return jsonError(error instanceof Error ? error.message : 'Workflow execution failed.', 422) }
  }), 'ai-test-studio: API workflow execution')
}
