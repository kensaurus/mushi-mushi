/**
 * FILE: packages/server/supabase/functions/_shared/site-address.ts
 * PURPOSE: An app's own web address, and the hosts that are provably its own,
 *          for Screens' "Check my site" (live walk 2026-12-01: 6 of 8 apps
 *          were refused because no Settings page could store an address).
 *
 *   The address: `project_settings.crawler_base_url` is the one stored field
 *   (Settings → General, "Your app's web address"); the monitor address is
 *   read as a fallback.
 *
 *   The app's own hosts, where a check may go: every address the project set
 *   up (that field, the monitor, the site watch, the site audit, the last
 *   story-map crawl), the public origins the SDK reported from, and a host
 *   that at least REPORT_HOST_MIN of the app's recent bug reports came from.
 *   Never any other site.
 *
 * The pure pieces are exported for vitest; `loadSiteAddresses` does the reads.
 */

import type { getServiceClient } from './db.ts'

type Db = ReturnType<typeof getServiceClient>

/** A host seen in this many of the app's recent reports counts as the app's own (one report alone could be anything). */
const REPORT_HOST_MIN = 2
/** Recent reports read for their page address. */
const REPORTS_READ = 200

/** @internal Exported for tests. */
export interface SiteAddressSources {
  /** The stored address (crawler_base_url), else the monitor address. */
  stored: string | null
  /** Every address the project set up, most deliberate first. */
  configured: string[]
  /** Origins the SDK reported from (project_api_keys.last_seen_origin). */
  sdkOrigins: string[]
  /** Page addresses of the app's recent reports (reports.environment->>url). */
  reportUrls: string[]
  /** When the SDK last reported from each origin (project_api_keys.last_seen_at), for which is live now. */
  sdkSeen?: SdkOriginSeen[]
}

/** An origin the app's SDK reported from, and when it last did. */
export interface SdkOriginSeen {
  origin: string
  at: string
}

/** An SDK origin this much quieter than the newest one is where the app used to run. */
const ORIGIN_QUIET_DAYS = 14
/** The newest origin counts as where the app runs now only when it reported this recently. */
const ORIGIN_LIVE_DAYS = 7
const DAY_MS = 86_400_000

/** Pure: the public site origins the SDK reported from, newest first, each with its last time. */
function seenSiteOrigins(seen: readonly SdkOriginSeen[]): Array<{ origin: string; host: string; at: number }> {
  const best = new Map<string, { origin: string; host: string; at: number }>()
  for (const s of seen) {
    const u = siteUrl(s.origin)
    const at = Date.parse(s.at)
    if (!u || !Number.isFinite(at)) continue
    const host = u.hostname.toLowerCase().replace(/^www\./, '')
    const prev = best.get(host)
    if (!prev || at > prev.at) best.set(host, { origin: u.origin, host, at })
  }
  return [...best.values()].sort((a, b) => b.at - a.at)
}

/**
 * Pure: the app moved to another origin since this address was used (ADR
 * 0091: the console went from kensaur.us/mushi-mushi/admin to
 * mushi.kensaur.us, and Screens kept offering the old path). Only with
 * evidence: the address's host is one the SDK reported from, it has gone
 * quiet for ORIGIN_QUIET_DAYS, and another origin reported in the last
 * ORIGIN_LIVE_DAYS. Null otherwise. @internal Exported for tests.
 */
export function movedSiteOrigin(address: string | null | undefined, seen: readonly SdkOriginSeen[], now: Date): { from: string; to: string; lastSeenFrom: string; lastSeenTo: string } | null {
  if (!address) return null
  let host: string
  try {
    host = new URL(address).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
  const origins = seenSiteOrigins(seen)
  const newest = origins[0]
  const old = origins.find((o) => o.host === host)
  if (!newest || !old || newest.host === host) return null
  if (now.getTime() - newest.at > ORIGIN_LIVE_DAYS * DAY_MS) return null
  if (newest.at - old.at < ORIGIN_QUIET_DAYS * DAY_MS) return null
  return { from: address, to: newest.origin, lastSeenFrom: new Date(old.at).toISOString(), lastSeenTo: new Date(newest.at).toISOString() }
}

/**
 * Hosts that are never an app's own site, though its reports often name them:
 * a bug filed from a cloud console, a dashboard, a code host or an error
 * tracker carries that page's address (live 2026-12-01: kensaur.us suggested
 * `https://us-east-1.console.aws.amazon.com/cloudwatch`; most apps' reports
 * pointed at github.com and sentry.io as often as at the app). A host matches
 * itself and every subdomain. Hosting platforms' app domains (vercel.app,
 * netlify.app, pages.dev, herokuapp.com) are apps, so they are not listed.
 */
const THIRD_PARTY_HOSTS = [
  // Cloud consoles and dashboards
  'console.aws.amazon.com',
  'signin.aws.amazon.com',
  'console.cloud.google.com',
  'console.firebase.google.com',
  'portal.azure.com',
  'dash.cloudflare.com',
  'vercel.com',
  'app.netlify.com',
  'supabase.com',
  'supabase.co',
  'dashboard.render.com',
  'dashboard.heroku.com',
  'railway.com',
  'fly.io',
  'expo.dev',
  'appstoreconnect.apple.com',
  'play.google.com',
  'dashboard.stripe.com',
  'app.revenuecat.com',
  // Code hosts, trackers and error tools
  'github.com',
  'gist.github.com',
  'gitlab.com',
  'bitbucket.org',
  'sentry.io',
  'linear.app',
  'atlassian.net',
  'notion.so',
  'slack.com',
  'figma.com',
  'cloud.langfuse.com',
  'posthog.com',
  // Search, mail and chat
  'google.com',
  'mail.google.com',
  'docs.google.com',
  'claude.ai',
  'chatgpt.com',
] as const

/** Function URLs and API gateways answer an app's API, never its pages. */
const API_HOST = /(?:^|\.)lambda-url\.[a-z0-9-]+\.on\.aws$|\.execute-api\.[a-z0-9-]+\.amazonaws\.com$/

/** Reserved names (RFC 6761): a Capacitor origin such as `android.app.invalid`, or a machine on the local network, never a site. */
const RESERVED_TLD = /\.(?:invalid|local|localhost)$/

/** Pure: a cloud console, dashboard, code host, API endpoint or reserved name: never an app's site. @internal Exported for tests. */
export function isThirdPartyHost(host: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '').replace(/^www\./, '')
  if (h === 'localhost' || RESERVED_TLD.test(h) || API_HOST.test(h)) return true
  return THIRD_PARTY_HOSTS.some((t) => h === t || h.endsWith(`.${t}`))
}

/** Pure: an https address on a public host, as a URL, else null. */
function publicHttps(raw: string | null | undefined): URL | null {
  if (!raw) return null
  let u: URL
  try {
    u = new URL(raw)
  } catch {
    return null
  }
  if (u.protocol !== 'https:') return null
  const h = u.hostname.toLowerCase()
  if (h === 'localhost' || h.endsWith('.local') || h.endsWith('.localhost') || /^(127\.|10\.|192\.168\.|0\.0\.0\.0)/.test(h) || h.includes(':')) return null
  return u
}

/** Pure: a public https address that could be the app's own site (not a console, dashboard or code host). */
function siteUrl(raw: string | null | undefined): URL | null {
  const u = publicHttps(raw)
  return u && !isThirdPartyHost(u.hostname) ? u : null
}

/** Pure: a host compared without "www.". */
function hostKey(raw: string): string | null {
  try {
    return new URL(raw).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return null
  }
}

/** Pure: every host that is provably this app's own. @internal Exported for tests. */
export function knownSiteHosts(src: SiteAddressSources): Set<string> {
  const out = new Set<string>()
  for (const raw of [src.stored, ...src.configured]) {
    const h = raw ? hostKey(raw) : null
    if (h) out.add(h)
  }
  for (const raw of src.sdkOrigins) {
    const u = siteUrl(raw)
    if (u) out.add(u.hostname.toLowerCase().replace(/^www\./, ''))
  }
  // A report filed from a console or a dashboard carries that page's address: never the app's host.
  const counts = new Map<string, number>()
  for (const raw of src.reportUrls) {
    const u = siteUrl(raw)
    if (!u) continue
    const h = u.hostname.toLowerCase().replace(/^www\./, '')
    counts.set(h, (counts.get(h) ?? 0) + 1)
  }
  for (const [h, n] of counts) if (n >= REPORT_HOST_MIN) out.add(h)
  return out
}

/** Pure: the address is on one of the app's own hosts. */
export function isOwnSiteUrl(url: string, hosts: ReadonlySet<string>): boolean {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return false
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return false
  return hosts.has(u.hostname.toLowerCase().replace(/^www\./, ''))
}

/**
 * Pure: the app's address the reports point at: the most common host of its
 * reports, plus the first path segment most of them share ("kensaur.us/yen-yen",
 * where several apps live on one host). Null with fewer than REPORT_HOST_MIN.
 * @internal Exported for tests.
 */
export function reportBaseUrl(urls: readonly string[]): string | null {
  const byHost = new Map<string, URL[]>()
  for (const raw of urls) {
    const u = siteUrl(raw)
    if (!u) continue
    const h = u.hostname.toLowerCase()
    byHost.set(h, [...(byHost.get(h) ?? []), u])
  }
  const top = [...byHost.values()].sort((a, b) => b.length - a.length)[0]
  if (!top || top.length < REPORT_HOST_MIN) return null
  const first = new Map<string, number>()
  for (const u of top) {
    const seg = u.pathname.split('/').filter(Boolean)[0]
    if (seg && !/\.[a-z0-9]{2,5}$/i.test(seg)) first.set(seg, (first.get(seg) ?? 0) + 1)
  }
  const [seg, n] = [...first.entries()].sort((a, b) => b[1] - a[1])[0] ?? [null, 0]
  const origin = top[0]!.origin
  return seg && n * 2 > top.length ? `${origin}/${seg}` : origin
}

/**
 * Pure: the best address to offer when none is stored: what the project set
 * up, then where its SDK reported from (with the path its reports share on
 * that host, "kensaur.us/mushi-mushi" where several apps live on one host),
 * then where its reports come from. A console, a dashboard or a code host is
 * never offered, whatever the reports say.
 */
export function suggestSiteUrl(src: SiteAddressSources): string | null {
  if (src.stored) return src.stored
  const configured = src.configured.find((c) => siteUrl(c))
  if (configured) return configured
  // An origin the SDK went quiet on (the app moved, ADR 0091) is never offered while a live one is known.
  const seen = seenSiteOrigins(src.sdkSeen ?? [])
  const quiet = new Set(seen.filter((s) => seen[0]!.at - s.at >= ORIGIN_QUIET_DAYS * DAY_MS).map((s) => s.host))
  const origins = [...new Map(src.sdkOrigins.map(siteUrl).filter((u): u is URL => !!u).map((u) => [u.origin, u] as const)).values()].filter(
    (u) => !quiet.has(u.hostname.toLowerCase().replace(/^www\./, '')),
  )
  if (origins.length) {
    // The reports on an SDK origin's host or a subdomain of it ("solo-boss.kensaur.us" under an SDK
    // origin "kensaur.us"): of several origins, the one most reports came from.
    const reports = src.reportUrls.map(siteUrl).filter((u): u is URL => !!u)
    const under = (o: URL) => {
      const h = o.hostname.replace(/^www\./, '')
      return reports.filter((r) => r.hostname.replace(/^www\./, '') === h || r.hostname.endsWith(`.${h}`))
    }
    const best = [...origins].sort((a, b) => under(b).length - under(a).length)[0]!
    return reportBaseUrl(under(best).map((u) => u.toString())) ?? best.origin
  }
  return reportBaseUrl(src.reportUrls)
}

/**
 * Pure: Settings → General's "Your app's web address" as stored: null to clear
 * it, else a public https address of at most 500 characters, without its
 * #fragment. `isSafe` is the server's outbound-address check.
 */
export function parseSiteAddressSetting(value: unknown, isSafe: (url: string) => boolean): { ok: true; value: string | null } | { ok: false; message: string } {
  if (value === null || (typeof value === 'string' && value.trim() === '')) return { ok: true, value: null }
  if (typeof value !== 'string') return { ok: false, message: "Your app's web address must be text." }
  const t = value.trim()
  let u: URL
  try {
    u = new URL(t)
  } catch {
    return { ok: false, message: "Your app's web address must be a full address, like https://your.app" }
  }
  if (u.protocol !== 'https:') return { ok: false, message: "Your app's web address must start with https://" }
  if (t.length > 500 || !isSafe(t)) return { ok: false, message: "Your app's web address must be a public site." }
  u.hash = ''
  return { ok: true, value: u.toString() }
}

/** Pure: project_api_keys rows → where and when the SDK last reported. */
function sdkSeenOf(rows: unknown): SdkOriginSeen[] {
  return ((rows ?? []) as Array<{ last_seen_origin: string | null; last_seen_at: string | null }>)
    .filter((k) => !!k.last_seen_origin && !!k.last_seen_at)
    .map((k) => ({ origin: k.last_seen_origin!, at: k.last_seen_at! }))
}

/** Where the SDK last reported from (one read): what `movedSiteOrigin` needs. */
export async function loadSdkSeen(db: Db, projectId: string): Promise<SdkOriginSeen[]> {
  const { data, error } = await db.from('project_api_keys').select('last_seen_origin, last_seen_at').eq('project_id', projectId)
  return error ? [] : sdkSeenOf(data)
}

/** Every place the project's address may be read from, in one round of reads. */
export async function loadSiteAddresses(db: Db, projectId: string): Promise<SiteAddressSources> {
  const [settings, watch, audit, crawl, keys, reports] = await Promise.all([
    db.from('project_settings').select('crawler_base_url, synthetic_monitor_target_url').eq('project_id', projectId).maybeSingle(),
    db.from('site_watches').select('base_url').eq('project_id', projectId).maybeSingle(),
    db.from('site_audits').select('base_url').eq('project_id', projectId).maybeSingle(),
    db.from('story_map_runs').select('base_url').eq('project_id', projectId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('project_api_keys').select('last_seen_origin, last_seen_at').eq('project_id', projectId),
    db.from('reports').select('url:environment->>url').eq('project_id', projectId).order('created_at', { ascending: false }).limit(REPORTS_READ),
  ])
  const s = (settings.data ?? {}) as { crawler_base_url?: string | null; synthetic_monitor_target_url?: string | null }
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const crawler = str(s.crawler_base_url)
  const monitor = str(s.synthetic_monitor_target_url)
  // The stored address is the one every check runs against: the same rule as check-address.ts
  // checkAddress (saved address, else the monitor's; blank is none, as str() reads it). Not imported:
  // `api` uploads this file and has under 1 KB of upload room (r8).
  const stored = crawler ?? monitor
  const configured = [crawler, monitor, str((watch.data as { base_url?: unknown } | null)?.base_url), str((audit.data as { base_url?: unknown } | null)?.base_url), str((crawl.data as { base_url?: unknown } | null)?.base_url)]
    .filter((x): x is string => !!x)
  return {
    stored,
    configured: [...new Set(configured)],
    sdkOrigins: ((keys.data ?? []) as Array<{ last_seen_origin: string | null }>).map((k) => k.last_seen_origin).filter((x): x is string => !!x),
    sdkSeen: sdkSeenOf(keys.data),
    reportUrls: ((reports.data ?? []) as Array<{ url: string | null }>).map((r) => r.url).filter((x): x is string => !!x),
  }
}
