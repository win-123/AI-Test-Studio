import { describe, expect, it } from 'vitest'
import { paginateApiExecutionHistory, selectApiExecutionHistoryPruneCandidates } from '../src/api-execution-history-retention.js'

const records = [
  { id: 'run-a', startedAt: '2026-12-01T10:00:00.000Z' },
  { id: 'run-b', startedAt: '2026-12-02T10:00:00.000Z' },
  { id: 'run-c', startedAt: '2026-12-03T10:00:00.000Z' },
]

describe('selectApiExecutionHistoryPruneCandidates', () => {
  it('never prunes history unless retention is explicitly enabled', () => {
    expect(selectApiExecutionHistoryPruneCandidates(records, { enabled: false, maxRecords: 2 })).toEqual([])
  })

  it('keeps the newest records and orders equal timestamps deterministically', () => {
    expect(selectApiExecutionHistoryPruneCandidates([
      ...records,
      { id: 'run-d', startedAt: '2026-12-03T10:00:00.000Z' },
    ], { enabled: true, maxRecords: 2 })).toEqual(['run-b', 'run-a'])
  })

  it('preserves executions referenced by findings or comparison runs', () => {
    expect(selectApiExecutionHistoryPruneCandidates(records, {
      enabled: true,
      maxRecords: 1,
      protectedIds: new Set(['run-a', 'run-b']),
    })).toEqual([])
  })

  it('rejects invalid retention limits without deleting records', () => {
    expect(selectApiExecutionHistoryPruneCandidates(records, { enabled: true, maxRecords: 0 })).toEqual([])
    expect(selectApiExecutionHistoryPruneCandidates(records, { enabled: true, maxRecords: 1.5 })).toEqual([])
  })
})

describe('paginateApiExecutionHistory', () => {
  it('returns stable newest-first pages with a keyset cursor', () => {
    const first = paginateApiExecutionHistory(records, { limit: 2 })
    expect(first?.items).toEqual([records[2], records[1]])
    expect(first?.hasMore).toBe(true)
    expect(JSON.parse(decodeURIComponent(first!.nextCursor!))).toEqual({
      startedAt: records[1].startedAt, id: 'run-b',
    })
    expect(paginateApiExecutionHistory(records, { limit: 2, cursor: first?.nextCursor }))
      .toEqual({ items: [records[0]], hasMore: false })
  })

  it('rejects invalid limits and unknown cursors', () => {
    expect(paginateApiExecutionHistory(records, { limit: 0 })).toBeUndefined()
    expect(paginateApiExecutionHistory(records, { limit: 101 })).toBeUndefined()
    expect(paginateApiExecutionHistory(records, { limit: 2, cursor: 'missing' })).toBeUndefined()
    expect(paginateApiExecutionHistory(records, { limit: 2, cursor: '%7Bbad-json' })).toBeUndefined()
    expect(paginateApiExecutionHistory(records, { limit: 2, cursor: encodeURIComponent(JSON.stringify({ id: 'run-a' })) })).toBeUndefined()
    expect(paginateApiExecutionHistory(records, { limit: 2, cursor: encodeURIComponent(JSON.stringify({ id: '', startedAt: records[0].startedAt })) })).toBeUndefined()
    expect(paginateApiExecutionHistory(records, { limit: 2, cursor: encodeURIComponent(JSON.stringify({ id: 'run-a', startedAt: 'not-a-date' })) })).toBeUndefined()
  })

  it('continues after the cursor when newer history is inserted or the cursor row is deleted', () => {
    const first = paginateApiExecutionHistory(records, { limit: 2 })
    const cursor = first?.nextCursor
    const changedRecords = [
      ...records.filter(record => record.id !== 'run-b'),
      { id: 'run-new', startedAt: '2026-12-04T10:00:00.000Z' },
    ]
    expect(paginateApiExecutionHistory(changedRecords, { limit: 2, cursor }))
      .toEqual({ items: [records[0]], hasMore: false })
  })

  it('keeps equal-timestamp records on exactly one page boundary', () => {
    const tied = [
      { id: 'a', startedAt: '2026-12-03T10:00:00.000Z' },
      { id: 'b', startedAt: '2026-12-03T10:00:00.000Z' },
      { id: 'c', startedAt: '2026-12-03T10:00:00.000Z' },
    ]
    const first = paginateApiExecutionHistory(tied, { limit: 2 })
    const second = paginateApiExecutionHistory(tied, { limit: 2, cursor: first?.nextCursor })
    expect(first?.items.map(item => item.id)).toEqual(['c', 'b'])
    expect(second?.items.map(item => item.id)).toEqual(['a'])
  })
})
