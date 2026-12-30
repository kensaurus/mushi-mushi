/**
 * FILE: apps/admin/src/components/settings/OnePromptDoor.tsx
 * PURPOSE: The way from every Settings tab to the one prompt setup on Set up (ADR 0170, 2026-12-30): the
 *          owner looked for it here. For owners and admins, who may use it.
 */

import { ONE_PROMPT_LABEL, ONE_PROMPT_PATH } from '../../lib/setupPlan'
import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { Btn } from '../ui'
import { BrandIcon } from '../ui/BrandIcon'

export function OnePromptDoor() {
  const { projectRole } = useEntitlements()
  if (!mayManageActiveOrg(projectRole)) return null
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5" data-testid="settings-one-prompt">
      <p className="flex items-center gap-1.5 text-sm text-fg">
        <BrandIcon brand="claude" size={20} decorative />
        <BrandIcon brand="cursor" size={20} decorative />
        <span className="ml-1">Let your agent suggest the settings.</span>
      </p>
      <Btn kind="open" size="sm" variant="tonal" to={ONE_PROMPT_PATH}>{ONE_PROMPT_LABEL}</Btn>
    </div>
  )
}
