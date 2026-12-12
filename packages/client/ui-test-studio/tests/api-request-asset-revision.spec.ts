import { describe, expect, it } from 'vitest'
import { resolveApiRequestAssetRevision } from '../src/api-request-asset-revision.js'

const snapshot = (version: number, url = `https://example.test/v${version}`) => ({
  id: 'request-a', projectId: 'project-a', version,
  request: { id: 'request-a', method: 'GET', url },
})

describe('resolveApiRequestAssetRevision', () => {
  const revisions = [
    { id: 'history-1', projectId: 'project-a', assetId: 'request-a', version: 1, snapshot: snapshot(1) },
    { id: 'history-2', projectId: 'project-a', assetId: 'request-a', version: 2, snapshot: snapshot(2) },
  ]

  it('resolves the exact historical version rather than the latest revision', () => {
    const result = resolveApiRequestAssetRevision(revisions, 'project-a', 'request-a', 1)
    expect(result.status).toBe('available')
    if (result.status === 'available') expect((result.snapshot.request as { url: string }).url).toBe('https://example.test/v1')
  })

  it('does not fall back when the requested version is missing', () => {
    expect(resolveApiRequestAssetRevision(revisions, 'project-a', 'request-a', 3)).toEqual({ status: 'missing' })
  })

  it('rejects cross-project and cross-asset records', () => {
    expect(resolveApiRequestAssetRevision(revisions, 'project-b', 'request-a', 1)).toEqual({ status: 'missing' })
    expect(resolveApiRequestAssetRevision(revisions, 'project-a', 'request-b', 1)).toEqual({ status: 'missing' })
  })

  it('rejects duplicate exact revisions instead of selecting an arbitrary snapshot', () => {
    expect(resolveApiRequestAssetRevision([...revisions, revisions[0]], 'project-a', 'request-a', 1))
      .toEqual({ status: 'ambiguous' })
  })

  it('rejects snapshots whose embedded identity does not match the history index', () => {
    const invalid = [{ ...revisions[0], snapshot: snapshot(2) }]
    expect(resolveApiRequestAssetRevision(invalid, 'project-a', 'request-a', 1)).toEqual({ status: 'invalid' })
  })

  it('returns a detached snapshot that is not mutated by later store changes', () => {
    const stored = snapshot(1)
    const result = resolveApiRequestAssetRevision([{ ...revisions[0], snapshot: stored }], 'project-a', 'request-a', 1)
    stored.request.url = 'https://example.test/changed'
    expect(result.status).toBe('available')
    if (result.status === 'available') expect((result.snapshot.request as { url: string }).url).toBe('https://example.test/v1')
  })

  it('rejects invalid version selectors', () => {
    expect(resolveApiRequestAssetRevision(revisions, 'project-a', 'request-a', 0)).toEqual({ status: 'invalid' })
  })
})
