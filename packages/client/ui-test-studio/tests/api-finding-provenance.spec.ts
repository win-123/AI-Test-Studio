import { describe, expect, it } from 'vitest'
import { resolveApiWorkflowStepIndex } from '../src/api-finding-provenance.js'

describe('resolveApiWorkflowStepIndex', () => {
  it('resolves an exact workflow request identity', () => {
    expect(resolveApiWorkflowStepIndex([{ id: 'auth' }, { id: 'charge' }], 'charge')).toBe(1)
  })

  it('fails closed for missing or duplicate request identities', () => {
    expect(resolveApiWorkflowStepIndex([{ id: 'auth' }], 'missing')).toBe(-1)
    expect(resolveApiWorkflowStepIndex([{ id: 'charge' }, { id: 'charge' }], 'charge')).toBe(-1)
  })

  it('ignores malformed JSON workflow entries without throwing', () => {
    expect(resolveApiWorkflowStepIndex([null, 'invalid', 42, [], { id: 'charge' }], 'charge')).toBe(4)
    expect(resolveApiWorkflowStepIndex([null, 'invalid', 42, [], { id: 42 }], 'charge')).toBe(-1)
  })
})
