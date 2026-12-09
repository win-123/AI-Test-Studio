import { describe, expect, it } from 'vitest'
import { createAsyncMutationLock, redactKnownSecretValues } from '../src/secret-protection.js'

describe('createAsyncMutationLock', () => {
  it('serializes mutations in arrival order and releases after rejection', async () => {
    const withLock = createAsyncMutationLock()
    const events: string[] = []
    let releaseFirst!: () => void
    const gate = new Promise<void>(resolve => { releaseFirst = resolve })
    const first = withLock(async () => {
      events.push('first:start')
      await gate
      events.push('first:end')
    })
    const second = withLock(async () => { events.push('second') })
    await Promise.resolve()
    expect(events).toEqual(['first:start'])
    releaseFirst()
    await Promise.all([first, second])
    expect(events).toEqual(['first:start', 'first:end', 'second'])

    await expect(withLock(async () => { throw new Error('expected') })).rejects.toThrow('expected')
    await expect(withLock(async () => 'recovered')).resolves.toBe('recovered')
  })
})

describe('redactKnownSecretValues', () => {
  it('redacts exact secret values in arbitrary text, longest values first', () => {
    expect(redactKnownSecretValues(
      'authorization=token-prefix and token-prefix-extra',
      ['token-prefix', 'token-prefix-extra'],
    )).toBe('authorization=[REDACTED] and [REDACTED]')
  })

  it('does not alter text when no non-empty secret values are known', () => {
    expect(redactKnownSecretValues('ordinary output', ['', ''])).toBe('ordinary output')
  })
})
