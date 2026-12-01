/** AI Test Studio's first product surface, composed as a normal Harness Client plugin. */
import type { Context as ClientContext } from '@deepseek-ai/cordis'
// Pull in the renderer-owned Cordis Context augmentation for ctx.slots.
import type {} from '@deepseek-ai/dsh-client-ui-renderer/client'
import type { MainPanelId } from '@deepseek-ai/dsh-client-ui-layout/client'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'
import { TestStudioPage } from './TestStudioPage.tsx'
import { TestStudioPanelIcon } from './TestStudioPanelIcon.tsx'

/** The global panel id shared by the sidebar entry and main-slot occupant. */
export const PANEL_ID = 'test-studio' as MainPanelId

/** Required Harness Client services. */
export const inject = ['slots', 'layout']

/** Register the Test Studio workspace and make it the initial landing surface. */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => {
    const disposePanel = ctx.slots.inject('main', function* () {
      yield ctx.slots.register({ name: 'main', key: PANEL_ID }, TestStudioPage)
      ctx.layout.selectPanel(PANEL_ID)
    })
    const disposeSidebar = ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
      name: 'sidebar.panellist',
      id: PANEL_ID,
      order: -100,
      label: 'AI Test Studio',
    }, TestStudioPanelIcon))
    return () => {
      disposeSidebar()
      disposePanel()
    }
  }, 'ai-test-studio: workspace surface')
}
