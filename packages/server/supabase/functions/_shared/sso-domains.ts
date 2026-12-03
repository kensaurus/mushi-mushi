/**
 * FILE: packages/server/supabase/functions/_shared/sso-domains.ts
 * PURPOSE: SSO email domains route sign-in only after the team proves it
 *          controls them (ADR 0093). The proof is a DNS TXT record:
 *
 *            _mushi-verification.<domain>  TXT  "mushi-domain-verification=<token>"
 *
 *          One token per team and domain (sso_domain_verifications). Only
 *          verified domains are sent to Supabase Auth; unverified ones stay
 *          in Mushi's table and never route anyone. The daily check
 *          (sso-domain-check) re-reads every verified record and lapses a
 *          domain after LAPSE_AFTER_FAILURES definite misses in a row; a
 *          resolver outage is not a miss.
 *
 *          DNS is read over HTTPS (Cloudflare, then Google) so it works in
 *          the edge runtime. Everything that touches the network is passed
 *          in, so tests run without it.
 */

export const TXT_RECORD_PREFIX = '_mushi-verification'
export const TXT_VALUE_PREFIX = 'mushi-domain-verification='
export const LAPSE_AFTER_FAILURES = 3

const LABEL = '[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?'
const TLD = '[a-z]([a-z0-9-]{0,61}[a-z0-9])?'
const DOMAIN_RE = new RegExp(`^(${LABEL}\\.)+${TLD}$`)

/**
 * A lower-case domain without a trailing dot, or null when it is not a
 * plain multi-label host name (no wildcards, IPs, ports, paths or emails).
 */
export function normalizeSsoDomain(input: unknown): string | null {
  if (typeof input !== 'string') return null
  let d = input.trim().toLowerCase()
  if (d.startsWith('@')) d = d.slice(1)
  if (d.endsWith('.')) d = d.slice(0, -1)
  if (d.length === 0 || d.length > 253) return null
  if (!DOMAIN_RE.test(d)) return null
  return d
}

export function domainChallenge(domain: string, token: string): { recordName: string; recordType: 'TXT'; recordValue: string } {
  return {
    recordName: `${TXT_RECORD_PREFIX}.${domain}`,
    recordType: 'TXT',
    recordValue: `${TXT_VALUE_PREFIX}${token}`,
  }
}

/** 48 hex characters from the platform CSPRNG. */
export function mintDomainToken(): string {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
}

export type TxtLookup =
  | { ok: true; records: string[] }
  /** The resolver answered: the name has no TXT records (or does not exist). */
  | { ok: true; records: []; missing: true }
  | { ok: false; error: string }

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>

const DOH_ENDPOINTS = [
  'https://cloudflare-dns.com/dns-query',
  'https://dns.google/resolve',
] as const

/** Join a TXT answer's quoted strings ("abc" "def" → abcdef). */
export function parseTxtData(data: string): string {
  const parts = data.match(/"((?:[^"\\]|\\.)*)"/g)
  if (!parts) return data.trim()
  return parts.map((p) => p.slice(1, -1).replace(/\\(.)/g, '$1')).join('')
}

/**
 * TXT records for `name` over DNS-over-HTTPS. Tries each resolver in turn;
 * `ok: false` only when none answered.
 */
export async function lookupTxt(name: string, fetcher: FetchLike = fetch): Promise<TxtLookup> {
  let lastError = 'no resolver answered'
  for (const endpoint of DOH_ENDPOINTS) {
    try {
      const url = `${endpoint}?name=${encodeURIComponent(name)}&type=TXT`
      const res = await fetcher(url, {
        headers: { accept: 'application/dns-json' },
        signal: AbortSignal.timeout(5_000),
      })
      if (!res.ok) {
        lastError = `${new URL(endpoint).host} answered ${res.status}`
        continue
      }
      const body = (await res.json()) as { Status?: number; Answer?: Array<{ type?: number; data?: string }> }
      // RCODE 3 = NXDOMAIN: a definite "no such name".
      if (body.Status === 3) return { ok: true, records: [], missing: true }
      if (body.Status !== 0) {
        lastError = `${new URL(endpoint).host} answered DNS status ${body.Status}`
        continue
      }
      const records = (body.Answer ?? [])
        .filter((a) => a.type === 16 && typeof a.data === 'string')
        .map((a) => parseTxtData(a.data as string))
      return records.length > 0 ? { ok: true, records } : { ok: true, records: [], missing: true }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }
  return { ok: false, error: lastError }
}

export type DomainCheck =
  | { outcome: 'verified' }
  /** The resolver answered and the record is not there. */
  | { outcome: 'not_found'; detail: string }
  /** No resolver answered: try again later, do not count it as a miss. */
  | { outcome: 'unreachable'; detail: string }

export async function checkDomainTxt(
  domain: string,
  token: string,
  lookup: (name: string) => Promise<TxtLookup> = (n) => lookupTxt(n),
): Promise<DomainCheck> {
  const { recordName, recordValue } = domainChallenge(domain, token)
  const answer = await lookup(recordName)
  if (!answer.ok) return { outcome: 'unreachable', detail: answer.error }
  if (answer.records.some((r) => r.trim() === recordValue)) return { outcome: 'verified' }
  return {
    outcome: 'not_found',
    detail: answer.records.length === 0
      ? `No TXT record at ${recordName} yet.`
      : `The TXT record at ${recordName} does not match. It should be ${recordValue}.`,
  }
}

export interface RecheckState {
  status: 'pending' | 'verified' | 'lapsed'
  consecutive_failures: number
}

/** The row's next state after a daily check. */
export function nextStateAfterCheck(
  row: RecheckState,
  check: DomainCheck,
): { status: RecheckState['status']; consecutive_failures: number; changed: boolean } {
  if (check.outcome === 'unreachable') {
    return { status: row.status, consecutive_failures: row.consecutive_failures, changed: false }
  }
  if (check.outcome === 'verified') {
    return { status: 'verified', consecutive_failures: 0, changed: row.status !== 'verified' }
  }
  const failures = row.consecutive_failures + 1
  if (row.status === 'verified' && failures >= LAPSE_AFTER_FAILURES) {
    return { status: 'lapsed', consecutive_failures: failures, changed: true }
  }
  return { status: row.status, consecutive_failures: failures, changed: false }
}

/** The domains of an SSO config that may route sign-in: requested ∩ verified. */
export function routableDomains(requested: readonly string[] | null | undefined, verified: ReadonlySet<string>): string[] {
  const out = new Set<string>()
  for (const raw of requested ?? []) {
    const d = normalizeSsoDomain(raw)
    if (d && verified.has(d)) out.add(d)
  }
  return [...out].sort()
}

// ── Database + Supabase Auth ────────────────────────────────────────────────

// deno-lint-ignore no-explicit-any
type Db = any

export interface GoTrueAdmin {
  url: string
  serviceKey: string
  fetcher?: FetchLike
}

export function goTrueAdminFromEnv(): GoTrueAdmin | null {
  const env = (globalThis as { Deno?: { env: { get(n: string): string | undefined } } }).Deno?.env
  const url = env?.get('SUPABASE_URL')
  const serviceKey = env?.get('SUPABASE_SERVICE_ROLE_KEY')
  return url && serviceKey ? { url, serviceKey } : null
}

export async function verifiedDomainsForOrg(db: Db, organizationId: string): Promise<Set<string>> {
  const { data, error } = await db
    .from('sso_domain_verifications')
    .select('domain')
    .eq('organization_id', organizationId)
    .eq('status', 'verified')
  if (error) throw new Error(`sso_domain_verifications read failed: ${error.message}`)
  return new Set(((data ?? []) as Array<{ domain: string }>).map((r) => r.domain))
}

/**
 * Point every registered SAML provider of the team's apps at its verified
 * domains only. Returns how many providers were updated and the failures.
 */
export async function syncOrgProviderDomains(
  db: Db,
  organizationId: string,
  gotrue: GoTrueAdmin,
): Promise<{ updated: number; failed: Array<{ configId: string; error: string }> }> {
  const verified = await verifiedDomainsForOrg(db, organizationId)
  const { data: projects, error: projectsErr } = await db
    .from('projects')
    .select('id')
    .eq('organization_id', organizationId)
  if (projectsErr) throw new Error(`projects read failed: ${projectsErr.message}`)
  const projectIds = ((projects ?? []) as Array<{ id: string }>).map((p) => p.id)
  if (projectIds.length === 0) return { updated: 0, failed: [] }
  const { data: configs, error: configsErr } = await db
    .from('enterprise_sso_configs')
    .select('id, sso_provider_id, domains, is_active')
    .in('project_id', projectIds)
  if (configsErr) throw new Error(`enterprise_sso_configs read failed: ${configsErr.message}`)
  const fetcher = gotrue.fetcher ?? fetch
  let updated = 0
  const failed: Array<{ configId: string; error: string }> = []
  for (const cfg of (configs ?? []) as Array<{ id: string; sso_provider_id: string | null; domains: string[] | null; is_active: boolean }>) {
    if (!cfg.sso_provider_id || !cfg.is_active) continue
    const domains = routableDomains(cfg.domains, verified)
    try {
      const res = await fetcher(`${gotrue.url}/auth/v1/admin/sso/providers/${cfg.sso_provider_id}`, {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          apikey: gotrue.serviceKey,
          Authorization: `Bearer ${gotrue.serviceKey}`,
        },
        body: JSON.stringify({ domains }),
      })
      if (!res.ok) {
        failed.push({ configId: cfg.id, error: `Supabase Auth ${res.status}: ${(await res.text()).slice(0, 200)}` })
        continue
      }
      updated += 1
    } catch (err) {
      failed.push({ configId: cfg.id, error: err instanceof Error ? err.message : String(err) })
    }
  }
  return { updated, failed }
}
