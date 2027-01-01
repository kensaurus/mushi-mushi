/**
 * FILE: apps/admin/src/components/phone/MenuApp.tsx
 * PURPOSE: The app's name over the phone's menu, under its team, as on a wide screen (ADR 0174, 0176). A phone's
 *          header shows the picture alone, so without this line the menu never said whose bugs it counts. It opens the
 *          header's one list of apps: a second switcher here would settle the address twice.
 */

import { requestOpenProjectSwitcher, useProjectScopeMode } from '../../lib/projectScope'
import { faviconSourceFromProject } from '../../lib/resolveProjectDomain'
import { useProjectSnapshots } from '../../lib/useProjectSnapshots'
import type { SetupProject } from '../../lib/useSetupStatus'
import { IconChevronRight } from '../icons'
import { ProjectFavicon } from '../ProjectFavicon'
import { HeaderContextChip, headerChipName } from '../ui/chrome'

export function MenuApp({ app, onOpen }: { app: SetupProject | null; onOpen: () => void }) {
  const snapshots = useProjectSnapshots()
  const all = useProjectScopeMode() === 'all'
  if (!app) return null
  const name = all ? 'All apps' : app.project_name
  return (
    <HeaderContextChip
      className="on-pine menu-app"
      aria-label={headerChipName([name], 'switch app')}
      data-testid="menu-app"
      label={
        <span className="inline-flex min-w-0 items-center gap-1.5">
          {all ? null : <ProjectFavicon {...faviconSourceFromProject(app, snapshots.byId.get(app.project_id))} size={24} />}
          <span className="truncate">{name}</span>
        </span>
      }
      trailing={<IconChevronRight className="size-3 shrink-0 rotate-90" />}
      onClick={() => {
        onOpen()
        requestOpenProjectSwitcher()
      }}
    />
  )
}
