import { describe, expect, it } from 'vitest'
import { buildApiWorkflowRequestAssetReferences, resolveApiWorkflowRequestReference, resolveApiWorkflowRequestReferencesForSteps } from '../src/api-workflow-request-reference.js'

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

  it('creates one pinned reference for repeated workflow steps using the same restored request draft', () => {
    expect(buildApiWorkflowRequestAssetReferences([
      { id: 'restored-a' },
      { id: 'restored-b' },
      { id: 'restored-a' },
      { id: 'restored-a' },
    ], () => 1)).toEqual([
      { id: 'restored-a', version: 1 },
      { id: 'restored-b', version: 1 },
    ])
  })

  it('rejects invalid versions and conflicting versions for one request identity', () => {
    expect(() => buildApiWorkflowRequestAssetReferences([{ id: 'request-a' }], () => 0))
      .toThrow('positive integers')
    let calls = 0
    expect(() => buildApiWorkflowRequestAssetReferences([
      { id: 'request-a' },
      { id: 'request-a' },
    ], () => ++calls)).toThrow('multiple versions')
  })

  it('accepts restored workflows whose repeated steps share one pinned request reference', () => {
    expect(resolveApiWorkflowRequestReferencesForSteps([
      { id: 'restored-a', version: 1 },
      { id: 'restored-b', version: 1 },
    ], [
      { id: 'restored-a' },
      { id: 'restored-b' },
      { id: 'restored-a' },
    ])).toEqual({
      status: 'available',
      references: [
        { id: 'restored-a', version: 1 },
        { id: 'restored-b', version: 1 },
      ],
    })
  })

  it('round-trips restored request drafts through save references and execution validation', () => {
    const restoredSteps = [
      { id: 'restored-a' },
      { id: 'restored-b' },
      { id: 'restored-a' },
    ]
    const savedReferences = buildApiWorkflowRequestAssetReferences(restoredSteps, () => 1)
    expect(resolveApiWorkflowRequestReferencesForSteps(savedReferences, restoredSteps)).toEqual({
      status: 'available',
      references: [
        { id: 'restored-a', version: 1 },
        { id: 'restored-b', version: 1 },
      ],
    })
  })

  it('rejects orphaned references and steps without an exact pinned revision', () => {
    expect(resolveApiWorkflowRequestReferencesForSteps([
      { id: 'request-a', version: 1 },
      { id: 'orphan', version: 2 },
    ], [{ id: 'request-a' }])).toEqual({ status: 'invalid' })
    expect(resolveApiWorkflowRequestReferencesForSteps([
      { id: 'request-a', version: 1 },
    ], [{ id: 'request-a' }, { id: 'missing' }])).toEqual({ status: 'missing' })
  })

  it('rejects duplicate reference identities before execution', () => {
    expect(resolveApiWorkflowRequestReferencesForSteps([
      { id: 'request-a', version: 1 },
      { id: 'request-a', version: 1 },
    ], [{ id: 'request-a' }])).toEqual({ status: 'ambiguous' })
  })

  it('rejects invalid versions', () => {
    expect(resolveApiWorkflowRequestReference([{ id: 'request-a', version: 0 }], 'request-a'))
      .toEqual({ status: 'invalid' })
  })
})
