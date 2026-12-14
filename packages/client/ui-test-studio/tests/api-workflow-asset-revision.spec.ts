import { describe, expect, it } from 'vitest'
import { resolveNextApiWorkflowRevision } from '../src/api-workflow-asset-revision.js'

const revision = (version: number) => ({
  projectId: 'project-a',
  assetId: 'workflow-a',
  version,
  snapshot: {
    id: 'workflow-a', projectId: 'project-a', version,
    createdAt: '2026-12-01T00:00:00.000Z',
  },
})

describe('resolveNextApiWorkflowRevision', () => {
  it('starts at version one when the workflow has no history', () => {
    expect(resolveNextApiWorkflowRevision(undefined, [], 'project-a', 'workflow-a', 0))
      .toEqual({ status: 'available', version: 1 })
  })

  it('continues from immutable history after the current workflow was deleted', () => {
    expect(resolveNextApiWorkflowRevision(undefined, [revision(1), revision(2)], 'project-a', 'workflow-a', 0))
      .toEqual({ status: 'available', version: 3, createdAt: '2026-12-01T00:00:00.000Z' })
  })

  it('increments a current workflow only when its current version has a matching history snapshot', () => {
    expect(resolveNextApiWorkflowRevision({
      id: 'workflow-a', projectId: 'project-a', version: 2, createdAt: '2026-12-01T00:00:00.000Z',
    }, [revision(1), revision(2)], 'project-a', 'workflow-a', 2))
      .toEqual({ status: 'available', version: 3, createdAt: '2026-12-01T00:00:00.000Z' })
  })

  it('rejects duplicate historical versions rather than reusing an ambiguous revision', () => {
    expect(resolveNextApiWorkflowRevision(undefined, [revision(1), revision(1)], 'project-a', 'workflow-a', 0))
      .toEqual({ status: 'ambiguous' })
  })

  it('rejects a current record that is ahead of or detached from immutable history', () => {
    expect(resolveNextApiWorkflowRevision({
      id: 'workflow-a', projectId: 'project-a', version: 3, createdAt: '2026-12-01T00:00:00.000Z',
    }, [revision(1), revision(2)], 'project-a', 'workflow-a', 3))
      .toEqual({ status: 'missing' })
  })

  it('rejects snapshots whose identity does not match their history index', () => {
    expect(resolveNextApiWorkflowRevision(undefined, [{
      ...revision(2),
      snapshot: { ...revision(2).snapshot, id: 'another-workflow' },
    }], 'project-a', 'workflow-a', 0)).toEqual({ status: 'invalid' })
  })

  it('does not use history from another project or asset', () => {
    expect(resolveNextApiWorkflowRevision(undefined, [revision(4)], 'project-b', 'workflow-a', 0))
      .toEqual({ status: 'available', version: 1 })
  })
  it('rejects a stale workflow editor before assigning a new revision', () => {
    expect(resolveNextApiWorkflowRevision({
      id: 'workflow-a', projectId: 'project-a', version: 3, createdAt: '2026-12-01T00:00:00.000Z',
    }, [revision(1), revision(2), revision(3)], 'project-a', 'workflow-a', 2))
      .toEqual({ status: 'conflict' })
  })

  it('requires create-only version zero when no current workflow exists', () => {
    expect(resolveNextApiWorkflowRevision(undefined, [], 'project-a', 'workflow-a', 1))
      .toEqual({ status: 'conflict' })
  })

  it('rejects negative and fractional expected versions', () => {
    expect(resolveNextApiWorkflowRevision(undefined, [], 'project-a', 'workflow-a', -1))
      .toEqual({ status: 'invalid' })
    expect(resolveNextApiWorkflowRevision(undefined, [], 'project-a', 'workflow-a', 0.5))
      .toEqual({ status: 'invalid' })
  })

})
