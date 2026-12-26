/**
 * FILE: apps/admin/src/components/settings/AdminOnlyLine.tsx
 * PURPOSE: The one line a member reads over settings only an owner or admin may change: the page then
 *          shows what is saved in words, and this says who can change it. Nothing for an owner or
 *          admin, while the role is unknown, or for a viewer (ReadOnlyLine tells them).
 */

import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'

export function AdminOnlyLine() {
  const { canEditProject, projectRole } = useEntitlements()
  if (!canEditProject || mayManageActiveOrg(projectRole)) return null
  return (
    <p className="text-sm text-fg-secondary" data-testid="settings-admin-only">
      Only an owner or admin can change these settings.
    </p>
  )
}
