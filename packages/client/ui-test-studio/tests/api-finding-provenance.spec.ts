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

  it('resolves repeated request assets by stable step identity', () => {
    const steps = [{ id: 'shared-request', stepId: 'first-use' }, { id: 'shared-request', stepId: 'retry-use' }];
    expect(resolveApiWorkflowStepIndex(steps, 'shared-request', 'first-use')).toBe(0);
    expect(resolveApiWorkflowStepIndex(steps, 'shared-request', 'retry-use')).toBe(1);
    expect(resolveApiWorkflowStepIndex(steps, 'shared-request', 'missing-use')).toBe(-1);
  });

  it('resolves a unique legacy step inside a mixed-version workflow', () => {
    const steps = [{ id: 'legacy-only' }, { id: 'new-step', stepId: 'new-step-id' }];
    expect(resolveApiWorkflowStepIndex(steps, 'legacy-only', 'legacy-only')).toBe(0);
    expect(resolveApiWorkflowStepIndex(steps, 'new-step', 'wrong-step-id')).toBe(-1);
  })

  it('falls back to unique request IDs for legacy workflow snapshots without step IDs', () => {
    expect(resolveApiWorkflowStepIndex([{ id: 'legacy-request' }], 'legacy-request', 'legacy-request')).toBe(0);
  })

  it('ignores malformed JSON workflow entries without throwing', () => {
    expect(resolveApiWorkflowStepIndex([null, 'invalid', 42, [], { id: 'charge' }], 'charge')).toBe(4)
    expect(resolveApiWorkflowStepIndex([null, 'invalid', 42, [], { id: 42 }], 'charge')).toBe(-1)
  })
})
