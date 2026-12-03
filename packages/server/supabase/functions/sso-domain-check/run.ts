/**
 * FILE: packages/server/supabase/functions/sso-domain-check/run.ts
 * PURPOSE: The daily SSO domain re-check (ADR 0093), with the network passed
 *          in so tests drive it. See index.ts for the schedule.
 */
import type { DomainCheck, RecheckState } from '../_shared/sso-domains.ts'

// deno-lint-ignore no-explicit-any
type Db = any

export interface SsoDomainCheckDeps {
  check: (domain: string, token: string) => Promise<DomainCheck>
  nextState: (row: RecheckState, check: DomainCheck) => { status: RecheckState['status']; consecutive_failures: number; changed: boolean }
  sync: (organizationId: string) => Promise<{ updated: number; failed: Array<{ configId: string; error: string }> }>
  now: () => Date
}

export interface SsoDomainCheckSummary {
  checked: number
  verified: number
  lapsed: number
  unreachable: number
  teamsSynced: number
  syncFailures: number
}

const RECHECK_AFTER_MS = 20 * 60 * 60 * 1000
const PENDING_WINDOW_MS = 14 * 24 * 60 * 60 * 1000
const MAX_ROWS = 500

interface Row extends RecheckState {
  id: string
  organization_id: string
  domain: string
  token: string
  verified_at: string | null
  last_checked_at: string | null
  created_at: string
}

export async function runSsoDomainCheck(db: Db, deps: SsoDomainCheckDeps): Promise<SsoDomainCheckSummary> {
  const now = deps.now()
  const summary: SsoDomainCheckSummary = { checked: 0, verified: 0, lapsed: 0, unreachable: 0, teamsSynced: 0, syncFailures: 0 }

  const { data, error } = await db
    .from('sso_domain_verifications')
    .select('id, organization_id, domain, token, status, consecutive_failures, verified_at, last_checked_at, created_at')
    .in('status', ['verified', 'pending'])
    .order('last_checked_at', { ascending: true, nullsFirst: true })
    .limit(MAX_ROWS)
  if (error) throw new Error(`sso_domain_verifications read failed: ${error.message}`)

  const touchedOrgs = new Set<string>()
  for (const row of (data ?? []) as Row[]) {
    const last = row.last_checked_at ? Date.parse(row.last_checked_at) : 0
    if (row.status === 'verified' && now.getTime() - last < RECHECK_AFTER_MS) continue
    if (row.status === 'pending' && now.getTime() - Date.parse(row.created_at) > PENDING_WINDOW_MS) continue

    const check = await deps.check(row.domain, row.token)
    summary.checked += 1
    if (check.outcome === 'unreachable') {
      summary.unreachable += 1
      continue
    }
    const next = deps.nextState(row, check)
    const patch: Record<string, unknown> = {
      status: next.status,
      consecutive_failures: next.consecutive_failures,
      last_checked_at: now.toISOString(),
      last_check_error: check.outcome === 'not_found' ? check.detail : null,
    }
    if (next.status === 'verified' && !row.verified_at) patch.verified_at = now.toISOString()
    const { error: updateErr } = await db.from('sso_domain_verifications').update(patch).eq('id', row.id)
    if (updateErr) {
      // Another team verified the same domain first (partial unique index):
      // this row stays pending.
      if (updateErr.code === '23505') continue
      throw new Error(`sso_domain_verifications update failed: ${updateErr.message}`)
    }
    if (next.changed) {
      if (next.status === 'verified') summary.verified += 1
      if (next.status === 'lapsed') summary.lapsed += 1
      touchedOrgs.add(row.organization_id)
    }
  }

  // Every team with an SSO provider: route exactly its verified domains.
  // This also strips domains that were routed before proof was required.
  const { data: configs, error: cfgErr } = await db
    .from('enterprise_sso_configs')
    .select('project_id, projects!inner(organization_id)')
    .not('sso_provider_id', 'is', null)
    .eq('is_active', true)
  if (cfgErr) throw new Error(`enterprise_sso_configs read failed: ${cfgErr.message}`)
  for (const cfg of (configs ?? []) as Array<{ projects: { organization_id: string | null } | null }>) {
    const orgId = cfg.projects?.organization_id
    if (orgId) touchedOrgs.add(orgId)
  }
  for (const orgId of touchedOrgs) {
    const result = await deps.sync(orgId)
    summary.teamsSynced += 1
    summary.syncFailures += result.failed.length
  }
  return summary
}
