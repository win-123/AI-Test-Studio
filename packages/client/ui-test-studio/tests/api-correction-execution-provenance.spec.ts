import { describe, expect, it } from 'vitest'
import { resolveApiCorrectionExecutionProvenance } from '../src/api-correction-execution-provenance.js'

const asset = {
  projectId: 'payments',
  derivedFromFindingId: 'finding-1',
  derivedFromRequestAssetId: 'request-original',
  derivedFromRequestAssetVersion: 4,
}
const finding = {
  id: 'finding-1',
  projectId: 'payments',
  requestAssetId: 'request-original',
  requestAssetVersion: 4,
  executionId: 'run-original',
}
const comparisonExecution = { id: 'run-original', projectId: 'payments' }

describe('resolveApiCorrectionExecutionProvenance', () => {
  it('accepts only the exact source finding, request revision and original execution', () => {
    expect(resolveApiCorrectionExecutionProvenance({ asset, finding, comparisonExecution })).toEqual({
      valid: true,
      provenance: {
        derivedFromFindingId: 'finding-1',
        derivedFromRequestAssetId: 'request-original',
        derivedFromRequestAssetVersion: 4,
      },
    })
  })

  it('allows an ordinary request asset without correction provenance', () => {
    expect(resolveApiCorrectionExecutionProvenance({
      asset: { projectId: 'payments' }, finding: undefined, comparisonExecution: undefined,
    })).toEqual({ valid: true })
  })

  it('rejects partial source metadata', () => {
    expect(resolveApiCorrectionExecutionProvenance({
      asset: { projectId: 'payments', derivedFromFindingId: 'finding-1' },
      finding, comparisonExecution,
    })).toEqual({ valid: false, reason: 'incomplete-source' })
  })

  it('rejects a missing finding and a finding from another project', () => {
    expect(resolveApiCorrectionExecutionProvenance({ asset, finding: undefined, comparisonExecution }))
      .toEqual({ valid: false, reason: 'missing-source' })
    expect(resolveApiCorrectionExecutionProvenance({
      asset, finding: { ...finding, projectId: 'other-project' }, comparisonExecution,
    })).toEqual({ valid: false, reason: 'source-mismatch' })
  })

  it('rejects a different source request ID or historical version', () => {
    expect(resolveApiCorrectionExecutionProvenance({
      asset, finding: { ...finding, requestAssetId: 'other-request' }, comparisonExecution,
    })).toEqual({ valid: false, reason: 'source-mismatch' })
    expect(resolveApiCorrectionExecutionProvenance({
      asset, finding: { ...finding, requestAssetVersion: 5 }, comparisonExecution,
    })).toEqual({ valid: false, reason: 'source-mismatch' })
  })

  it('rejects missing, unrelated and cross-project comparison executions', () => {
    expect(resolveApiCorrectionExecutionProvenance({ asset, finding, comparisonExecution: undefined }))
      .toEqual({ valid: false, reason: 'missing-comparison' })
    expect(resolveApiCorrectionExecutionProvenance({
      asset, finding, comparisonExecution: { id: 'another-run', projectId: 'payments' },
    })).toEqual({ valid: false, reason: 'comparison-mismatch' })
    expect(resolveApiCorrectionExecutionProvenance({
      asset, finding, comparisonExecution: { id: 'run-original', projectId: 'other-project' },
    })).toEqual({ valid: false, reason: 'comparison-mismatch' })
  })
})
