import { describe, expect, it } from 'vitest'
import { resolveApiRequestAssetDeletion } from '../src/api-request-asset-delete.js'

const current = { id: 'request-a', projectId: 'project-a', version: 3 }

describe('resolveApiRequestAssetDeletion', () => {
  it('allows deletion only when the caller observed the current version', () => {
    expect(resolveApiRequestAssetDeletion(current, 'project-a', 'request-a', 3, false))
      .toEqual({ status: 'available', id: 'request-a' })
    expect(resolveApiRequestAssetDeletion(current, 'project-a', 'request-a', 2, false))
      .toEqual({ status: 'conflict' })
  })

  it('rejects missing assets and cross-project deletion', () => {
    expect(resolveApiRequestAssetDeletion(undefined, 'project-a', 'request-a', 3, false))
      .toEqual({ status: 'missing' })
    expect(resolveApiRequestAssetDeletion(current, 'project-b', 'request-a', 3, false))
      .toEqual({ status: 'missing' })
  })

  it('does not delete an asset that is pinned by a saved workflow', () => {
    expect(resolveApiRequestAssetDeletion(current, 'project-a', 'request-a', 3, true))
      .toEqual({ status: 'referenced' })
  })

  it('rejects invalid version tokens', () => {
    expect(resolveApiRequestAssetDeletion(current, 'project-a', 'request-a', 0, false))
      .toEqual({ status: 'invalid' })
    expect(resolveApiRequestAssetDeletion(current, 'project-a', 'request-a', 2.5, false))
      .toEqual({ status: 'invalid' })
  })

  it('does not mutate the current record or its immutable revision metadata', () => {
    const before = structuredClone(current)
    resolveApiRequestAssetDeletion(current, 'project-a', 'request-a', 3, false)
    expect(current).toEqual(before)
  })
})
