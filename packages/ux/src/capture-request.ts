// SPDX-License-Identifier: MIT
/**
 * `mushi-ux capture --request-stdin`: the signed-in Screens capture a local
 * worker runs for a web app (`mushi work --daemon`). The console queued it;
 * the worker passes the server's plan on stdin: the app's address, the
 * viewport, the pages to take and, when the app has test accounts on, one
 * account to sign in with.
 *
 * Everything is checked here before a browser opens. The account can hold a
 * password: it is never echoed, not even in an error.
 */

import { isAbsolute } from 'node:path'
import { EXPLORE_DEFAULTS, EXPLORE_LIMITS, type ExploreBudget } from './explore-plan.js'
import { parseReadAllowRules } from './guard.js'

/** Pages one capture takes, as the server plans a worker capture. */
const CAPTURE_REQUEST_MAX_PAGES = 25

interface CaptureRequestPage {
  key: string
  path: string
  label: string
}

export interface CaptureRequest {
  url: string
  viewport: { width: number; height: number }
  pages: CaptureRequestPage[]
  account: { email: string; password: string; name?: string } | null
  /** The key of the links' fingerprints (ADR 0152), one per compared pair. Null: no links are kept. */
  linkKey: string | null
  /**
   * 2: a compared capture (second-load.ts). Every page is opened once before the first picture (a
   * development server builds a page when it is first opened), then taken twice. 1 (default): taken once.
   */
  loads: 1 | 2
  /** No new load starts after this many minutes; null: no limit. */
  minutes: number | null
  /** The commit the app is served from, kept in each page's facts. */
  commit: string | null
  /**
   * 'pages' (default): photograph the named pages. 'explore' (ADR 0137):
   * start from them and explore the app as the persona: every page it can
   * reach, and the tabs, dialogs, menus and sections each one opens.
   */
  mode: 'pages' | 'explore'
  /** Explore only: how far and how long. */
  budget: ExploreBudget
  /** Explore only: the worker's clone of the app, to read its routes from (never sent anywhere). */
  sourceDir: string | null
  /** Explore only: routes real visitors opened (the server's), as start paths. */
  visitorRoutes: string[]
  /** Explore only: who the check plays. The account comes from the claim; the persona names the run. */
  persona: { id: string | null; label: string; locale: string | null } | null
  /** Explore only: read-only POSTs the project allows (guard.ts parseReadAllowRules). */
  allowRead: string[]
  /** Explore only: CSS selectors never clicked. */
  dontClick: string[]
}

const MODES = new Set(['pages', 'explore'])
const MAX_VISITOR_ROUTES = 200
const MAX_DONT_CLICK = 50
const LOCALE_RE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8}){0,2}$/

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

const plain = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null
  const t = v.trim()
  if (!t || t.length > max || [...t].some((ch) => ch.charCodeAt(0) < 32)) return null
  return t
}

const side = (v: unknown): number | null => (typeof v === 'number' && Number.isInteger(v) && v >= 320 && v <= 3840 ? v : null)

/**
 * Pure: the request as the capture uses it, or an error that says what is
 * wrong without repeating any value of the account.
 */
export function parseCaptureRequest(raw: unknown): CaptureRequest {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('The capture request must be a JSON object.')
  const r = raw as Record<string, unknown>

  let url: URL
  try {
    url = new URL(typeof r.url === 'string' ? r.url : '')
  } catch {
    throw new Error('The capture request needs the app address as url.')
  }
  const local = url.protocol === 'http:' && LOCAL_HOSTS.has(url.hostname)
  if (url.protocol !== 'https:' && !local) throw new Error('The app address must start with https:// (http:// only for localhost).')
  if (url.username || url.password) throw new Error('The app address must not carry a user name or password.')

  const vp = (r.viewport ?? {}) as Record<string, unknown>
  const width = side(vp.width)
  const height = side(vp.height)
  if (width === null || height === null) throw new Error('The viewport must be whole pixels from 320 to 3840 wide and high.')

  if (!Array.isArray(r.pages) || r.pages.length === 0) throw new Error('The capture request names no page.')
  if (r.pages.length > CAPTURE_REQUEST_MAX_PAGES) throw new Error(`One capture takes at most ${CAPTURE_REQUEST_MAX_PAGES} pages.`)
  const pages: CaptureRequestPage[] = []
  const seen = new Set<string>()
  for (const [i, p] of (r.pages as unknown[]).entries()) {
    const x = (p ?? {}) as Record<string, unknown>
    const path = plain(x.path, 300)
    if (!path || !path.startsWith('/') || path.startsWith('//') || /\s/.test(path)) throw new Error(`Page ${i + 1} needs a path that starts with one "/".`)
    const key = plain(x.key, 300) ?? path
    if (seen.has(key)) continue
    seen.add(key)
    pages.push({ key, path, label: plain(x.label, 120) ?? key })
  }

  let account: CaptureRequest['account'] = null
  if (r.account !== null && r.account !== undefined) {
    const a = r.account as Record<string, unknown>
    if (typeof a !== 'object' || Array.isArray(a)) throw new Error('The test account must be an object with an email and a password.')
    const email = plain(a.email, 320)
    const password = typeof a.password === 'string' && a.password.length > 0 && a.password.length <= 500 ? a.password : null
    if (!email || !email.includes('@') || !password) throw new Error('The test account needs an email and a password.')
    const name = plain(a.name, 80)
    account = { email, password, ...(name ? { name } : {}) }
  }

  const linkKey = r.linkKey === undefined || r.linkKey === null ? null : plain(r.linkKey, 128)
  if (linkKey === null ? r.linkKey !== undefined && r.linkKey !== null : linkKey.length < 32) throw new Error('linkKey must be 32 to 128 characters.')

  // An unknown mode is refused, never read as pages: a newer server's request must not run as something else.
  const mode = r.mode === undefined || r.mode === null ? 'pages' : r.mode
  if (typeof mode !== 'string' || !MODES.has(mode)) throw new Error('mode must be pages or explore. Update @mushi-mushi/ux if the server asked for something newer.')
  const explore = mode === 'explore'

  const b = (r.budget ?? {}) as Record<string, unknown>
  const whole = (v: unknown, min: number, max: number, fallback: number, what: string): number => {
    if (v === undefined || v === null) return fallback
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new Error(`budget.${what} must be a whole number from ${min} to ${max}.`)
    return v
  }
  const budget: ExploreBudget = {
    maxStates: whole(b.maxStates, 1, EXPLORE_LIMITS.maxStates, EXPLORE_DEFAULTS.maxStates, 'maxStates'),
    maxDepth: whole(b.maxDepth, 1, EXPLORE_LIMITS.maxDepth, EXPLORE_DEFAULTS.maxDepth, 'maxDepth'),
    minutes: whole(b.minutes, 1, EXPLORE_LIMITS.minutes, EXPLORE_DEFAULTS.minutes, 'minutes'),
  }

  let sourceDir: string | null = null
  if (r.sourceDir !== undefined && r.sourceDir !== null) {
    sourceDir = plain(r.sourceDir, 1000)
    if (!sourceDir || !isAbsolute(sourceDir)) throw new Error('sourceDir must be an absolute folder path.')
  }

  const paths = (v: unknown, max: number, what: string): string[] => {
    if (v === undefined || v === null) return []
    if (!Array.isArray(v)) throw new Error(`${what} must be a list of paths.`)
    const out: string[] = []
    for (const x of v.slice(0, max)) {
      const p = plain(x, 300)
      if (p && p.startsWith('/') && !p.startsWith('//') && !/\s/.test(p) && !out.includes(p)) out.push(p)
    }
    return out
  }
  const visitorRoutes = paths(r.visitorRoutes, MAX_VISITOR_ROUTES, 'visitorRoutes')

  let persona: CaptureRequest['persona'] = null
  if (r.persona !== undefined && r.persona !== null) {
    const p = r.persona as Record<string, unknown>
    if (typeof p !== 'object' || Array.isArray(p)) throw new Error('persona must be an object with a label.')
    const label = plain(p.label, 80)
    if (!label) throw new Error('persona needs a label.')
    const id = p.id === undefined || p.id === null ? null : plain(p.id, 64)
    const locale = typeof p.locale === 'string' && LOCALE_RE.test(p.locale) ? p.locale : null
    persona = { id: id && /^[0-9a-f-]{8,64}$/i.test(id) ? id : null, label, locale }
  }

  const allowRead = parseReadAllowRules(r.allowRead)
  if (r.dontClick !== undefined && r.dontClick !== null && !Array.isArray(r.dontClick)) throw new Error('dontClick must be a list of CSS selectors.')
  const dontClick: string[] = []
  for (const s of ((r.dontClick as unknown[] | undefined) ?? []).slice(0, MAX_DONT_CLICK)) {
    const sel = plain(s, 200)
    if (sel && !dontClick.includes(sel)) dontClick.push(sel)
  }

  if (r.loads !== undefined && r.loads !== 1 && r.loads !== 2) throw new Error('loads must be 1 or 2.')
  const minutes = whole(r.minutes, 1, 60, 0, 'minutes') || null
  const commit = typeof r.commit === 'string' && /^[0-9a-f]{40}$/.test(r.commit) ? r.commit : null

  return {
    url: url.toString(),
    viewport: { width, height },
    pages,
    account,
    linkKey,
    loads: r.loads === 2 ? 2 : 1,
    minutes,
    commit,
    mode: explore ? 'explore' : 'pages',
    budget,
    sourceDir: explore ? sourceDir : null,
    visitorRoutes: explore ? visitorRoutes : [],
    persona: explore ? persona : null,
    allowRead: explore ? allowRead : [],
    dontClick: explore ? dontClick : [],
  }
}
