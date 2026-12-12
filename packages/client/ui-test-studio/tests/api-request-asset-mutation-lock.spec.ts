import { describe, expect, it } from 'vitest'
import { createAsyncMutationLock } from '../src/secret-protection.js'

describe('API request asset mutation serialization', () => {
  it('prevents concurrent imports from deriving the same next revision', async () => {
    const withLock = createAsyncMutationLock()
    const history: number[] = [1]
    const entered: number[] = []
    const save = () => withLock(async () => {
      const next = Math.max(...history) + 1
      entered.push(next)
      await Promise.resolve()
      history.push(next)
      return next
    })

    const results = await Promise.all([save(), save(), save()])

    expect(results).toEqual([2, 3, 4])
    expect(entered).toEqual([2, 3, 4])
    expect(history).toEqual([1, 2, 3, 4])
  })

  it('releases the mutation queue after a failed operation', async () => {
    const withLock = createAsyncMutationLock()
    await expect(withLock(async () => { throw new Error('injected failure') })).rejects.toThrow('injected failure')
    await expect(withLock(async () => 'committed')).resolves.toBe('committed')
  })
})
