/**
 * FILE: packages/server/supabase/functions/_shared/mcp-oauth-cimd.ts
 * PURPOSE: OAuth Client ID Metadata Documents (CIMD) for the hosted MCP
 *          authorization server (ADR 0097).
 *
 * A client may use an https URL as its client_id instead of registering
 * (RFC 7591). The URL serves a JSON document naming the client and its
 * redirect URIs. Claude uses https://claude.ai/oauth/mcp-oauth-client-metadata
 * and Claude Code https://claude.ai/oauth/claude-code-client-metadata; any
 * valid document is accepted, with no allowlist.
 *
 * Fetching a URL a caller chose is a server-side request (SSRF) surface, so:
 *   - https only, default port, no userinfo, no fragment, a path, a dotted DNS
 *     name (no IP literal, no localhost / .local / .internal names);
 *   - every address the name resolves to must be public (Deno.resolveDns,
 *     which the Supabase edge runtime exposes since 1.0.18); when names
 *     cannot be resolved the fetch is refused. Residual: a name that changes
 *     answer between that check and the fetch (DNS rebinding) is not caught;
 *   - redirects are not followed, 5 s timeout, 64 KB cap, JSON only;
 *   - the document's client_id must equal the URL exactly, every redirect URI
 *     must pass the same policy as registration, and the client must be a
 *     public client (token_endpoint_auth_method "none").
 * Nothing from the response reaches the caller except the client name and
 * redirect URIs of a document that passed all of that.
 *
 * The result is kept as a mcp_oauth_clients row keyed by metadata_url, so
 * authorization requests keep their uuid client_id; it is fetched again after
 * CIMD_CACHE_MS.
 */
import type { getServiceClient } from './db.ts'
import { isAllowedRedirectUri } from './mcp-oauth-helpers.ts'

type Db = ReturnType<typeof getServiceClient>

export const CIMD_MAX_BYTES = 64 * 1024
export const CIMD_TIMEOUT_MS = 5_000
export const CIMD_CACHE_MS = 10 * 60_000

export interface CimdDocument {
  clientName: string | null
  redirectUris: string[]
}

export type CimdResult<T> = { ok: true; value: T } | { ok: false; reason: string }

/** True when a client_id is a URL (CIMD) rather than a registered uuid. */
export function isCimdClientId(clientId: string): boolean {
  return clientId.startsWith('https://')
}

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.home.arpa', '.intranet', '.corp']

/** Why this client_id URL may not be fetched, or null when it may. */
export function cimdUrlProblem(raw: string): string | null {
  if (raw.length > 2000) return 'client_id URL is too long'
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return 'client_id is not a valid URL'
  }
  if (url.protocol !== 'https:') return 'client_id URL must use https'
  if (url.username || url.password) return 'client_id URL must not contain credentials'
  if (url.port && url.port !== '443') return 'client_id URL must use the default https port'
  if (url.hash || raw.includes('#')) return 'client_id URL must not contain a fragment'
  if (url.pathname === '/' || url.pathname === '') return 'client_id URL must have a path'
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  if (host.startsWith('[') || host.includes(':') || /^[0-9.]+$/.test(host) || /^0x/i.test(host)) {
    return 'client_id URL must use a DNS name, not an IP address'
  }
  if (!host.includes('.')) return 'client_id URL must use a public DNS name'
  if (host === 'localhost' || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    return 'client_id URL must use a public DNS name'
  }
  return null
}

function ipv4Octets(ip: string): number[] | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  const out = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN))
  return out.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? out : null
}

function isPublicIpv4(ip: string): boolean {
  const o = ipv4Octets(ip)
  if (!o) return false
  const [a, b, c] = o
  if (a === 0 || a === 10 || a === 127) return false
  if (a === 100 && b >= 64 && b <= 127) return false // CGNAT
  if (a === 169 && b === 254) return false // link-local, cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false
  if (a === 198 && (b === 18 || b === 19)) return false
  if (a === 198 && b === 51 && c === 100) return false
  if (a === 203 && b === 0 && c === 113) return false
  if (a >= 224) return false // multicast, reserved, broadcast
  return true
}

/** True when an address (IPv4 or IPv6) is publicly routable. */
export function isPublicIp(ip: string): boolean {
  const lower = ip.toLowerCase().replace(/^\[|\]$/g, '')
  if (!lower.includes(':')) return isPublicIpv4(lower)
  if (lower === '::' || lower === '::1') return false
  const mapped = lower.match(/^(?:::ffff:|64:ff9b::)(\d+\.\d+\.\d+\.\d+)$/)
  if (mapped) return isPublicIpv4(mapped[1])
  if (lower.startsWith('::ffff:') || lower.startsWith('64:ff9b:')) return false
  const first = parseInt(lower.split(':')[0] || '0', 16)
  if ((first & 0xfe00) === 0xfc00) return false // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return false // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return false // multicast
  if (lower.startsWith('2001:db8:') || lower.startsWith('2001:0db8:')) return false
  return true
}

export type DnsResolver = (host: string, type: 'A' | 'AAAA') => Promise<string[]>

function defaultResolver(): DnsResolver | null {
  const d = (globalThis as { Deno?: { resolveDns?: DnsResolver } }).Deno
  return typeof d?.resolveDns === 'function' ? (h, t) => d.resolveDns!(h, t) : null
}

/** 'ok' when every address is public; 'unavailable' when this runtime cannot resolve names. */
export async function checkHostResolvesPublic(
  host: string,
  resolver: DnsResolver | null = defaultResolver(),
): Promise<'ok' | 'private' | 'unresolved' | 'unavailable'> {
  if (!resolver) return 'unavailable'
  const addrs: string[] = []
  let anyAnswered = false
  for (const type of ['A', 'AAAA'] as const) {
    try {
      addrs.push(...(await resolver(host, type)))
      anyAnswered = true
    } catch (e) {
      const name = (e as { name?: string })?.name ?? ''
      if (name === 'NotSupported' || name === 'PermissionDenied' || name === 'NotCapable') return 'unavailable'
    }
  }
  if (!anyAnswered || addrs.length === 0) return 'unresolved'
  return addrs.every(isPublicIp) ? 'ok' : 'private'
}

/** Validate a fetched document against the URL it came from. */
export function parseCimdDocument(url: string, body: unknown): CimdResult<CimdDocument> {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { ok: false, reason: 'document is not a JSON object' }
  const d = body as Record<string, unknown>
  if (d.client_id !== url) return { ok: false, reason: 'document client_id does not equal its URL' }
  const method = d.token_endpoint_auth_method
  if (method !== undefined && method !== 'none') {
    return { ok: false, reason: 'only public clients (token_endpoint_auth_method "none") are supported' }
  }
  if ('client_secret' in d) return { ok: false, reason: 'document must not contain a client_secret' }
  if (d.grant_types !== undefined) {
    if (!Array.isArray(d.grant_types) || !d.grant_types.includes('authorization_code')) {
      return { ok: false, reason: 'grant_types must include authorization_code' }
    }
  }
  const uris = Array.isArray(d.redirect_uris) ? d.redirect_uris : null
  if (!uris || uris.length === 0 || uris.length > 10 || !uris.every((u) => typeof u === 'string')) {
    return { ok: false, reason: 'redirect_uris must list 1 to 10 URIs' }
  }
  for (const uri of uris as string[]) {
    if (uri.length > 2000 || !isAllowedRedirectUri(uri)) return { ok: false, reason: `redirect URI not allowed: ${uri.slice(0, 200)}` }
  }
  const name = typeof d.client_name === 'string' && d.client_name.trim() ? d.client_name.trim().slice(0, 128) : null
  return { ok: true, value: { clientName: name, redirectUris: uris as string[] } }
}

async function readCapped(res: Response, max: number): Promise<string | null> {
  const declared = Number(res.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > max) return null
  if (!res.body) return ''
  const reader = res.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > max) {
      await reader.cancel().catch(() => {})
      return null
    }
    chunks.push(value)
  }
  const all = new Uint8Array(total)
  let off = 0
  for (const c of chunks) {
    all.set(c, off)
    off += c.byteLength
  }
  return new TextDecoder().decode(all)
}

export interface CimdFetchDeps {
  fetch?: typeof fetch
  resolver?: DnsResolver | null
}

/** Fetch and validate a client's metadata document under the rules in the file header. */
export async function fetchCimdDocument(url: string, deps: CimdFetchDeps = {}): Promise<CimdResult<CimdDocument>> {
  const problem = cimdUrlProblem(url)
  if (problem) return { ok: false, reason: problem }
  const host = new URL(url).hostname.toLowerCase()
  const dns = await checkHostResolvesPublic(host, deps.resolver === undefined ? defaultResolver() : deps.resolver)
  if (dns === 'private') return { ok: false, reason: 'client_id URL resolves to a private address' }
  if (dns === 'unresolved') return { ok: false, reason: 'client_id URL host does not resolve' }
  if (dns === 'unavailable') return { ok: false, reason: 'client_id URL host could not be checked' }

  let res: Response
  try {
    res = await (deps.fetch ?? fetch)(url, {
      method: 'GET',
      redirect: 'manual',
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(CIMD_TIMEOUT_MS),
    })
  } catch {
    return { ok: false, reason: 'client metadata document could not be fetched' }
  }
  if (res.status >= 300 && res.status < 400) return { ok: false, reason: 'client metadata document redirects; redirects are not followed' }
  if (res.status !== 200) return { ok: false, reason: `client metadata document returned HTTP ${res.status}` }
  const type = (res.headers.get('content-type') ?? '').toLowerCase()
  if (!type.includes('json')) return { ok: false, reason: 'client metadata document is not JSON' }
  const text = await readCapped(res, CIMD_MAX_BYTES).catch(() => null)
  if (text === null) return { ok: false, reason: 'client metadata document is larger than 64 KB' }
  let body: unknown
  try {
    body = JSON.parse(text)
  } catch {
    return { ok: false, reason: 'client metadata document is not valid JSON' }
  }
  return parseCimdDocument(url, body)
}

export interface ResolvedClient {
  clientId: string
  clientName: string | null
  redirectUris: string[]
}

/**
 * The mcp_oauth_clients row for a CIMD client_id URL, fetching the document
 * when there is no row or it is older than CIMD_CACHE_MS. Fails closed: a
 * stale row whose document can no longer be fetched is not used.
 */
export async function resolveCimdClient(
  db: Db,
  url: string,
  nowMs: number,
  deps: CimdFetchDeps = {},
): Promise<CimdResult<ResolvedClient>> {
  const problem = cimdUrlProblem(url)
  if (problem) return { ok: false, reason: problem }
  const { data: cached } = await db
    .from('mcp_oauth_clients')
    .select('client_id, client_name, redirect_uris, metadata_fetched_at')
    .eq('metadata_url', url)
    .maybeSingle()
  const fetchedAt = cached?.metadata_fetched_at ? Date.parse(cached.metadata_fetched_at as string) : NaN
  if (cached && Number.isFinite(fetchedAt) && nowMs - fetchedAt < CIMD_CACHE_MS) {
    return {
      ok: true,
      value: { clientId: cached.client_id as string, clientName: (cached.client_name as string | null) ?? null, redirectUris: cached.redirect_uris as string[] },
    }
  }

  const doc = await fetchCimdDocument(url, deps)
  if (!doc.ok) return doc
  const fields = {
    client_name: doc.value.clientName,
    redirect_uris: doc.value.redirectUris,
    metadata_fetched_at: new Date(nowMs).toISOString(),
  }
  if (cached) {
    await db.from('mcp_oauth_clients').update(fields).eq('client_id', cached.client_id)
    return { ok: true, value: { clientId: cached.client_id as string, ...doc.value } }
  }
  const { data: inserted, error } = await db
    .from('mcp_oauth_clients')
    .insert({ ...fields, client_id: crypto.randomUUID(), metadata_url: url, token_endpoint_auth_method: 'none' })
    .select('client_id')
    .single()
  if (inserted && !error) return { ok: true, value: { clientId: inserted.client_id as string, ...doc.value } }
  // Lost an insert race with another request for the same URL.
  const { data: raced } = await db.from('mcp_oauth_clients').select('client_id').eq('metadata_url', url).maybeSingle()
  if (raced) return { ok: true, value: { clientId: raced.client_id as string, ...doc.value } }
  return { ok: false, reason: 'could not store the client' }
}

/**
 * The internal client uuid for a client_id presented at the token endpoint:
 * a registered uuid as is, a CIMD URL via its row (no fetch here; the
 * authorization request already fetched it). Null when unknown.
 */
export async function lookupClientUuid(db: Db, presented: string): Promise<string | null> {
  const id = presented.trim()
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return id.toLowerCase()
  if (!isCimdClientId(id) || cimdUrlProblem(id)) return null
  const { data } = await db.from('mcp_oauth_clients').select('client_id').eq('metadata_url', id).maybeSingle()
  return (data?.client_id as string | undefined) ?? null
}
