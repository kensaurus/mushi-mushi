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
 *          The pieces with no I/O: the request, which pages to take, the
 *          page facts a scrape gives, the job's progress (kept in
 *          ux_runs.current_progress, at most 16 KB) and its next step.
 *
 * Signed-out pages only: Firecrawl has no session of the person's app.
 *
 * Pure apart from zod: vitest imports it directly.
 */

import { z } from 'npm:zod@3'
import { scorecardPageKey, type UxPageFacts } from './ux-scorecard.ts'

/** Pages one check takes (each is a Firecrawl scrape and one model call). */
export const SITE_CHECK_MAX_PAGES = 25
/** Pages one advance call captures or scores, so a call stays well inside the edge time limit. */
export const SITE_CHECK_BATCH = 3
/** How long one advance call holds the job, so two open tabs never take the same pages twice. */
export const SITE_CHECK_LEASE_MS = 120_000

export const SITE_CHECK_VIEWPORTS = {
  phone: { width: 412, height: 915 },
  desktop: { width: 1440, height: 900 },
} as const
export type SiteCheckViewport = keyof typeof SITE_CHECK_VIEWPORTS

export const SiteCheckStart = z
  .object({
    url: z.string().trim().url().max(500).refine((u) => /^https?:\/\//i.test(u), 'The address must start with http:// or https://'),
    viewport: z.enum(['phone', 'desktop']).default('phone'),
    /** Save this address as the app's own first (owners and admins; the address must be on the app's own host). */
    save: z.boolean().optional(),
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
  let origin: string
  let prefix: string
  try {
    const b = new URL(base)
    origin = b.origin
    prefix = b.pathname.replace(/\/+$/, '')
  } catch {
    return []
  }
  const out: string[] = []
  const seen = new Set<string>()
  for (const raw of [base, ...links]) {
    let u: URL
    try {
      u = new URL(raw, base)
    } catch {
      continue
    }
    if (u.origin !== origin) continue
    if (prefix && u.pathname !== prefix && !u.pathname.startsWith(`${prefix}/`)) continue
    const pathAndQuery = `${u.pathname}${u.search}`
    if (SKIP_PATH_RE.test(pathAndQuery) || FILE_RE.test(u.pathname)) continue
    const key = scorecardPageKey(pathAndQuery)
    if (seen.has(key)) continue
    seen.add(key)
    u.hash = ''
    out.push(u.toString())
    if (out.length >= max) break
  }
  return out
}

/** One scrape of a page, as _shared/firecrawl.ts returns it. */
export interface SiteScrape {
  url: string
  title?: string
  markdown: string
}

const MD_LINK_RE = /\[([^\]]{1,120})\]\([^)]*\)/g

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
  const controls = [...s.markdown.replace(/!\[[^\]]*\]\([^)]*\)/g, '').matchAll(MD_LINK_RE)]
    .map((m) => (m[1] ?? '').replace(/[*_`!]/g, '').trim().slice(0, 120))
    .filter((c) => c && !c.startsWith('Image'))
  const text = s.markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(MD_LINK_RE, '$1')
    .replace(/[#*_`>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 12_000)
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
  /** Pages that could not be captured or scored, with why (shown on the page). */
  failed: Array<{ page: string; why: string }>
  grouped: boolean
  /** Until when one advance call holds the job (ISO). */
  leaseUntil: string | null
}

/** Pure: a fresh job's progress. */
export function newSiteCheckProgress(pages: readonly string[], viewport: SiteCheckViewport): SiteCheckProgress {
  return { kind: 'site_check', viewport, pages: [...pages], captured: 0, scored: [], failed: [], grouped: false, leaseUntil: null }
}

/** Pure: the stored progress, or null when the run is not a site check. */
export function readSiteCheckProgress(raw: unknown): SiteCheckProgress | null {
  if (!raw || typeof raw !== 'object') return null
  const p = raw as Partial<SiteCheckProgress>
  if (p.kind !== 'site_check' || !Array.isArray(p.pages) || (p.viewport !== 'phone' && p.viewport !== 'desktop')) return null
  return {
    kind: 'site_check',
    viewport: p.viewport,
    pages: p.pages.filter((x): x is string => typeof x === 'string').slice(0, SITE_CHECK_MAX_PAGES),
    captured: typeof p.captured === 'number' ? p.captured : 0,
    scored: Array.isArray(p.scored) ? p.scored.filter((x): x is string => typeof x === 'string') : [],
    failed: Array.isArray(p.failed) ? p.failed.filter((f) => f && typeof f.page === 'string' && typeof f.why === 'string').slice(0, SITE_CHECK_MAX_PAGES) : [],
    grouped: p.grouped === true,
    leaseUntil: typeof p.leaseUntil === 'string' ? p.leaseUntil : null,
  }
}

export type SiteCheckStep = { step: 'capture'; pages: string[] } | { step: 'score' } | { step: 'group' } | { step: 'done' }

/** Pure: what the next advance call does: capture the next pages, score, group and close, or nothing. */
export function nextSiteCheckStep(p: SiteCheckProgress): SiteCheckStep {
  if (p.captured < p.pages.length) return { step: 'capture', pages: p.pages.slice(p.captured, p.captured + SITE_CHECK_BATCH) }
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

/** Pure: "the check's progress" for the console: where it is and what it took. */
export function siteCheckStatus(p: SiteCheckProgress): { total: number; captured: number; scored: number; failed: Array<{ page: string; why: string }>; step: SiteCheckStep['step'] } {
  return { total: p.pages.length, captured: p.captured, scored: p.scored.length, failed: p.failed, step: nextSiteCheckStep(p).step }
}
