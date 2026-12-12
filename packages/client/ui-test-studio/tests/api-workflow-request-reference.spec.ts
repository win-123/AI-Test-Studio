import { describe, expect, it } from 'vitest'
import { resolveApiWorkflowRequestReference } from '../src/api-workflow-request-reference.js'

describe('resolveApiWorkflowRequestReference', () => {
  it('matches by step identity even when references are not in step order', () => {
    expect(resolveApiWorkflowRequestReference([
      { id: 'request-b', version: 4 },
      { id: 'request-a', version: 2 },
    ], 'request-a')).toEqual({ status: 'available', reference: { id: 'request-a', version: 2 } })
  })

  it('rejects a missing reference rather than falling back to its array index', () => {
    expect(resolveApiWorkflowRequestReference([{ id: 'request-b', version: 1 }], 'request-a'))
      .toEqual({ status: 'missing' })
  })

  it('rejects duplicate references instead of choosing the first one', () => {
    expect(resolveApiWorkflowRequestReference([
      { id: 'request-a', version: 1 },
      { id: 'request-a', version: 2 },
    ], 'request-a')).toEqual({ status: 'ambiguous' })
  })

  it('rejects invalid versions', () => {
    expect(resolveApiWorkflowRequestReference([{ id: 'request-a', version: 0 }], 'request-a'))
      .toEqual({ status: 'invalid' })
  })
})
