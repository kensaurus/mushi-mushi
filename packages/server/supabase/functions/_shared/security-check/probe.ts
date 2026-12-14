/**
 * FILE: packages/server/supabase/functions/_shared/security-check/probe.ts
 * PURPOSE: The security check's live tests (ADR 0095): read-only requests
 *          to the customer's own Supabase project that prove a finding is
 *          open, or prove it closed after a fix.
 *
 *   anon_read        GET /rest/v1/<table>?select=*&limit=1 with only the
 *                    public key. Kept: status, row count, column names and a
 *                    sha256 of the response. Never a row's values.
 *   cross_user_read  Opt-in, with two test logins the customer supplied: as
 *                    account A, read account B's rows by B's id (limit 1).
 *                    Kept: the counts. Never the rows, emails or tokens.
 *   anon_list        POST /storage/v1/object/list/<bucket> (limit 1) with
 *                    only the public key. Kept: how many names came back.
 *   auth_settings    GET /auth/v1/settings with the public key: whether anyone
 *                    can get a signed-in session without an email (anonymous
 *                    sign-ins). The same public settings every app reads.
 *   served_bundle    The live site's own scripts, scanned for a Supabase
 *                    secret key (secret-patterns.ts). Kept: path, line and a
 *                    fingerprint of the key. Never the key.
 *
 * Proof of ownership before any request: the target URL is always
 * https://<ref>.supabase.co for the ref the app connected with its own access
 * token, never a URL a caller typed. No writes, ever: every request here is a
 * read, a list or a sign-in.
 *
 * Pure apart from the injected fetch and crypto.subtle (present in Deno and
 * Node), so the tests run it against a fake server.
 */

import { findSecrets, isSupabaseSecretKey } from '../secret-patterns.ts'
import type { AuthSettings, ProbeEvidence, ServedKeyHit } from './check.ts'

export type ProbeFetch = (url: string, init?: RequestInit) => Promise<Response>

export interface ProbeTarget {
  /** The verified 20-character project ref. */
  ref: string
  /** The project's publishable (anon) key. Never a secret key: assertPublicKey refuses one. */
  publicKey: string
}

const REF_RE = /^[a-z0-9]{20}$/
const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_$]{0,62}$/
const BUCKET_RE = /^[A-Za-z0-9_.\- ]{1,100}$/
const TIMEOUT_MS = 10_000
/** Live tests per run, so a large schema cannot turn a check into load. */
export const MAX_PROBES = 25

export function baseUrlOf(ref: string): string {
  if (!REF_RE.test(ref)) throw new Error('not a Supabase project ref')
  return `https://${ref}.supabase.co`
}

/**
 * The project's public auth settings, read with the public key. null when
 * they cannot be read, so nothing is scored on a guess.
 */
export async function readAuthSettings(target: ProbeTarget, fetcher: ProbeFetch): Promise<AuthSettings | null> {
  try {
    const res = await timed(fetcher, `${baseUrlOf(target.ref)}/auth/v1/settings`, { method: 'GET', headers: { ...keyHeaders(target.publicKey), Accept: 'application/json' } })
    if (res.status !== 200) return null
    const v = (await res.json()) as { external?: { anonymous_users?: unknown }; disable_signup?: unknown } | null
    if (!v || typeof v !== 'object' || Array.isArray(v)) return null
    const anon = v.external?.anonymous_users
    const disabled = v.disable_signup
    return { anonymousSignIns: typeof anon === 'boolean' ? anon : null, signupOpen: typeof disabled === 'boolean' ? !disabled : null }
  } catch {
    return null
  }
}

/** Refuse a key that would skip row level security: the live tests must see what the public sees. */
export function assertPublicKey(key: string): void {
  if (isSupabaseSecretKey({ label: key.startsWith('sb_secret_') ? 'Supabase secret key' : 'JWT', value: key })) {
    throw new Error('That is a secret key. Mushi Mushi only takes the publishable (anon) key for live tests.')
  }
}

function keyHeaders(key: string, bearer?: string): Record<string, string> {
  const h: Record<string, string> = { apikey: key }
  // A legacy anon key is a JWT and goes in Authorization too; sb_publishable_ keys do not.
  if (bearer) h.Authorization = `Bearer ${bearer}`
  else if (key.split('.').length === 3) h.Authorization = `Bearer ${key}`
  return h
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function timed(fetcher: ProbeFetch, url: string, init: RequestInit): Promise<Response> {
  const ctl = new AbortController()
  const t = setTimeout(() => ctl.abort(), TIMEOUT_MS)
  try {
    return await fetcher(url, { ...init, signal: ctl.signal, redirect: 'manual' })
  } finally {
    clearTimeout(t)
  }
}

/** `0-0/123` or `*\/0` → 123 / 0; null when absent. */
export function countFromContentRange(h: string | null): number | null {
  const m = h?.match(/\/(\d+)\s*$/)
  return m ? Number(m[1]) : null
}

/**
 * Read one row of `table` with only the public key. reproduced=true when a
 * row came back. The body is hashed and its first row's keys kept; the
 * values are dropped here and go nowhere.
 */
export async function anonReadProbe(
  target: ProbeTarget,
  table: string,
  fetcher: ProbeFetch,
  now: () => Date,
  select = '*',
  /**
   * The settings say nothing filters this relation (a view or materialized
   * view that skips row level security, or a table with it off). Then an
   * empty answer means it holds no rows right now, not that it is closed.
   */
  opts: { unfiltered?: boolean } = {},
): Promise<ProbeEvidence> {
  const at = now().toISOString()
  if (!IDENT_RE.test(table)) return { kind: 'anon_read', at, reproduced: null, detail: 'The table name cannot be tested safely.' }
  // `*`, or the columns anon is granted (probeSelectOf): `*` is refused when one column is not granted.
  const cols = select === '*' ? '*' : select.split(',').filter((c) => IDENT_RE.test(c)).join(',') || '*'
  const url = `${baseUrlOf(target.ref)}/rest/v1/${encodeURIComponent(table)}?select=${cols === '*' ? '*' : encodeURIComponent(cols)}&limit=1`
  let res: Response
  try {
    // count=estimated: exact on small tables, the planner's figure on large ones, so a
    // probe never forces a full count over a customer's big table.
    res = await timed(fetcher, url, { method: 'GET', headers: { ...keyHeaders(target.publicKey), Accept: 'application/json', 'Accept-Profile': 'public', Prefer: 'count=estimated' } })
  } catch (e) {
    return { kind: 'anon_read', at, reproduced: null, detail: `The test request failed: ${String((e as Error)?.message ?? e).slice(0, 120)}` }
  }
  const body = await res.text().catch(() => '')
  const evidenceHash = await sha256Hex(`${table}\n${res.status}\n${body}`)
  if (res.status === 401 || res.status === 403 || res.status === 404) {
    return { kind: 'anon_read', at, reproduced: false, status: res.status, count: 0, evidenceHash, detail: `A request with only the public key was refused (HTTP ${res.status}).` }
  }
  if (res.status !== 200 && res.status !== 206) {
    return { kind: 'anon_read', at, reproduced: null, status: res.status, evidenceHash, detail: `The test got HTTP ${res.status}, so it cannot say.` }
  }
  let rows: unknown[] | null = null
  try {
    const v = JSON.parse(body)
    rows = Array.isArray(v) ? v : null
  } catch {
    rows = null
  }
  if (!rows) return { kind: 'anon_read', at, reproduced: null, status: res.status, evidenceHash, detail: 'The response was not a list of rows, so the test cannot say.' }
  // Reproduced only when a row actually came back: an estimated count can be
  // above zero while row level security hides every row.
  const got = rows.length
  const first = rows[0]
  const columns = first && typeof first === 'object' ? Object.keys(first as Record<string, unknown>).sort().slice(0, 60) : []
  rows = null
  if (got === 0 && opts.unfiltered) {
    return { kind: 'anon_read', at, reproduced: null, status: res.status, count: 0, columns: [], evidenceHash, detail: 'A request with only the public key was let in but read no rows, because it holds none right now. The test cannot say until it has rows.' }
  }
  if (got === 0) return { kind: 'anon_read', at, reproduced: false, status: res.status, count: 0, columns: [], evidenceHash, detail: 'A request with only the public key read no rows.' }
  const count = Math.max(got, countFromContentRange(res.headers.get('content-range')) ?? got)
  return {
    kind: 'anon_read', at, reproduced: true, status: res.status, count, columns, evidenceHash,
    detail: `A request with only the public key can read ${count === 1 ? '1 row' : `about ${count} rows`} (columns: ${columns.slice(0, 8).join(', ')}${columns.length > 8 ? ', …' : ''}). Mushi Mushi kept no row data.`,
  }
}

/** List one name in a bucket with only the public key. */
export async function anonListProbe(target: ProbeTarget, bucket: string, fetcher: ProbeFetch, now: () => Date): Promise<ProbeEvidence> {
  const at = now().toISOString()
  if (!BUCKET_RE.test(bucket)) return { kind: 'anon_list', at, reproduced: null, detail: 'The bucket name cannot be tested safely.' }
  let res: Response
  try {
    res = await timed(fetcher, `${baseUrlOf(target.ref)}/storage/v1/object/list/${encodeURIComponent(bucket)}`, {
      method: 'POST',
      headers: { ...keyHeaders(target.publicKey), 'Content-Type': 'application/json' },
      body: JSON.stringify({ prefix: '', limit: 1, offset: 0 }),
    })
  } catch (e) {
    return { kind: 'anon_list', at, reproduced: null, detail: `The test request failed: ${String((e as Error)?.message ?? e).slice(0, 120)}` }
  }
  const body = await res.text().catch(() => '')
  const evidenceHash = await sha256Hex(`${bucket}\n${res.status}\n${body}`)
  if (res.status >= 400 && res.status < 500) return { kind: 'anon_list', at, reproduced: false, status: res.status, count: 0, evidenceHash, detail: `Listing with only the public key was refused (HTTP ${res.status}).` }
  let n: number | null = null
  try {
    const v = JSON.parse(body)
    n = Array.isArray(v) ? v.length : null
  } catch {
    n = null
  }
  if (res.status !== 200 || n === null) return { kind: 'anon_list', at, reproduced: null, status: res.status, evidenceHash, detail: `The test got HTTP ${res.status}, so it cannot say.` }
  return n > 0
    ? { kind: 'anon_list', at, reproduced: true, status: 200, count: n, evidenceHash, detail: 'Listing with only the public key returned file names. Mushi Mushi kept no names.' }
    : { kind: 'anon_list', at, reproduced: false, status: 200, count: 0, evidenceHash, detail: 'Listing with only the public key returned nothing.' }
}

export interface TestLogin {
  email: string
  password: string
}

interface Session {
  token: string
  userId: string
}

/** Also used by the endpoint probes (ADR 0107) to send as the app's test login A. */
export async function signIn(target: ProbeTarget, login: TestLogin, fetcher: ProbeFetch): Promise<Session | string> {
  let res: Response
  try {
    res = await timed(fetcher, `${baseUrlOf(target.ref)}/auth/v1/token?grant_type=password`, {
      method: 'POST',
      headers: { apikey: target.publicKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: login.email, password: login.password }),
    })
  } catch {
    return 'the sign-in request failed'
  }
  const j = (await res.json().catch(() => null)) as { access_token?: unknown; user?: { id?: unknown } } | null
  if (res.status !== 200 || typeof j?.access_token !== 'string' || typeof j?.user?.id !== 'string') return `sign-in was refused (HTTP ${res.status})`
  return { token: j.access_token, userId: j.user.id }
}

async function countOwned(target: ProbeTarget, s: Session, table: string, column: string, ownerId: string, fetcher: ProbeFetch): Promise<number | null> {
  const url = `${baseUrlOf(target.ref)}/rest/v1/${encodeURIComponent(table)}?select=${encodeURIComponent(column)}&${encodeURIComponent(column)}=eq.${encodeURIComponent(ownerId)}&limit=1`
  try {
    const res = await timed(fetcher, url, { method: 'GET', headers: { ...keyHeaders(target.publicKey, s.token), Accept: 'application/json', 'Accept-Profile': 'public', Prefer: 'count=exact' } })
    const body = await res.text().catch(() => '')
    if (res.status === 401 || res.status === 403) return 0
    if (res.status !== 200 && res.status !== 206) return null
    const fromRange = countFromContentRange(res.headers.get('content-range'))
    if (fromRange !== null) return fromRange
    const v = JSON.parse(body)
    return Array.isArray(v) ? v.length : null
  } catch {
    return null
  }
}

/**
 * Two-account test: can account A read rows that belong to account B? For
 * each table, B's own count first (B must own a row there, or the test cannot
 * say), then A's count of rows whose owner column is B's id.
 */
export async function crossUserProbe(
  target: ProbeTarget,
  logins: { a: TestLogin; b: TestLogin },
  tables: ReadonlyArray<{ table: string; ownerColumn: string }>,
  fetcher: ProbeFetch,
  now: () => Date,
): Promise<Map<string, ProbeEvidence>> {
  const at = now().toISOString()
  const out = new Map<string, ProbeEvidence>()
  const a = await signIn(target, logins.a, fetcher)
  const b = await signIn(target, logins.b, fetcher)
  for (const t of tables.slice(0, MAX_PROBES)) {
    if (typeof a === 'string' || typeof b === 'string') {
      out.set(t.table, { kind: 'cross_user_read', at, reproduced: null, detail: `Test account ${typeof a === 'string' ? 'A' : 'B'}: ${typeof a === 'string' ? a : b}.` })
      continue
    }
    if (a.userId === b.userId) {
      out.set(t.table, { kind: 'cross_user_read', at, reproduced: null, detail: 'Both test logins are the same user. Add two different accounts.' })
      continue
    }
    if (!IDENT_RE.test(t.table) || !IDENT_RE.test(t.ownerColumn)) {
      out.set(t.table, { kind: 'cross_user_read', at, reproduced: null, detail: 'The table or column name cannot be tested safely.' })
      continue
    }
    const own = await countOwned(target, b, t.table, t.ownerColumn, b.userId, fetcher)
    if (!own) {
      out.set(t.table, { kind: 'cross_user_read', at, reproduced: null, count: own, detail: own === 0 ? 'Test account B owns no row in this table, so the test cannot say. Add one row as account B.' : 'Test account B could not read its own rows, so the test cannot say.' })
      continue
    }
    const seen = await countOwned(target, a, t.table, t.ownerColumn, b.userId, fetcher)
    out.set(
      t.table,
      seen === null
        ? { kind: 'cross_user_read', at, reproduced: null, detail: 'The read as account A failed, so the test cannot say.' }
        : seen > 0
          ? { kind: 'cross_user_read', at, reproduced: true, count: seen, detail: `Signed in as test account A, Mushi Mushi read ${seen} of test account B's rows by ${t.ownerColumn}. Mushi Mushi kept no row data.` }
          : { kind: 'cross_user_read', at, reproduced: false, count: 0, detail: `Signed in as test account A, Mushi Mushi read none of test account B's rows (B owns ${own}).` },
    )
  }
  return out
}

/** Same-origin script URLs a page loads, at most `max`. */
export function scriptUrls(html: string, pageUrl: string, max = 12): string[] {
  const base = new URL(pageUrl)
  const out: string[] = []
  for (const m of html.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["'][^>]*>/gi)) {
    try {
      const u = new URL(m[1]!, base)
      if (u.origin !== base.origin || out.includes(u.toString())) continue
      out.push(u.toString())
      if (out.length >= max) break
    } catch {
      // not a URL
    }
  }
  return out
}

const MAX_SCRIPT_BYTES = 5 * 1024 * 1024

/**
 * Fetch the live site's page and its own scripts and look for a Supabase
 * secret key. `fetchText` is the caller's public fetch (SSRF-guarded in
 * production). Returns null when the page could not be read.
 */
export async function scanServedKeys(siteUrl: string, fetchText: (url: string) => Promise<{ status: number; text: string } | null>): Promise<{ hits: ServedKeyHit[]; scripts: number } | null> {
  const page = await fetchText(siteUrl).catch(() => null)
  if (!page || page.status !== 200) return null
  const urls = scriptUrls(page.text, siteUrl)
  const hits: ServedKeyHit[] = []
  const scan = async (text: string, path: string) => {
    for (const m of findSecrets(text.slice(0, MAX_SCRIPT_BYTES), 20)) {
      if (!isSupabaseSecretKey(m)) continue
      hits.push({ path, line: m.line, kind: m.label === 'Supabase secret key' ? 'sb_secret key' : 'service_role key', fingerprint: (await sha256Hex(m.value)).slice(0, 16) })
    }
  }
  await scan(page.text, new URL(siteUrl).pathname || '/')
  for (const u of urls) {
    const r = await fetchText(u).catch(() => null)
    if (r && r.status === 200) await scan(r.text, new URL(u).pathname)
  }
  return { hits, scripts: urls.length }
}
