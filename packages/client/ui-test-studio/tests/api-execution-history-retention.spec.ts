import { describe, expect, it } from 'vitest'
import { selectApiExecutionHistoryPruneCandidates } from '../src/api-execution-history-retention.js'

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
