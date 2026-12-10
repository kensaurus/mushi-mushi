/**
 * FILE: packages/server/supabase/functions/api/guest-teams.ts
 * PURPOSE: The teams someone sees an app in without being on the team (review r5, lead on the
 *          owner's delegation, 2026-12-10). A project_members row (the viewer account of a
 *          signed-in Screens check, a returning test persona) or an app they own in a team they
 *          are not on puts that team in their team switcher as a "guest" team: its name only,
 *          read only, no settings, invites or billing (those routes check organization_members).
 */
import type { getServiceClient } from '../_shared/db.ts'
import { accessibleProjectIds } from '../_shared/project-access.ts'

type Db = ReturnType<typeof getServiceClient>

/** The role a guest team carries in GET /v1/org and the project directory. Never a team role. */
export const GUEST_TEAM_ROLE = 'guest'

export interface GuestTeam {
  id: string
  name: string
}

/** Teams of the listed apps the caller is not a member of, in first-seen order. */
export function guestTeamIds(
  memberOrgIds: Iterable<string>,
  projects: ReadonlyArray<{ organization_id?: string | null }>,
): string[] {
  const members = new Set(memberOrgIds)
  const out: string[] = []
  for (const p of projects) {
    const org = p.organization_id
    if (!org || members.has(org) || out.includes(org)) continue
    out.push(org)
  }
  return out
}

/** Names for guest team ids; a team that cannot be read is left out (it shows nothing extra). */
export async function readGuestTeams(db: Db, ids: readonly string[]): Promise<GuestTeam[]> {
  if (ids.length === 0) return []
  const { data, error } = await db.from('organizations').select('id, name').in('id', [...ids])
  if (error) throw new Error(`guest teams read failed: ${error.message}`)
  const names = new Map<string, string>()
  for (const row of (data ?? []) as Array<{ id: string; name?: string | null }>) {
    names.set(row.id, row.name?.trim() || 'Untitled team')
  }
  return ids.filter((id) => names.has(id)).map((id) => ({ id, name: names.get(id)! }))
}

/**
 * Guest teams of `userId`, read from scratch: the apps they reach (one call, shared with the
 * other reads of a console shell load) and those apps' teams. For GET /v1/org.
 */
export async function guestTeamsForUser(db: Db, userId: string, memberOrgIds: Iterable<string>): Promise<GuestTeam[]> {
  const ids = await accessibleProjectIds(db, userId, { strict: true })
  if (ids.length === 0) return []
  const { data, error } = await db.from('projects').select('organization_id').in('id', ids)
  if (error) throw new Error(`guest team projects read failed: ${error.message}`)
  return readGuestTeams(db, guestTeamIds(memberOrgIds, (data ?? []) as Array<{ organization_id?: string | null }>))
}
