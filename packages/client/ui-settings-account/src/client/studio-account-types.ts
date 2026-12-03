/** Browser/desktop bridge contract for the independent AI-Test-Studio identity. */
export interface StudioAccountUser {
  readonly id: string
  readonly email: string
  readonly displayName: string
  readonly emailVerified: boolean
}

export type StudioAuthResult =
  | { readonly ok: true; readonly user: StudioAccountUser }
  | { readonly ok: false; readonly reason: 'unavailable' | 'invalid' | 'exists' | 'rejected' | 'storage' }

export interface StudioAccountBridge {
  currentUser(): Promise<StudioAccountUser | null>
  authenticate(mode: 'login' | 'register', email: string, password: string, displayName?: string): Promise<StudioAuthResult>
  signOut(): Promise<void>
}

declare global {
  interface Window {
    dshStudioAccount?: StudioAccountBridge
  }
}
