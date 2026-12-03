import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const storage = vi.hoisted(() => ({
  available: true,
}))

vi.mock('electron', () => ({
  safeStorage: {
    isEncryptionAvailable: () => storage.available,
    encryptString: (value: string) => Buffer.from(value, 'utf8'),
    decryptString: (value: Buffer) => value.toString('utf8'),
  },
}))

import { DesktopStudioAccount } from '../src/studio-account'

const user = {
  id: 'user-test-001',
  email: 'test@example.com',
  displayName: 'Test User',
  emailVerified: false,
}

const session = {
  user,
  accessToken: 'access-token-' + 'a'.repeat(48),
  refreshToken: 'refresh-token-' + 'b'.repeat(48),
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('DesktopStudioAccount', () => {
  let directory: string
  let account: DesktopStudioAccount
  let fetchMock: ReturnType<typeof vi.fn<typeof fetch>>

  async function signIn(): Promise<void> {
    fetchMock.mockResolvedValueOnce(jsonResponse(session))

    const result = await account.authenticate(
      'login',
      user.email,
      'test-password-123',
    )

    expect(result).toEqual({ ok: true, user })
  }

  beforeEach(async () => {
    directory = await mkdtemp(join(tmpdir(), 'studio-account-test-'))
    storage.available = true

    fetchMock = vi.fn<typeof fetch>()
    vi.stubGlobal('fetch', fetchMock)

    account = new DesktopStudioAccount(directory)
  })

  afterEach(async () => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
    storage.available = true
    await rm(directory, { recursive: true, force: true })
  })

  it('stores a valid login session', async () => {
    await signIn()

    const file = await readFile(
      join(directory, 'ai-test-studio-account.bin'),
    )

    expect(file.length).toBeGreaterThan(0)
  })

  it('rejects an invalid login response', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({
      user,
      accessToken: 'short',
      refreshToken: 'short',
    }))

    const result = await account.authenticate(
      'login',
      user.email,
      'test-password-123',
    )

    expect(result).toEqual({
      ok: false,
      reason: 'unavailable',
    })
  })

  it('refreshes an expired access token and stores the rotated session', async () => {
    await signIn()
    fetchMock.mockReset()

    const rotatedSession = {
      user,
      accessToken: 'new-access-' + 'c'.repeat(48),
      refreshToken: 'new-refresh-' + 'd'.repeat(48),
    }

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: 'unauthorized' }, 401))
      .mockResolvedValueOnce(jsonResponse(rotatedSession))

    const result = await account.currentUser()

    expect(result).toEqual(user)

    const stored = await readFile(
      join(directory, 'ai-test-studio-account.bin'),
    )

    expect(stored.toString('utf8')).toContain(rotatedSession.refreshToken)
  })

  it.each([429, 500])(
    'preserves the local session when refresh returns HTTP %s',
    async (status) => {
      await signIn()
      fetchMock.mockReset()

      fetchMock
        .mockResolvedValueOnce(jsonResponse({ error: 'unauthorized' }, 401))
        .mockResolvedValueOnce(jsonResponse({ error: 'temporary failure' }, status))

      const result = await account.currentUser()

      expect(result).toEqual(user)

      await expect(
        readFile(join(directory, 'ai-test-studio-account.bin')),
      ).resolves.toBeInstanceOf(Buffer)
    },
  )

  it('clears the local session when refresh returns 401', async () => {
    await signIn()
    fetchMock.mockReset()

    fetchMock
      .mockResolvedValueOnce(jsonResponse({ error: 'unauthorized' }, 401))
      .mockResolvedValueOnce(jsonResponse({ error: 'invalid refresh token' }, 401))

    const result = await account.currentUser()

    expect(result).toBeNull()

    await expect(
      readFile(join(directory, 'ai-test-studio-account.bin')),
    ).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('preserves the encrypted file while safeStorage is unavailable', async () => {
    await signIn()
    fetchMock.mockReset()

    storage.available = false

    const anotherAccount = new DesktopStudioAccount(directory)

    expect(await anotherAccount.currentUser()).toBeNull()

    await expect(
      readFile(join(directory, 'ai-test-studio-account.bin')),
    ).resolves.toBeInstanceOf(Buffer)

    storage.available = true

    fetchMock.mockResolvedValueOnce(jsonResponse({ user }))

    expect(await anotherAccount.currentUser()).toEqual(user)
  })

  it('signs out without deleting unrelated files', async () => {
    await signIn()

    const unrelatedFile = join(directory, 'model-key-marker.txt')
    await writeFile(unrelatedFile, 'keep-this-file')

    fetchMock.mockReset()
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))

    await account.signOut()

    await expect(
      readFile(join(directory, 'ai-test-studio-account.bin')),
    ).rejects.toMatchObject({ code: 'ENOENT' })

    await expect(readFile(unrelatedFile, 'utf8')).resolves.toBe('keep-this-file')
  })
})
