/**
 * FILE: apps/admin/src/lib/selectedTeamPlan.ts
 * PURPOSE: The plan name the header badge and Team pages share.
 *
 * The name is the entitlement for the selected team. A team listed
 * earlier does not win, and a stored plan id is only the label until
 * that entitlement is for this team.
 */

export function selectedTeamPlanLabel(
  selectedTeamId: string | null | undefined,
  entitlement: { organizationId?: string | null; planName?: string | null } | null | undefined,
): string | null {
  const orgId = entitlement?.organizationId
  const name = entitlement?.planName
  if (!selectedTeamId || !orgId || !name) return null
  if (orgId.toLowerCase() !== selectedTeamId.toLowerCase()) return null
  return name
}
