import { describe, expect, it } from 'vitest'
import { createAsyncMutationLock } from '../src/secret-protection.js'

describe('API history restore mutation coordination', () => {
  it('serializes a restore commit behind an in-flight request asset mutation', async () => {
    const lock = createAsyncMutationLock()
    const events: string[] = []
    let releaseFirst!: () => void
    const firstGate = new Promise<void>(resolve => { releaseFirst = resolve })
    const first = lock(async () => {
      events.push('request-mutation-start')
      await firstGate
      events.push('request-mutation-end')
    })
    const second = lock(async () => { events.push('workflow-restore-commit') })

    await Promise.resolve()
    expect(events).toEqual(['request-mutation-start'])
    releaseFirst()
    await Promise.all([first, second])
    expect(events).toEqual([
      'request-mutation-start',
      'request-mutation-end',
      'workflow-restore-commit',
    ])
  })

  it('releases the lock after a failed restore so later mutations can proceed', async () => {
    const lock = createAsyncMutationLock()
    await expect(lock(async () => { throw new Error('injected restore failure') }))
      .rejects.toThrow('injected restore failure')
    await expect(lock(async () => 'next mutation')).resolves.toBe('next mutation')
  })
})
