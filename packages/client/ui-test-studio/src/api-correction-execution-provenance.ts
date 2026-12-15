export interface ApiCorrectionExecutionProvenance {
  derivedFromFindingId: string
  derivedFromRequestAssetId: string
  derivedFromRequestAssetVersion: number
}

interface CorrectionAssetSource {
  projectId: string
  derivedFromFindingId?: string | undefined
  derivedFromRequestAssetId?: string | undefined
  derivedFromRequestAssetVersion?: number | undefined
}

interface SourceFinding {
  id: string
  projectId: string
  requestAssetId: string
  requestAssetVersion: number
  executionId: string
}

interface ComparisonExecution {
  id: string
  projectId?: string | undefined
}

/**
 * Resolve the immutable source of a correction execution.
 * A correction must point to the exact finding, request revision and execution
 * that produced it; incomplete or cross-project references fail closed.
 */
export function resolveApiCorrectionExecutionProvenance(input: {
  asset: CorrectionAssetSource | undefined
  finding: SourceFinding | undefined
  comparisonExecution: ComparisonExecution | undefined
}): { valid: true; provenance?: ApiCorrectionExecutionProvenance } | { valid: false; reason: 'incomplete-source' | 'missing-source' | 'source-mismatch' | 'missing-comparison' | 'comparison-mismatch' } {
  const { asset, finding, comparisonExecution } = input
  if (!asset) return { valid: true }
  const hasFinding = asset.derivedFromFindingId !== undefined
  const hasRequestId = asset.derivedFromRequestAssetId !== undefined
  const hasRequestVersion = asset.derivedFromRequestAssetVersion !== undefined
  if (!hasFinding && !hasRequestId && !hasRequestVersion) return { valid: true }
  if (!hasFinding || !hasRequestId || !hasRequestVersion) return { valid: false, reason: 'incomplete-source' }
  if (!finding) return { valid: false, reason: 'missing-source' }
  if (finding.id !== asset.derivedFromFindingId || finding.projectId !== asset.projectId
    || finding.requestAssetId !== asset.derivedFromRequestAssetId
    || finding.requestAssetVersion !== asset.derivedFromRequestAssetVersion) {
    return { valid: false, reason: 'source-mismatch' }
  }
  if (!comparisonExecution) return { valid: false, reason: 'missing-comparison' }
  if (comparisonExecution.id !== finding.executionId || comparisonExecution.projectId !== finding.projectId) {
    return { valid: false, reason: 'comparison-mismatch' }
  }
  return {
    valid: true,
    provenance: {
      derivedFromFindingId: finding.id,
      derivedFromRequestAssetId: finding.requestAssetId,
      derivedFromRequestAssetVersion: finding.requestAssetVersion,
    },
  }
}
