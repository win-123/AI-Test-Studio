/** Public AI-Test-Studio account types shared by Host and Client. */
export interface StudioAccountUser {
  readonly id: string
  readonly email: string
  readonly displayName: string
  readonly emailVerified: boolean
}

export type StudioAuthResult =
  | { readonly ok: true; readonly user: StudioAccountUser }
  | { readonly ok: false; readonly reason: 'unavailable' | 'invalid' | 'exists' | 'rejected' | 'storage' }
