/** AI-Test-Studio identity client. Its credentials are isolated from Harness and model-provider credentials. */
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { safeStorage } from 'electron'

import type { StudioAccountUser } from './studio-account-types.ts'
export type { StudioAccountUser, StudioAuthResult } from './studio-account-types.ts'
import type { StudioAuthResult } from './studio-account-types.ts'

interface StoredSession { accessToken: string; refreshToken: string; user: StudioAccountUser }



function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isStudioAccountUser(value: unknown): value is StudioAccountUser {
  if (!isRecord(value)) return false

  return typeof value.id === 'string'
    && value.id.length > 0
    && typeof value.email === 'string'
    && typeof value.displayName === 'string'
    && typeof value.emailVerified === 'boolean'
}

function isStoredSession(value: unknown): value is StoredSession {
  if (!isRecord(value)) return false

  return typeof value.accessToken === 'string'
    && value.accessToken.length >= 40
    && typeof value.refreshToken === 'string'
    && value.refreshToken.length >= 40
    && isStudioAccountUser(value.user)
}





/** Stores only encrypted app-account session tokens; never stores model API keys. */
export class DesktopStudioAccount {
  private readonly file: string
  private session: StoredSession | undefined
  private loaded = false
  private readonly origin: string
  private readonly originValid: boolean

  constructor(userDataPath: string, origin = process.env.DSH_ACCOUNT_SERVICE_URL ?? 'http://127.0.0.1:8787') {
    this.file = join(userDataPath, 'ai-test-studio-account.bin')
    try {
      const parsed = new URL(origin)
      this.originValid = parsed.protocol === 'https:' || (parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(parsed.hostname))
      this.origin = parsed.origin
    } catch { this.originValid = false; this.origin = '' }
  }

  private async load(): Promise<void> {
    if (this.loaded) return
    if (!safeStorage.isEncryptionAvailable()) return

    this.loaded = true

    try {
      const encrypted = await readFile(this.file)
      const value: unknown = JSON.parse(safeStorage.decryptString(encrypted))

      if (isStoredSession(value)) {
        this.session = value
      }
    } catch {
      // A missing or unreadable local session means signed out.
    }
  }

  private async persist(session: StoredSession): Promise<boolean> {
    if (!safeStorage.isEncryptionAvailable()) return false
    const temporary = `${this.file}.tmp`
    try {
      await writeFile(temporary, safeStorage.encryptString(JSON.stringify(session)), { mode: 0o600 })
      await rename(temporary, this.file)
      this.session = session
      this.loaded = true
      return true
    } catch {
      await rm(temporary, { force: true }).catch(() => undefined)
      return false
    }
  }


  private async clearLocalSession(): Promise<void> {
    this.session = undefined
    this.loaded = true
    await rm(this.file, { force: true }).catch(() => undefined)
  }









  async authenticate(
    mode: 'login' | 'register',
    email: string,
    password: string,
    displayName = '',
  ): Promise<StudioAuthResult> {
    if (!this.originValid) return { ok: false, reason: 'unavailable' }

    let response: Response

    try {
      response = await fetch(`${this.origin}/v1/auth/${mode}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(
          mode === 'register'
            ? { email, password, displayName }
            : { email, password },
        ),
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      return { ok: false, reason: 'unavailable' }
    }

    if (response.status === 409) return { ok: false, reason: 'exists' }
    if (response.status === 400) return { ok: false, reason: 'invalid' }
    if (response.status === 401) return { ok: false, reason: 'rejected' }
    if (!response.ok) return { ok: false, reason: 'unavailable' }

    try {
      const body: unknown = await response.json()

      if (!isStoredSession(body)) {
        return { ok: false, reason: 'unavailable' }
      }

      const stored = await this.persist(body)

      if (!stored) {
        await fetch(`${this.origin}/v1/auth/logout`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refreshToken: body.refreshToken }),
          signal: AbortSignal.timeout(5_000),
        }).catch(() => undefined)

        return { ok: false, reason: 'storage' }
      }

      return { ok: true, user: body.user }
    } catch {
      return { ok: false, reason: 'unavailable' }
    }
  }


  async currentUser(): Promise<StudioAccountUser | null> {
    if (!this.originValid) return null

    await this.load()

    if (!this.session) return null

    try {
      const response = await fetch(`${this.origin}/v1/auth/me`, {
        headers: { authorization: `Bearer ${this.session.accessToken}` },
        signal: AbortSignal.timeout(8_000),
      })

      if (response.ok) {
        const body: unknown = await response.json()

        if (isRecord(body) && isStudioAccountUser(body.user)) {
          this.session.user = body.user
          return body.user
        }

        return this.session.user
      }

      if (response.status !== 401) {
        return this.session.user
      }

      const refreshed = await fetch(`${this.origin}/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ refreshToken: this.session.refreshToken }),
        signal: AbortSignal.timeout(8_000),
      })

      // 只有明确的认证失败才清理本地会话。
      if (refreshed.status === 401) {
        await this.clearLocalSession()
        return null
      }

      // 网络错误、限流和服务器错误都保留现有会话。
      if (!refreshed.ok) {
        return this.session.user
      }

      const body: unknown = await refreshed.json()

      if (!isStoredSession(body)) {
        return this.session.user
      }

      if (!await this.persist(body)) {
      // 服务端可能已经轮换 refresh token。
      // 尽可能撤销新 token，避免留下无法使用的会话。
        await fetch(`${this.origin}/v1/auth/logout`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refreshToken: body.refreshToken }),
          signal: AbortSignal.timeout(5_000),
        }).catch(() => undefined)

        await this.clearLocalSession()
        return null
      }

      return body.user
    } catch {
      return this.session?.user ?? null
    }
  }



  async signOut(): Promise<void> {
    await this.load()
    const current = this.session
    this.session = undefined
    await rm(this.file, { force: true }).catch(() => undefined)
    if (current && this.originValid) {
      await fetch(`${this.origin}/v1/auth/logout`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${current.accessToken}` },
        body: JSON.stringify({ refreshToken: current.refreshToken }), signal: AbortSignal.timeout(5_000),
      }).catch(() => undefined)
    }
  }
}
