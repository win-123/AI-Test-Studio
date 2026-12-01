import type { ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

/** Compact product mark for the Harness sidebar panel list. */
export function TestStudioPanelIcon({ size }: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3" y="3" width="18" height="18" rx="5" stroke="currentColor" strokeWidth="1.7" />
      <path d="M7.5 8.2h9M7.5 12h5.5M7.5 15.8h9" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
      <circle cx="16.8" cy="12" r="1.2" fill="currentColor" />
    </svg>
  )
}
