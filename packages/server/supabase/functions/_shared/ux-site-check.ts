/**
 * FILE: packages/server/supabase/functions/_shared/ux-site-check.ts
 * PURPOSE: "Check my site" on Screens (owner 2026-11-30: "make sure everything
 *          can be done automatically via the UI console"): a public web app
 *          is captured from its address with no script. Firecrawl lists its
 *          pages (map) and takes a screenshot of each; each picture is copied
 *          into the ux-captures bucket at once (Firecrawl's URLs expire in 24
 *          hours); the pages are then scored and grouped through the
 *          scorecard's own routes, like an upload.
 *
 *          The pieces with no I/O: the request, which pages to take (most
 *          visited first), the page facts a scrape gives (its text keeps word
 *          spaces), whether a capture finished loading, which version the
 *          site shows, the job's progress (kept in ux_runs.current_progress,
 *          at most 16 KB) and its next step.
 *
 *          The job runs on the server (2026-12-01: it used to stop when the
 *          page was left): a loop under EdgeRuntime.waitUntil after each
 *          start or advance, and a tick every minute (pg_cron, migration
 *          20261201120000) for any check no loop holds.
 *
 * Signed-out pages only: Firecrawl has no session of the person's app.
 *
 * Pure apart from zod: vitest imports it directly.
 */

import { z } from 'npm:zod@3'
import { scorecardPageKey, type UxPageFacts } from './ux-scorecard.ts'
import { compareSemver } from './sdk-version-compare.ts'
import { codePatternMatcher, isCodePattern } from './code-routes.ts'

/** Pages one check takes (each is a Firecrawl scrape and one model call). */
export const SITE_CHECK_MAX_PAGES = 25
/** Pages one step captures or scores, so a step stays well inside the edge time limit. */
export const SITE_CHECK_BATCH = 3
/**
 * How long one step holds the job, so two drivers (an open tab, the server's
 * own loop, the minute tick) never take the same pages twice. Longer than the
 * slowest step: three parallel captures with a retry (about 45 s + 55 s plus
 * the copy), or three parallel model calls (120 s timeout each).
 */
export const SITE_CHECK_LEASE_MS = 180_000
/**
 * The server's own loop (EdgeRuntime.waitUntil) starts no new step after this
 * long: a step can take about 150 s, so a loop ends by about 300 s, well
 * inside the edge worker's 400 s wall clock. The minute tick picks the job up
 * again.
 */
export const SITE_CHECK_DRIVE_MS = 150_000
/** A check still running after this long is stopped by the tick, with its reason. */
export const SITE_CHECK_MAX_AGE_MS = 3 * 60 * 60 * 1000
/** Running checks one tick picks up. */
export const SITE_CHECK_TICK_RUNS = 5
/** The note a page that never finished loading keeps (ux_surfaces.note): it is shown, never scored. */
export const SITE_CHECK_NOT_LOADED_NOTE = 'Did not finish loading, so it was not scored.'
/** Why a page is shown but not scored: the address showed the site's not-found page (live re-score 2026-12-04, yen-yen). */
export const SITE_CHECK_NOT_FOUND_NOTE = "This address showed your site's not-found page, so it was not scored."

const NOT_FOUND_TEXT_RE = /^(?:404|410)\b|^(?:page )?not found\b|\b(?:404|410)\b.{0,40}\b(?:not found|does not exist|doesn['’]t exist|no such page)\b|\b(?:page|that page) (?:does not|doesn['’]t) exist\b/i

/**
 * Pure: the page is the site's not-found page: the server said 404 or 410,
 * or its title or first heading reads as one ("404 · yen-yen", "Page not
 * found"). A single-page app answers every address with 200 and draws its own
 * not-found page, so the words count as much as the status.
 */
export function siteNotFound(input: { statusCode?: unknown; title?: string | null; headings?: readonly string[] | null }): boolean {
  const code = Number(input.statusCode)
  if (code === 404 || code === 410) return true
  return [input.title ?? '', input.headings?.[0] ?? ''].some((t) => NOT_FOUND_TEXT_RE.test(t.trim()))
}
// ── The site's own not-found page, by fingerprint ───────────────────────────

/**
 * What the site shows for an address it does not have: one random address is
 * opened per check (Mushi's own traffic, like every capture), and every page
 * is compared with it. A custom not-found page ("You wandered off the path",
 * glot.it 5 Dec 2026) is caught with no wording rule; siteNotFound stays the
 * fallback when the probe found nothing to compare.
 */
export interface NotFoundPrint {
  title: string
  heading: string
  /** visibleTextHash of its text, the probed path taken out. */
  textHash: string | null
  /** shotHashOfBytes of its picture (exact bytes; a perceptual hash needs a PNG decoder the edge has no CPU for). */
  shotHash: string | null
}

/** Pure: the random address a check opens to see the site's not-found page. */
export function notFoundProbeUrl(base: string, random: string): string {
  const u = new URL(base)
  u.pathname = `${u.pathname.replace(/\/+$/, '')}/__mushi_nf_${random.replace(/[^a-z0-9]/gi, '').slice(0, 16)}`
  u.search = ''
  u.hash = ''
  return u.toString()
}

/** FNV-1a, 32 bit, as 8 hex digits. */
function fnv(text: string): string {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i)
    h = Math.imul(h, 0x01000193)
  }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/**
 * Pure: a hash of a page's visible text that is the same for two showings of
 * one not-found page: lower case, the page's own address taken out (many
 * echo it: "No page at /x"), digits and spacing folded. Null for a page with
 * almost no text, which says nothing.
 */
export function visibleTextHash(text: string, path?: string | null): string | null {
  let t = text.toLowerCase()
  if (path) {
    for (const p of new Set([path, path.replace(/\/+$/, ''), safeDecode(path)].filter((x) => x.length > 1))) t = t.split(p.toLowerCase()).join(' ')
  }
  t = t.replace(/\d+/g, '0').replace(/\s+/g, ' ').trim().slice(0, 4000)
  return t.length >= 24 ? fnv(t) : null
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s)
  } catch {
    return s
  }
}

/** Pure: the probe's fingerprint from its facts and picture hash. */
export function notFoundFingerprint(input: { title?: string | null; headings?: readonly string[] | null; text: string; path: string; shotHash?: string | null }): NotFoundPrint {
  return {
    title: (input.title ?? '').trim().slice(0, 200),
    heading: (input.headings?.[0] ?? '').trim().slice(0, 200),
    textHash: visibleTextHash(input.text, input.path),
    shotHash: input.shotHash ?? null,
  }
}

/**
 * Pure: the page is the site's not-found page: the same picture, or the same
 * text, or the same title and first heading as the probe's. A heading that
 * only repeats the title (a logo, the site's name) is not enough on its own.
 */
export function matchesNotFound(print: NotFoundPrint | null | undefined, page: { title?: string | null; headings?: readonly string[] | null; text: string; path: string; shotHash?: string | null }): boolean {
  if (!print) return false
  if (print.shotHash && page.shotHash && print.shotHash === page.shotHash) return true
  const textHash = visibleTextHash(page.text, page.path)
  if (print.textHash && textHash && print.textHash === textHash) return true
  const title = (page.title ?? '').trim()
  const heading = (page.headings?.[0] ?? '').trim()
  return !!print.heading && print.heading !== print.title && heading === print.heading && title === print.title
}

/**
 * Pure: the probe's fingerprint less whatever the app's own address shares
 * with it. A single-page app with one static title and the same first heading
 * on every page ("Shop" / "Shop menu") would otherwise mark every page not
 * found. The address is captured first, alone, so later pages meet only what
 * is truly the not-found page's own. Null when nothing is left to compare.
 */
export function trimNotFoundPrint(print: NotFoundPrint, address: NotFoundPrint): NotFoundPrint | null {
  const out: NotFoundPrint = {
    title: print.title,
    heading: print.heading && print.heading === address.heading && print.title === address.title ? '' : print.heading,
    textHash: print.textHash && print.textHash === address.textHash ? null : print.textHash,
    shotHash: print.shotHash && print.shotHash === address.shotHash ? null : print.shotHash,
  }
  return out.heading || out.textHash || out.shotHash ? out : null
}

// ── Signed out: a sign-in or guest screen ───────────────────────────────────

const SIGN_IN_PATH_RE = /(?:^|\/)(?:log-?in|sign-?in|signin|auth|account\/log-?in|welcome|onboarding|get-started|start)(?:\/|$|\?)/i
const SIGN_IN_TEXT_RE = /\b(?:sign in|log in|login|sign up|create (?:an|your) account|continue as (?:a )?guest|continue with (?:google|apple|email|github))\b|ログイン|サインイン|新規登録|ゲストとして/i

/**
 * Pure: a signed-out check of an app page landed on a sign-in or guest state:
 * it was sent to a sign-in or start address it did not ask for, or a short
 * page that offers to sign in. The tile then says "Signed out" so nobody reads
 * it as the page's real content.
 */
export function signedOutGuestState(input: { requestedPath: string; finalPath?: string | null; text: string }): boolean {
  const final = input.finalPath ?? input.requestedPath
  if (final !== input.requestedPath && SIGN_IN_PATH_RE.test(final) && !SIGN_IN_PATH_RE.test(input.requestedPath)) return true
  return input.text.length <= 1200 && SIGN_IN_TEXT_RE.test(input.text)
}

/** Pure: the path and query of an address as the page key reads it, or null. */
export function pageKeyOfAddress(url: string | null | undefined): string | null {
  if (!url) return null
  try {
    const u = new URL(url)
    return scorecardPageKey(`${u.pathname}${u.search}`)
  } catch {
    return null
  }
}

/** Why a page is shown but not scored: it is the same as another page of the check. */
export function lookAlikeNote(otherKey: string, redirected: boolean): string {
  return redirected ? `Opens ${otherKey}, which this check already has, so it was not scored again.` : `Looks the same as ${otherKey}, so it was not scored again.`
}

/** Why a page has no picture when Mushi's own report sheet stayed over it on both tries (R1). */
export const SITE_CHECK_SHEET_NOTE = "Mushi Mushi's own report sheet stayed open over this page on both tries, so its picture was not kept."

export const SITE_CHECK_VIEWPORTS = {
  phone: { width: 412, height: 915 },
  desktop: { width: 1440, height: 900 },
} as const
export type SiteCheckViewport = keyof typeof SITE_CHECK_VIEWPORTS

export const SiteCheckStart = z
  .object({
    // ADR 0110: a website check opens pages signed out. Sign-in details never reach the crawler, not even inside the address.
    url: z
      .string()
      .trim()
      .url()
      .max(500)
      .refine((u) => /^https?:\/\//i.test(u), 'The address must start with http:// or https://')
      .refine((u) => {
        try {
          const x = new URL(u)
          return !x.username && !x.password
        } catch {
          return false
        }
      }, 'Leave the sign-in out of the address: this check opens pages signed out. For pages behind a sign-in, use Check signed-in pages.'),
    viewport: z.enum(['phone', 'desktop']).default('phone'),
    /** Save this address as the app's own first (owners and admins; the address must be on the app's own host). */
    save: z.boolean().optional(),
    /** Also take the public pages the site map lists (marketing, SEO). Off: the app's own pages only. */
    publicPages: z.boolean().default(false),
  })
  .strict()
export type SiteCheckStart = z.infer<typeof SiteCheckStart>

/** Paths a visit must never open: sign-in callbacks, sign-out, anything that deletes or unsubscribes. */
const SKIP_PATH_RE = /(^|\/)(log-?out|sign-?out|logoff|auth\/callback|oauth|callback|delete|remove|unsubscribe|deactivate|api)(\/|$|\?|\.)/i
/** Files, not pages. */
const FILE_RE = /\.(png|jpe?g|gif|svg|webp|ico|pdf|zip|gz|mp4|webm|mp3|css|js|json|xml|txt|woff2?)$/i

/**
 * Pure: the pages a check takes, in order: the address itself first, then the
 * site's own pages (same origin), one per page key, at most 25. Sign-out,
 * auth callbacks, delete links, APIs and files are left out. An address with
 * a path keeps to it: several apps can live on one host (kensaur.us/yen-yen
 * must not take kensaur.us/glot-it's pages).
 */
export function sitePages(base: string, links: readonly string[], max = SITE_CHECK_MAX_PAGES): string[] {
  return rankSitePages(base, { links }, max).pages
}

/** One page of the app with its visits in the last 7 days (session_page_views.route). */
export interface PageVisits {
  route: string
  visits: number
}

/**
 * A route written as a file-router pattern, not an address: `:id`, `[id]`,
 * `[...slug]`, or an Expo / Next route group such as `(tabs)`. Opening one on
 * the web shows the site's 404 page.
 */
export function isRoutePattern(route: string): boolean {
  return route.includes(':') || /\[[^\]]*\]/.test(route) || /(^|\/)\([^)/]*\)(\/|$)/.test(route)
}

/** In-app browsers of social apps (a link opened in Facebook, Instagram, LINE…): real web visits, though they run in a WebView. */
const IN_APP_BROWSER_RE = /\b(?:FBAN|FBAV|FB_IAB|Instagram|Line\/|Twitter|LinkedInApp|MicroMessenger|Snapchat|Pinterest|TikTok|musical_ly|BytedanceWebview)\b/i

/**
 * A browser's user agent. A native app's own HTTP client (okhttp, CFNetwork,
 * Dart) is not one, and neither is the WebView a Capacitor or other hybrid app
 * runs in (glot.it, 5 Dec 2026: its app-only routes entered the website check
 * as "visited"). The SDK sends navigator.userAgent, and a WebView's starts
 * with "Mozilla/5.0" too:
 *   - Android WebView adds "; wv)";
 *   - iOS WKWebView (and any WebKit with no "Safari/" token) is an embedded
 *     view: Safari, Chrome, Firefox and Edge on iOS all keep "Safari/".
 * Social apps' in-app browsers are WebViews too but show the public site, so
 * they still count. Another app's own WebView with none of those tokens is
 * left out; that is the trade-off.
 */
export function isBrowserUserAgent(ua: string | null | undefined): boolean {
  if (typeof ua !== 'string' || !/^Mozilla\/\d/.test(ua.trim())) return false
  if (IN_APP_BROWSER_RE.test(ua)) return true
  if (/;\s*wv\)/.test(ua)) return false
  if (/AppleWebKit\//.test(ua) && !/Safari\//.test(ua)) return false
  return true
}

/**
 * Pure: page visits from browser sessions only, per route. A website check
 * takes the pages people open in a browser. A mobile app's screens are routes
 * too (`/(tabs)/transactions`, `/goals`), but on the app's web address they are
 * 404 pages: a check of one such site took 17 copies of its 404 page
 * (2026-12-04). Native screens belong to the app capture (screens-capture-plan).
 */
export function browserPageVisits(
  views: ReadonlyArray<{ route: string | null; session_id: string | null }>,
  sessions: ReadonlyArray<{ session_id: string; user_agent: string | null }>,
): { visits: PageVisits[]; leftOut: number } {
  const browser = new Set(sessions.filter((s) => isBrowserUserAgent(s.user_agent)).map((s) => s.session_id))
  const n = new Map<string, number>()
  let leftOut = 0
  for (const v of views) {
    if (!v.route) continue
    if (!v.session_id || !browser.has(v.session_id)) {
      leftOut++
      continue
    }
    n.set(v.route, (n.get(v.route) ?? 0) + 1)
  }
  return { visits: [...n].map(([route, visits]) => ({ route, visits })), leftOut }
}

/**
 * Pure: the pages a check takes, most visited first (live walk 2026-12-01: a
 * check took 25 pages but not the two people open most). Order: the address
 * itself, then the pages real visitors opened in the last 7 days by visits,
 * then the rest of the site map. A visit's route may carry the app's base
 * path or not (`/ja/page-12` and `/my-app/ja/page-12` are one page). Route
 * patterns (`:param`, `[id]`, a `(group)`) are left out: they are not pages. `known` is every page the
 * check could have taken (the "M" of "checked N of M").
 */
export function rankSitePages(
  base: string,
  input: {
    visits?: readonly PageVisits[]
    links?: readonly string[]
    /** Routes the app's code defines, without the deploy prefix (code-routes.ts): plain ones are pages, patterns fold look-alikes. */
    codeRoutes?: readonly string[]
    /** 'app': the app's own pages only, public pages only when no app page is known. Omitted: both (the older behaviour). */
    include?: SiteCheckInclude
  },
  max = SITE_CHECK_MAX_PAGES,
): RankedSitePages {
  let origin: string
  let prefix: string
  try {
    const b = new URL(base)
    origin = b.origin
    prefix = b.pathname.replace(/\/+$/, '')
  } catch {
    return { pages: [], known: 0, kinds: [], like: [], scope: 'public' }
  }
  /** A route as a full address: with the deploy prefix whichever way it was written ("/ja/x" and "/app/ja/x" are one page). */
  const fullOf = (route: string) => {
    const inside = !prefix || route === prefix || route.startsWith(`${prefix}/`) || route.startsWith(`${prefix}?`)
    return inside ? `${origin}${route}` : `${origin}${prefix}${route === '/' ? '' : route}`
  }
  // Visits per page, whichever way the route was written.
  const visited = new Map<string, { url: string; visits: number }>()
  for (const v of input.visits ?? []) {
    const route = (v.route ?? '').trim()
    if (!route.startsWith('/') || isRoutePattern(route) || !(v.visits > 0)) continue
    const full = fullOf(route)
    let key: string
    try {
      const u = new URL(full)
      key = scorecardPageKey(`${u.pathname}${u.search}`)
    } catch {
      continue
    }
    const cur = visited.get(key)
    if (cur) cur.visits += v.visits
    else visited.set(key, { url: full, visits: v.visits })
  }
  const byVisits = [...visited.values()].sort((a, b) => b.visits - a.visits || (a.url < b.url ? -1 : a.url > b.url ? 1 : 0)).map((x) => x.url)
  const code = (input.codeRoutes ?? []).map((r) => r.trim()).filter((r) => r.startsWith('/'))
  const codePages = code.filter((r) => !isCodePattern(r)).map(fullOf)
  // Patterns as full-address matchers (the prefix added), so "/glot-it/words/42" matches "/words/[id]".
  // A pattern that starts with a parameter ("/[locale]", "/[...slug]") matches nearly any page, so it folds nothing.
  const patterns = code
    .filter((r) => isCodePattern(r) && !/^\/\[/.test(r))
    .map((r) => ({ route: r, re: codePatternMatcher(`${prefix}${r}`) }))
  const patternOf = (path: string) => patterns.find((p) => p.re.test(path))?.route ?? null

  type Cand = { url: string; key: string; path: string; kind: SitePageKind }
  const cands: Cand[] = []
  const seen = new Set<string>()
  const add = (raw: string, kind: SitePageKind) => {
    let u: URL
    try {
      u = new URL(raw, base)
    } catch {
      return
    }
    if (u.origin !== origin) return
    if (prefix && u.pathname !== prefix && !u.pathname.startsWith(`${prefix}/`)) return
    const pathAndQuery = `${u.pathname}${u.search}`
    if (SKIP_PATH_RE.test(pathAndQuery) || FILE_RE.test(u.pathname)) return
    const key = scorecardPageKey(pathAndQuery)
    if (seen.has(key)) return
    seen.add(key)
    u.hash = ''
    const path = u.pathname.replace(/\/+$/, '') || '/'
    // A site-map page the code defines (a pattern's page) is the app's own.
    cands.push({ url: u.toString(), key, path, kind: kind === 'public' && patternOf(path) ? 'app' : kind })
  }
  add(base, 'app')
  for (const u of byVisits) add(u, 'app')
  for (const u of codePages) add(u, 'app')
  for (const u of input.links ?? []) add(u, 'public')

  const appKnown = cands.some((c, i) => i > 0 && c.kind === 'app')
  const include = input.include ?? 'app+public'
  const scope: SiteCheckScope = !appKnown ? 'public' : include === 'app' ? 'app' : 'app+public'
  const inScope = scope === 'app' ? cands.filter((c) => c.kind === 'app') : cands

  // Look-alike pages fold into one: pages of one code pattern, and site-map pages that are
  // more than TEMPLATE_SIBLINGS siblings under one folder below the app's own root.
  const groupOf = (c: Cand): string | null => {
    const pat = patternOf(c.path)
    if (pat) return `p:${pat}`
    if (c.kind !== 'public') return null
    const parent = c.path.slice(0, c.path.lastIndexOf('/'))
    return parent && parent !== prefix ? `d:${parent}` : null
  }
  // The address itself never folds.
  const groupAt = (c: Cand, i: number) => (i === 0 ? null : groupOf(c))
  const groupSize = new Map<string, number>()
  inScope.forEach((c, i) => {
    const g = groupAt(c, i)
    if (g) groupSize.set(g, (groupSize.get(g) ?? 0) + 1)
  })
  const out: Cand[] = []
  const like: number[] = []
  const taken = new Set<string>()
  for (const [i, c] of inScope.entries()) {
    const g = groupAt(c, i)
    const n = g ? (groupSize.get(g) ?? 1) : 1
    const fold = g && (g.startsWith('p:') ? n > 1 : n > TEMPLATE_SIBLINGS)
    if (fold) {
      if (taken.has(g!)) continue
      taken.add(g!)
    }
    out.push(c)
    like.push(fold ? n : 1)
  }
  const cut = Math.max(0, max)
  return { pages: out.slice(0, cut).map((c) => c.url), known: inScope.length, kinds: out.slice(0, cut).map((c) => c.kind), like: like.slice(0, cut), scope }
}

/** Site-map pages under one folder past this many are one template ("How to say hello in …" × 20). */
const TEMPLATE_SIBLINGS = 3

export type SiteCheckInclude = 'app' | 'app+public'
/** What a check covered: the app's own pages, the app and its public pages, or public pages only (no app page known). */
export type SiteCheckScope = 'app' | 'app+public' | 'public'
/** Where a page came from: the app's own (its code, its visitors, its address) or only the site map. */
export type SitePageKind = 'app' | 'public'

export interface RankedSitePages {
  pages: string[]
  /** Every page in scope the check could have taken (the "M" of "checked N of M"), look-alikes included. */
  known: number
  /** Per page (same order): the app's own, or a public page. */
  kinds: SitePageKind[]
  /** Per page: how many look-alike pages it stands for (1 when none). */
  like: number[]
  scope: SiteCheckScope
}

/** Pure: the check's scope in words, for the run and its line. Signed out always: this check never signs in. */
export function siteCheckScopeLabel(scope: SiteCheckScope | null | undefined): string | null {
  if (scope === 'app') return 'Your app, signed out'
  if (scope === 'app+public') return 'Your app and public pages, signed out'
  if (scope === 'public') return 'Public pages'
  return null
}

/** One scrape of a page, as _shared/firecrawl.ts returns it. */
export interface SiteScrape {
  url: string
  title?: string
  markdown: string
  /** The page's HTML, when the scrape asked for it: its text keeps a space between neighbouring elements. */
  html?: string
}

const MD_LINK_RE = /\[([^\]]{1,120})\]\([^)]*\)/g
const MD_IMAGE_RE = /!\[[^\]]*\]\([^)]*\)/g

/** Pure: collapse whitespace, with no space left before closing punctuation ("here ." reads "here."). */
function tidySpaces(s: string): string {
  return s
    .replace(/\s+/g, ' ')
    .replace(/\s+([.,;:!?)\]}。、！？])/g, '$1')
    .replace(/([([{])\s+/g, '$1')
    .trim()
}

/**
 * Pure: the visible text of a page's markdown. A link or an image becomes its
 * words with a space on each side, so "[Home](/)[About](/about)" reads
 * "Home About", never "HomeAbout" (live walk 2026-12-01: joined link labels
 * made the review file "drops word spaces" on a page with real spaces).
 */
export function markdownText(markdown: string): string {
  return tidySpaces(markdown.replace(MD_IMAGE_RE, ' ').replace(MD_LINK_RE, ' $1 ').replace(/[#*_`>]/g, ' '))
}

const HTML_DROP_RE = /<(script|style|noscript|template|svg|head|iframe|canvas|object)\b[^>]*>[\s\S]*?<\/\1\s*>/gi
const HTML_BLOCK_RE = /<\/?(?:address|article|aside|blockquote|br|dd|details|dialog|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hr|li|main|nav|ol|p|pre|section|summary|table|tbody|td|tfoot|th|thead|tr|ul)\b[^>]*>/gi
const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', copy: '©', middot: '·' }

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]{1,6}|#[0-9]{1,7}|[a-z]{2,8});/gi, (m, e: string) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10)
      return Number.isFinite(n) && n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : m
    }
    return ENTITIES[e.toLowerCase()] ?? m
  })
}

/**
 * HTML read per page, at most (a longer page is read from its first part):
 * several regex passes run on it for up to six captures a step, inside the
 * edge function's 2 s CPU limit.
 */
const HTML_READ_MAX = 600_000

/** Pure: a page's body HTML, at most HTML_READ_MAX characters. */
function bodyHtml(html: string): string {
  const head = html.slice(0, HTML_READ_MAX)
  return /<body\b[^>]*>([\s\S]*)<\/body>/i.exec(head)?.[1] ?? head
}

/**
 * Pure: the visible text of a page's HTML, the way a person reads it:
 * scripts, styles and templates dropped, and a separator at every element
 * boundary, so per-word inline elements (`<span>Hello</span><a>world</a>`,
 * or spans spaced by CSS) keep their word spaces. Whether words really touch
 * on screen is for the screenshot to show, not this text.
 */
export function htmlVisibleText(html: string): string {
  const text = bodyHtml(html)
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(HTML_DROP_RE, ' ')
    .replace(HTML_BLOCK_RE, '\n')
    .replace(/<[^>]+>/g, ' ')
  return tidySpaces(decodeEntities(text))
}

/**
 * Pure: the scorecard facts of one scraped page: its key and path, title,
 * headings, visible text and link labels. What a scrape cannot measure (settle
 * time, accessibility checks, sideways scroll, layout shift) is recorded as
 * not measured, never guessed (ADR 0073).
 */
export function siteCheckFacts(s: SiteScrape, viewport: { width: number; height: number }): UxPageFacts {
  const u = new URL(s.url)
  const path = `${u.pathname || '/'}${u.search}`.slice(0, 500)
  const key = scorecardPageKey(path)
  const lines = s.markdown.split('\n')
  const headings = lines
    .map((l) => /^#{1,3}\s+(.+)$/.exec(l.trim())?.[1])
    .filter((h): h is string => !!h)
    .map((h) => h.replace(MD_LINK_RE, '$1').replace(/[*_`]/g, '').trim().slice(0, 200))
    .filter(Boolean)
    .slice(0, 40)
  const controls = [...s.markdown.replace(MD_IMAGE_RE, '').matchAll(MD_LINK_RE)]
    .map((m) => (m[1] ?? '').replace(/[*_`!]/g, '').trim().slice(0, 120))
    .filter((c) => c && !c.startsWith('Image'))
  // The HTML's text when the scrape has it (every element boundary keeps a space), else the markdown's.
  const fromHtml = s.html ? htmlVisibleText(s.html) : ''
  const text = (fromHtml.length >= MIN_READY_TEXT ? fromHtml : markdownText(s.markdown)).slice(0, 12_000)
  const title = (s.title ?? '').trim().slice(0, 300)
  const label = (headings[0] ?? title ?? key).slice(0, 300) || key
  return {
    key,
    path,
    label,
    title,
    headings,
    text,
    controls: [...new Set(controls)].slice(0, 120),
    settleMs: null,
    axe: null,
    overflowX: false,
    consoleErrors: 0,
    cls: 0,
    viewport: { width: viewport.width, height: viewport.height },
  }
}

// ── Did the page finish loading? ────────────────────────────────────────────

/** Fewer characters of text than this: nothing has loaded yet. */
const MIN_READY_TEXT = 24
/** A page whose text is only a loading message is at most this long. */
const LOADING_PAGE_MAX_TEXT = 300
/** Placeholder blocks still showing at least this many times: the content has not arrived. */
const SKELETON_MIN = 3
const LOADING_RE = /(^|[\s.:·|-])(loading|loading\s*(?:\.\.\.|…)|please wait|one moment|読み込み中|ロード中|กำลังโหลด|加载中|載入中|cargando|chargement|wird geladen|carregando|caricamento)(?=$|[\s.…!·|-])/i
const SKELETON_CLASS_RE = /\bclass\s*=\s*["'][^"']*\b(skeleton|shimmer|animate-pulse|placeholder-glow|placeholder-wave|loading-placeholder|content-placeholder)\b[^"']*["']/gi
const ARIA_BUSY_RE = /\baria-busy\s*=\s*["']?true\b/i
/** An element marked busy: its tag name and its opening tag. */
const BUSY_TAG_RE = /<([a-zA-Z][\w-]*)\b[^>]*\baria-busy\s*=\s*["']?true\b[^>]*>/gi
/** A busy control or figure says at most this much: one chip's "Lv –", not a section of the page. */
const BUSY_WIDGET_MAX_TEXT = 40
/** How far a busy element's closing tag is looked for (glot.it's streak chip, pixel-art icon included, is about 9,400 characters). */
const BUSY_WIDGET_SCAN_MAX = 20_000
/** Inline and control elements: busy, they wait on their own data, not the page's. */
const BUSY_WIDGET_TAGS = new Set(['a', 'button', 'span', 'img', 'svg', 'label', 'output', 'meter', 'progress', 'input', 'abbr', 'small', 'strong', 'b', 'i', 'em', 'time', 'data'])
const BUSY_WIDGET_ROLES = new Set(['button', 'link', 'img', 'status', 'progressbar', 'meter'])
/** Busy, these are a region of the page, whatever they hold (an empty `<div id="root" aria-busy="true">` is content still on its way). */
const BUSY_REGION_TAGS = new Set(['html', 'body', 'main', 'div', 'section', 'article', 'form', 'ul', 'ol', 'table', 'header', 'nav', 'footer', 'aside', 'dialog'])
/** Inside a busy element, any of these makes it a region of the page. */
const BUSY_REGION_INSIDE_RE = /<(?:h[1-6]|main|section|article|form|ul|ol|table|dialog)\b/i
const VOID_TAGS = new Set(['img', 'input'])
/** A camelCase message key ("lessonStepStory"): lower-case start, then a capital, 8+ letters. */
const CAMEL_KEY_RE = /\b[a-z]+[A-Z][a-zA-Z]{3,}\b/g
/** A dotted message key ("categories.economics"); a web address is not one. */
const DOTTED_KEY_RE = /\b[a-z][a-zA-Z]{2,}\.[a-z][a-zA-Z]{2,}(?:\.[a-z][a-zA-Z]{2,})*\b/g
const ADDRESS_END_RE = /\.(?:com|org|net|io|us|dev|app|co|jp|uk|de|fr|ai|me|info|html?|js|css|png|jpe?g|svg)$/
/** Distinct message keys on screen that mean the words have not arrived yet. */
const MESSAGE_KEYS_MIN = 3

/**
 * Pure: the translation keys a page shows in place of its words
 * ("lessonStepStory", "categories.economics"), distinct. A page whose
 * translations have not loaded shows several; one product name such as
 * "iPhone" is not a key (W3, owner's re-check 2026-12-01: Wealth Divergence
 * scored 4 with its keys showing, 7 once its words had loaded).
 */
export function messageKeysShown(text: string): string[] {
  const camel = (text.match(CAMEL_KEY_RE) ?? []).filter((w) => w.length >= 8)
  const dotted = (text.match(DOTTED_KEY_RE) ?? []).filter((w) => !ADDRESS_END_RE.test(w))
  return [...new Set([...camel, ...dotted])]
}

/** Keys make up at least this share of the words (a developer docs page names a few functions in a long text). */
const MESSAGE_KEYS_SHARE = 0.02

/** Pure: the page shows translation keys where its words should be: three or more, and at least 2% of its words. */
export function keysInsteadOfWords(text: string): boolean {
  const keys = messageKeysShown(text)
  if (keys.length < MESSAGE_KEYS_MIN) return false
  const words = text.split(/\s+/).filter(Boolean).length
  return keys.length >= words * MESSAGE_KEYS_SHARE
}

/** Pure: the HTML inside an element that opens at `from` (just past its opening tag), or null when it does not close within BUSY_WIDGET_SCAN_MAX. */
function elementInner(html: string, tag: string, from: number): string | null {
  const part = html.slice(from, from + BUSY_WIDGET_SCAN_MAX)
  const re = new RegExp(`<(/?)${tag}\\b[^>]*>`, 'gi')
  let depth = 1
  for (let m = re.exec(part); m; m = re.exec(part)) {
    if (m[1]) {
      depth--
      if (depth === 0) return part.slice(0, m.index)
    } else if (!m[0].endsWith('/>')) depth++
  }
  return null
}

/**
 * Pure: every element the page marks busy is a small control or figure
 * waiting on its own data (a stat chip showing "–"), not a region of the
 * page: an inline or control tag (or a button, link, img, status, progressbar
 * or meter role on a tag that is not a region), at most BUSY_WIDGET_MAX_TEXT
 * characters of text, no heading or landmark inside, and closed within
 * BUSY_WIDGET_SCAN_MAX. Anything uncertain counts as the page loading.
 * False when nothing is marked busy.
 */
export function onlySmallBusyWidgets(html: string): boolean {
  let found = 0
  for (const m of html.matchAll(BUSY_TAG_RE)) {
    found++
    const tag = m[1]!.toLowerCase()
    const open = m[0]
    const role = /\brole\s*=\s*["']?([a-z]+)/i.exec(open)?.[1]?.toLowerCase() ?? ''
    if (BUSY_REGION_TAGS.has(tag)) return false
    if (!BUSY_WIDGET_TAGS.has(tag) && !BUSY_WIDGET_ROLES.has(role)) return false
    if (VOID_TAGS.has(tag) || open.endsWith('/>')) continue
    const inner = elementInner(html, tag, (m.index ?? 0) + open.length)
    if (inner === null || BUSY_REGION_INSIDE_RE.test(inner)) return false
    if (htmlVisibleText(inner).length > BUSY_WIDGET_MAX_TEXT) return false
  }
  return found > 0
}

/**
 * Pure: whether a capture shows the loaded page, and if not, why (live walk
 * 2026-12-01: five screens of one check were photographed before they
 * loaded, showing placeholders where the content goes, and read as worse
 * than the same screens six hours later). Not ready when the page:
 *   - says it is busy (aria-busy="true"), unless the page has real text and
 *     every busy element is a small control waiting on its own data
 *     (onlySmallBusyWidgets). Live check 2026-12-09, glot.it: 17 of 25 pages
 *     were dropped because the header's streak and level chips stay
 *     `aria-busy` with "–" for a signed-out visitor whose user agent says
 *     MushiSiteWatch (the app gives monitors no anonymous session, so the
 *     stats never arrive). Waiting longer could not help: those chips are
 *     busy for good;
 *   - still shows placeholder blocks (skeleton, shimmer, animate-pulse classes);
 *   - shows only a loading message ("Loading…", "読み込み中", …);
 *   - shows almost no text at all.
 * The text is the page's visible text (siteCheckFacts' `text`).
 */
export function captureReadiness(input: { text: string; html?: string | null }): { ready: boolean; reasons: string[] } {
  const reasons: string[] = []
  const text = input.text.trim()
  const html = input.html ? bodyHtml(input.html) : ''
  if (html && ARIA_BUSY_RE.test(html) && !(text.length > LOADING_PAGE_MAX_TEXT && onlySmallBusyWidgets(html))) reasons.push('The page said it was still loading.')
  const skeletons = html ? (html.match(SKELETON_CLASS_RE) ?? []).length : 0
  if (skeletons >= SKELETON_MIN) reasons.push('Placeholder blocks were still showing.')
  if (text.length < MIN_READY_TEXT) reasons.push('Almost no text had appeared.')
  else if (text.length <= LOADING_PAGE_MAX_TEXT && LOADING_RE.test(text)) reasons.push('Only a loading message was showing.')
  if (keysInsteadOfWords(text)) reasons.push('Text keys were showing instead of words: the translations had not loaded.')
  return { ready: reasons.length === 0, reasons }
}

// ── Which version the site shows ────────────────────────────────────────────

const SITE_VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,39}$/
const META_VERSION_KEYS = ['version', 'app-version', 'app:version', 'application-version', 'build-version', 'release']

/** Pure: a version label worth recording ("1.4.0", "v2026.12.01", "3.18.0+29934175"), or null. */
export function cleanVersion(v: unknown): string | null {
  const s = (Array.isArray(v) ? v[0] : v) as unknown
  if (typeof s !== 'string') return null
  const t = s.trim()
  return SITE_VERSION_RE.test(t) && /\d/.test(t) ? t : null
}

/**
 * Pure: the version a page states about itself: a <meta name="version"> (or
 * app-version, release, …) read from the scrape's metadata or its HTML, and a
 * Next.js build id as the build. Null when the page says nothing.
 */
export function siteVersionFromPage(input: { metadata?: Record<string, unknown> | null; html?: string | null }): { appVersion: string | null; buildNumber: string | null } | null {
  let appVersion: string | null = null
  const meta = input.metadata ?? {}
  for (const k of Object.keys(meta)) {
    if (!META_VERSION_KEYS.includes(k.toLowerCase())) continue
    appVersion = cleanVersion(meta[k])
    if (appVersion) break
  }
  const html = (input.html ?? '').slice(0, HTML_READ_MAX)
  if (!appVersion && html) {
    for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
      const tag = m[0]
      const name = /\b(?:name|property)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.toLowerCase()
      if (!name || !META_VERSION_KEYS.includes(name)) continue
      appVersion = cleanVersion(/\bcontent\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1])
      if (appVersion) break
    }
  }
  const build = html ? /"buildId"\s*:\s*"([A-Za-z0-9_-]{4,40})"/.exec(html)?.[1] ?? null : null
  return appVersion || build ? { appVersion, buildNumber: build } : null
}

/** Pure: a version.txt body as a version: its first line, when it is one. */
export function versionFromText(body: string): string | null {
  return cleanVersion(body.split(/\r?\n/)[0] ?? '')
}

/**
 * Pure: the highest app version the app's bug reports carried (its
 * app_version, else its release, "name@1.2.3" read as "1.2.3"), or null.
 * The fallback when the site does not say: labelled "from reports".
 */
export function versionFromReports(rows: ReadonlyArray<{ app_version?: string | null; sentry_release?: string | null }>): string | null {
  let best: string | null = null
  for (const r of rows) {
    const raw = (r.app_version ?? '').trim() || (r.sentry_release ?? '').trim()
    const v = cleanVersion(raw.includes('@') ? raw.slice(raw.lastIndexOf('@') + 1) : raw)
    if (v && (!best || compareSemver(v, best) > 0)) best = v
  }
  return best
}

/** The job, kept in ux_runs.current_progress while the check runs. */
export interface SiteCheckProgress {
  kind: 'site_check'
  viewport: SiteCheckViewport
  /** The pages to take, as full addresses. */
  pages: string[]
  /** Pages captured so far (the first `captured` of `pages`). */
  captured: number
  /** Page keys scored so far. */
  scored: string[]
  /**
   * Pages that could not be captured or scored, with why (shown on the page).
   * `code: 'not_loaded'`: the page never finished loading, even after a longer
   * wait; it is shown with its picture and never scored.
   */
  failed: SiteCheckFailure[]
  grouped: boolean
  /** Until when one step holds the job (ISO). */
  leaseUntil: string | null
  /** The full address checked, host and path ("https://example.com/app"). */
  address: string | null
  /** Pages the check knew of when it chose its pages (the "M" of "checked N of M"). */
  known: number | null
  /** The version the screens show, and where it was read: the site itself, or the app's bug reports of the last 24 hours. */
  version: SiteCheckVersion | null
  /** What the check covered (null on checks from before 2026-12-09). */
  scope: SiteCheckScope | null
  /** Per page address: where it came from, and what its capture showed. */
  info: Record<string, SitePageInfo>
  /** The site's not-found page, once probed (null when the probe found nothing to compare). */
  nfPrint: NotFoundPrint | null
  /** The not-found probe ran (true on checks from before 2026-12-09: they never probe). */
  probed: boolean
}

/** One page of a check: where it came from, and what its capture showed. */
export interface SitePageInfo {
  kind: SitePageKind
  /** Pages this tile stands for: look-alikes folded into it (1 when none). */
  like?: number
  /** Where the address ended up, when it moved (path and query): "/settings" opened "/account?tab=preferences". */
  final?: string
  /** Signed out, the page showed a sign-in or guest state. */
  guest?: boolean
  /** The picture's hash, to fold identical pictures. */
  shot?: string
  /** The page key of the page this one is the same as (code look_alike). */
  same?: string
}

export interface SiteCheckFailure {
  page: string
  why: string
  /**
   * not_loaded: never finished loading; not_found: showed the site's not-found
   * page; look_alike: the same picture or final page as another page of the
   * check. All are shown, never scored.
   */
  code?: SiteCheckFailureCode
}
export type SiteCheckFailureCode = 'not_loaded' | 'not_found' | 'look_alike'
const FAILURE_CODES: readonly SiteCheckFailureCode[] = ['not_loaded', 'not_found', 'look_alike']

export interface SiteCheckVersion {
  appVersion: string | null
  buildNumber: string | null
  from: 'site' | 'reports'
}

/** Pure: a fresh job's progress. */
export function newSiteCheckProgress(
  pages: readonly string[],
  viewport: SiteCheckViewport,
  extra: { address?: string | null; known?: number | null; version?: SiteCheckVersion | null; scope?: SiteCheckScope | null; kinds?: readonly SitePageKind[]; like?: readonly number[]; probe?: boolean } = {},
): SiteCheckProgress {
  const info: Record<string, SitePageInfo> = {}
  pages.forEach((u, i) => {
    const kind = extra.kinds?.[i]
    if (!kind) return
    const like = extra.like?.[i] ?? 1
    info[u] = { kind, ...(like > 1 ? { like } : {}) }
  })
  return {
    kind: 'site_check',
    viewport,
    pages: [...pages],
    captured: 0,
    scored: [],
    failed: [],
    grouped: false,
    leaseUntil: null,
    address: extra.address ?? null,
    known: extra.known ?? null,
    version: extra.version ?? null,
    scope: extra.scope ?? null,
    info,
    nfPrint: null,
    // probe: true opens one random address before the pages, to know the site's not-found page.
    probed: extra.probe !== true,
  }
}

function readInfo(raw: unknown, pages: readonly string[]): Record<string, SitePageInfo> {
  const out: Record<string, SitePageInfo> = {}
  if (!raw || typeof raw !== 'object') return out
  const str = (v: unknown, max: number) => (typeof v === 'string' && v ? v.slice(0, max) : undefined)
  for (const page of pages) {
    const v = (raw as Record<string, unknown>)[page]
    if (!v || typeof v !== 'object') continue
    const o = v as Record<string, unknown>
    if (o.kind !== 'app' && o.kind !== 'public') continue
    const like = typeof o.like === 'number' && Number.isFinite(o.like) && o.like > 1 ? Math.floor(o.like) : undefined
    const final = str(o.final, 300)
    const shot = str(o.shot, 64)
    const same = str(o.same, 300)
    out[page] = { kind: o.kind, ...(like ? { like } : {}), ...(final ? { final } : {}), ...(o.guest === true ? { guest: true } : {}), ...(shot ? { shot } : {}), ...(same ? { same } : {}) }
  }
  return out
}

function readPrint(v: unknown): NotFoundPrint | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const s = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : '')
  const print = { title: s(o.title, 200), heading: s(o.heading, 200), textHash: s(o.textHash, 16) || null, shotHash: s(o.shotHash, 64) || null }
  return print.textHash || print.shotHash || print.heading ? print : null
}

function readVersion(v: unknown): SiteCheckVersion | null {
  if (!v || typeof v !== 'object') return null
  const o = v as Record<string, unknown>
  const appVersion = cleanVersion(o.appVersion)
  const buildNumber = typeof o.buildNumber === 'string' && SITE_VERSION_RE.test(o.buildNumber.trim()) ? o.buildNumber.trim() : null
  if (!appVersion && !buildNumber) return null
  return { appVersion, buildNumber, from: o.from === 'site' ? 'site' : 'reports' }
}

/** Pure: the stored progress, or null when the run is not a site check. */
export function readSiteCheckProgress(raw: unknown): SiteCheckProgress | null {
  if (!raw || typeof raw !== 'object') return null
  const p = raw as Partial<SiteCheckProgress>
  if (p.kind !== 'site_check' || !Array.isArray(p.pages) || (p.viewport !== 'phone' && p.viewport !== 'desktop')) return null
  const pages = p.pages.filter((x): x is string => typeof x === 'string').slice(0, SITE_CHECK_MAX_PAGES)
  return {
    kind: 'site_check',
    viewport: p.viewport,
    pages,
    captured: typeof p.captured === 'number' ? p.captured : 0,
    scored: Array.isArray(p.scored) ? p.scored.filter((x): x is string => typeof x === 'string') : [],
    failed: Array.isArray(p.failed)
      ? p.failed
          .filter((f) => f && typeof f.page === 'string' && typeof f.why === 'string')
          .map((f) => ({ page: f.page, why: f.why, ...(f.code && FAILURE_CODES.includes(f.code) ? { code: f.code } : {}) }))
          .slice(0, SITE_CHECK_MAX_PAGES)
      : [],
    grouped: p.grouped === true,
    leaseUntil: typeof p.leaseUntil === 'string' ? p.leaseUntil : null,
    address: typeof p.address === 'string' ? p.address : null,
    known: typeof p.known === 'number' && Number.isFinite(p.known) ? p.known : null,
    version: readVersion(p.version),
    scope: p.scope === 'app' || p.scope === 'app+public' || p.scope === 'public' ? p.scope : null,
    info: readInfo(p.info, pages),
    nfPrint: readPrint(p.nfPrint),
    // Checks from before the probe existed never probe (no field): only an explicit false waits for one.
    probed: p.probed !== false,
  }
}

export type SiteCheckStep = { step: 'probe' } | { step: 'capture'; pages: string[] } | { step: 'score' } | { step: 'group' } | { step: 'done' }

/** Pure: what the next advance call does: probe the not-found page, capture the next pages, score, group and close, or nothing. */
export function nextSiteCheckStep(p: SiteCheckProgress): SiteCheckStep {
  if (!p.probed && p.captured === 0) return { step: 'probe' }
  // With a not-found fingerprint, the address goes first and alone: it trims the fingerprint (trimNotFoundPrint) before any other page meets it.
  if (p.captured < p.pages.length) return { step: 'capture', pages: p.pages.slice(p.captured, p.captured + (p.nfPrint && p.captured === 0 ? 1 : SITE_CHECK_BATCH)) }
  if (!p.grouped) {
    const failedPages = new Set(p.failed.map((f) => f.page))
    const waiting = p.pages.filter((u) => !failedPages.has(u) && !p.scored.includes(pageKeyOfUrl(u)))
    return waiting.length ? { step: 'score' } : { step: 'group' }
  }
  return { step: 'done' }
}

/** Pure: the page key of a full address. */
export function pageKeyOfUrl(url: string): string {
  const u = new URL(url)
  return scorecardPageKey(`${u.pathname}${u.search}`)
}

/** Pure: whether another call holds the job right now. */
export function siteCheckLeased(p: SiteCheckProgress, now: Date): boolean {
  return !!p.leaseUntil && Date.parse(p.leaseUntil) > now.getTime()
}

/** Pure: the address a check may use: on a host the project already set up (its crawler or monitor address), else null. */
export function allowedSiteUrl(url: string, configured: ReadonlyArray<string | null | undefined>): boolean {
  let host: string
  try {
    host = new URL(url).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return false
  }
  return configured.some((c) => {
    if (!c) return false
    try {
      return new URL(c).hostname.toLowerCase().replace(/^www\./, '') === host
    } catch {
      return false
    }
  })
}

export interface SiteCheckStatus {
  total: number
  captured: number
  scored: number
  failed: SiteCheckFailure[]
  /** Pages that never finished loading (also in `failed`, with code 'not_loaded'). */
  notLoaded: number
  /** Addresses that showed the site's not-found page (also in `failed`, with code 'not_found'). */
  notFound: number
  step: SiteCheckStep['step']
  /** The full address checked (host and path). */
  address: string | null
  /** Pages the check knew of: "checked `total` of `known`". */
  known: number | null
  version: SiteCheckVersion | null
  /** What the check covers, and its words ("Your app, signed out"); null on checks from before 2026-12-09. */
  scope: SiteCheckScope | null
  scopeLabel: string | null
  /** Pages folded into another because they look the same (also in `failed`, with code 'look_alike'). */
  lookAlike: number
}

/** Pure: "the check's progress" for the console: where it is and what it took. */
export function siteCheckStatus(p: SiteCheckProgress): SiteCheckStatus {
  return {
    total: p.pages.length,
    captured: p.captured,
    scored: p.scored.length,
    failed: p.failed,
    notLoaded: p.failed.filter((f) => f.code === 'not_loaded').length,
    notFound: p.failed.filter((f) => f.code === 'not_found').length,
    step: nextSiteCheckStep(p).step,
    address: p.address,
    known: p.known,
    version: p.version,
    scope: p.scope,
    scopeLabel: siteCheckScopeLabel(p.scope),
    lookAlike: p.failed.filter((f) => f.code === 'look_alike').length,
  }
}

/** What a tile of a website check says about its page, by page key (the console's MapScreen.site). */
export interface SitePageTag {
  kind: SitePageKind
  /** "Signed out": the page showed a sign-in or guest state. */
  guest?: boolean
  /** Where the address ended up, when it moved. */
  final?: string
  /** Pages this tile stands for, when more than one. */
  like?: number
  /** The page key this one is the same as. */
  same?: string
}

/** Pure: each page's tag for the console, by page key; empty for checks from before 2026-12-09. */
export function siteCheckPageTags(p: SiteCheckProgress): Record<string, SitePageTag> {
  const out: Record<string, SitePageTag> = {}
  for (const page of p.pages) {
    const i = p.info[page]
    if (!i) continue
    out[pageKeyOfUrl(page)] = { kind: i.kind, ...(i.guest ? { guest: true } : {}), ...(i.final ? { final: i.final } : {}), ...(i.like && i.like > 1 ? { like: i.like } : {}), ...(i.same ? { same: i.same } : {}) }
  }
  return out
}

/**
 * Pure: fold a just-captured page into an earlier one when it is the same:
 * the same picture, or it opened (redirected to) a page the check already has
 * or another page already opened. Returns the page key it is the same as, and
 * whether it got there by a redirect; null when it is its own page. Earlier
 * pages are those with a stored picture hash or final address in `info`.
 */
export function findLookAlike(p: Pick<SiteCheckProgress, 'pages' | 'info'>, page: string, got: { shot?: string | null; final?: string | null }): { key: string; redirected: boolean } | null {
  const ownKey = pageKeyOfUrl(page)
  // Where each page really ended up: its final address, else its own.
  const landed = got.final || ownKey
  const redirected = landed !== ownKey
  for (const other of p.pages) {
    if (other === page) break
    const i = p.info[other]
    if (!i || i.same || (!i.shot && !i.final)) continue
    const otherKey = pageKeyOfUrl(other)
    if (got.shot && i.shot && got.shot === i.shot) return { key: otherKey, redirected }
    if (landed === (i.final || otherKey)) return { key: otherKey, redirected }
  }
  return null
}

/** Pure: whether the server's own loop may start another step: one more step must still fit in the edge time limit. */
export function canStartStep(startedMs: number, nowMs: number, budgetMs = SITE_CHECK_DRIVE_MS): boolean {
  return nowMs - startedMs < budgetMs
}

/** Pure: a running check that has run too long and should be stopped with its reason. */
export function siteCheckStale(startedAt: string, now: Date): boolean {
  const t = Date.parse(startedAt)
  return Number.isFinite(t) && now.getTime() - t > SITE_CHECK_MAX_AGE_MS
}

/** Pure: the version line of a check: "1.4.0 (812)", with "(from reports)" when it was read from the app's bug reports. */
export function siteCheckVersionLabel(v: SiteCheckVersion | null): string | null {
  if (!v) return null
  const base = [v.appVersion, v.buildNumber ? `(${v.buildNumber})` : null].filter(Boolean).join(' ')
  return base ? (v.from === 'reports' ? `${base} (from reports)` : base) : null
}
