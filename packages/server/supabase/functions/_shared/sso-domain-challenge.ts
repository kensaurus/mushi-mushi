/**
 * FILE: packages/server/supabase/functions/_shared/sso-domain-challenge.ts
 * PURPOSE: Start proving an SSO email domain (ADR 0093): one pending
 *          sso_domain_verifications row per team and domain. Kept apart from
 *          api/routes/identity.ts (served by api-loop) so the SSO register
 *          route in api does not pull that route file into api's upload.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { mintDomainToken } from './sso-domains.ts'

export interface DomainRow {
  domain: string
  token: string
  status: 'pending' | 'verified' | 'lapsed'
  verified_at: string | null
  last_checked_at: string | null
  last_check_error: string | null
}

function isMissingRelation(error: { code?: string | null } | null): boolean {
  return error?.code === '42P01' || error?.code === 'PGRST205' || error?.code === '42703' || error?.code === 'PGRST204'
}

/**
 * Start proving a domain: one pending row per team and domain (an existing
 * row keeps its token, so a TXT record already published stays valid).
 * Shared by the SSO domain routes (api-loop) and the SSO register route (api),
 * so api never loads the identity route file.
 */
export async function ensureDomainChallenge(
  db: SupabaseClient,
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
