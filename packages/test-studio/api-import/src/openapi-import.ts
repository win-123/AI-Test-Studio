import type { ApiHeader, ApiQueryParameter, ApiRequestBody, ApiRequestCase, HarImportIssue, HarImportResult } from './types.js'

type RecordValue = Record<string, unknown>
const record = (value: unknown): RecordValue | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? value as RecordValue : undefined
const entries = (value: unknown): Array<[string, unknown]> =>
  record(value) ? Object.entries(value as RecordValue) : []
const text = (value: unknown): string => typeof value === 'string' ? value : ''
const SENSITIVE = /(?:authorization|cookie|api[-_]?key|access[-_]?token|refresh[-_]?token|client[-_]?secret|password|passwd|secret|session(?:id)?)/i
const METHODS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'] as const

function pointer(root: unknown, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined
  return ref.slice(2).split('/').map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'))
    .reduce<unknown>((value, key) => record(value)?.[key], root)
}

function resolve(root: unknown, value: unknown): RecordValue | undefined {
  const object = record(value)
  if (!object) return undefined
  if (typeof object.$ref !== 'string') return object
  const target = record(pointer(root, object.$ref))
  if (!target) return undefined
  const merged: RecordValue = { ...target }
  for (const [key, item] of Object.entries(object)) {
    if (key !== '$ref') merged[key] = item
  }
  return merged
}

function sample(schemaValue: unknown, root: unknown, depth = 0): unknown {
  if (depth > 6) return null
  const schema = resolve(root, schemaValue)
  if (!schema) return undefined
  if (schema.example !== undefined) return schema.example
  if (schema.default !== undefined) return schema.default
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0]
  if (schema.type === 'array') {
    const item = sample(schema.items, root, depth + 1)
    return item === undefined ? [] : [item]
  }
  if (schema.type === 'object' || record(schema.properties)) {
    const result: RecordValue = {}
    for (const [key, property] of entries(schema.properties)) {
      const value = sample(property, root, depth + 1)
      if (value !== undefined) result[key] = value
    }
    return result
  }
  if (schema.type === 'integer' || schema.type === 'number') return 0
  if (schema.type === 'boolean') return false
  if (schema.type === 'string') return schema.format === 'date' ? '2026-01-01' : schema.format === 'date-time' ? '2026-01-01T00:00:00Z' : ''
  return undefined
}

function redactObject(value: unknown): { value: unknown; count: number } {
  if (Array.isArray(value)) {
    let count = 0
    const result = value.map(item => { const redacted = redactObject(item); count += redacted.count; return redacted.value })
    return { value: result, count }
  }
  const object = record(value)
  if (!object) return { value, count: 0 }
  let count = 0
  const result: RecordValue = {}
  for (const [key, item] of Object.entries(object)) {
    if (SENSITIVE.test(key) && item !== undefined && item !== null && item !== '') {
      result[key] = '[REDACTED]'
      count += 1
    } else {
      const nested = redactObject(item)
      result[key] = nested.value
      count += nested.count
    }
  }
  return { value: result, count }
}

function serverUrl(root: unknown, pathItem: RecordValue, operation: RecordValue, warnings: string[]): string {
  const servers = Array.isArray(operation.servers) ? operation.servers : Array.isArray(pathItem.servers) ? pathItem.servers : record(root)?.servers
  const server = Array.isArray(servers) ? record(servers[0]) : undefined
  let url = text(server?.url)
  for (const [name, variable] of entries(server?.variables)) {
    const value = record(variable)
    const defaultValue = text(value?.default)
    if (SENSITIVE.test(name)) {
      warnings.push(`Server variable "${name}" may contain a secret; configure the server URL manually.`)
      return ''
    }
    url = url.replaceAll(`{${name}}`, defaultValue)
  }
  if (!url) return ''
  try { return new URL(url).toString().replace(/\/$/, '') } catch {
    warnings.push('The OpenAPI server URL is relative; configure an environment Base URL before replay.')
    const relativePath = url.replace(/\/$/, '')
    return relativePath.startsWith('/') ? relativePath : `/${relativePath}`
  }
}

function operationParameters(root: unknown, pathItem: RecordValue, operation: RecordValue): RecordValue[] {
  const combined = [...(Array.isArray(pathItem.parameters) ? pathItem.parameters : []), ...(Array.isArray(operation.parameters) ? operation.parameters : [])]
  const merged = new Map<string, RecordValue>()
  for (const raw of combined) {
    const parameter = resolve(root, raw)
    if (!parameter || typeof parameter.name !== 'string') continue
    const key = `${text(parameter.in)}:${parameter.name}`
    merged.set(key, { ...merged.get(key), ...parameter })
  }
  return [...merged.values()]
}

export interface OpenApiImportOptions { redactSensitive?: boolean }
export type OpenApiImportResult = HarImportResult

/** Convert an OpenAPI 3.x JSON document into reviewable API request assets. */
export function importOpenApi(input: unknown, options: OpenApiImportOptions = {}): OpenApiImportResult {
  const root = record(input)
  const version = text(root?.openapi)
  if (!root || !/^3\./.test(version)) {
    return { requests: [], issues: [{ entryIndex: -1, code: 'openapi.version.unsupported', message: 'Expected an OpenAPI 3.x JSON document.' }], summary: { totalEntries: 0, imported: 0, skipped: 0, redactedValues: 0 } }
  }
  const paths = record(root.paths)
  if (!paths) {
    return { requests: [], issues: [{ entryIndex: -1, code: 'openapi.paths.missing', message: 'OpenAPI document has no paths object.' }], summary: { totalEntries: 0, imported: 0, skipped: 0, redactedValues: 0 } }
  }

  const requests: ApiRequestCase[] = []
  const issues: HarImportIssue[] = []
  let redactedValues = 0
  let operationIndex = 0
  for (const [path, rawPathItem] of Object.entries(paths)) {
    const pathItem = resolve(root, rawPathItem)
    if (!pathItem) {
      issues.push({ entryIndex: operationIndex++, code: 'openapi.path.invalid', message: `Path ${path} could not be resolved and was skipped.` })
      continue
    }
    for (const methodName of METHODS) {
      const operation = record(pathItem[methodName])
      if (!operation) continue
      const entryIndex = operationIndex++
      const method = methodName.toUpperCase()
      const warnings: string[] = []
      const headers: ApiHeader[] = []
      const query: ApiQueryParameter[] = []
      const pathParameters = operationParameters(root, pathItem, operation)
      const pathValues = new Map<string, string>()
      for (const parameter of pathParameters) {
        const name = text(parameter.name)
        const location = text(parameter.in)
        const example = parameter.example ?? sample(parameter.schema, root)
        if (example !== undefined && (typeof example === 'object' || example === null)) {
          warnings.push(`Parameter "${name}" requires complex serialization and was left for manual review.`)
          continue
        }
        if (example === undefined) {
          if (parameter.required === true) warnings.push(`Required parameter "${name}" has no example; provide a value before replay.`)
          if (location === 'path') warnings.push(`Path parameter "${name}" needs a value before replay.`)
          continue
        }
        const rawValue = String(example)
        const redact = options.redactSensitive !== false && SENSITIVE.test(name) && rawValue.length > 0
        const value = redact ? '[REDACTED]' : rawValue
        if (redact) redactedValues += 1
        if (location === 'header') headers.push({ name, value, ...(redact ? { redacted: true } : {}) })
        if (location === 'query') query.push({ name, value, ...(redact ? { redacted: true } : {}) })
        if (location === 'path') {
          if (redact) warnings.push(`Path parameter "${name}" needs a reviewed value before replay.`)
          else pathValues.set(name, rawValue)
        }
        if (!['header', 'query', 'path', 'cookie'].includes(location)) warnings.push(`Parameter "${name}" uses unsupported location "${location}".`)
        if (location === 'cookie') warnings.push(`Cookie parameter "${name}" was not imported; configure it as a secure credential.`)
      }
      const urlPath = path.replace(/\{([^}]+)\}/g, (_match, name: string) => {
        const value = pathValues.get(name)
        return value === undefined ? `{${name}}` : encodeURIComponent(value)
      })
      const base = serverUrl(root, pathItem, operation, warnings)
      let url = base ? `${base}${urlPath.startsWith('/') ? urlPath : `/${urlPath}`}` : `${urlPath.startsWith('/') ? urlPath : `/${urlPath}`}`
      if (query.length) {
        const queryString = query.map(parameter => `${encodeURIComponent(parameter.name)}=${encodeURIComponent(parameter.value)}`).join('&')
        url += `${url.includes('?') ? '&' : '?'}${queryString}`
      }
      if (!base) warnings.push('No OpenAPI server URL was defined; configure an environment Base URL before replay.')

      if (Array.isArray(operation.security) || Array.isArray(root.security)) {
        const security = Array.isArray(operation.security) ? operation.security : root.security
        if (Array.isArray(security) && security.length) warnings.push('Authentication is required by the OpenAPI security declaration; configure credentials in the secure vault.')
      }

      let body: ApiRequestBody | undefined
      const requestBody = resolve(root, operation.requestBody)
      const content = record(requestBody?.content)
      const media = entries(content).sort(([a], [b]) => Number(/json/i.test(b)) - Number(/json/i.test(a)))[0]
      if (media) {
        const [mimeType, rawMedia] = media
        const mediaObject = resolve(root, rawMedia)
        const examples = record(mediaObject?.examples)
        const namedExample = examples ? resolve(root, Object.values(examples)[0]) : undefined
        const example = mediaObject?.example ?? namedExample?.value ?? sample(mediaObject?.schema, root)
        if (example !== undefined) {
          const redacted = options.redactSensitive === false ? { value: example, count: 0 } : redactObject(example)
          redactedValues += redacted.count
          const isJson = /json/i.test(mimeType)
          body = { mimeType, text: isJson ? JSON.stringify(redacted.value, null, 2) : String(redacted.value), redacted: redacted.count > 0 }
        } else {
          warnings.push(`Request body (${mimeType}) has no example; add a body before replay.`)
          body = { mimeType, redacted: false }
        }
      }

      const responses = record(operation.responses)
      const success = responses ? Object.entries(responses).find(([status]) => /^2\d\d$/.test(status)) : undefined
      const responseStatus = success ? Number(success[0]) : undefined
      const responseContent = success ? record(resolve(root, success[1])?.content) : undefined
      const responseMime = responseContent ? Object.keys(responseContent)[0] : undefined
      const operationId = text(operation.operationId)
      const summary = text(operation.summary) || text(operation.description).split('\n')[0]
      const name = `${method} ${path}${summary ? ` · ${summary}` : ''}`
      requests.push({
        id: `openapi-${entryIndex + 1}`, name, method, url, headers, query,
        ...(body ? { body } : {}),
        ...(responseStatus ? { expectedResponse: { status: responseStatus, ...(responseMime ? { mimeType: responseMime } : {}) } } : {}),
        source: { format: 'openapi', path, method, ...(operationId ? { operationId } : {}) },
        reviewRequired: warnings.length > 0 || headers.some(item => item.redacted) || query.some(item => item.redacted) || Boolean(body?.redacted),
        warnings,
      })
    }
  }
  return { requests, issues, summary: { totalEntries: operationIndex, imported: requests.length, skipped: operationIndex - requests.length, redactedValues } }
}
