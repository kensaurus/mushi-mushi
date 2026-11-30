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
    const u = publicHttps(raw)
    if (u) out.add(u.hostname.toLowerCase().replace(/^www\./, ''))
  }
  const counts = new Map<string, number>()
  for (const raw of src.reportUrls) {
    const u = publicHttps(raw)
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
    const u = publicHttps(raw)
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
 * up, then where its reports come from, then where the SDK reported from.
 */
export function suggestSiteUrl(src: SiteAddressSources): string | null {
  if (src.stored) return src.stored
  const configured = src.configured.find((c) => publicHttps(c))
  if (configured) return configured
  const fromReports = reportBaseUrl(src.reportUrls)
  if (fromReports) return fromReports
  const origin = src.sdkOrigins.map(publicHttps).find((u): u is URL => !!u)
  return origin ? origin.origin : null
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

/** Every place the project's address may be read from, in one round of reads. */
export async function loadSiteAddresses(db: Db, projectId: string): Promise<SiteAddressSources> {
  const [settings, watch, audit, crawl, keys, reports] = await Promise.all([
    db.from('project_settings').select('crawler_base_url, synthetic_monitor_target_url').eq('project_id', projectId).maybeSingle(),
    db.from('site_watches').select('base_url').eq('project_id', projectId).maybeSingle(),
    db.from('site_audits').select('base_url').eq('project_id', projectId).maybeSingle(),
    db.from('story_map_runs').select('base_url').eq('project_id', projectId).order('created_at', { ascending: false }).limit(1).maybeSingle(),
    db.from('project_api_keys').select('last_seen_origin').eq('project_id', projectId),
    db.from('reports').select('url:environment->>url').eq('project_id', projectId).order('created_at', { ascending: false }).limit(REPORTS_READ),
  ])
  const s = (settings.data ?? {}) as { crawler_base_url?: string | null; synthetic_monitor_target_url?: string | null }
  const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
  const crawler = str(s.crawler_base_url)
  const monitor = str(s.synthetic_monitor_target_url)
  const configured = [crawler, monitor, str((watch.data as { base_url?: unknown } | null)?.base_url), str((audit.data as { base_url?: unknown } | null)?.base_url), str((crawl.data as { base_url?: unknown } | null)?.base_url)]
    .filter((x): x is string => !!x)
  return {
    stored: crawler ?? monitor,
    configured: [...new Set(configured)],
    sdkOrigins: ((keys.data ?? []) as Array<{ last_seen_origin: string | null }>).map((k) => k.last_seen_origin).filter((x): x is string => !!x),
    reportUrls: ((reports.data ?? []) as Array<{ url: string | null }>).map((r) => r.url).filter((x): x is string => !!x),
  }
}
