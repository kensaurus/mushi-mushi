// Which page URLs a live-site watch loads (ADR 0059): pure helpers for site-watch.ts.

/** A URL's identity: no fragment, no query, no trailing slash. */
export function pageKey(url: string): string | null {
  try {
    const u = new URL(url);
    return `${u.protocol}//${u.hostname.toLowerCase().replace(/^www\./, '')}${u.port ? `:${u.port}` : ''}${u.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/** Not a page a person reads: sitemaps, feeds, data downloads, images, scripts. */
const NOT_A_PAGE = /\.(?:xml|txt|md|json|csv|pdf|png|jpe?g|gif|webp|avif|svg|ico|css|js|map|zip|mp4|webm|woff2?|ttf|webmanifest)$/i;

function pathDepth(url: string): number {
  try {
    return new URL(url).pathname.split('/').filter(Boolean).length;
  } catch {
    return 99;
  }
}

/** True when both lists name the same pages, in any order and spelling. */
export function sameUrlSet(a: string[], b: string[]): boolean {
  const ka = new Set(a.map((u) => pageKey(u) ?? u));
  const kb = new Set(b.map((u) => pageKey(u) ?? u));
  return ka.size === kb.size && [...ka].every((k) => kb.has(k));
}

export interface WatchUrlInput {
  baseUrl: string;
  /** site_watches.page_limit. */
  limit: number;
  /** The bare URLs the monitor loads now (`liveTargetUrls`); empty for a crawl monitor. */
  current: string[];
  /**
   * The newest check's pages (bare URLs). On the switch from a crawl these
   * are the pages the crawl reached by following the site's links.
   */
  lastPages: Array<{ url: string; statusCode?: number | null }>;
  /** `firecrawlMapOwnSite` result, or null when the map failed. */
  mapped: string[] | null;
  /**
   * URLs that must stay watched while broken (`heldPageUrls`): an open
   * finding that is a suspect, or filed with its report still open. A filed
   * 404 leaves only once a person closes its report, so a broken link that the
   * sitemap also dropped cannot resolve silently while it still 404s.
   */
  pending?: string[];
}

/** Same-site, under the base path, and a page (not a sitemap, feed or file). */
function scopeFor(baseUrl: string): ((url: string) => boolean) | null {
  const baseKey = pageKey(baseUrl);
  if (!baseKey) return null;
  return (url: string) => {
    const k = pageKey(url);
    if (!k || NOT_A_PAGE.test(k)) return false;
    return k === baseKey || k.startsWith(`${baseKey}/`);
  };
}

/**
 * The page URLs a watch loads (ADR 0059), bare, base first, at most `limit`.
 * The list stays stable, because every change to it resets each page's
 * history (`updateMonitor`).
 *
 * Kept, in this order, while there is room:
 *   1. the base URL, always;
 *   2. every page already watched, unless it LEFT the site: the map no
 *      longer lists it, its last answer was 404 or 410, and it holds no open
 *      finding (a suspect, or filed with its report still open). A page that
 *      still loads, fails with a 5xx, or 404s with a finding open stays: the
 *      map reads the sitemap and Firecrawl's index and does not follow links,
 *      so "not mapped" alone is no proof a page is gone, and a broken link
 *      stays watched until a person closes its report;
 *   3. the newest check's pages, by the same rule (on the switch from a
 *      crawl: every page the crawl found by following links, 404s included);
 *   4. mapped pages, shallow paths first. A mapped URL that is dead is loaded
 *      like any other, and its 404 files.
 * Same-site pages under the base path only; no sitemaps, feeds or files. A
 * page keeps the spelling it is watched under (resolved when it joined, see
 * `resolveSameSiteRedirects`); a new page takes its first spelling here and
 * the site's own spelling before it is sent.
 */
export function selectWatchUrls(input: WatchUrlInput): string[] {
  const inScope = scopeFor(input.baseUrl);
  if (!inScope) return [];
  const limit = Math.max(1, Math.floor(input.limit));
  const strip = (url: string) => url.split('#')[0].split('?')[0];
  const key = (url: string) => pageKey(url) ?? url;
  const mapped = (input.mapped ?? []).filter(inScope);
  const mappedKeys = new Set(mapped.map(key));
  const pendingKeys = new Set((input.pending ?? []).map(key));
  const left = new Set(
    input.lastPages
      .filter((p) => (p.statusCode === 404 || p.statusCode === 410) && !mappedKeys.has(key(p.url)) && !pendingKeys.has(key(p.url)))
      .map((p) => key(p.url)),
  );

  const chosen = new Map<string, string>();
  const add = (url: string, force = false): void => {
    if (!inScope(url)) return;
    const k = key(url);
    if (chosen.has(k)) return;
    if (!force && (left.has(k) || chosen.size >= limit)) return;
    chosen.set(k, strip(url));
  };

  // The base first, in the spelling already watched when there is one.
  const baseKey = key(input.baseUrl);
  add(input.current.find((u) => key(u) === baseKey) ?? input.baseUrl, true);
  for (const u of input.current) add(u);
  for (const p of input.lastPages) add(p.url);
  for (const u of mapped.slice().sort((a, b) => pathDepth(a) - pathDepth(b) || (a < b ? -1 : a > b ? 1 : 0))) add(u);
  return [...chosen.values()].slice(0, limit);
}

/**
 * The page list to PATCH, or null to leave the monitor alone.
 *   - Same pages as now: null (a PATCH would reset every page's history).
 *   - The map failed or found fewer than 2 pages, or fewer than half the
 *     watched ones: it is not used, so a flaky map cannot shrink the list.
 *   - Switching from a crawl with nothing to build a list from (no check
 *     pages and no usable map): null, retried at the next poll, rather than a
 *     one-page watch.
 */
export function nextWatchUrls(input: WatchUrlInput): string[] | null {
  const inScope = scopeFor(input.baseUrl);
  if (!inScope) return null;
  const mappedCount = new Set((input.mapped ?? []).filter(inScope).map((u) => pageKey(u))).size;
  const trustMap = input.mapped !== null && mappedCount >= Math.max(2, Math.ceil(input.current.length / 2));
  const next = selectWatchUrls(trustMap ? input : { ...input, mapped: null });
  if (input.current.length > 0 && sameUrlSet(input.current, next)) return null;
  if (input.current.length === 0 && next.length < 2 && Math.floor(input.limit) > 1 && !trustMap) return null;
  return next;
}
