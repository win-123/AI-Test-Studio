import { describe, expect, it } from 'vitest'
import { buildApiExecutionStepDiff } from '../src/api-execution-diff.js'

describe('buildApiExecutionStepDiff', () => {
  it('compares the selected failed workflow step with its correction rerun', () => {
    const result = buildApiExecutionStepDiff([
      { type: 'log', data: { requestId: 'login' } },
      { type: 'assertion', data: { requestId: 'login', passed: true, assertions: [{ id: 'status', passed: true, actual: 200, expected: 200 }] } },
      { type: 'assertion', data: { requestId: 'payment', passed: false, actualStatus: 500, durationMs: 40, assertions: [
        { id: 'status', passed: false, actual: 500, expected: 201 },
        { id: 'amount', passed: true, actual: 20, expected: 20 },
      ] } },
    ], [
      { type: 'assertion', data: { requestId: 'payment-correction', passed: true, actualStatus: 201, durationMs: 18, assertions: [
        { id: 'status', passed: true, actual: 201, expected: 201 },
        { id: 'amount', passed: true, actual: 20, expected: 20 },
      ] } },
    ], 1)
    expect(result?.before.requestId).toBe('payment')
    expect(result?.after.requestId).toBe('payment-correction')
    expect(result?.before.actualStatus).toBe(500)
    expect(result?.after.actualStatus).toBe(201)
    expect(result?.assertions).toEqual([
      expect.objectContaining({ id: 'status', changed: true, before: expect.objectContaining({ passed: false }), after: expect.objectContaining({ passed: true }) }),
      expect.objectContaining({ id: 'amount', changed: false }),
    ])
  })

  it('selects a repeated request occurrence by stable step ID instead of event position', () => {
    const result = buildApiExecutionStepDiff([
      { type: 'log', data: { message: 'workflow started' } },
      { type: 'assertion', data: { requestId: 'shared', stepId: 'first-use', passed: true, assertions: [{ id: 'ok', passed: true, actual: 200 }] } },
      { type: 'log', data: { message: 'retry begins' } },
      { type: 'assertion', data: { requestId: 'shared', stepId: 'retry-use', passed: false, assertions: [{ id: 'ok', passed: false, actual: 500 }] } },
    ], [
      { type: 'assertion', data: { requestId: 'correction-draft', passed: true, assertions: [{ id: 'ok', passed: true, actual: 200 }] } },
    ], 0, 'retry-use')
    expect(result?.before).toMatchObject({ requestId: 'shared', stepId: 'retry-use', passed: false })
    expect(result?.after).toMatchObject({ requestId: 'correction-draft', passed: true })
  })

  it('returns no comparison when either execution lacks the requested step', () => {
    expect(buildApiExecutionStepDiff([], [], 0)).toBeUndefined()
    expect(buildApiExecutionStepDiff([{ type: 'assertion', data: { requestId: 'a', passed: false } }], [], 0)).toBeUndefined()
  })
})
