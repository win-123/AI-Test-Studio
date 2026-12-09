import { describe, expect, it } from 'vitest'
import { containsSecretReference } from '../src/domain-store.js'
import {
  createAsyncMutationLock,
  hasUnavailableSecretReference,
  redactKnownSecretValues,
} from '../src/secret-protection.js'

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

  it('prevents deletion when a save holding the lock persists a nested reference first', async () => {
    const withLock = createAsyncMutationLock()
    const secrets = new Map<string, object>([['secret-1', {}]])
    const environments = new Map<string, unknown>()
    let releaseSave!: () => void
    const saveGate = new Promise<void>(resolve => { releaseSave = resolve })

    const save = withLock(async () => {
      await saveGate
      const variables = { nested: [{ headers: { authorization: { $secret: 'secret-1' } } }] }
      if (hasUnavailableSecretReference(variables, secrets)) return '422'
      environments.set('env-1', { variables })
      return 'saved'
    })
    await Promise.resolve()
    const deletion = withLock(async () => {
      if ([...environments.values()].some(value => containsSecretReference(value, 'secret-1'))) return '409'
      secrets.delete('secret-1')
      return 'deleted'
    })

    releaseSave()
    await expect(save).resolves.toBe('saved')
    await expect(deletion).resolves.toBe('409')
    expect(secrets.has('secret-1')).toBe(true)
  })

  it('rejects a save when deletion holding the lock removes the secret first', async () => {
    const withLock = createAsyncMutationLock()
    const secrets = new Map<string, object>([['secret-1', {}]])
    const environments = new Map<string, unknown>()
    let releaseDelete!: () => void
    const deleteGate = new Promise<void>(resolve => { releaseDelete = resolve })

    const deletion = withLock(async () => {
      await deleteGate
      if ([...environments.values()].some(value => containsSecretReference(value, 'secret-1'))) return '409'
      secrets.delete('secret-1')
      return 'deleted'
    })
    await Promise.resolve()
    const save = withLock(async () => {
      const variables = { credentials: { nested: [{ $secret: 'secret-1' }] } }
      if (hasUnavailableSecretReference(variables, secrets)) return '422'
      environments.set('env-1', { variables })
      return 'saved'
    })

    releaseDelete()
    await expect(deletion).resolves.toBe('deleted')
    await expect(save).resolves.toBe('422')
    expect(environments.size).toBe(0)
    expect(secrets.has('secret-1')).toBe(false)
  })

  it('prevents deleting a secret saved by a UI automation asset first', async () => {
    const withLock = createAsyncMutationLock()
    const secrets = new Map<string, object>([['secret-1', {}]])
    const assets = new Map<string, unknown>()
    const asset = { steps: [{ kind: 'fill', secretRef: 'secret-1' }] }
    const save = withLock(async () => {
      if (hasUnavailableSecretReference(asset, secrets)) return '422'
      assets.set('asset-1', asset)
      return 'saved'
    })
    await expect(save).resolves.toBe('saved')
    const deletion = withLock(async () => {
      if ([...assets.values()].some(value => containsSecretReference(value, 'secret-1'))) return '409'
      secrets.delete('secret-1')
      return 'deleted'
    })
    await expect(deletion).resolves.toBe('409')
    expect(secrets.has('secret-1')).toBe(true)
  })

  it('rejects a UI automation asset save after deletion wins the lock', async () => {
    const withLock = createAsyncMutationLock()
    const secrets = new Map<string, object>([['secret-1', {}]])
    const assets = new Map<string, unknown>()
    const deletion = withLock(async () => {
      secrets.delete('secret-1')
      return 'deleted'
    })
    await expect(deletion).resolves.toBe('deleted')
    const save = withLock(async () => {
      const asset = { steps: [{ kind: 'fill', secretRef: 'secret-1' }] }
      if (hasUnavailableSecretReference(asset, secrets)) return '422'
      assets.set('asset-1', asset)
      return 'saved'
    })
    await expect(save).resolves.toBe('422')
    expect(assets.size).toBe(0)
  })
})

describe('hasUnavailableSecretReference', () => {
  it('finds unavailable references in nested objects and arrays', () => {
    expect(hasUnavailableSecretReference(
      { steps: [{ headers: [{ token: { $secret: 'missing' } }] }] },
      new Map(),
    )).toBe(true)
    expect(hasUnavailableSecretReference(
      { steps: [{ headers: [{ token: { $secret: 'present' } }] }] },
      new Map([['present', {}]]),
    )).toBe(false)
    expect(hasUnavailableSecretReference(
      { steps: [{ secretRef: 'missing' }] },
      new Map(),
    )).toBe(true)
    expect(hasUnavailableSecretReference(
      { steps: [{ secretRef: 'present' }] },
      new Map([['present', {}]]),
    )).toBe(false)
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

  it('does not redact its own placeholder when a secret matches placeholder text', () => {
    expect(redactKnownSecretValues('D', ['D'])).toBe('[REDACTED]')
    expect(redactKnownSecretValues('a.b aXb', ['a.b'])).toBe('[REDACTED] aXb')
  })

  it('redacts exact values in nested serialized response fields', () => {
    const body = JSON.stringify({ data: [{ headers: { authorization: 'sentinel-secret' } }] })
    expect(redactKnownSecretValues(body, ['sentinel-secret'])).not.toContain('sentinel-secret')
  })
})
