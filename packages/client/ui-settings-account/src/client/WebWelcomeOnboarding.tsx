/** First-run Web entry choices; Desktop keeps its native onboarding controller. */
import { useCallback, useEffect, useState } from 'react'
import { Button, Modal } from '@deepseek-ai/dsh-client-ui-primitives'
import type { PropsLocale, PropsRuntime, InjectFace } from '@deepseek-ai/dsh-client-ui-slots'
import type { AccountKey } from './locales.ts'
import type { AccountSectionInjected, AccountSnapshot } from './AccountSection.tsx'
import { SignInDialog } from './SignInDialog.tsx'
import css from './WebWelcomeOnboarding.module.css'
import type { StudioAccountKey } from './studio-account-locales.ts'

const WELCOME_KEY = 'ai-test-studio.web-onboarding.v1'

interface WebWelcomeInjected {
  hooks: AccountSectionInjected['hooks']
  start: AccountSectionInjected['start']
  cancel: AccountSectionInjected['cancel']
  tAccount: (key: AccountKey) => string
}

type Props = PropsRuntime<'settings.onboarding'>
  & PropsLocale<'settings.studio-account'>
  & InjectFace<WebWelcomeInjected>

/** @param props - onboarding owner, Harness account operations and localized copy. */
export function WebWelcomeOnboarding(props: Props) {
  const { complete, openSection, useAccount, useTheme, start, cancel, t, tAccount } = props
  const account = useAccount(value => value)
  const colorScheme = useTheme(snapshot => snapshot.active.colorScheme)
  const [harnessDialog, setHarnessDialog] = useState(false)
  const [checking, setChecking] = useState(true)

  const finish = useCallback((): void => {
    try { window.localStorage.setItem(WELCOME_KEY, 'completed') } catch { /* private browsing may disable storage */ }
    complete()
  }, [complete])

  useEffect(() => {
    let active = true
    try {
      if (window.localStorage.getItem(WELCOME_KEY) === 'completed') {
        complete()
        return () => { active = false }
      }
    } catch { /* the welcome can still be completed for this mount */ }
    const bridge = window.dshStudioAccount
    if (bridge === undefined) { setChecking(false); return () => { active = false } }
    void bridge.currentUser().then(user => {
      if (!active) return
      if (user !== null) finish()
      else setChecking(false)
    }).catch(() => { if (active) setChecking(false) })
    return () => { active = false }
  }, [complete, finish])

  useEffect(() => {
    if (account.view?.status === 'credential-stored') finish()
  }, [account.view?.status, finish])

  if (checking) return null
  if (harnessDialog) {
    return <SignInDialog account={account as AccountSnapshot} colorScheme={colorScheme}
      start={start} cancel={cancel} t={tAccount}
      close={() => {
        setHarnessDialog(false)
        if (account.view?.status === 'credential-stored') finish()
      }}
      useApiKey={() => { finish(); openSection('models') }} />
  }

  return <Modal open headless title={t('welcomeTitle')} onClose={() => {}} className={css.dialog as string}>
    <div className={css.content}>
      <h2 className={css.title}>{t('welcomeTitle')}</h2>
      <p>{t('welcomeDescription')}</p>
      <div className={css.actions}>
        <Button variant="primary" onClick={() => { setHarnessDialog(true) }}>{t('welcomeHarness')}</Button>
        <Button variant="outline" onClick={() => { finish(); openSection('studio-account') }}>{t('welcomeStudio')}</Button>
        <Button variant="outline" onClick={() => { finish(); openSection('models') }}>{t('welcomeApiKey')}</Button>
        <Button variant="outline" onClick={finish}>{t('welcomeGuest')}</Button>
      </div>
    </div>
  </Modal>
}
