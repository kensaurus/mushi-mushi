/**
 * FILE: packages/server/supabase/functions/_shared/pq-check/supabase.ts
 * PURPOSE: The Supabase layers of post-quantum readiness (ADR 0136), following Supabase's own
 *          guidance (https://supabase.com/blog/post-quantum-cryptography-and-your-supabase-project,
 *          2026-12-04): move off the legacy HS256 JWT secret to asymmetric signing keys (verified
 *          through /auth/v1/.well-known/jwks.json by kid), and enforce SSL on direct Postgres and
 *          pooler connections with sslmode=verify-full.
 *
 *   - Signing keys: the project's PUBLIC JWKS. No keys = only the legacy shared secret signs.
 *   - With the app's saved Supabase access token (the token the security check and connectors
 *     already use; never asked for here, never logged), two read-only Management API GETs:
 *     /v1/projects/{ref}/ssl-enforcement and /v1/projects/{ref}/config/auth/signing-keys.
 *     A 401/403 is "Not checked: the saved token needs <permission>: Read only".
 *
 * Nothing is changed, rotated or re-encrypted (Supabase: "don't rush rotation, don't re-encrypt
 * stored data"). Pure parsers; fetches are injected.
 */

/** A Supabase project ref: 20 lowercase letters. */
export const SUPABASE_REF_RE = /^[a-z]{20}$/

export const supabaseHost = (ref: string) => `${ref}.supabase.co`
export const jwksUrl = (ref: string) => `https://${supabaseHost(ref)}/auth/v1/.well-known/jwks.json`
const MGMT = 'https://api.supabase.com'

export type JwksFact =
  | { kind: 'legacy_only' }
  | { kind: 'signing_keys'; algs: string[] }
  | { kind: 'unreadable'; why: string }

/** The JWKS body → what signs sign-ins. */
export function parseJwks(status: number, text: string): JwksFact {
  if (status < 200 || status >= 300) return { kind: 'unreadable', why: `the key list answered ${status}` }
  let json: unknown
  try {
    json = JSON.parse(text)
  } catch {
    return { kind: 'unreadable', why: 'the key list is not JSON' }
  }
  const keys = (json as { keys?: unknown })?.keys
  if (!Array.isArray(keys)) return { kind: 'unreadable', why: 'the key list has no keys field' }
  if (keys.length === 0) return { kind: 'legacy_only' }
  const algs = [...new Set(keys.map((k) => String((k as { alg?: unknown })?.alg ?? (k as { kty?: unknown })?.kty ?? 'unknown')))].sort()
  return { kind: 'signing_keys', algs }
}

export type SslFact =
  | { kind: 'enforced' }
  | { kind: 'not_enforced' }
  | { kind: 'forbidden'; permission: string }
  | { kind: 'no_token' }
  | { kind: 'unreadable'; why: string }

export function parseSslEnforcement(status: number, text: string): SslFact {
  if (status === 401 || status === 403) return { kind: 'forbidden', permission: 'Database: Read only' }
  if (status < 200 || status >= 300) return { kind: 'unreadable', why: `Supabase answered ${status}` }
  try {
    const json = JSON.parse(text) as { currentConfig?: { database?: unknown } }
    const db = json?.currentConfig?.database
    if (typeof db !== 'boolean') return { kind: 'unreadable', why: 'the answer has no currentConfig.database' }
    return db ? { kind: 'enforced' } : { kind: 'not_enforced' }
  } catch {
    return { kind: 'unreadable', why: 'the answer is not JSON' }
  }
}

export type SigningKeysFact =
  | { kind: 'read'; inUse: { algorithm: string } | null }
  | { kind: 'forbidden'; permission: string }
  | { kind: 'no_token' }
  | { kind: 'unreadable'; why: string }

export function parseSigningKeys(status: number, text: string): SigningKeysFact {
  if (status === 401 || status === 403) return { kind: 'forbidden', permission: 'Auth: Read only' }
  if (status < 200 || status >= 300) return { kind: 'unreadable', why: `Supabase answered ${status}` }
  try {
    const json = JSON.parse(text) as unknown
    const keys = Array.isArray(json) ? json : (json as { keys?: unknown })?.keys
    if (!Array.isArray(keys)) return { kind: 'unreadable', why: 'the answer has no keys' }
    const inUse = keys.find((k) => (k as { status?: unknown })?.status === 'in_use') as { algorithm?: unknown } | undefined
    return { kind: 'read', inUse: inUse ? { algorithm: String(inUse.algorithm ?? 'unknown') } : null }
  } catch {
    return { kind: 'unreadable', why: 'the answer is not JSON' }
  }
}

export interface SupabasePqFacts {
  ref: string | null
  jwks: JwksFact | null
  ssl: SslFact
  signingKeys: SigningKeysFact
}

export interface SupabasePqDeps {
  /** SSRF-safe public fetch (publicFetch). */
  publicGet: (url: string) => Promise<{ status: number; text: string }>
  /** The app's saved token, or null. Never logged, never returned. */
  token: () => Promise<string | null>
  /** A GET to the Management API with the token as Bearer. */
  mgmtGet: (url: string, token: string) => Promise<{ status: number; text: string }>
}

const errText = (err: unknown) => ((err as Error)?.message ?? String(err)).slice(0, 160)

/** Read the Supabase layers for one project ref. Never rejects. */
export async function readSupabasePq(ref: string | null, deps: SupabasePqDeps): Promise<SupabasePqFacts> {
  if (!ref || !SUPABASE_REF_RE.test(ref)) return { ref: null, jwks: null, ssl: { kind: 'no_token' }, signingKeys: { kind: 'no_token' } }
  const jwks = await deps.publicGet(jwksUrl(ref)).then((r) => parseJwks(r.status, r.text), (err): JwksFact => ({ kind: 'unreadable', why: errText(err) }))
  let token: string | null = null
  try {
    token = await deps.token()
  } catch {
    token = null
  }
  if (!token) return { ref, jwks, ssl: { kind: 'no_token' }, signingKeys: { kind: 'no_token' } }
  const [ssl, signingKeys] = await Promise.all([
    deps.mgmtGet(`${MGMT}/v1/projects/${ref}/ssl-enforcement`, token).then((r) => parseSslEnforcement(r.status, r.text), (err): SslFact => ({ kind: 'unreadable', why: errText(err) })),
    deps.mgmtGet(`${MGMT}/v1/projects/${ref}/config/auth/signing-keys`, token).then((r) => parseSigningKeys(r.status, r.text), (err): SigningKeysFact => ({ kind: 'unreadable', why: errText(err) })),
  ])
  return { ref, jwks, ssl, signingKeys }
}
