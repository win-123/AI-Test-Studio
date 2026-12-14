import { describe, expect, it } from 'vitest'
import { resolveNextApiRequestAssetRevision } from '../src/api-request-asset-next-revision.js'

const revision = (version: number) => ({
  projectId: 'project-a', assetId: 'request-a', version,
  snapshot: {
    id: 'request-a', projectId: 'project-a', collectionId: 'collection-a', version,
    createdAt: '2026-12-01T00:00:00.000Z',
    request: { id: 'request-a', method: 'GET', url: `https://example.test/v${version}` },
  },
})

describe('resolveNextApiRequestAssetRevision', () => {
  it('starts at version one for an asset without history', () => {
    expect(resolveNextApiRequestAssetRevision(undefined, [], 'project-a', 'request-a', 'collection-a'))
      .toEqual({ status: 'available', version: 1 })
  })

  it('continues monotonically after the mutable request asset was deleted', () => {
    expect(resolveNextApiRequestAssetRevision(undefined, [revision(1), revision(2)], 'project-a', 'request-a', 'collection-a'))
      .toEqual({ status: 'available', version: 3, createdAt: '2026-12-01T00:00:00.000Z' })
  })

  it('increments a current asset only when its latest history snapshot matches', () => {
    expect(resolveNextApiRequestAssetRevision({
      id: 'request-a', projectId: 'project-a', collectionId: 'collection-a',
      version: 2, createdAt: '2026-12-01T00:00:00.000Z',
    }, [revision(1), revision(2)], 'project-a', 'request-a', 'collection-a'))
      .toEqual({ status: 'available', version: 3, createdAt: '2026-12-01T00:00:00.000Z' })
  })

  it('accepts an optimistic update only when the client version matches current state', () => {
    const current = {
      id: 'request-a', projectId: 'project-a', collectionId: 'collection-a',
      version: 2, createdAt: '2026-12-01T00:00:00.000Z',
    }
    expect(resolveNextApiRequestAssetRevision(current, [revision(1), revision(2)], 'project-a', 'request-a', 'collection-a', 2))
      .toMatchObject({ status: 'available', version: 3 })
    expect(resolveNextApiRequestAssetRevision(current, [revision(1), revision(2)], 'project-a', 'request-a', 'collection-a', 1))
      .toEqual({ status: 'conflict' })
  })

  it('uses expected version zero to guard creation against an asset created after the client loaded', () => {
    expect(resolveNextApiRequestAssetRevision(undefined, [], 'project-a', 'request-a', 'collection-a', 0))
      .toEqual({ status: 'available', version: 1 })
    expect(resolveNextApiRequestAssetRevision(undefined, [revision(1)], 'project-a', 'request-a', 'collection-a', 0))
      .toEqual({ status: 'conflict' })
  })

  it('rejects reuse of a globally keyed asset id from another project history', () => {
    const foreign = { ...revision(1), projectId: 'project-b', snapshot: { ...revision(1).snapshot, projectId: 'project-b' } }
    expect(resolveNextApiRequestAssetRevision(undefined, [foreign], 'project-a', 'request-a', 'collection-a'))
      .toEqual({ status: 'invalid' })
  })

  it('rejects duplicate historical versions', () => {
    expect(resolveNextApiRequestAssetRevision(undefined, [revision(1), revision(1)], 'project-a', 'request-a', 'collection-a'))
      .toEqual({ status: 'ambiguous' })
  })

  it('rejects a current record ahead of immutable history', () => {
    expect(resolveNextApiRequestAssetRevision({
      id: 'request-a', projectId: 'project-a', collectionId: 'collection-a',
      version: 3, createdAt: '2026-12-01T00:00:00.000Z',
    }, [revision(1), revision(2)], 'project-a', 'request-a', 'collection-a'))
      .toEqual({ status: 'missing' })
  })

  it('rejects a snapshot from a different collection', () => {
    const invalid = { ...revision(1), snapshot: { ...revision(1).snapshot, collectionId: 'other' } }
    expect(resolveNextApiRequestAssetRevision(undefined, [invalid], 'project-a', 'request-a', 'collection-a'))
      .toEqual({ status: 'invalid' })
  })

  it('ignores unrelated project records when the asset id is also unrelated', () => {
    const unrelated = { ...revision(8), assetId: 'request-other', snapshot: { ...revision(8).snapshot, id: 'request-other' } }
    expect(resolveNextApiRequestAssetRevision(undefined, [unrelated], 'project-b', 'request-a', 'collection-a'))
      .toEqual({ status: 'available', version: 1 })
  })
})
