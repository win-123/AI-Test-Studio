// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { StudioAccountSection } from '../src/client/StudioAccountSection.tsx'
import { studioAccountEn } from '../src/client/studio-account-locales.ts'

const user = { id: 'user-1', email: 'person@example.com', displayName: 'Person', emailVerified: false }
const bridge = {
  currentUser: vi.fn(async () => null as typeof user | null),
  authenticate: vi.fn(async () => ({ ok: true as const, user })),
  signOut: vi.fn(async () => {}),
}
const t = (key: string): string => studioAccountEn[key as keyof typeof studioAccountEn] ?? key

afterEach(() => {
  cleanup()
  Reflect.deleteProperty(window, 'dshStudioAccount')
  bridge.currentUser.mockReset().mockResolvedValue(null)
  bridge.authenticate.mockReset().mockResolvedValue({ ok: true, user })
  bridge.signOut.mockReset().mockResolvedValue()
})

describe('AI-Test-Studio account settings', () => {
  it('registers independently and displays the app identity', async () => {
    Object.defineProperty(window, 'dshStudioAccount', { configurable: true, value: bridge })
    render(<StudioAccountSection t={t} close={() => {}} />)
    await screen.findByText(studioAccountEn.signedOut)
    fireEvent.click(screen.getByRole('button', { name: studioAccountEn.register }))
    fireEvent.change(screen.getByLabelText(studioAccountEn.email), { target: { value: user.email } })
    fireEvent.change(screen.getByLabelText(studioAccountEn.password), { target: { value: 'a-very-long-password' } })
    await act(async () => { fireEvent.click(screen.getByText(studioAccountEn.register, { selector: 'button[type="submit"]' })) })
    await screen.findByText(user.email)
    expect(bridge.authenticate).toHaveBeenCalledWith('register', user.email, 'a-very-long-password', '')
    expect(screen.getByText(studioAccountEn.unverified)).toBeTruthy()
  })

  it('signs out only the app identity', async () => {
    bridge.currentUser.mockResolvedValue(user)
    Object.defineProperty(window, 'dshStudioAccount', { configurable: true, value: bridge })
    render(<StudioAccountSection t={t} close={() => {}} />)
    await screen.findByText(user.email)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: studioAccountEn.signOut })) })
    await waitFor(() => expect(bridge.signOut).toHaveBeenCalledOnce())
    await screen.findByText(studioAccountEn.signedOut)
  })
})
