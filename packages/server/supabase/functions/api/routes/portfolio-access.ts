/**
 * FILE: packages/server/supabase/functions/api/routes/portfolio-access.ts
 * PURPOSE: The organization-wide access rule (portfolioAccess), apart from the portfolio route.
 *          Ten routes in four functions share it; importing it from portfolio.ts uploaded the
 *          portfolio, the recipe and its composer with each of them.
 */
import type { Context } from 'npm:hono@4'
import type { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { accessibleProjectIdsInOrganization } from '../../_shared/project-access.ts'
import { jsonError } from '../shared.ts'

type Db = ReturnType<typeof getServiceClient>
const plog = log.child('portfolio')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Access =
  | { ok: true; orgId: string; orgName: string | null; projectIds: string[] }
  | { ok: false; response: Response }

/**
 * Resolve the organization and the caller's visible projects in it. Exported
 * for the radar and digest routes, which share the same access rule.
 */
export async function portfolioAccess(c: Context, db: Db, rawOrgId: string): Promise<Access> {
  if (c.get('authMethod') === 'apiKey' && !c.get('isOrgScopedKey')) {
    return {
      ok: false,
      response: jsonError(c, 'PORTFOLIO_NEEDS_ACCOUNT_KEY', 'This key is bound to one project. The portfolio needs an account-level key (Editor agents → Setup → Account key) or a signed-in session.', 403),
    }
  }
  // Organization-wide views and changes reach every project in the team, so
  // an account key narrowed to one project cannot use them (ADR 0026): one
  // limited to selected projects, or one pinned to a project on this request
  // (hosted MCP ?project=, stdio MUSHI_PROJECT_ID).
  if (c.get('authMethod') === 'apiKey' && c.get('isOrgScopedKey')) {
    if (c.get('keyAllowedProjectIds')) {
      return {
        ok: false,
        response: jsonError(c, 'KEY_LIMITED_TO_PROJECTS', 'This key is limited to selected projects. Organization-wide views and changes need a key with access to all your projects, or a signed-in session.', 403),
      }
    }
    if (c.req.header('X-Mushi-Project-Id')) {
      return {
        ok: false,
        response: jsonError(c, 'CONNECTION_PINNED_TO_PROJECT', 'This connection is pinned to one project. Organization-wide views need a connection without a project pin.', 403),
      }
    }
  }
  const userId = c.get('userId') as string | undefined
  if (!userId) return { ok: false, response: jsonError(c, 'UNAUTHORIZED', 'Sign in or use an account-level key.', 401) }

  let orgId = rawOrgId
  if (rawOrgId === 'current') {
    const { data: memberships, error } = await db.from('organization_members').select('organization_id, organizations(name)').eq('user_id', userId)
    if (error) return { ok: false, response: jsonError(c, 'DB_ERROR', 'Could not read your organizations.', 500) }
    const rows = (memberships ?? []) as Array<{ organization_id: string; organizations?: { name?: string | null } | null }>
    if (rows.length !== 1) {
      return {
        ok: false,
        response: jsonError(c, 'ORG_REQUIRED', rows.length === 0 ? 'You are not a member of any organization.' : 'You belong to several organizations; pass one of these ids.', 400, {
          organizations: rows.map((r) => ({ id: r.organization_id, name: r.organizations?.name ?? null })),
        }),
      }
    }
    orgId = rows[0].organization_id
  }
  if (!UUID_RE.test(orgId)) return { ok: false, response: jsonError(c, 'NOT_FOUND', 'Organization not found', 404) }

  const { data: membership, error: membershipErr } = await db
    .from('organization_members')
    .select('organization_id')
    .eq('organization_id', orgId)
    .eq('user_id', userId)
    .maybeSingle()
  if (membershipErr) return { ok: false, response: jsonError(c, 'DB_ERROR', 'Could not check your membership of this organization.', 500) }
  if (!membership) return { ok: false, response: jsonError(c, 'FORBIDDEN', 'You are not a member of this organization.', 403) }

  let projectIds: string[]
  let org: { name?: string | null } | null
  try {
    const [orgRes, ids] = await Promise.all([
      db.from('organizations').select('name').eq('id', orgId).maybeSingle(),
      // strict: a failed read is a 500, never "no apps in this team yet".
      accessibleProjectIdsInOrganization(db, userId, orgId, { strict: true }),
    ])
    org = (orgRes.data ?? null) as { name?: string | null } | null
    projectIds = ids
  } catch (err) {
    plog.error('portfolio access read failed', { orgId, err: errorForLog(err) })
    return { ok: false, response: jsonError(c, 'DB_ERROR', 'Could not read the projects of this organization.', 500) }
  }
  return { ok: true, orgId, orgName: org?.name ?? null, projectIds }
}
