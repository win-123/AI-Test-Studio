export interface ApiExecutionHistoryRevisionRecord {
  projectId: string
  assetId: string
  version: number
  snapshot: unknown
}
export interface ApiExecutionHistoryRunIdentity {
  projectId?: string | undefined
  apiAssetId?: string | undefined
  apiAssetVersion?: number | undefined
  apiWorkflowAssetId?: string | undefined
  apiWorkflowAssetVersion?: number | undefined
}
export type ApiExecutionHistorySnapshotResolution =
  | { status: 'available'; workflowSnapshot?: Record<string, unknown>; requestAssetSnapshots: Record<string, { version: number; snapshot: unknown }> }
  | { status: 'missing' | 'ambiguous' | 'invalid' }

/** Resolve every revision pinned by a persisted run, scoped to its project. */
export function resolveApiExecutionHistorySnapshots(
  run: ApiExecutionHistoryRunIdentity,
  workflowRevisions: readonly ApiExecutionHistoryRevisionRecord[],
  requestRevisions: readonly ApiExecutionHistoryRevisionRecord[],
): ApiExecutionHistorySnapshotResolution {
  const hasPinnedReferences = run.apiWorkflowAssetId !== undefined || run.apiAssetId !== undefined
  if (!run.projectId) return hasPinnedReferences ? { status: 'invalid' } : { status: 'available', requestAssetSnapshots: {} }
  let workflowSnapshot: Record<string, unknown> | undefined
  if (run.apiWorkflowAssetId !== undefined) {
    if (typeof run.apiWorkflowAssetVersion !== 'number' || !Number.isInteger(run.apiWorkflowAssetVersion) || run.apiWorkflowAssetVersion < 1) return { status: 'invalid' }
    const matches = workflowRevisions.filter(item => item.projectId === run.projectId
      && item.assetId === run.apiWorkflowAssetId && item.version === run.apiWorkflowAssetVersion)
    if (!matches.length) return { status: 'missing' }
    if (matches.length !== 1) return { status: 'ambiguous' }
    const match = matches[0]
    if (!match || !match.snapshot || typeof match.snapshot !== 'object' || Array.isArray(match.snapshot)) return { status: 'invalid' }
    const candidate = match.snapshot as Record<string, unknown>
    if (candidate.id !== run.apiWorkflowAssetId || candidate.projectId !== run.projectId || candidate.version !== run.apiWorkflowAssetVersion) return { status: 'invalid' }
    workflowSnapshot = structuredClone(candidate)
  }
  if (!workflowSnapshot && run.apiAssetId !== undefined
    && (typeof run.apiAssetVersion !== 'number' || !Number.isInteger(run.apiAssetVersion) || run.apiAssetVersion < 1)) {
    return { status: 'invalid' }
  }
  const refs = workflowSnapshot
    ? Array.isArray(workflowSnapshot.requestAssetRefs) ? workflowSnapshot.requestAssetRefs : []
    : run.apiAssetId ? [{ id: run.apiAssetId, version: run.apiAssetVersion }] : []
  if (workflowSnapshot && !Array.isArray(workflowSnapshot.requestAssetRefs)) return { status: 'invalid' }
  const requestAssetSnapshots: Record<string, { version: number; snapshot: unknown }> = {}
  for (const ref of refs) {
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)) return { status: 'invalid' }
    const item = ref as Record<string, unknown>
    if (typeof item.id !== 'string' || !item.id || typeof item.version !== 'number' || !Number.isInteger(item.version) || item.version < 1) return { status: 'invalid' }
    const previous = requestAssetSnapshots[item.id]
    if (previous) {
      if (previous.version !== item.version) return { status: 'ambiguous' }
      continue
    }
    const matches = requestRevisions.filter(record => record.projectId === run.projectId
      && record.assetId === item.id && record.version === item.version)
    if (!matches.length) return { status: 'missing' }
    if (matches.length !== 1) return { status: 'ambiguous' }
    const match = matches[0]
    if (!match || !match.snapshot || typeof match.snapshot !== 'object' || Array.isArray(match.snapshot)) return { status: 'invalid' }
    const snapshot = match.snapshot as Record<string, unknown>
    if (snapshot.id !== item.id || snapshot.projectId !== run.projectId || snapshot.version !== item.version) return { status: 'invalid' }
    requestAssetSnapshots[item.id] = { version: item.version, snapshot: structuredClone(snapshot) }
  }
  return { status: 'available', ...(workflowSnapshot ? { workflowSnapshot } : {}), requestAssetSnapshots }
}


const EXECUTION_HISTORY_SNAPSHOT_MAX_BYTES = 512 * 1024
const SENSITIVE_SNAPSHOT_FIELD = /(authorization|proxy-authorization|cookie|token|api[_-]?key|client[_-]?secret|password|passwd|secret|session[_-]?id)/i

/** Return a detached, bounded snapshot with credential-bearing fields removed. */
export function sanitizeApiExecutionHistorySnapshot<T>(
  value: T,
  knownSecrets: Iterable<string> = [],
): T | undefined {
  const secrets = [...knownSecrets].filter(secret => secret.length > 0).sort((a, b) => b.length - a.length)
  const redactString = (value: string): string => secrets.reduce((text, secret) => text.split(secret).join('[REDACTED]'), value)
    .replace(/([?&](?:access_token|refresh_token|api[_-]?key|token|password|secret)=)[^&#]*/ig, '$1[REDACTED]')
    .replace(/\\b(?:bearer|basic)\\s+[A-Za-z0-9._~+\\/-]+=*/ig, '[REDACTED]')
  const redact = (item: unknown): unknown => {
    if (Array.isArray(item)) return item.map(redact)
    if (!item || typeof item !== 'object') {
      if (typeof item !== 'string') return item
      return redactString(item)
    }
    const output: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(item)) {
      output[key] = SENSITIVE_SNAPSHOT_FIELD.test(key) ? '[REDACTED]' : redact(child)
    }
    return output
  }
  const snapshot = redact(value) as T
  let serialized: string
  try { serialized = JSON.stringify(snapshot) } catch { return undefined }
  if (typeof serialized !== 'string' || new TextEncoder().encode(serialized).byteLength > EXECUTION_HISTORY_SNAPSHOT_MAX_BYTES) return undefined
  return JSON.parse(serialized) as T
}
