/**
 * Project-access helpers shared across Edge Functions.
 *
 * Lives in `_shared/` (not `api/`) because more than one function needs
 * the JWT-path "what projects can this user act on?" check. Keeping the
 * implementation here means functions like `inventory-crawler` and
 * `synthetic-monitor` can pull it in without dragging the whole `api/`
 * directory into their deploy bundle — which doesn't work, because the
 * deploy script (`scripts/deploy-edge-function.mjs`) only ships
 * `<function>/` plus `_shared/`. A previous version of
 * `_shared/inventory-guards.ts` reached up into `../api/shared.ts` for
 * `accessibleProjectIds`, and the resulting unresolved import made
 * `inventory-crawler` + `synthetic-monitor` fail to deploy with a
 * misleading platform-side HTTP 400.
 *
 * `api/shared.ts` re-exports from this file to keep its existing callers
 * (everything under `api/routes/*`) working without churn.
 */

// `getServiceClient` is only referenced in `ReturnType<typeof
// getServiceClient>` annotations below — pull it in as a type-only
// import so `db.ts` (and its `npm:@supabase/supabase-js` dependency)
// stays out of the runtime module graph for any function whose
// import path doesn't otherwise need the live client.
import type { getServiceClient } from './db.ts'
import { dbDiagnosticMessage, isTransientDbConnectionError } from './error-codes.ts'
import { fanoutMemo } from './request-memo.ts'
import { log } from './logger.ts'
import { limitToKeyProjects } from './key-project-scope.ts'
import { inWriteRequest } from './request-write-scope.ts'

/**
 * `strict`: a failed read throws `ProjectAccessReadError` instead of counting
 * as "no access". The default stays fail-closed (an empty list) for the
 * routes that already rely on it, but logs the read error so an outage is
 * visible; a page that would render an empty list as a fact ("no apps yet")
 * passes `strict: true` (Plan 020 P-1).
 */
export interface AccessReadOptions {
  strict?: boolean
}

export class ProjectAccessReadError extends Error {
  /**
   * The read failed on a pooler reset or a gateway HTML page, not a query
   * bug. sentryHonoErrorHandler logs it and answers DB_ERROR instead of
   * reporting it (MUSHI-a8a03270).
   */
  readonly transient: boolean

  constructor(what: string, dbErr: { message?: string; code?: string | null }) {
    // PostgREST puts a Cloudflare HTML page in `message` on a gateway blip.
    // Keep the exception text to one line (the page title).
    super(`project access read failed (${what}): ${dbDiagnosticMessage(dbErr.message)}`)
    this.name = 'ProjectAccessReadError'
    this.transient = isTransientDbConnectionError(dbErr)
  }
}

function checkRead(
  res: { error: { message: string; code?: string } | null },
  what: string,
  opts: AccessReadOptions,
): void {
  if (!res.error) return
  if (opts.strict) throw new ProjectAccessReadError(what, res.error)
  log.warn('project access read failed; treating as no access', {
    table: what,
    code: res.error.code ?? null,
    // Gateway HTML collapses to its title. Other messages cap at 500 chars.
    err: dbDiagnosticMessage(res.error.message),
  })
}

/**
 * Resolve the set of project ids visible to the authenticated user.
 *
 * Three concurrent sources of "I can see this project" the api has to
 * honour:
 *
 *   1. `projects.owner_id == userId` — legacy / pre-Teams-v1 ownership
 *      (also still the source of truth for projects created without an org).
 *   2. `organization_members.user_id == userId` — Teams v1 grants access to
 *      every project under the joined org. Pro+ feature.
 *   3. `project_members.user_id == userId` — per-project membership rows
 *      (predates Teams v1; still used by /v1/admin/fixes & dispatch gates,
 *      and seeded when a user creates a project).
 *
 * All three union together. Without this every team member would silently
 * see "0 projects" on the relevant page even though /v1/admin/projects
 * correctly enumerates the org-scoped set.
 */
export async function accessibleProjectIds(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  opts: AccessReadOptions = {},
): Promise<string[]> {
  // Shared across the slices of one nav-meta fan-out (see request-memo.ts);
  // callers get their own copy so none can mutate another's list.
  const writing = inWriteRequest()
  const ids = await fanoutMemo(userId, `accessibleProjectIds:${opts.strict ? 'strict' : 'lenient'}${writing ? ':write' : ''}`, async () => {
    const all = await readAccessibleProjectIds(db, userId, opts)
    return writing ? writableApps(db, userId, all) : all
  })
  // An account key limited to some projects sees only those (ADR 0026).
  return limitToKeyProjects(userId, [...ids])
}

/**
 * Review r5 (lead, on the owner's delegation): in a changing request an app is reachable only by
 * its owner (projects.owner_id) or a member of its team above viewer. A viewer (of the team or of
 * one app) and a guest (an app row without the team, whatever its role) change nothing. Two reads,
 * the team one shared with memberTeams in a fan-out; a failed read throws ProjectAccessReadError
 * (503 / Sentry), never an empty list an owner would read as "no access".
 */
export async function writableApps(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  ids: readonly string[],
): Promise<string[]> {
  if (ids.length === 0) return []
  // 200 ids a read keeps the request URL short however many apps the caller reaches.
  const chunks: string[][] = []
  for (let i = 0; i < ids.length; i += 200) chunks.push(ids.slice(i, i + 200))
  const [teams, ...apps] = await Promise.all([
    fanoutMemo(userId, 'organizationMemberRoles', async () =>
      await db.from('organization_members').select('organization_id, role').eq('user_id', userId),
    ),
    ...chunks.map((chunk) => db.from('projects').select('id, organization_id, owner_id').in('id', chunk)),
  ])
  checkRead(teams, 'organization_members', { strict: true })
  for (const a of apps) checkRead(a, 'projects', { strict: true })
  const writer = new Set(((teams.data ?? []) as Array<{ organization_id: string; role: string }>).filter((m) => m.role !== 'viewer').map((m) => m.organization_id))
  const ok = new Set(
    apps.flatMap((a) => (a.data ?? []) as Array<{ id: string; organization_id: string | null; owner_id: string | null }>)
      .filter((p) => p.owner_id === userId || (p.organization_id && writer.has(p.organization_id)))
      .map((p) => p.id),
  )
  return ids.filter((id) => ok.has(id))
}

/**
 * One round trip (migration 20261206130000): the database returns the owned, project-member
 * and organization projects together, from live rows, so nothing here can outlive a removed
 * membership. 2026-12-05: the four reads below were ~10k of 80k REST calls in the 23 minutes
 * before the database ran out of memory. They still answer whenever the function cannot:
 * before its migration (PGRST202), on any error from it (so a failure surfaces with today's
 * table name and strict/lenient behaviour), or when the client has no rpc.
 */
async function readAccessibleProjectIds(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  opts: AccessReadOptions,
): Promise<string[]> {
  try {
    const { data, error } = await db.rpc('mushi_accessible_project_ids', { p_user: userId })
    if (!error && Array.isArray(data)) return data.filter((id): id is string => typeof id === 'string')
  } catch {
    /* no rpc on this client: read the tables */
  }
  return readAccessibleProjectIdsByTable(db, userId, opts)
}

async function readAccessibleProjectIdsByTable(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  opts: AccessReadOptions,
): Promise<string[]> {
  const [orgRes, memberRes, ownedRes] = await Promise.all([
    db.from('organization_members').select('organization_id').eq('user_id', userId),
    db.from('project_members').select('project_id').eq('user_id', userId),
    db.from('projects').select('id').eq('owner_id', userId),
  ])
  checkRead(orgRes, 'organization_members', opts)
  checkRead(memberRes, 'project_members', opts)
  checkRead(ownedRes, 'projects', opts)
  const orgMemberships = orgRes.data
  const projectMemberships = memberRes.data
  const owned = ownedRes.data

  const ids = new Set<string>()
  for (const p of owned ?? []) ids.add(p.id)
  for (const m of projectMemberships ?? []) ids.add(m.project_id)

  const orgIds = (orgMemberships ?? []).map((m) => m.organization_id).filter(Boolean)
  if (orgIds.length > 0) {
    const orgProjectsRes = await db.from('projects').select('id').in('organization_id', orgIds)
    checkRead(orgProjectsRes, 'projects', opts)
    for (const p of orgProjectsRes.data ?? []) ids.add(p.id)
  }

  return Array.from(ids)
}

/**
 * Subset of {@link accessibleProjectIds} limited to one organization: always
 * that list intersected with the organization's projects, never more.
 *
 * - A member of `organizationId` gets every project there (their membership
 *   puts them all in accessibleProjectIds).
 * - Someone who is not a member gets only the projects there they reach on
 *   their own: an explicit project_members row, or projects they own. Before
 *   review r5 (lead, on the owner's delegation, 2026-12-10) they got `[]`, so
 *   the viewer account of a signed-in Screens check saw an empty workspace in
 *   the team of the app it was given.
 *
 * This is a project list, never proof of team membership: team-level reads
 * and changes (members, invites, billing, settings, portfolio) check
 * organization_members themselves (resolveAccessibleOrg, portfolioAccess,
 * routes/organizations.ts).
 */
export async function accessibleProjectIdsInOrganization(
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  organizationId: string,
  opts: AccessReadOptions = {},
): Promise<string[]> {
  const all = await accessibleProjectIds(db, userId, opts)
  if (all.length === 0) return []

  const orgProjectsRes = await db
    .from('projects')
    .select('id')
    .eq('organization_id', organizationId)
    .in('id', all)
  checkRead(orgProjectsRes, 'projects', opts)
  return (orgProjectsRes.data ?? []).map((p) => p.id)
}

/**
 * Historical alias kept for backwards compatibility with older route
 * code that still says `ownedProjectIds`. New code should use
 * `accessibleProjectIds` directly — the "owned" naming pre-dated Teams
 * v1 / org membership and is misleading.
 *
 * @deprecated Use `accessibleProjectIds`. This returns member projects
 * (viewers included) and is NOT an owner or write check.
 */
export const ownedProjectIds = accessibleProjectIds
