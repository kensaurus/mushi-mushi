/**
 * FILE: packages/server/supabase/functions/_shared/web-fetch-provider.ts
 * PURPOSE: Who reads and maps public web pages for Mushi Mushi, and what each
 *          one can do (owner 2026-12-09: "Can't we use open source instead of
 *          Firecrawl … and let the user change or host it?").
 *
 *   - `firecrawl`: Firecrawl's cloud (api.firecrawl.dev), every ability.
 *   - `firecrawl_compatible`: a Firecrawl the person hosts, at the address
 *     saved with its key (`byok_keys.base_url`). Firecrawl's self-hosted
 *     stack has no screenshot or page-action engine ("Screenshots or page
 *     actions | Not available in the default stack", docs.firecrawl.dev/
 *     contributing/self-host, read 2026-12-09), no monitors and no credit
 *     count. It maps, reads (scrape, batch) and searches.
 *
 * A feature asks `canDo(provider, cap)` before it starts, and says what is
 * missing (`providerCannotMessage`) instead of failing at the provider.
 *
 * SSRF: the person's address is a URL Mushi's servers call with a key, so it
 * passes `checkProviderAddress` when saved (https only, a public host, the
 * default port, no user:password, no query) and `assertProviderAddress` on
 * every call (the same rules, plus DNS: every A/AAAA answer must be public,
 * against DNS rebinding). Calls never follow redirects. A screenshot address a
 * provider answers with is read only through `readScreenshot`
 * (screenshot-read.ts: an inline image, or an https address checked the same
 * way, no redirects).
 *
 * The key and its address are one row: a self-hosted key is only ever sent to
 * its own address, and a cloud or platform key only to the cloud.
 *
 * No Deno globals at module scope; DNS and fetch are injectable for tests.
 */

import { checkPublicUrl, resolvesPublic, runtimeResolver, type DnsResolver } from './public-url-guard.ts'

export const FIRECRAWL_CLOUD_BASE = 'https://api.firecrawl.dev'

export type WebFetchKind = 'firecrawl' | 'firecrawl_compatible'
export type WebFetchCap = 'map' | 'scrape' | 'batch' | 'search' | 'screenshot' | 'actions' | 'monitor' | 'credits'

/**
 * The one table of what each provider can do. `batch` on a self-hosted
 * Firecrawl is in its API but not proven live [unverified 2026-12-09].
 */
export const PROVIDER_CAPS: Readonly<Record<WebFetchKind, ReadonlySet<WebFetchCap>>> = {
  firecrawl: new Set<WebFetchCap>(['map', 'scrape', 'batch', 'search', 'screenshot', 'actions', 'monitor', 'credits']),
  firecrawl_compatible: new Set<WebFetchCap>(['map', 'scrape', 'batch', 'search']),
}

export interface WebFetchProvider {
  kind: WebFetchKind
  /** No trailing slash. */
  baseUrl: string
}

/** Pure: the provider for a key's saved address: none (or the cloud's own) is the cloud. */
export function webFetchProviderOf(baseUrl: string | null | undefined): WebFetchProvider {
  const b = (baseUrl ?? '').trim().replace(/\/+$/, '')
  if (!b || isCloudBase(b)) return { kind: 'firecrawl', baseUrl: FIRECRAWL_CLOUD_BASE }
  return { kind: 'firecrawl_compatible', baseUrl: b }
}

function isCloudBase(b: string): boolean {
  try {
    const u = new URL(b)
    return u.protocol === 'https:' && u.hostname.toLowerCase() === 'api.firecrawl.dev' && (u.pathname === '/' || u.pathname === '')
  } catch {
    return false
  }
}

/** Pure: the provider can do this. */
export function canDo(p: Pick<WebFetchProvider, 'kind'>, cap: WebFetchCap): boolean {
  return PROVIDER_CAPS[p.kind].has(cap)
}

/** Pure: every ability of a provider, in table order (the console's list). */
export function providerCaps(kind: WebFetchKind): WebFetchCap[] {
  return [...PROVIDER_CAPS[kind]]
}

const CAP_WORDS: Record<WebFetchCap, string> = {
  map: 'list your site’s pages',
  scrape: 'read pages',
  batch: 'read many pages at once',
  search: 'search the web',
  screenshot: 'take screenshots',
  actions: 'click or wait inside a page',
  monitor: 'watch pages for changes',
  credits: 'report its remaining credits',
}

/** Pure: what a feature says when its provider cannot do the one thing it needs. */
export function providerCannotMessage(cap: WebFetchCap): string {
  const tail = cap === 'screenshot' || cap === 'actions' ? ' Screens uses your own computer for pictures: Connect, then Worker.' : ''
  return `Your Firecrawl server cannot ${CAP_WORDS[cap]}: its self-hosted version has no engine for it.${tail}`
}

/** Thrown when a feature asks a provider for something it cannot do. `message` is the plain sentence. */
export class ProviderCannotError extends Error {
  readonly code = 'PROVIDER_CANNOT'
  constructor(readonly cap: WebFetchCap) {
    super(providerCannotMessage(cap))
  }
}

/** Pure: throw ProviderCannotError unless the provider can do it. */
export function requireCap(p: Pick<WebFetchProvider, 'kind'>, cap: WebFetchCap): void {
  if (!canDo(p, cap)) throw new ProviderCannotError(cap)
}

// ── The person's server address ──────────────────────────────────────────────

const ADDRESS_HELP = 'Give the https address of your Firecrawl server, for example https://firecrawl.example.com.'

export type ProviderAddressCheck = { ok: true; value: string } | { ok: false; message: string }

/**
 * Pure: a server address that may be saved: https only, a public host name or
 * address, the default port (a self-hosted Firecrawl on :3002 goes behind TLS
 * on 443), no user:password, no query or fragment. Trailing slashes dropped.
 */
export function checkProviderAddress(raw: unknown): ProviderAddressCheck {
  if (typeof raw !== 'string' || !raw.trim()) return { ok: false, message: ADDRESS_HELP }
  const text = raw.trim()
  if (text.length > 2048) return { ok: false, message: 'That address is too long.' }
  if (!/^https:\/\//i.test(text)) return { ok: false, message: 'The server address must start with https://.' }
  let url: URL
  try {
    url = new URL(text)
  } catch {
    return { ok: false, message: ADDRESS_HELP }
  }
  if (url.username || url.password) return { ok: false, message: 'Leave the user name and password out of the address: the key is sent on its own.' }
  if (url.search || url.hash || text.includes('?') || text.includes('#')) return { ok: false, message: 'Leave anything after ? or # out of the server address.' }
  if (url.port !== '') return { ok: false, message: 'Use the standard https port: put your Firecrawl server behind TLS on port 443 instead of :3002.' }
  const checked = checkPublicUrl(url.href)
  if (!checked.ok) return { ok: false, message: 'That is a private or local address. Mushi Mushi’s servers can only reach a server on the public internet.' }
  return { ok: true, value: `${url.origin}${url.pathname.replace(/\/+$/, '')}` }
}

/**
 * Pure: the address to save with a Firecrawl key: null for Firecrawl's own
 * cloud address (nothing to save), else the checked address.
 */
export function firecrawlServerAddress(raw: unknown): { ok: true; value: string | null } | { ok: false; message: string } {
  const checked = checkProviderAddress(raw)
  if (!checked.ok) return checked
  return { ok: true, value: webFetchProviderOf(checked.value).kind === 'firecrawl' ? null : checked.value }
}

/** Thrown when a saved server address no longer passes (its DNS now points somewhere private, say). */
export class ProviderAddressError extends Error {
  readonly code = 'PROVIDER_ADDRESS_REFUSED'
  constructor() {
    super('Your Firecrawl server address points to a private or local network now, so Mushi Mushi did not call it.')
  }
}

/**
 * Before every call to a person's server: the address rules again, and DNS.
 * The cloud passes as is. Throws ProviderAddressError.
 */
export async function assertProviderAddress(p: WebFetchProvider, resolver: DnsResolver | null = runtimeResolver()): Promise<void> {
  if (p.kind === 'firecrawl') return
  const checked = checkProviderAddress(p.baseUrl)
  if (!checked.ok) throw new ProviderAddressError()
  if (!(await resolvesPublic(new URL(checked.value).hostname, resolver))) throw new ProviderAddressError()
}

/**
 * One call to the provider: the address checked first (a person's server),
 * no redirects followed (a 3xx answer is returned as is, and callers treat it
 * as an error), the key as a bearer token.
 */
export async function providerFetch(
  p: WebFetchProvider,
  path: string,
  init: { method?: 'GET' | 'POST' | 'DELETE' | 'PATCH'; key: string; body?: unknown; signal?: AbortSignal },
  deps: { fetchImpl?: typeof fetch; resolver?: DnsResolver | null } = {},
): Promise<Response> {
  await assertProviderAddress(p, deps.resolver === undefined ? runtimeResolver() : deps.resolver)
  const headers: Record<string, string> = { Authorization: `Bearer ${init.key}` }
  if (init.body !== undefined) headers['Content-Type'] = 'application/json'
  return await (deps.fetchImpl ?? fetch)(`${p.baseUrl}${path.startsWith('/') ? path : `/${path}`}`, {
    method: init.method ?? (init.body !== undefined ? 'POST' : 'GET'),
    headers,
    ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
    redirect: 'manual',
    signal: init.signal,
  })
}

/** Pure: a provider's pagination link may be followed: the same origin and path prefix as its base. */
export function isProviderUrl(p: WebFetchProvider, url: string): boolean {
  return url.startsWith(`${p.baseUrl}/`)
}
