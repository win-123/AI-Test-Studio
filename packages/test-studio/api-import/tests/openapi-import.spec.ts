import { describe, expect, it } from 'vitest'
import { importOpenApi } from '../src/index.js'

describe('importOpenApi', () => {
  it('imports paths, parameters, JSON examples and response expectations', () => {
    const result = importOpenApi({
      openapi: '3.0.3',
      servers: [{ url: 'https://api.example.test/v1' }],
      paths: {
        '/users/{userId}': {
          parameters: [{ name: 'userId', in: 'path', required: true, schema: { type: 'integer', example: 42 } }],
          get: {
            operationId: 'getUser',
            summary: 'Get user',
            parameters: [{ name: 'verbose', in: 'query', schema: { type: 'boolean', example: true } }],
            responses: { '200': { description: 'OK', content: { 'application/json': {} } } },
          },
          post: {
            requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string', example: 'Ada' } } } } } },
            responses: { '201': { description: 'Created' } },
          },
        },
      },
    })

    expect(result.summary).toMatchObject({ totalEntries: 2, imported: 2, skipped: 0 })
    expect(result.requests[0]).toMatchObject({
      method: 'GET',
      url: 'https://api.example.test/v1/users/42?verbose=true',
      query: [{ name: 'verbose', value: 'true' }],
      source: { format: 'openapi', path: '/users/{userId}', method: 'get', operationId: 'getUser' },
      expectedResponse: { status: 200, mimeType: 'application/json' },
    })
    expect(result.requests[1]!.body?.text).toContain('"name": "Ada"')
  })

  it('preserves relative server paths for environment Base URL resolution', () => {
    const result = importOpenApi({
      openapi: '3.0.0',
      servers: [{ url: '/gateway/v1' }],
      paths: { '/payments': { get: { responses: { '200': { description: 'OK' } } } } },
    })
    expect(result.requests[0]!.url).toBe('/gateway/v1/payments')
    expect(result.requests[0]!.warnings).toContain('The OpenAPI server URL is relative; configure an environment Base URL before replay.')
  })

  it('redacts sensitive examples and flags authentication for secure setup', () => {
    const result = importOpenApi({
      openapi: '3.1.0',
      paths: {
        '/login': {
          post: {
            security: [{ bearerAuth: [] }],
            requestBody: { content: { 'application/json': { example: { username: 'ada', password: 'secret-value' } } } },
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    })

    expect(result.summary.redactedValues).toBe(1)
    expect(result.requests[0]!.body?.text).not.toContain('secret-value')
    expect(result.requests[0]!.warnings).toContain('Authentication is required by the OpenAPI security declaration; configure credentials in the secure vault.')
    expect(result.requests[0]!.reviewRequired).toBe(true)
  })

  it('does not place sensitive path examples or server variables into imported URLs', () => {
    const result = importOpenApi({
      openapi: '3.0.0',
      servers: [{ url: 'https://{tenant}.example.test', variables: { tenant: { default: 'private-token' } } }],
      paths: {
        '/sessions/{access_token}': {
          parameters: [{ name: 'access_token', in: 'path', schema: { type: 'string', example: 'path-secret' } }],
          get: { responses: { '200': { description: 'OK' } } },
        },
      },
    })

    expect(result.requests[0]!.url).not.toContain('private-token')
    expect(result.requests[0]!.url).not.toContain('path-secret')
    expect(result.requests[0]!.reviewRequired).toBe(true)
    expect(result.requests[0]!.warnings.length).toBeGreaterThan(0)
  })

  it('leaves complex parameter serialization for manual review', () => {
    const result = importOpenApi({
      openapi: '3.0.0',
      servers: [{ url: 'https://api.example.test' }],
      paths: {
        '/search': {
          get: {
            parameters: [{ name: 'filters', in: 'query', schema: { type: 'array', items: { type: 'string' } } }],
            responses: { '200': { description: 'OK' } },
          },
        },
      },
    })
    expect(result.requests[0]!.url).toBe('https://api.example.test/search')
    expect(result.requests[0]!.warnings.some(item => item.includes('complex serialization'))).toBe(true)
    expect(result.requests[0]!.reviewRequired).toBe(true)
  })

  it('rejects unsupported documents with a structured issue', () => {
    const result = importOpenApi({ swagger: '2.0', paths: {} })
    expect(result.requests).toEqual([])
    expect(result.issues[0]?.code).toBe('openapi.version.unsupported')
  })

  it('resolves local schema references', () => {
    const result = importOpenApi({
      openapi: '3.0.0',
      servers: [{ url: 'https://api.example.test' }],
      paths: { '/items': { post: { requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Item' } } } }, responses: {} } } },
      components: { schemas: { Item: { type: 'object', properties: { id: { type: 'integer', example: 7 } } } } },
    })
    expect(result.requests[0]!.body?.text).toContain('"id": 7')
  })
})
