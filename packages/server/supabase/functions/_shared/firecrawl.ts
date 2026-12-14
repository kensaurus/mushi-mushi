/**
 * FILE: packages/server/supabase/functions/_shared/firecrawl.ts
 * PURPOSE: BYOK Firecrawl client (API v2) used by:
 *            * /v1/admin/research/* (manual triage research)
 *            * known-issues ("Others who hit this" on error reports)
 *            * fix-worker (auto-augment when local RAG is sparse)
 *            * library-modernizer cron (release-notes scraping)
 *            * story-mapper (map + scrape of the app's live site)
 *
 * GUARDRAILS:
 *   1. Per-project BYOK key resolved via Supabase Vault (vault://<id>); falls
 *      back to FIRECRAWL_API_KEY env if set, otherwise returns null.
 *   2. Per-project hostname allow-list — empty array means unrestricted, any
 *      non-empty value DENIES URLs whose hostname does not match.
 *   3. Per-project page cap (firecrawl_max_pages_per_call).
 *   4. 24-hour response cache keyed on (project_id, mode, cache_key).
 *   5. Audit log row per call (action='firecrawl.search' | 'firecrawl.scrape')
 *      via the standard audit pipeline.
 *   6. Langfuse span on every live call so cost shows up next to LLM spend.
 *
 * Never throws on cache failure — caching is best-effort. Throws on API auth
 * failure so callers can surface 'Configure Firecrawl' to the user.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { log as rootLog } from './logger.ts';
import { createTrace } from './observability.ts';
import { markKeyUsed, resolveLlmKey } from './byok.ts';
import { monitorScrapeBody, untagMonitorUrl, type MonitorJobKind } from './monitor-url.ts';
import { MUSHI_CAPTURE_CHECK_SCRIPT, MUSHI_CAPTURE_PREP_SCRIPT, readCaptureGuard, type CaptureGuard } from './mushi-capture-guard.ts';
import { isProviderUrl, providerFetch, requireCap, webFetchProviderOf, type WebFetchProvider } from './web-fetch-provider.ts';

const log = rootLog.child('firecrawl');

const CACHE_TTL_HOURS = 24;

export interface FirecrawlSearchResult {
  url: string;
  title: string;
  snippet: string;
  markdown?: string;
}

export interface FirecrawlScrapeResult {
  url: string;
  title?: string;
  markdown: string;
  html?: string;
  metadata?: Record<string, unknown>;
  /** Every link on the page (absolute URLs), only when asked for with `links: true`. */
  links?: string[];
  /** A screenshot's address (expires in 24 hours: copy it at once), only when asked for with `screenshot`. */
  screenshot?: string;
  /** Whether Mushi's own report sheet was open, and would have been in the picture (Screens captures only). */
  captureGuard?: CaptureGuard | null;
  /**
   * Where the page ended up, without Mushi's monitor marker: the guard's
   * location.href (after a client-side redirect), else Firecrawl's
   * metadata.url (whether that is the post-redirect address is unverified).
   * Screens captures only.
   */
  finalUrl?: string;
}

export interface ResolvedFirecrawl {
  keyId?: string;
  key: string;
  source: 'byok' | 'env';
  hint: string;
  allowedDomains: string[];
  maxPagesPerCall: number;
  /**
   * `project_settings.firecrawl_zdr` (ADR 0096): ask Firecrawl to keep
   * nothing (`zeroDataRetention` on scrapes, `enterprise: ['zdr']` on
   * search). Firecrawl refuses the request when the team does not have ZDR
   * (an Enterprise feature) rather than running it without, so it is off by
   * default and fails loudly, never silently.
   */
  zeroDataRetention: boolean;
  /**
   * Where the key is sent: Firecrawl's cloud, or the person's own Firecrawl
   * server saved with the key (byok_keys.base_url). A platform or legacy key
   * always goes to the cloud. web-fetch-provider.ts says what each can do.
   */
  provider: WebFetchProvider;
}

/**
 * Body fields every Firecrawl scrape sends. `storeInCache: false`: Firecrawl
 * does not keep the page in its shared cache (its default is to keep it).
 * Mushi's own 24-hour cache (this file) still serves repeats.
 * @internal Exported for tests only.
 */
export function firecrawlRetentionFields(resolved: Pick<ResolvedFirecrawl, 'zeroDataRetention'>): Record<string, unknown> {
  return { storeInCache: false, ...(resolved.zeroDataRetention ? { zeroDataRetention: true } : {}) };
}

/** A short, stable hash of a text, so a trace can group repeats without holding the text (FNV-1a, 32 bit). */
function shortHash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** A URL without its query string or fragment (which can carry tokens or report text). */
function traceUrl(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname}`.slice(0, 200);
  } catch {
    return '[unparsed url]';
  }
}

export async function resolveFirecrawl(
  db: SupabaseClient,
  projectId: string,
): Promise<ResolvedFirecrawl | null> {
  // The column list is a runtime string (one retry drops firecrawl_zdr), so
  // the row type is spelled out rather than inferred from the select.
  type FirecrawlSettingsRow = {
    firecrawl_allowed_domains?: string[] | null;
    firecrawl_max_pages_per_call?: number | null;
    firecrawl_zdr?: boolean | null;
  };
  const read = async (columns: string) =>
    (await db.from('project_settings').select(columns).eq('project_id', projectId).maybeSingle()) as unknown as {
      data: FirecrawlSettingsRow | null;
      error: { code?: string; message: string } | null;
    };
  let { data: settings, error } = await read('byok_firecrawl_key_ref, firecrawl_allowed_domains, firecrawl_max_pages_per_call, firecrawl_zdr');
  // Before migration 20261202270000 there is no firecrawl_zdr column.
  if (error?.code === '42703') ({ data: settings, error } = await read('byok_firecrawl_key_ref, firecrawl_allowed_domains, firecrawl_max_pages_per_call'));

  if (error)
    log.warn('Failed to read project_settings for Firecrawl', { projectId, error: error.message });

  const allowedDomains = settings?.firecrawl_allowed_domains ?? [];
  const maxPagesPerCall = settings?.firecrawl_max_pages_per_call ?? 5;
  const resolved = await resolveLlmKey(db, projectId, 'firecrawl');
  if (!resolved) return null;

  return {
    keyId: resolved.keyId,
    key: resolved.key,
    source: resolved.source,
    hint: resolved.hint,
    allowedDomains,
    maxPagesPerCall,
    zeroDataRetention: settings?.firecrawl_zdr === true,
    provider: webFetchProviderOf(resolved.source === 'byok' ? resolved.baseUrl : null),
  };
}

function isHostAllowed(url: string, allowedDomains: string[]): boolean {
  if (allowedDomains.length === 0) {
    // Fail-closed in production: require explicit allowlist before crawling.
    const env = Deno.env.get('SUPABASE_ENV') ?? Deno.env.get('DENO_ENV') ?? 'production';
    if (env === 'production') return false;
    return true;
  }
  try {
    const host = new URL(url).hostname.toLowerCase();
    return allowedDomains.some((d) => {
      const needle = d
        .trim()
        .toLowerCase()
        .replace(/^https?:\/\//, '')
        .replace(/\/.*$/, '');
      if (!needle) return false;
      return host === needle || host.endsWith(`.${needle}`);
    });
  } catch {
    return false;
  }
}

async function readCache<T>(
  db: SupabaseClient,
  projectId: string,
  mode: 'search' | 'scrape',
  cacheKey: string,
): Promise<T | null> {
  const { data } = await db
    .from('firecrawl_cache')
    .select('payload, expires_at')
    .eq('project_id', projectId)
    .eq('mode', mode)
    .eq('cache_key', cacheKey)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle();
  return (data?.payload as T | undefined) ?? null;
}

async function writeCache(
  db: SupabaseClient,
  projectId: string,
  mode: 'search' | 'scrape',
  cacheKey: string,
  payload: unknown,
): Promise<void> {
  const expiresAt = new Date(Date.now() + CACHE_TTL_HOURS * 3_600_000).toISOString();
  await db
    .from('firecrawl_cache')
    .upsert(
      { project_id: projectId, mode, cache_key: cacheKey, payload, expires_at: expiresAt },
      { onConflict: 'project_id,mode,cache_key' },
    );
}

export interface FirecrawlSearchOptions {
  /** Hard upper bound on returned snippets. Capped by the project's max_pages_per_call. */
  limit?: number;
  /** Restrict to a subset of domains (intersected with the project allow-list). */
  domains?: string[];
  /** Bypass the 24h cache when true. */
  bypassCache?: boolean;
  /**
   * `developer`: Firecrawl's index of GitHub issues, merged pull requests,
   * READMEs and docs. For an error message it finds the PR that fixed it,
   * where a web search finds generic how-to pages. It cannot be combined
   * with `domains` (v2 rule), so results are not domain-filtered.
   */
  category?: 'developer';
  /** Also fetch each result page as markdown: 1 more credit per result. Default true. */
  scrape?: boolean;
}

/** The host part of an allow-list entry ("https://github.com/x" → "github.com"). */
function bareHost(entry: string): string {
  // includeDomains takes hostnames: drop a scheme, path, "*." wildcard or port.
  return entry
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '')
    .replace(/^\*\./, '')
    .replace(/:\d+$/, '');
}

/**
 * firecrawlSearch — calls Firecrawl `/v2/search` for a query string.
 * Returns up to `limit` snippets, capped by project policy.
 *
 * Throws on API auth/network failure so the caller can degrade gracefully
 * (e.g. fix-worker continues without web context). Cache misses are fine.
 */
export async function firecrawlSearch(
  db: SupabaseClient,
  projectId: string,
  query: string,
  opts: FirecrawlSearchOptions = {},
): Promise<FirecrawlSearchResult[]> {
  const resolved = await resolveFirecrawl(db, projectId);
  if (!resolved) throw new Error('FIRECRAWL_NOT_CONFIGURED');

  const limit = Math.min(opts.limit ?? 5, resolved.maxPagesPerCall);
  const domainFilter =
    opts.domains && opts.domains.length > 0 ? opts.domains : resolved.allowedDomains;

  const category = opts.category;
  const scrape = opts.scrape !== false;
  const cacheKey = JSON.stringify({
    q: query.trim().toLowerCase().slice(0, 240),
    limit,
    d: category ? [] : domainFilter.slice().sort(),
    c: category ?? null,
    s: scrape,
  });
  if (!opts.bypassCache) {
    const cached = await readCache<FirecrawlSearchResult[]>(db, projectId, 'search', cacheKey);
    if (cached) return cached;
  }

  // The query can come from a report: the trace keeps its length and a hash, never the text.
  const trace = createTrace('firecrawl.search', { projectId, queryLength: query.length, queryHash: shortHash(query.trim().toLowerCase()) });
  const span = trace.span('http');

  try {
    const body: Record<string, unknown> = { query, limit, sources: ['web'] };
    // Result pages are not kept in Firecrawl's cache. The query itself is
    // covered only by Firecrawl ZDR (Enterprise): `enterprise: ['zdr']`.
    if (scrape) body.scrapeOptions = { formats: ['markdown'], onlyMainContent: true, storeInCache: false };
    if (resolved.zeroDataRetention) body.enterprise = ['zdr'];
    if (category) body.categories = [category];
    else if (domainFilter.length > 0) body.includeDomains = [...new Set(domainFilter.map(bareHost).filter(Boolean))];

    requireCap(resolved.provider, 'search');
    const res = await providerFetch(resolved.provider, '/v2/search', { key: resolved.key, body, signal: AbortSignal.timeout(20_000) });

    if (!res.ok) {
      const text = await res.text();
      span.end({ statusCode: res.status, error: text.slice(0, 200) });
      await trace.end();
      if (res.status === 401 || res.status === 403) throw new Error('FIRECRAWL_AUTH_FAILED');
      if (res.status === 429) throw new Error('FIRECRAWL_RATE_LIMITED');
      throw new Error(`FIRECRAWL_HTTP_${res.status}`);
    }

    type SearchRow = { url: string; title?: string; description?: string; markdown?: string };
    const json = (await res.json()) as { data?: SearchRow[] | { web?: SearchRow[] } };
    // v2 groups results by source (`data.web`); v1 returned a flat array.
    const rows = Array.isArray(json.data) ? json.data : (json.data?.web ?? []);
    const results: FirecrawlSearchResult[] = rows
      .filter((r) => typeof r?.url === 'string')
      // The developer index cannot take includeDomains (Firecrawl ignores it),
      // so a project allow-list is enforced here instead.
      .filter((r) =>
        category
          ? resolved.allowedDomains.length === 0 || isHostAllowed(r.url, resolved.allowedDomains)
          : domainFilter.length === 0 || isHostAllowed(r.url, domainFilter),
      )
      .slice(0, limit)
      .map((r) => ({
        url: r.url,
        title: r.title ?? r.url,
        snippet: (r.description ?? r.markdown ?? '').slice(0, 600),
        markdown: r.markdown,
      }));

    span.end({ statusCode: res.status });
    await trace.end();
    if (resolved.source === 'byok') {
      await markKeyUsed(db, projectId, 'firecrawl', resolved.keyId).catch((error) => {
        log.warn('Firecrawl usage bookkeeping failed (non-fatal)', {
          projectId,
          error: String(error),
        });
      });
    }

    void writeCache(db, projectId, 'search', cacheKey, results).catch(() => {
      /* best-effort */
    });
    return results;
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith('FIRECRAWL_')) {
      span.end({ error: String(err) });
      await trace.end();
    }
    throw err;
  }
}

export interface FirecrawlScrapeOptions {
  bypassCache?: boolean;
  /**
   * Also return the page's links, from the whole page (menu and footer
   * included), so the markdown is the whole page too. Same credit cost.
   */
  links?: boolean;
}

/** "www.example.com" and "example.com" are one site; the bare host covers both. */
function siteHost(siteUrl: string): string {
  return new URL(siteUrl).hostname.toLowerCase().replace(/^www./, '');
}

/**
 * The package-registry hosts the library modernizer builds changelog URLs on
 * (guessChangelogUrls). Only firecrawlScrapeChangelog may read them past the
 * project allow-list.
 */
export const CHANGELOG_HOSTS: readonly string[] = [
  'www.npmjs.com',
  'github.com',
  'pypi.org',
  'crates.io',
  'pkg.go.dev',
];

/**
 * Scrape a URL the project allow-list permits. Every caller whose URL a
 * person or a model chose goes through here, with no way to widen the list.
 */
export function firecrawlScrape(
  db: SupabaseClient,
  projectId: string,
  url: string,
  opts: FirecrawlScrapeOptions = {},
): Promise<FirecrawlScrapeResult> {
  return scrapeAllowed(db, projectId, url, { bypassCache: opts.bypassCache }, []);
}

/**
 * The library modernizer's changelog scrape. It builds the URL itself on a
 * package registry, so CHANGELOG_HOSTS pass even when the project allow-list
 * is empty (production otherwise refuses every URL, which silently stopped
 * the modernizer reading any changelog). Every other host still needs the
 * allow-list. Nothing else may use this: the bypass is not an option.
 */
export function firecrawlScrapeChangelog(
  db: SupabaseClient,
  projectId: string,
  url: string,
  opts: FirecrawlScrapeOptions = {},
): Promise<FirecrawlScrapeResult> {
  return scrapeAllowed(db, projectId, url, { bypassCache: opts.bypassCache }, CHANGELOG_HOSTS);
}

/**
 * The story mapper's crawl of the project's own app (#471): `siteUrl` is the
 * base URL the project configured for that crawl, and only its host (with or
 * without "www.", and its subdomains) passes past the allow-list. Report text
 * never reaches this path. Always a live fetch: a re-map right after a deploy
 * must not read a cached copy (review 2026-10-10). It loads the customer's
 * app, so the request carries the `mushi_monitor=qa` marker and the Mushi
 * User-Agent (`monitor-url.ts`); the result keeps the bare `url`.
 */
export function firecrawlScrapeOwnSite(
  db: SupabaseClient,
  projectId: string,
  url: string,
  siteUrl: string,
  opts: { links?: boolean } = {},
): Promise<FirecrawlScrapeResult> {
  return scrapeAllowed(db, projectId, url, { bypassCache: true, fresh: true, monitorKind: 'qa', links: opts.links }, [siteHost(siteUrl)]);
}

/** How long a check's capture waits for a page to load: the first try, and the one retry of a page that had not loaded. */
export const SCREENSHOT_WAITS = {
  /** waitFor (after Firecrawl's own smart wait), then a second short wait action. */
  normal: { waitFor: 2_500, then: 1_500 },
  /** A page still loading after the normal wait gets one more try with these. */
  long: { waitFor: 6_000, then: 4_000 },
} as const;
export type ScreenshotWait = keyof typeof SCREENSHOT_WAITS;

/**
 * Screens' "Check my site": one page of the project's own app with a
 * screenshot at the given viewport (`mobile` for the phone size), live, with
 * Mushi's monitor marker like every scrape of the customer's app. Only the
 * site's own host passes past the allow-list. The screenshot address expires
 * in 24 hours: the caller copies the picture at once.
 *
 * The page gets time to load before the picture (live walk 2026-12-01: five
 * screens were photographed before their content arrived): `waitFor`, then a
 * `wait` action (SCREENSHOT_WAITS; Firecrawl allows 60 s of waits a request).
 * The HTML comes back too, so the caller can read the text with word spaces
 * and tell a page that had not loaded.
 */
export function firecrawlScreenshotOwnSite(
  db: SupabaseClient,
  projectId: string,
  url: string,
  siteUrl: string,
  shot: { width: number; height: number; mobile?: boolean; wait?: ScreenshotWait },
): Promise<FirecrawlScrapeResult> {
  const wait = SCREENSHOT_WAITS[shot.wait ?? 'normal'];
  return scrapeAllowed(
    db,
    projectId,
    url,
    // guard: Mushi's own report sheet is hidden before the picture, and checked right before it (mushi-capture-guard.ts).
    { bypassCache: true, fresh: true, monitorKind: 'qa', screenshot: { width: shot.width, height: shot.height }, mobile: shot.mobile, html: true, waitFor: wait.waitFor, waitAfter: wait.then, guard: true },
    [siteHost(siteUrl)],
  );
}

/**
 * Pure: the scrape's actions, run in order before the screenshot format is
 * taken. A guarded capture hides Mushi's own report sheet first, then waits,
 * then checks the sheet right before the picture. @internal Exported for tests.
 */
export function scrapeActions(opts: { waitAfter?: number; guard?: boolean }): Array<Record<string, unknown>> {
  const wait = opts.waitAfter ? [{ type: 'wait', milliseconds: opts.waitAfter }] : [];
  if (!opts.guard) return wait;
  return [{ type: 'executeJavascript', script: MUSHI_CAPTURE_PREP_SCRIPT }, ...wait, { type: 'executeJavascript', script: MUSHI_CAPTURE_CHECK_SCRIPT }];
}

async function scrapeAllowed(
  db: SupabaseClient,
  projectId: string,
  url: string,
  opts: FirecrawlScrapeOptions & {
    fresh?: boolean;
    monitorKind?: MonitorJobKind;
    screenshot?: { width: number; height: number };
    mobile?: boolean;
    /** Also return the page's HTML. */
    html?: boolean;
    /** Firecrawl `waitFor` (ms) before the page is read. */
    waitFor?: number;
    /** A `wait` action (ms) after that, before the screenshot. */
    waitAfter?: number;
    /** Hide Mushi's own report sheet before the screenshot and say whether it was open (actions run before the screenshot format is taken, checked live 2026-12-02). */
    guard?: boolean;
  },
  trustedHosts: readonly string[],
): Promise<FirecrawlScrapeResult> {
  const resolved = await resolveFirecrawl(db, projectId);
  if (!resolved) throw new Error('FIRECRAWL_NOT_CONFIGURED');

  const trusted = trustedHosts.length > 0 && isHostAllowed(url, [...trustedHosts]);
  if (!trusted && !isHostAllowed(url, resolved.allowedDomains)) {
    throw new Error('FIRECRAWL_DOMAIN_NOT_ALLOWED');
  }
  // A self-hosted Firecrawl reads pages but has no screenshot or page-action engine: say so before any call.
  requireCap(resolved.provider, 'scrape');
  if (opts.screenshot) requireCap(resolved.provider, 'screenshot');
  if (scrapeActions(opts).length) requireCap(resolved.provider, 'actions');

  if (!opts.bypassCache) {
    const cached = await readCache<FirecrawlScrapeResult>(db, projectId, 'scrape', url);
    if (cached) return cached;
  }

  const trace = createTrace('firecrawl.scrape', { projectId, url: traceUrl(url) });
  const span = trace.span('http');

  try {
    // fresh: no Firecrawl cache (its default maxAge is 2 days), and a
    // Firecrawl timeout under our abort, so a slow page is not billed and
    // then thrown away.
    // links: also every link on the page, read from the whole page (menu and
    // footer included), so the markdown is the whole page too.
    // Waits count toward Firecrawl's timeout, so it and our abort grow with them.
    const waited = Math.max(0, opts.waitFor ?? 0) + Math.max(0, opts.waitAfter ?? 0);
    const firecrawlTimeout = (opts.screenshot ? 30_000 : 15_000) + waited;
    const body: Record<string, unknown> = {
      url,
      formats: [
        'markdown',
        ...(opts.links ? ['links'] : []),
        ...(opts.html ? ['html'] : []),
        // v2: one screenshot a request, of the viewport (not the full page: a screen as a visitor first sees it).
        ...(opts.screenshot ? [{ type: 'screenshot', fullPage: false, viewport: { width: opts.screenshot.width, height: opts.screenshot.height } }] : []),
      ],
      onlyMainContent: !opts.links && !opts.screenshot,
      ...(opts.mobile ? { mobile: true } : {}),
      ...(opts.waitFor ? { waitFor: opts.waitFor } : {}),
      ...(scrapeActions(opts).length ? { actions: scrapeActions(opts) } : {}),
      ...(opts.fresh ? { maxAge: 0, timeout: firecrawlTimeout } : {}),
      ...firecrawlRetentionFields(resolved),
    };
    const res = await providerFetch(resolved.provider, '/v2/scrape', {
      key: resolved.key,
      // A third-party page (changelog, research) goes out as it is; a page of
      // the customer's app is marked as Mushi's traffic.
      body: opts.monitorKind ? monitorScrapeBody(opts.monitorKind, body) : body,
      signal: AbortSignal.timeout((opts.screenshot ? 40_000 : opts.fresh ? 20_000 : 30_000) + waited),
    });

    if (!res.ok) {
      const text = await res.text();
      span.end({ statusCode: res.status, error: text.slice(0, 200) });
      await trace.end();
      if (res.status === 401 || res.status === 403) throw new Error('FIRECRAWL_AUTH_FAILED');
      // Out of credits is the account's state, not the page's: callers stop the whole check
      // (a site check then did not run, _shared/check-outcome.ts), as the batch scrape does.
      if (res.status === 402 || /insufficient_credits/i.test(text)) throw new Error('FIRECRAWL_NO_CREDITS');
      if (res.status === 429) throw new Error('FIRECRAWL_RATE_LIMITED');
      throw new Error(`FIRECRAWL_HTTP_${res.status}`);
    }

    const json = (await res.json()) as {
      data?: { markdown?: string; html?: string; metadata?: Record<string, unknown>; links?: unknown; screenshot?: unknown; actions?: { javascriptReturns?: unknown } };
    };
    const result: FirecrawlScrapeResult = {
      url,
      title: json.data?.metadata?.title as string | undefined,
      markdown: json.data?.markdown ?? '',
      html: json.data?.html,
      metadata: json.data?.metadata,
      ...(opts.links
        ? { links: Array.isArray(json.data?.links) ? json.data.links.filter((l): l is string => typeof l === 'string') : [] }
        : {}),
      ...(opts.screenshot && typeof json.data?.screenshot === 'string' ? { screenshot: json.data.screenshot } : {}),
      ...(opts.guard ? { captureGuard: readCaptureGuard(json.data?.actions?.javascriptReturns) } : {}),
    };
    if (opts.guard) {
      const landed = result.captureGuard?.href ?? (typeof json.data?.metadata?.url === 'string' ? json.data.metadata.url : undefined);
      if (landed) result.finalUrl = untagMonitorUrl(landed);
    }

    span.end({ statusCode: res.status });
    await trace.end();
    if (resolved.source === 'byok') {
      await markKeyUsed(db, projectId, 'firecrawl', resolved.keyId).catch((error) => {
        log.warn('Firecrawl usage bookkeeping failed (non-fatal)', {
          projectId,
          error: String(error),
        });
      });
    }

    // A screenshot address expires within a day: never cached.
    if (!opts.screenshot) {
      void writeCache(db, projectId, 'scrape', url, result).catch(() => {
        /* best-effort */
      });
    }
    return result;
  } catch (err) {
    if (!(err instanceof Error) || !err.message.startsWith('FIRECRAWL_')) {
      span.end({ error: String(err) });
      await trace.end();
    }
    throw err;
  }
}

/** One page of a finished batch scrape of the project's own app. */
export interface FirecrawlBatchPage {
  /** The page as requested, without the mushi_monitor marker. */
  url: string;
  title: string | null;
  markdown: string;
  /** Every link on the page, unmarked. */
  links: string[];
  statusCode: number | null;
}

export type FirecrawlBatchState =
  | { status: 'scraping'; completed: number; total: number }
  | { status: 'completed'; pages: FirecrawlBatchPage[] }
  | { status: 'failed'; error: string };

/**
 * Start a batch scrape of pages of the project's own app (Journey optimizer
 * site scan): markdown plus every link, from the whole page. Firecrawl runs
 * it on its side, so no edge isolate waits on slow pages; read it later with
 * firecrawlBatchStatus. Only URLs on the site's own host are sent, each
 * marked as Mushi's traffic (monitor-url.ts). Returns the batch id.
 */
export async function firecrawlBatchScrapeOwnSite(
  db: SupabaseClient,
  projectId: string,
  urls: string[],
  siteUrl: string,
): Promise<{ id: string; sent: number }> {
  const resolved = await resolveFirecrawl(db, projectId);
  if (!resolved) throw new Error('FIRECRAWL_NOT_CONFIGURED');
  const host = siteHost(siteUrl);
  const own = urls.filter((u) => isHostAllowed(u, [host]));
  if (own.length === 0) throw new Error('NO_PAGES');
  requireCap(resolved.provider, 'batch');
  const res = await providerFetch(resolved.provider, '/v2/batch/scrape', {
    key: resolved.key,
    body: monitorScrapeBody('qa', {
      urls: own,
      formats: ['markdown', 'links'],
      onlyMainContent: false,
      maxAge: 0,
      timeout: 45_000,
      ...firecrawlRetentionFields(resolved),
    }),
    signal: AbortSignal.timeout(30_000),
  });
  const body = (await res.json().catch(() => ({}))) as { id?: unknown; error?: unknown };
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) throw new Error('FIRECRAWL_AUTH_FAILED');
    if (res.status === 402) throw new Error('FIRECRAWL_NO_CREDITS');
    if (res.status === 429) throw new Error('FIRECRAWL_RATE_LIMITED');
    throw new Error(`FIRECRAWL_HTTP_${res.status}`);
  }
  if (typeof body.id !== 'string') throw new Error('FIRECRAWL_NO_BATCH_ID');
  if (resolved.source === 'byok') {
    await markKeyUsed(db, projectId, 'firecrawl', resolved.keyId).catch((error) => {
      log.warn('Firecrawl usage bookkeeping failed (non-fatal)', { projectId, error: String(error) });
    });
  }
  return { id: body.id, sent: own.length };
}

/** Where a batch scrape stands; the pages once it completed (all result pages followed). */
export async function firecrawlBatchStatus(db: SupabaseClient, projectId: string, batchId: string): Promise<FirecrawlBatchState> {
  const resolved = await resolveFirecrawl(db, projectId);
  if (!resolved) throw new Error('FIRECRAWL_NOT_CONFIGURED');
  const pages: FirecrawlBatchPage[] = [];
  const provider = resolved.provider;
  let next: string | null = `${provider.baseUrl}/v2/batch/scrape/${encodeURIComponent(batchId)}`;
  for (let hops = 0; next && hops < 20; hops++) {
    // Only the provider's own pagination URLs are followed, the key never goes elsewhere.
    if (!isProviderUrl(provider, next)) break;
    const res: Response = await providerFetch(provider, next.slice(provider.baseUrl.length), { key: resolved.key, signal: AbortSignal.timeout(20_000) });
    const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      if (res.status === 404) return { status: 'failed', error: 'FIRECRAWL_BATCH_GONE' };
      throw new Error(`FIRECRAWL_HTTP_${res.status}`);
    }
    const status = String(body.status ?? 'scraping');
    if (status === 'failed' || status === 'cancelled') return { status: 'failed', error: `FIRECRAWL_BATCH_${status.toUpperCase()}` };
    if (status !== 'completed') {
      return { status: 'scraping', completed: Number(body.completed ?? 0) || 0, total: Number(body.total ?? 0) || 0 };
    }
    for (const raw of (body.data as Array<Record<string, unknown>> | undefined) ?? []) {
      const m = (raw.metadata ?? {}) as Record<string, unknown>;
      const tagged = (m.sourceURL ?? m.url) as string | undefined;
      if (typeof tagged !== 'string') continue;
      const title = typeof m.title === 'string' ? m.title : Array.isArray(m.title) && typeof m.title[0] === 'string' ? m.title[0] : null;
      pages.push({
        url: untagMonitorUrl(tagged),
        title,
        markdown: typeof raw.markdown === 'string' ? raw.markdown : '',
        links: Array.isArray(raw.links) ? (raw.links as unknown[]).filter((l): l is string => typeof l === 'string').map(untagMonitorUrl) : [],
        statusCode: typeof m.statusCode === 'number' ? m.statusCode : null,
      });
    }
    next = typeof body.next === 'string' ? body.next : null;
  }
  return { status: 'completed', pages };
}

export interface FirecrawlMapOptions {
  /** Most links to return. Default 50, at most 500. */
  limit?: number;
}

/**
 * The URLs Firecrawl knows under the project's own app at `siteUrl` (1 credit
 * per call), without their content: the story mapper's first step. As for
 * firecrawlScrapeOwnSite, only the site's own host passes past the
 * allow-list, and no caller can widen it.
 */
export async function firecrawlMapOwnSite(
  db: SupabaseClient,
  projectId: string,
  siteUrl: string,
  opts: FirecrawlMapOptions = {},
): Promise<string[]> {
  const url = siteUrl;
  const resolved = await resolveFirecrawl(db, projectId);
  if (!resolved) throw new Error('FIRECRAWL_NOT_CONFIGURED');

  const trace = createTrace('firecrawl.map', { projectId, url: traceUrl(url) });
  const span = trace.span('http');
  requireCap(resolved.provider, 'map');
  const res = await providerFetch(resolved.provider, '/v2/map', {
    key: resolved.key,
    // The app itself, not its subdomains (v2 includes them by default).
    body: { url, limit: Math.min(Math.max(opts.limit ?? 50, 1), 500), includeSubdomains: false },
    signal: AbortSignal.timeout(30_000),
  }).catch(async (err) => {
    span.end({ error: String(err) });
    await trace.end();
    throw err;
  });
  if (!res.ok) {
    const text = await res.text();
    span.end({ statusCode: res.status, error: text.slice(0, 200) });
    await trace.end();
    if (res.status === 401 || res.status === 403) throw new Error('FIRECRAWL_AUTH_FAILED');
    if (res.status === 429) throw new Error('FIRECRAWL_RATE_LIMITED');
    throw new Error(`FIRECRAWL_HTTP_${res.status}`);
  }
  // v2 returns link objects ({ url, title, description }); v1 returned strings.
  const json = (await res.json()) as { links?: Array<string | { url?: string }> };
  const links = (json.links ?? [])
    .map((l) => (typeof l === 'string' ? l : l?.url))
    .filter((l): l is string => typeof l === 'string');
  span.end({ statusCode: res.status });
  await trace.end();
  if (resolved.source === 'byok') {
    await markKeyUsed(db, projectId, 'firecrawl', resolved.keyId).catch((error) => {
      log.warn('Firecrawl usage bookkeeping failed (non-fatal)', { projectId, error: String(error) });
    });
  }
  return links;
}

/**
 * Probe used by /v1/admin/byok/firecrawl/test — issues the smallest possible
 * authenticated call (a 1-result search for the marketing string) and returns
 * a structured outcome.
 */
export async function probeFirecrawl(
  db: SupabaseClient,
  projectId: string,
): Promise<{
  status: 'ok' | 'error_auth' | 'error_network' | 'error_quota';
  detail: string;
  latencyMs: number;
  hint: string;
  source: 'byok' | 'env';
}> {
  const resolved = await resolveFirecrawl(db, projectId);
  if (!resolved) {
    return {
      status: 'error_auth',
      detail: 'No Firecrawl key configured',
      latencyMs: 0,
      hint: '',
      source: 'env',
    };
  }

  const startedAt = Date.now();
  try {
    // Free check: reads the team's remaining credits instead of running a
    // search, which cost a credit on every test.
    // A self-hosted Firecrawl counts no credits: a one-link map proves the key and the address instead.
    const res = resolved.provider.kind === 'firecrawl'
      ? await providerFetch(resolved.provider, '/v2/team/credit-usage', { key: resolved.key, signal: AbortSignal.timeout(8_000) })
      : await providerFetch(resolved.provider, '/v2/map', { key: resolved.key, body: { url: 'https://example.com', limit: 1 }, signal: AbortSignal.timeout(20_000) });
    const latencyMs = Date.now() - startedAt;
    if (res.ok) {
      if (resolved.source === 'byok') {
        await markKeyUsed(db, projectId, 'firecrawl', resolved.keyId).catch((error) => {
          log.warn('Firecrawl usage bookkeeping failed (non-fatal)', {
            projectId,
            error: String(error),
          });
        });
      }
      return {
        status: 'ok',
        detail: `HTTP ${res.status}`,
        latencyMs,
        hint: resolved.hint,
        source: resolved.source,
      };
    }
    if (res.status === 401 || res.status === 403)
      return {
        status: 'error_auth',
        detail: 'Provider rejected the key',
        latencyMs,
        hint: resolved.hint,
        source: resolved.source,
      };
    if (res.status === 429)
      return {
        status: 'error_quota',
        detail: 'Rate-limited',
        latencyMs,
        hint: resolved.hint,
        source: resolved.source,
      };
    return {
      status: 'error_network',
      detail: `HTTP ${res.status}`,
      latencyMs,
      hint: resolved.hint,
      source: resolved.source,
    };
  } catch (err) {
    return {
      status: 'error_network',
      detail: String(err).slice(0, 200),
      latencyMs: Date.now() - startedAt,
      hint: resolved.hint,
      source: resolved.source,
    };
  }
}
