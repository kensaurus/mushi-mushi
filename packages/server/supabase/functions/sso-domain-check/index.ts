// ============================================================
// sso-domain-check — daily re-check of SSO domain proof (ADR 0093).
//
// Trigger: pg_cron daily at 04:52 UTC (mushi-sso-domain-check, migration
//          20261202240000).
// Auth:    requireServiceRoleAuth (internal only).
//
// For every verified domain checked more than 20 hours ago, and every
// pending one added in the last 14 days, re-read the DNS TXT record. A
// verified domain lapses after LAPSE_AFTER_FAILURES definite misses in a row
// (a resolver outage is not a miss); a pending one becomes verified when its
// record shows up. Then every team with SSO providers gets its Supabase Auth
// domains set to exactly its verified ones, which also removes any domain
// that was routed before proof was required.
// Outbound hosts: cloudflare-dns.com, dns.google, Supabase Auth.
// ============================================================

import { getServiceClient } from '../_shared/db.ts'
import { log } from '../_shared/logger.ts'
import { withSentry } from '../_shared/sentry.ts'
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { checkDomainTxt, goTrueAdminFromEnv, nextStateAfterCheck, syncOrgProviderDomains } from '../_shared/sso-domains.ts'
import { runSsoDomainCheck } from './run.ts'

declare const Deno: {
  serve(handler: (req: Request) => Response | Promise<Response>): void
}

const slog = log.child('sso-domain-check')

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

async function handler(req: Request): Promise<Response> {
  const authResp = requireServiceRoleAuth(req)
  if (authResp) return authResp
  const gotrue = goTrueAdminFromEnv()
  if (!gotrue) return json({ ok: false, error: 'SUPABASE_URL or service key missing' }, 500)
  const db = getServiceClient()
  try {
    const summary = await runSsoDomainCheck(db, {
      check: (domain, token) => checkDomainTxt(domain, token),
      nextState: nextStateAfterCheck,
      sync: (orgId) => syncOrgProviderDomains(db, orgId, gotrue),
      now: () => new Date(),
    })
    slog.info('sso domain check done', { ...summary })
    return json({ ok: true, data: summary })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    slog.error('sso domain check failed', { error: message })
    // The detail stays in the log; the caller gets a fixed message.
    return json({ ok: false, error: 'SSO domain check failed; see the function log' }, 500)
  }
}

if (typeof Deno !== 'undefined') {
  Deno.serve(withSentry('sso-domain-check', handler))
}
