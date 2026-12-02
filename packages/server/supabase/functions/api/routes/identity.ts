/**
 * FILE: packages/server/supabase/functions/api/routes/identity.ts
 * PURPOSE: Identity controls (ADR 0093).
 *
 *   GET   /v1/org/:id/security            the team's sign-in rules
 *   PATCH /v1/org/:id/security            { requireMfa } — owners and admins,
 *                                         from a two-step session
 *   GET   /v1/admin/sso/domains           the team's SSO domains and their proof
 *   POST  /v1/admin/sso/domains           { domain } — start proving a domain
 *   POST  /v1/admin/sso/domains/verify    { domain } — read the TXT record now
 *   DELETE /v1/admin/sso/domains/:domain  stop routing a domain
 *
 * SSO domains belong to the team of the active app (SSO configs are stored
 * per app; proof is per team). Only verified domains are sent to Supabase
 * Auth (sso-domains.ts syncOrgProviderDomains), so an unverified domain never
 * routes anyone's sign-in.
 */
import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { requireFeature } from '../../_shared/entitlements.ts'
import { requireEeLicense } from '../../_shared/ee-gate.ts'
import { logAudit } from '../../_shared/audit.ts'
import { log } from '../../_shared/logger.ts'
import { requireOrgRole, isOrgAdminRole } from '../../_shared/org-role.ts'
import { forgetMfaRequirement } from '../../_shared/mfa-policy.ts'
import {
  checkDomainTxt,
  domainChallenge,
  goTrueAdminFromEnv,
  mintDomainToken,
  normalizeSsoDomain,
  syncOrgProviderDomains,
  type DomainCheck,
} from '../../_shared/sso-domains.ts'
import { dbError, resolveOwnedProject } from '../shared.ts'

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Db = ReturnType<typeof getServiceClient>

/** Test seam: the DNS check and Supabase Auth sync. */
export interface IdentityRouteDeps {
  checkDomain: (domain: string, token: string) => Promise<DomainCheck>
  syncDomains: (db: Db, organizationId: string) => Promise<{ updated: number; failed: Array<{ configId: string; error: string }> }>
}

const defaultDeps: IdentityRouteDeps = {
  checkDomain: (domain, token) => checkDomainTxt(domain, token),
  syncDomains: async (db, organizationId) => {
    const gotrue = goTrueAdminFromEnv()
    if (!gotrue) return { updated: 0, failed: [{ configId: '-', error: 'SUPABASE_URL or service key missing' }] }
    return syncOrgProviderDomains(db, organizationId, gotrue)
  },
}

function isMissingRelation(error: { code?: string | null } | null): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205' || error?.code === '42703' || error?.code === 'PGRST204'
}

function notSetUp(c: Context): Response {
  return c.json(
    { ok: false, error: { code: 'NOT_SET_UP', message: 'This server is missing migration 20261202240000. Ask the operator to apply it.' } },
    503,
  )
}

async function orgRole(db: Db, orgId: string, userId: string): Promise<string | null> {
  const { data, error } = await db
    .from('organization_members')
    .select('role')
    .eq('organization_id', orgId)
    .eq('user_id', userId)
    .maybeSingle()
  if (error) throw new Error(`organization_members read failed: ${error.message}`)
  return (data?.role as string | undefined) ?? null
}

async function firstProjectId(db: Db, orgId: string): Promise<string | null> {
  const { data } = await db
    .from('projects')
    .select('id')
    .eq('organization_id', orgId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle()
  return (data?.id as string | undefined) ?? null
}

interface DomainRow {
  domain: string
  token: string
  status: 'pending' | 'verified' | 'lapsed'
  verified_at: string | null
  last_checked_at: string | null
  last_check_error: string | null
}

function publicDomain(row: DomainRow) {
  return {
    domain: row.domain,
    status: row.status,
    verifiedAt: row.verified_at,
    lastCheckedAt: row.last_checked_at,
    lastCheckError: row.last_check_error,
    ...domainChallenge(row.domain, row.token),
  }
}

/** The active app's team, for owners and admins only. */
async function ssoTeam(
  c: Context,
  db: Db,
  action: string,
): Promise<{ ok: true; orgId: string; projectId: string } | { ok: false; response: Response }> {
  const userId = c.get('userId') as string
  const resolved = await resolveOwnedProject(c, db, userId)
  if ('response' in resolved) return { ok: false, response: resolved.response }
  const denied = requireOrgRole(c, resolved.project.organization_role, action)
  if (denied) return { ok: false, response: denied }
  const orgId = resolved.project.organization_id
  if (!orgId) {
    return { ok: false, response: c.json({ ok: false, error: { code: 'NO_TEAM', message: 'This app is not in a team yet.' } }, 409) }
  }
  return { ok: true, orgId, projectId: resolved.project.id }
}

/**
 * Start proving a domain: one pending row per team and domain (an existing
 * row keeps its token, so a TXT record already published stays valid).
 * Exported for the SSO register route, which records requested domains.
 */
export async function ensureDomainChallenge(
  db: Db,
  orgId: string,
  domain: string,
  userId: string,
): Promise<{ ok: true; row: DomainRow } | { ok: false; code: 'DOMAIN_CLAIMED' | 'NOT_SET_UP' | 'DB_ERROR'; message: string }> {
  const { data: claimed, error: claimedErr } = await db
    .from('sso_domain_verifications')
    .select('organization_id')
    .eq('domain', domain)
    .eq('status', 'verified')
    .maybeSingle()
  if (claimedErr) {
    if (isMissingRelation(claimedErr)) return { ok: false, code: 'NOT_SET_UP', message: claimedErr.message }
    return { ok: false, code: 'DB_ERROR', message: claimedErr.message }
  }
  if (claimed && claimed.organization_id !== orgId) {
    return { ok: false, code: 'DOMAIN_CLAIMED', message: `${domain} is already verified by another team. Ask your IT team, or contact support if you own it.` }
  }
  const { data: existing, error: readErr } = await db
    .from('sso_domain_verifications')
    .select('domain, token, status, verified_at, last_checked_at, last_check_error')
    .eq('organization_id', orgId)
    .eq('domain', domain)
    .maybeSingle()
  if (readErr) return { ok: false, code: 'DB_ERROR', message: readErr.message }
  if (existing) return { ok: true, row: existing as DomainRow }
  const { data: inserted, error: insertErr } = await db
    .from('sso_domain_verifications')
    .insert({ organization_id: orgId, domain, token: mintDomainToken(), status: 'pending', created_by: userId })
    .select('domain, token, status, verified_at, last_checked_at, last_check_error')
    .single()
  if (insertErr || !inserted) return { ok: false, code: 'DB_ERROR', message: insertErr?.message ?? 'insert failed' }
  return { ok: true, row: inserted as DomainRow }
}

export function registerIdentityRoutes(app: Hono<{ Variables: Variables }>, deps: IdentityRouteDeps = defaultDeps): void {
  // ── Team sign-in rules ──────────────────────────────────────────────────
  app.get('/v1/org/:id/security', jwtAuth, async (c) => {
    const orgId = c.req.param('id') ?? ''
    if (!UUID_RE.test(orgId)) return c.json({ ok: false, error: { code: 'BAD_ORG' } }, 400)
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const role = await orgRole(db, orgId, userId)
    if (!role) return c.json({ ok: false, error: { code: 'NOT_A_MEMBER' } }, 404)
    const { data: org, error } = await db
      .from('organizations')
      .select('id, require_mfa, require_mfa_changed_at')
      .eq('id', orgId)
      .maybeSingle()
    if (error) return isMissingRelation(error) ? notSetUp(c) : dbError(c, error)
    if (!org) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404)
    let membersWithoutTwoStep: number | null = null
    if (isOrgAdminRole(role)) {
      const { data: count, error: countErr } = await db.rpc('org_members_without_mfa', { p_organization_id: orgId })
      if (!countErr && typeof count === 'number') membersWithoutTwoStep = count
    }
    return c.json({
      ok: true,
      data: {
        requireMfa: org.require_mfa === true,
        changedAt: org.require_mfa_changed_at ?? null,
        canManage: isOrgAdminRole(role),
        yourSessionIsTwoStep: c.get('authAal') === 'aal2',
        membersWithoutTwoStep,
      },
    })
  })

  app.patch('/v1/org/:id/security', jwtAuth, async (c) => {
    const orgId = c.req.param('id') ?? ''
    if (!UUID_RE.test(orgId)) return c.json({ ok: false, error: { code: 'BAD_ORG' } }, 400)
    const body = (await c.req.json().catch(() => ({}))) as { requireMfa?: unknown }
    if (typeof body.requireMfa !== 'boolean') {
      return c.json({ ok: false, error: { code: 'BAD_INPUT', message: 'requireMfa must be true or false.' } }, 400)
    }
    const userId = c.get('userId') as string
    const db = getServiceClient()
    const role = await orgRole(db, orgId, userId)
    if (!role) return c.json({ ok: false, error: { code: 'NOT_A_MEMBER' } }, 404)
    const denied = requireOrgRole(c, role, 'change how the team signs in')
    if (denied) return denied
    // Only someone already signed in with two steps may change the rule, so
    // a stolen one-step session cannot switch it off (or lock the team out).
    if (c.get('authAal') !== 'aal2') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'MFA_SELF_REQUIRED',
            message: 'Set up two-step sign-in for your own account and sign in with it first. Then you can change this for the team.',
          },
        },
        403,
      )
    }
    const now = new Date().toISOString()
    const { data: updated, error } = await db
      .from('organizations')
      .update({ require_mfa: body.requireMfa, require_mfa_changed_at: now, require_mfa_changed_by: userId })
      .eq('id', orgId)
      .select('id, require_mfa, require_mfa_changed_at')
      .maybeSingle()
    if (error) return isMissingRelation(error) ? notSetUp(c) : dbError(c, error)
    if (!updated) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404)
    forgetMfaRequirement()
    const projectId = await firstProjectId(db, orgId)
    if (projectId) {
      await logAudit(db, projectId, userId, 'settings.updated', 'organization', orgId, {
        action: body.requireMfa ? 'require_mfa_on' : 'require_mfa_off',
        organizationId: orgId,
      }).catch(() => {})
    }
    return c.json({ ok: true, data: { requireMfa: updated.require_mfa === true, changedAt: updated.require_mfa_changed_at } })
  })

  // ── SSO domain proof ────────────────────────────────────────────────────
  app.get('/v1/admin/sso/domains', jwtAuth, requireEeLicense('sso'), async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const resolved = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: { domains: [], canManage: false } }),
    })
    if ('response' in resolved) return resolved.response
    const orgId = resolved.project.organization_id
    if (!orgId) return c.json({ ok: true, data: { domains: [], canManage: false } })
    const { data, error } = await db
      .from('sso_domain_verifications')
      .select('domain, token, status, verified_at, last_checked_at, last_check_error')
      .eq('organization_id', orgId)
      .order('domain', { ascending: true })
    if (error) return isMissingRelation(error) ? notSetUp(c) : dbError(c, error)
    const canManage = isOrgAdminRole(resolved.project.organization_role)
    // Members see which domains route sign-in, not the tokens.
    const domains = ((data ?? []) as DomainRow[]).map((row) => {
      const shown = publicDomain(row)
      return canManage ? shown : { ...shown, recordValue: null }
    })
    return c.json({ ok: true, data: { domains, canManage } })
  })

  app.post('/v1/admin/sso/domains', jwtAuth, requireEeLicense('sso'), requireFeature('sso'), async (c) => {
    const db = getServiceClient()
    const team = await ssoTeam(c, db, 'add sign-in domains')
    if (!team.ok) return team.response
    const body = (await c.req.json().catch(() => ({}))) as { domain?: unknown }
    const domain = normalizeSsoDomain(body.domain)
    if (!domain) {
      return c.json({ ok: false, error: { code: 'BAD_DOMAIN', message: 'Enter a domain like example.com, without https:// or an @.' } }, 400)
    }
    const userId = c.get('userId') as string
    const result = await ensureDomainChallenge(db, team.orgId, domain, userId)
    if (!result.ok) {
      if (result.code === 'NOT_SET_UP') return notSetUp(c)
      if (result.code === 'DOMAIN_CLAIMED') return c.json({ ok: false, error: { code: result.code, message: result.message } }, 409)
      return c.json({ ok: false, error: { code: 'DB_ERROR', message: result.message } }, 500)
    }
    await logAudit(db, team.projectId, userId, 'settings.updated', 'sso_domain', domain, { action: 'sso_domain_added', domain })
    return c.json({ ok: true, data: publicDomain(result.row) })
  })

  app.post('/v1/admin/sso/domains/verify', jwtAuth, requireEeLicense('sso'), requireFeature('sso'), async (c) => {
    const db = getServiceClient()
    const team = await ssoTeam(c, db, 'verify sign-in domains')
    if (!team.ok) return team.response
    const body = (await c.req.json().catch(() => ({}))) as { domain?: unknown }
    const domain = normalizeSsoDomain(body.domain)
    if (!domain) return c.json({ ok: false, error: { code: 'BAD_DOMAIN', message: 'Enter a domain like example.com.' } }, 400)
    const { data: row, error } = await db
      .from('sso_domain_verifications')
      .select('id, domain, token, status, verified_at, last_checked_at, last_check_error, consecutive_failures')
      .eq('organization_id', team.orgId)
      .eq('domain', domain)
      .maybeSingle()
    if (error) return isMissingRelation(error) ? notSetUp(c) : dbError(c, error)
    if (!row) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: `Add ${domain} first.` } }, 404)

    const check = await deps.checkDomain(domain, row.token as string)
    const now = new Date().toISOString()
    const userId = c.get('userId') as string
    if (check.outcome === 'unreachable') {
      await db.from('sso_domain_verifications').update({ last_checked_at: now, last_check_error: check.detail }).eq('id', row.id)
      return c.json({ ok: false, error: { code: 'DNS_UNREACHABLE', message: 'Could not read DNS right now. Try again in a minute.' } }, 503)
    }
    if (check.outcome === 'not_found') {
      await db.from('sso_domain_verifications').update({ last_checked_at: now, last_check_error: check.detail }).eq('id', row.id)
      return c.json({ ok: false, error: { code: 'TXT_NOT_FOUND', message: `${check.detail} DNS changes can take up to an hour to show.` }, data: publicDomain(row as DomainRow) }, 409)
    }
    const { error: updateErr } = await db
      .from('sso_domain_verifications')
      .update({ status: 'verified', verified_at: row.verified_at ?? now, last_checked_at: now, last_check_error: null, consecutive_failures: 0 })
      .eq('id', row.id)
    if (updateErr) {
      // The partial unique index: another team verified it first.
      if (updateErr.code === '23505') {
        return c.json({ ok: false, error: { code: 'DOMAIN_CLAIMED', message: `${domain} is already verified by another team.` } }, 409)
      }
      return dbError(c, updateErr)
    }
    const sync = await deps.syncDomains(db, team.orgId)
    if (sync.failed.length > 0) log.warn('sso domain sync failed', { orgId: team.orgId, failed: sync.failed })
    await logAudit(db, team.projectId, userId, 'settings.updated', 'sso_domain', domain, {
      action: 'sso_domain_verified',
      domain,
      providersUpdated: sync.updated,
      providersFailed: sync.failed.length,
    })
    return c.json({
      ok: true,
      data: {
        ...publicDomain({ ...(row as DomainRow), status: 'verified', verified_at: row.verified_at ?? now, last_checked_at: now, last_check_error: null }),
        providersUpdated: sync.updated,
        providersFailed: sync.failed.length,
      },
    })
  })

  app.delete('/v1/admin/sso/domains/:domain', jwtAuth, requireEeLicense('sso'), async (c) => {
    const db = getServiceClient()
    const team = await ssoTeam(c, db, 'remove sign-in domains')
    if (!team.ok) return team.response
    const domain = normalizeSsoDomain(c.req.param('domain'))
    if (!domain) return c.json({ ok: false, error: { code: 'BAD_DOMAIN' } }, 400)
    const { data: removed, error } = await db
      .from('sso_domain_verifications')
      .delete()
      .eq('organization_id', team.orgId)
      .eq('domain', domain)
      .select('id')
    if (error) return isMissingRelation(error) ? notSetUp(c) : dbError(c, error)
    if (!removed || removed.length === 0) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404)
    const sync = await deps.syncDomains(db, team.orgId)
    await logAudit(db, team.projectId, c.get('userId') as string, 'settings.deleted', 'sso_domain', domain, {
      action: 'sso_domain_removed',
      domain,
      providersUpdated: sync.updated,
      providersFailed: sync.failed.length,
    })
    return c.json({ ok: true })
  })
}
