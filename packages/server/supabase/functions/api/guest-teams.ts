/**
 * FILE: packages/server/supabase/functions/api/guest-teams.ts
 * PURPOSE: The teams someone sees an app in without being on the team (review r5, lead on the
 *          owner's delegation, 2026-12-10). A project_members row (the viewer account of a
 *          signed-in Screens check, a returning test persona) or an app they own in a team they
 *          are not on puts that team in their team switcher as a "guest" team: its name only,
 *          read only, no settings, invites or billing (those routes check organization_members).
 *          Kept small: `api` is near its upload budget (scripts/deploy-edge-function.test.mjs).
 */
import type { getServiceClient } from '../_shared/db.ts'
import { accessibleProjectIds } from '../_shared/project-access.ts'

type Db = ReturnType<typeof getServiceClient>

interface GuestTeam {
  id: string
  name: string
}

/** The teams of `projects` that are not in `memberOrgIds`, named, in first-seen order. Throws on a failed read. */
export async function readGuestTeams(
  db: Db,
  memberOrgIds: string[],
  projects: ReadonlyArray<{ organization_id?: string | null }>,
): Promise<GuestTeam[]> {
  const ids = [...new Set(projects.map((p) => p.organization_id).filter((id): id is string => !!id && !memberOrgIds.includes(id)))]
  if (!ids.length) return []
  const { data, error } = await db.from('organizations').select('id, name').in('id', ids)
  if (error) throw new Error(error.message)
  const rows = (data ?? []) as Array<{ id: string; name?: string | null }>
  return ids.flatMap((id) => {
    const row = rows.find((r) => r.id === id)
    return row ? [{ id, name: row.name?.trim() || 'Untitled team' }] : []
  })
}

/**
 * For GET /v1/org: the apps `userId` reaches and their teams. The app list is the lenient read the
 * shell's project and setup reads share (fanoutMemo), so in a shell load it costs one projects read.
 */
export async function guestTeamsForUser(db: Db, userId: string, memberOrgIds: string[]): Promise<GuestTeam[]> {
  const ids = await accessibleProjectIds(db, userId)
  if (!ids.length) return []
  const { data, error } = await db.from('projects').select('organization_id').in('id', ids)
  if (error) throw new Error(error.message)
  return readGuestTeams(db, memberOrgIds, data ?? [])
}
