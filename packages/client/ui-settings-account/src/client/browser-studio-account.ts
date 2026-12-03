/** Browser-side AI-Test-Studio identity bridge. Model credentials are never read or modified here. */
import type { StudioAccountBridge, StudioAccountUser, StudioAuthResult } from './studio-account-types.ts'

interface StoredSession {
  accessToken: string
  refreshToken: string
  user: StudioAccountUser
}

const STORAGE_KEY = 'ai-test-studio.account-session.v1'
const DEFAULT_ORIGIN = 'http://127.0.0.1:8787'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isUser(value: unknown): value is StudioAccountUser {
  return isRecord(value)
    && typeof value.id === 'string' && value.id.length > 0
    && typeof value.email === 'string'
    && typeof value.displayName === 'string'
    && typeof value.emailVerified === 'boolean'
}

function isSession(value: unknown): value is StoredSession {
  return isRecord(value)
    && typeof value.accessToken === 'string' && value.accessToken.length >= 40
    && typeof value.refreshToken === 'string' && value.refreshToken.length >= 40
    && isUser(value.user)
}

function serviceOrigin(): string | undefined {
  const configured = document.querySelector<HTMLMetaElement>('meta[name="ai-test-studio-account-service"]')?.content.trim()
  const value = configured && !configured.startsWith('%VITE_') ? configured : DEFAULT_ORIGIN
  try {
    const parsed = new URL(value)
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname))) return undefined
    return parsed.origin
  } catch { return undefined }
}

function readSession(): StoredSession | undefined {
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (raw === null) return undefined
    const value: unknown = JSON.parse(raw)
    return isSession(value) ? value : undefined
  } catch { return undefined }
}

function writeSession(value: StoredSession): boolean {
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(value))
    return true
  } catch { return false }
}

function clearSession(): void {
  try { window.sessionStorage.removeItem(STORAGE_KEY) } catch { /* storage may be disabled */ }
}

/** Install a tab-scoped browser session bridge for the Web settings UI. */
export function installBrowserStudioAccountBridge(): void {
  if ('dshDesktop' in globalThis || window.dshStudioAccount !== undefined) return

  const origin = serviceOrigin()
  const bridge: StudioAccountBridge = {
    async authenticate(mode: 'login' | 'register', email: string, password: string, displayName = ''): Promise<StudioAuthResult> {
      if (origin === undefined) return { ok: false, reason: 'unavailable' }
      let response: Response
      try {
        response = await fetch(`${origin}/v1/auth/${mode}`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify(mode === 'register' ? { email, password, displayName } : { email, password }),
        })
      } catch { return { ok: false, reason: 'unavailable' } }
      if (response.status === 409) return { ok: false, reason: 'exists' }
      if (response.status === 400) return { ok: false, reason: 'invalid' }
      if (response.status === 401) return { ok: false, reason: 'rejected' }
      if (!response.ok) return { ok: false, reason: 'unavailable' }
      try {
        const body: unknown = await response.json()
        if (!isSession(body)) return { ok: false, reason: 'unavailable' }
        if (!writeSession(body)) {
          await fetch(`${origin}/v1/auth/logout`, {
            method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${body.accessToken}` },
            body: JSON.stringify({ refreshToken: body.refreshToken }),
          }).catch(() => undefined)
          return { ok: false, reason: 'storage' }
        }
        return { ok: true, user: body.user }
      } catch { return { ok: false, reason: 'unavailable' } }
    },

    async currentUser(): Promise<StudioAccountUser | null> {
      if (origin === undefined) return null
      const session = readSession()
      if (session === undefined) return null
      try {
        const response = await fetch(`${origin}/v1/auth/me`, { headers: { authorization: `Bearer ${session.accessToken}` } })
        if (response.ok) {
          const body: unknown = await response.json()
          if (isRecord(body) && isUser(body.user)) {
            const updated = { ...session, user: body.user }
            writeSession(updated)
            return body.user
          }
          return session.user
        }
        if (response.status !== 401) return session.user
        const refreshed = await fetch(`${origin}/v1/auth/refresh`, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ refreshToken: session.refreshToken }),
        })
        if (refreshed.status === 401) { clearSession(); return null }
        if (!refreshed.ok) return session.user
        const body: unknown = await refreshed.json()
        if (!isSession(body)) return session.user
        if (!writeSession(body)) { clearSession(); return null }
        return body.user
      } catch { return session.user }
    },

    async signOut(): Promise<void> {
      const session = readSession()
      clearSession()
      if (origin === undefined || session === undefined) return
      await fetch(`${origin}/v1/auth/logout`, {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${session.accessToken}` },
        body: JSON.stringify({ refreshToken: session.refreshToken }),
      }).catch(() => undefined)
    },
  }

  window.dshStudioAccount = bridge
}
