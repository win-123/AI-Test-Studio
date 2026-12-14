import { describe, expect, it } from 'vitest'
import { buildApiRequestAssetRestoreDraft } from '../src/api-request-asset-restore-draft.js'

const source = () => ({
  id: 'request-original',
  projectId: 'project-a',
  collectionId: 'collection-a',
  version: 4,
  name: 'Original request',
  request: {
    id: 'request-original',
    name: 'Original request',
    method: 'POST',
    url: 'https://example.test/orders',
    headers: [{ name: 'content-type', value: 'application/json' }],
    body: { text: '{"item":"book"}' },
  },
})

describe('buildApiRequestAssetRestoreDraft', () => {
  it('creates an independent review-required draft with exact source provenance', () => {
    const original = source()
    const restored = buildApiRequestAssetRestoreDraft(original, 'api-restore-new', '2026-12-14T00:00:00.000Z')

    expect(restored).toMatchObject({
      id: 'api-restore-new',
      projectId: 'project-a',
      collectionId: 'collection-a',
      name: 'Original request（历史恢复草稿）',
      sourceType: 'manual',
      sourceMetadata: { restoredFromAssetId: 'request-original', restoredFromVersion: 4 },
      version: 1,
      createdAt: '2026-12-14T00:00:00.000Z',
      updatedAt: '2026-12-14T00:00:00.000Z',
      request: { id: 'api-restore-new', reviewRequired: true, method: 'POST', url: 'https://example.test/orders' },
    })
    expect(restored?.request).not.toBe(original.request)
    expect(original.request.id).toBe('request-original')
    expect(original.request).not.toHaveProperty('reviewRequired')
  })

  it('does not mutate the immutable source request when building the draft', () => {
    const original = source()
    const before = structuredClone(original)
    buildApiRequestAssetRestoreDraft(original, 'api-restore-another', '2026-12-14T00:00:00.000Z')
    expect(original).toEqual(before)
  })

  it('rejects invalid source versions and reuse of the source asset id', () => {
    expect(buildApiRequestAssetRestoreDraft({ ...source(), version: 0 }, 'api-restore-new', 'now')).toBeUndefined()
    expect(buildApiRequestAssetRestoreDraft(source(), 'request-original', 'now')).toBeUndefined()
  })
})
