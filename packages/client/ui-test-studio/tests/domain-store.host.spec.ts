import { describe, expect, it } from 'vitest'
import { environmentRecordSchema, executionRecordSchema, secretMetadataSchema } from '../src/domain-store.js'

describe('AI Test Studio durable records', () => {
  it('accepts environment values and secret references without storing secret material', () => {
    expect(environmentRecordSchema.safeParse({
      id: 'dev', name: 'Development', baseUrl: 'https://api.example.com',
      variables: { tenant: 'demo', apiToken: { $secret: 's-token-1' } }, updatedAt: new Date(0).toISOString(),
    }).success).toBe(true)
    expect(environmentRecordSchema.safeParse({
      id: 'dev', name: 'Development', baseUrl: '', variables: { apiToken: { $secret: '../outside' } }, updatedAt: new Date(0).toISOString(),
    }).success).toBe(false)
  })

  it('stores secret metadata only, never a value field', () => {
    expect(secretMetadataSchema.safeParse({ id: 's-token-1', name: 'API Token', updatedAt: new Date(0).toISOString() }).success).toBe(true)
    expect(secretMetadataSchema.safeParse({ id: 's-token-1', name: 'API Token', value: 'plaintext', updatedAt: new Date(0).toISOString() }).success).toBe(false)
  })

  it('bounds persisted execution event volume and validates summary fields', () => {
    const base = { id: 'run-1', status: 'passed', startedAt: new Date(0).toISOString(), finishedAt: new Date(1).toISOString(), durationMs: 1, total: 1, passed: 1, failed: 0, message: '1/1 passed' }
    expect(executionRecordSchema.safeParse({ ...base, events: [{ type: 'finished' }] }).success).toBe(true)
    expect(executionRecordSchema.safeParse({ ...base, events: Array.from({ length: 151 }, () => ({ type: 'log' })) }).success).toBe(false)
  })
})
