/** Independent AI-Test-Studio identity controls; model credentials remain in the existing credential store. */
import { useEffect, useState, type FormEvent } from 'react'
import { Button } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsRuntime, PropsLocale } from '@deepseek-ai/dsh-client-ui-slots'
import css from './StudioAccountSection.module.css'

interface StudioAccountUser {
  readonly id: string
  readonly email: string
  readonly displayName: string
  readonly emailVerified: boolean
}
type StudioAuthResult =
  | { readonly ok: true; readonly user: StudioAccountUser }
  | { readonly ok: false; readonly reason: 'unavailable' | 'invalid' | 'exists' | 'rejected' | 'storage' }
interface StudioAccountBridge {
  currentUser(): Promise<StudioAccountUser | null>
  authenticate(mode: 'login' | 'register', email: string, password: string, displayName?: string): Promise<StudioAuthResult>
  signOut(): Promise<void>
}
declare global { interface Window { dshStudioAccount?: StudioAccountBridge } }
type Props = PropsRuntime<'settings.section'> & PropsLocale<'settings.studio-account'>

/** @param props - localized copy and settings section runtime. @returns the separate app-account settings page. */
export function StudioAccountSection({ t }: Props) {
  const bridge = window.dshStudioAccount
  const [user, setUser] = useState<StudioAccountUser | null>(null)
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    let active = true
    if (bridge === undefined) { setBusy(false); return () => { active = false } }
    void bridge.currentUser().then((value) => { if (active) setUser(value) }).catch(() => {
      if (active) setError(t('unavailable'))
    }).finally(() => { if (active) setBusy(false) })
    return () => { active = false }
  }, [bridge, t])

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (bridge === undefined || busy) return
    setBusy(true); setError('')
    try {
      const result = await bridge.authenticate(mode, email.trim(), password, displayName.trim())
      if (result.ok) { setUser(result.user); setPassword(''); setDisplayName('') }
      else setError(t(result.reason))
    } catch { setError(t('unavailable')) }
    finally { setBusy(false) }
  }
  const signOut = async () => {
    if (bridge === undefined || busy) return
    setBusy(true); setError('')
    try { await bridge.signOut(); setUser(null); setPassword(''); setMode('login') }
    catch { setError(t('unavailable')) }
    finally { setBusy(false) }
  }

  if (bridge === undefined) return null
  return <section className={css.section} aria-label={t('nav')}>
    <div className={css.card}>
      <header className={css.heading}>
        <strong className={css.title}>{t('title')}</strong>
        <span className={css.description}>{t('description')}</span>
      </header>
      {busy && user === null ? <p role="status" className={css.muted}>{t('loading')}</p> : user !== null ? <>
        <div className={css.identity}>
          <span className={css.email}>{user.displayName || user.email}</span>
          <span className={css.muted}>{user.email}</span>
          <span className={css.muted} role="status">{t(user.emailVerified ? 'verified' : 'unverified')}</span>
        </div>
        <div className={css.actions}>
          <Button variant="outline" disabled={busy} onClick={() => { void signOut() }}>{t('switchAccount')}</Button>
          <Button variant="outline" disabled={busy} onClick={() => { void signOut() }}>{t('signOut')}</Button>
        </div>
      </> : <>
        <p className={css.muted}>{t('signedOut')}</p>
        <div className={css.actions}>
          <button className={css.mode} type="button" aria-pressed={mode === 'login'} onClick={() => { setMode('login'); setError('') }}>{t('login')}</button>
          <button className={css.mode} type="button" aria-pressed={mode === 'register'} onClick={() => { setMode('register'); setError('') }}>{t('register')}</button>
        </div>
        <form className={css.form} onSubmit={(event) => { void submit(event) }}>
          {mode === 'register' && <label className={css.field}>{t('displayName')}
            <input className={css.input} value={displayName} maxLength={80} autoComplete="name" onChange={(event) => { setDisplayName(event.target.value) }} />
          </label>}
          <label className={css.field}>{t('email')}
            <input className={css.input} type="email" required maxLength={254} autoComplete="email" value={email} onChange={(event) => { setEmail(event.target.value) }} />
          </label>
          <label className={css.field}>{t('password')}
            <input className={css.input} type="password" required minLength={mode === 'register' ? 12 : 1} autoComplete={mode === 'register' ? 'new-password' : 'current-password'} value={password} onChange={(event) => { setPassword(event.target.value) }} />
          </label>
          {error !== '' && <p className={css.error} role="alert">{error}</p>}
          <div className={css.actions}>
            <Button variant="primary" type="submit" disabled={busy || email.trim() === '' || password === ''}>{t(mode === 'register' ? 'register' : 'login')}</Button>
          </div>
        </form>
      </>}
      {error !== '' && user !== null && <p className={css.error} role="alert">{error}</p>}
    </div>
  </section>
}
