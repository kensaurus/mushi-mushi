/**
 * FILE: apps/admin/src/lib/screens.ts
 * PURPOSE: The Screens page (/screens): put an app's screenshots in, see every
 *          screen on one map with Claude's review beside it, download them
 *          all. One job a page (owner 2026-11-30: "set up → run → see it →
 *          act → check it worked", not a list of features).
 *
 *          Reading dropped files, dedupe, the map's sections and a zip writer
 *          are pure; uploadScreens drives the ADR 0073 routes the CLI uses
 *          (`POST /v1/ux/captures`, a PUT per shot) with the console session,
 *          so no key has to be minted to add screens, then hands the review
 *          (score, group, close) to the server (`…/ux-scorecard/:runId/review`).
 */

import { apiFetch, apiFetchMutate } from './supabase'

/** One upload's cap (POST /v1/ux/captures) and the bucket's own file cap. */
const SCREENS_MAX_PER_UPLOAD = 60
/**
 * Screens one check may hold, sent in parts of SCREENS_MAX_PER_UPLOAD (live
 * re-score 2026-12-04: a 74-screen console had to drop 14). The server's
 * UX_CAPTURES_MAX_RUN_PAGES.
 */
export const SCREENS_MAX_PER_CHECK = 200

/**
 * The "Screen size" choices, in one order for every check on the add drawer: the signed-out
 * and signed-in checks listed them in opposite orders (walk r8 #25). Each check keeps its own
 * default choice.
 */
export const SCREEN_SIZE_OPTIONS = [
  { id: 'phone', label: 'Phone size' },
  { id: 'desktop', label: 'Computer size' },
] as const

/** @internal Exported for tests only. Pure: the parts a check is sent in, in order. */
export function uploadParts<T>(screens: readonly T[], size = SCREENS_MAX_PER_UPLOAD): T[][] {
  const out: T[][] = []
  for (let i = 0; i < screens.length; i += size) out.push(screens.slice(i, i + size))
  return out
}
const SCREEN_MAX_BYTES = 5 * 1024 * 1024

/** The page facts a screen carries (the scorecard's UxPageFacts). */
interface ScreenFacts {
  key: string
  path: string
  label: string
  title: string
  headings: string[]
  text: string
  controls: string[]
  settleMs: number | null
  axe: null
  overflowX: boolean
  consoleErrors: number
  cls: number
  viewport: { width: number; height: number }
}

export interface PreparedScreen {
  key: string
  file: File
  facts: ScreenFacts
  /** The picture's hash (first 16 hex of its sha256), sent as shot_hash: an identical picture keeps its score. */
  shotHash?: string
}

/** Which build the screens show (the server's ux-provenance fields). */
export interface ScreensBuild {
  appVersion?: string
  buildNumber?: string
  otaId?: string
  commitSha?: string
  envUrl?: string
  capturedAt?: string
  osVersion?: string
  deviceModel?: string
}

const BUILD_FIELDS = ['appVersion', 'buildNumber', 'otaId', 'commitSha', 'envUrl', 'capturedAt', 'osVersion', 'deviceModel'] as const

/**
 * Pure: the build fields a capture wrote (a `build.json` beside the pages, or
 * the same names in a facts.json), kept only when they look right. Anything
 * else is dropped, never sent.
 */
/** @internal Exported for tests only. */
export function readBuild(raw: unknown): ScreensBuild {
  const out: ScreensBuild = {}
  if (!raw || typeof raw !== 'object') return out
  const r = raw as Record<string, unknown>
  for (const k of BUILD_FIELDS) {
    const v = r[k]
    const t = typeof v === 'number' && Number.isFinite(v) ? String(v) : typeof v === 'string' ? v.trim() : ''
    if (!t || [...t].some((ch) => ch.charCodeAt(0) < 32)) continue
    if (k === 'commitSha' && !/^[0-9a-f]{7,40}$/i.test(t)) continue
    if (k === 'envUrl' && !/^https?:\/\//i.test(t)) continue
    if (k === 'capturedAt' && Number.isNaN(Date.parse(t))) continue
    const max = k === 'envUrl' ? 500 : k === 'deviceModel' ? 120 : k === 'otaId' ? 80 : k === 'osVersion' ? 60 : 40
    if (t.length > max) continue
    out[k] = k === 'capturedAt' ? new Date(t).toISOString() : k === 'commitSha' ? t.toLowerCase() : t
  }
  return out
}

export interface PreparedScreens {
  screens: PreparedScreen[]
  /** What the capture says about its build (build.json, facts.json, the files' own times). */
  build: ScreensBuild
  /** Same picture as another screen: kept once, never uploaded twice. */
  duplicates: Array<{ name: string; sameAs: string }>
  /** Not a PNG, or over the size cap. */
  rejected: Array<{ name: string; why: string }>
}

/** Width and height from a PNG's IHDR, or null when the bytes are not a PNG. */
/** @internal Exported for tests only. */
export function pngSize(head: Uint8Array): { width: number; height: number } | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  if (head.length < 24 || sig.some((b, i) => head[i] !== b)) return null
  const dv = new DataView(head.buffer, head.byteOffset, head.byteLength)
  return { width: dv.getUint32(16), height: dv.getUint32(20) }
}

/**
 * The screen a dropped file is: `…/pages/<screen>/settled.png` (the capture
 * layout), `…/pages/<screen>/facts.json`, or a loose `<screen>.png`.
 */
/** @internal Exported for tests only. */
export function screenNameOf(relPath: string): { screen: string; part: 'settled' | 'early' | 'facts' | 'loose' } | null {
  const parts = relPath.replace(/\\/g, '/').split('/').filter(Boolean)
  const file = parts[parts.length - 1] ?? ''
  const dir = parts[parts.length - 2]
  if (dir && /^(settled|early)\.png$/i.test(file)) return { screen: dir, part: file.toLowerCase().startsWith('early') ? 'early' : 'settled' }
  if (dir && /^facts\.json$/i.test(file)) return { screen: dir, part: 'facts' }
  if (/\.png$/i.test(file)) return { screen: file.replace(/\.png$/i, ''), part: 'loose' }
  return null
}

/** The server takes 200–4000 points a side. */
const clampDim = (n: number) => Math.min(4000, Math.max(200, Math.round(n)))

/** A route-like path for a screen with no facts: "learn-path" → "/learn-path". */
function screenPath(screen: string): string {
  const s = screen.trim().replace(/\s+/g, '-')
  return s.startsWith('/') ? s : `/${s}`
}

/** Query params that pick a different screen (the server's VIEW_PARAMS). */
const VIEW_PARAMS = ['view', 'tab', 'section', 'panel', 'mode']

/**
 * A screen's key as the server stores it (the server's scorecardPageKey): a
 * leading `/`, no trailing slash or hash, only view-like query params, sorted.
 * The console sends keys in this form, so the upload URLs the server answers
 * with match its screens one to one.
 */
/** @internal Exported for tests only. */
export function pageKeyOf(raw: string): string {
  const noHash = raw.split('#')[0] ?? ''
  const q = noHash.indexOf('?')
  let pathname = q < 0 ? noHash : noHash.slice(0, q)
  while (pathname.endsWith('/')) pathname = pathname.slice(0, -1)
  if (!pathname.startsWith('/')) pathname = `/${pathname}`
  if (q < 0) return pathname
  const decode = (x: string) => {
    try {
      return decodeURIComponent(x.replace(/\+/g, ' '))
    } catch {
      return x
    }
  }
  const kept: string[] = []
  for (const part of noHash.slice(q + 1).split('&')) {
    const eq = part.indexOf('=')
    const name = decode(eq < 0 ? part : part.slice(0, eq))
    const value = eq < 0 ? '' : decode(part.slice(eq + 1))
    if (VIEW_PARAMS.includes(name) && value) kept.push(`${name}=${value}`)
  }
  kept.sort()
  return kept.length ? `${pathname}?${kept.join('&')}` : pathname
}

/** A key made unique: `-2` goes on the path, before any view query (`/p?tab=a` → `/p-2?tab=a`). */
function withSuffix(key: string, n: number): string {
  const q = key.indexOf('?')
  if (q >= 0) return `${key.slice(0, q)}-${n}${key.slice(q)}`
  return key === '/' ? `/-${n}` : `${key}-${n}`
}

const num = (v: unknown, max: number): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(max, Math.round(v)) : null)

/**
 * The facts a screen gets: what facts.json says, filled from its name and
 * picture. Its key is its path when facts.json gives one (a screen name such
 * as "01-home" is not a path; the server refused those, live 2026-11-30).
 */
/** @internal Exported for tests only. */
export function screenFacts(screen: string, given: Partial<ScreenFacts> | null, png: { width: number; height: number }, scale: number): ScreenFacts {
  const g = given ?? {}
  const path = typeof g.path === 'string' && g.path.startsWith('/') ? g.path.slice(0, 500) : screenPath(typeof g.key === 'string' && g.key ? g.key : screen)
  const label = typeof g.label === 'string' && g.label ? g.label : screen.replace(/[-_]+/g, ' ')
  const vp = g.viewport && Number.isFinite(g.viewport.width) && Number.isFinite(g.viewport.height)
    ? g.viewport
    : { width: clampDim(png.width / scale), height: clampDim(png.height / scale) }
  return {
    key: pageKeyOf(path),
    path,
    label: label.slice(0, 300),
    title: (typeof g.title === 'string' ? g.title : label).slice(0, 300),
    headings: Array.isArray(g.headings) ? g.headings.map((h) => String(h).slice(0, 200)).slice(0, 40) : [],
    text: typeof g.text === 'string' ? g.text.slice(0, 4000) : '',
    controls: Array.isArray(g.controls) ? g.controls.map((c) => String(c).slice(0, 120)).slice(0, 120) : [],
    settleMs: num(g.settleMs, 600_000),
    axe: null,
    overflowX: g.overflowX === true,
    consoleErrors: num(g.consoleErrors, 10_000) ?? 0,
    cls: 0,
    viewport: vp,
  }
}

async function sha256(buf: ArrayBuffer): Promise<string> {
  const d = await crypto.subtle.digest('SHA-256', buf)
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/**
 * Dropped or picked files → screens to upload. One picture is kept once (an
 * exact sha256 match; the second name is reported, not uploaded), and a
 * screen's key is its own: two screens never share one.
 */
export async function prepareScreens(files: readonly File[], opts: { scale?: number } = {}): Promise<PreparedScreens> {
  const scale = opts.scale && opts.scale > 0 ? opts.scale : 1
  const pngs = new Map<string, File>()
  const facts = new Map<string, File>()
  const rejected: PreparedScreens['rejected'] = []
  let build: ScreensBuild = {}
  for (const f of files) {
    const rel = (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name
    if (/(^|\/)build\.json$/i.test(rel)) {
      try {
        build = readBuild(JSON.parse(await f.text()))
      } catch {
        // A build.json that is not JSON says nothing.
      }
      continue
    }
    const named = screenNameOf(rel)
    if (!named) continue
    if (named.part === 'facts') facts.set(named.screen, f)
    else if (named.part === 'early') continue
    else pngs.set(named.screen, f)
  }
  const seen = new Map<string, string>()
  const named: Array<{ name: string; screen: PreparedScreen }> = []
  const duplicates: PreparedScreens['duplicates'] = []
  for (const [screen, file] of [...pngs.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (file.size > SCREEN_MAX_BYTES) {
      rejected.push({ name: screen, why: `${(file.size / 1024 / 1024).toFixed(1)} MB; a screen may be at most 5 MB` })
      continue
    }
    const buf = await file.arrayBuffer()
    const size = pngSize(new Uint8Array(buf, 0, Math.min(32, buf.byteLength)))
    if (!size) {
      rejected.push({ name: screen, why: 'not a PNG' })
      continue
    }
    const hash = await sha256(buf)
    const same = seen.get(hash)
    if (same) {
      duplicates.push({ name: screen, sameAs: same })
      continue
    }
    seen.set(hash, screen)
    let given: Partial<ScreenFacts> | null = null
    const ff = facts.get(screen)
    if (ff) {
      try {
        given = JSON.parse(await ff.text()) as Partial<ScreenFacts>
      } catch {
        given = null
      }
    }
    // A facts.json may carry the build too; build.json wins.
    if (given) build = { ...readBuild(given), ...build }
    const f = screenFacts(screen, given, size, scale)
    named.push({ name: screen, screen: { key: f.key, file, facts: f, shotHash: hash.slice(0, 16) } })
  }
  // When the screens were taken: the newest file's own time, unless the capture said.
  const newest = Math.max(0, ...named.map((n) => n.screen.file.lastModified || 0))
  if (!build.capturedAt && newest > 0) build = { ...build, capturedAt: new Date(newest).toISOString() }
  return { screens: uniqueKeys(named), build, duplicates, rejected }
}

/**
 * Every screen its own key. Screens that share a path (a phone app whose
 * facts.json says "/" for each screen) are keyed by their own names instead;
 * anything still shared gets `-2`, `-3` (never `#2`: the server drops what
 * follows a `#`, and then two screens had one key).
 */
function uniqueKeys(list: ReadonlyArray<{ name: string; screen: PreparedScreen }>): PreparedScreen[] {
  const count = new Map<string, number>()
  for (const { screen } of list) count.set(screen.key, (count.get(screen.key) ?? 0) + 1)
  const keys = new Set<string>()
  return list.map(({ name, screen: s }) => {
    const base = (count.get(s.key) ?? 0) > 1 ? pageKeyOf(screenPath(name)) : s.key
    let key = base
    for (let n = 2; keys.has(key); n++) key = withSuffix(base, n)
    keys.add(key)
    return { ...s, key, facts: { ...s.facts, key } }
  })
}

/** The map's section of a screen key: its first path segment ("/practice?tab=path" → "practice"). */
/** @internal Exported for tests only. */
export function screenSection(key: string): string {
  const path = key.split(/[?#]/)[0] ?? ''
  const first = path.split('/').filter(Boolean)[0]
  return first ?? 'home'
}

/** "practice" → "Practice", "home" → "Home". */
export function sectionLabel(section: string): string {
  if (section === 'not-reached') return "Didn't reach"
  if (section === 'looks-like-home') return 'Looks like the launch screen'
  if (section === PAGES_SECTION) return 'Pages'
  const s = section.replace(/[-_]+/g, ' ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** The group single-screen sections share, so the map stays a grid, not a column. */
const PAGES_SECTION = 'pages'

/**
 * Screens grouped by section for the map. A section with two or more screens
 * (Practice: path, library, tone training…) keeps its own row; sections of one
 * screen share one "Pages" row, Home first. A glot walk had 37 routes in 35
 * sections and the map became one endless column (live test 2026-11-30).
 */
export function groupScreens<T extends { key: string; group?: string }>(items: readonly T[]): Array<{ section: string; items: T[] }> {
  const aside = ['looks-like-home', 'not-reached'].map((section) => ({ section, items: items.filter((it) => it.group === section) })).filter((g) => g.items.length)
  const rest = items.filter((it) => it.group !== 'not-reached' && it.group !== 'looks-like-home')
  const groups = new Map<string, T[]>()
  for (const it of rest) {
    const s = screenSection(it.key)
    groups.set(s, [...(groups.get(s) ?? []), it])
  }
  const multi = [...groups.entries()].filter(([, list]) => list.length > 1).map(([section, list]) => ({ section, items: list }))
  const singles = [...groups.entries()].filter(([, list]) => list.length === 1).map(([section, list]) => ({ section, item: list[0]! }))
  singles.sort((x, y) => (x.section === 'home' ? -1 : y.section === 'home' ? 1 : 0))
  const out = singles.length ? [{ section: PAGES_SECTION, items: singles.map((x) => x.item) }, ...multi] : multi
  return [...out, ...aside]
}

/** A file name a screen key can have inside a zip: "/practice?tab=path" → "practice-tab-path". */
/** @internal Exported for tests only. */
export function zipName(key: string, ext = 'png'): string {
  const base = key.replace(/^\/+/, '').replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').toLowerCase() || 'home'
  return `${base.slice(0, 100)}.${ext}`
}

// ── A stored zip (no compression: PNGs are already compressed) ─────────────

const CRC_TABLE = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    t[n] = c >>> 0
  }
  return t
})()

/** @internal Exported for tests only. */
export function crc32(data: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]!) & 0xff]! ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** Pure: a zip file (method 0, stored) holding the given files. */
/** @internal Exported for tests only. */
export function zipStore(files: ReadonlyArray<{ name: string; data: Uint8Array }>): Uint8Array {
  const enc = new TextEncoder()
  const chunks: Uint8Array[] = []
  const central: Uint8Array[] = []
  let offset = 0
  for (const f of files) {
    const name = enc.encode(f.name)
    const crc = crc32(f.data)
    const local = new Uint8Array(30 + name.length)
    const lv = new DataView(local.buffer)
    lv.setUint32(0, 0x04034b50, true)
    lv.setUint16(4, 20, true)
    lv.setUint16(6, 0x0800, true) // UTF-8 names
    lv.setUint16(8, 0, true)
    lv.setUint32(14, crc, true)
    lv.setUint32(18, f.data.length, true)
    lv.setUint32(22, f.data.length, true)
    lv.setUint16(26, name.length, true)
    local.set(name, 30)
    const cen = new Uint8Array(46 + name.length)
    const cv = new DataView(cen.buffer)
    cv.setUint32(0, 0x02014b50, true)
    cv.setUint16(4, 20, true)
    cv.setUint16(6, 20, true)
    cv.setUint16(8, 0x0800, true)
    cv.setUint32(16, crc, true)
    cv.setUint32(20, f.data.length, true)
    cv.setUint32(24, f.data.length, true)
    cv.setUint16(28, name.length, true)
    cv.setUint32(42, offset, true)
    cen.set(name, 46)
    chunks.push(local, f.data)
    central.push(cen)
    offset += local.length + f.data.length
  }
  const cenSize = central.reduce((n, c) => n + c.length, 0)
  const end = new Uint8Array(22)
  const ev = new DataView(end.buffer)
  ev.setUint32(0, 0x06054b50, true)
  ev.setUint16(8, files.length, true)
  ev.setUint16(10, files.length, true)
  ev.setUint32(12, cenSize, true)
  ev.setUint32(16, offset, true)
  const all = [...chunks, ...central, end]
  const out = new Uint8Array(all.reduce((n, c) => n + c.length, 0))
  let at = 0
  for (const c of all) {
    out.set(c, at)
    at += c.length
  }
  return out
}

/** Fetch every screen and save one zip ("glot-it-screens-2026-11-30.zip"). */
export async function downloadScreensZip(
  shots: ReadonlyArray<{ key: string; url: string }>,
  fileName: string,
  onProgress?: (done: number, total: number) => void,
): Promise<{ saved: number; failed: number }> {
  const files: Array<{ name: string; data: Uint8Array }> = []
  let failed = 0
  const names = new Set<string>()
  for (const [i, s] of shots.entries()) {
    try {
      const res = await fetch(s.url)
      if (!res.ok) throw new Error(String(res.status))
      let name = zipName(s.key)
      for (let n = 2; names.has(name); n++) name = zipName(`${s.key}-${n}`)
      names.add(name)
      files.push({ name, data: new Uint8Array(await res.arrayBuffer()) })
    } catch {
      failed++
    }
    onProgress?.(i + 1, shots.length)
  }
  const blob = new Blob([zipStore(files) as BlobPart], { type: 'application/zip' })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = fileName
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 30_000)
  return { saved: files.length, failed }
}

// ── One read URL per picture while it lives ─────────────────────────────────

/** A kept URL is swapped for the new one when it has less than this left (time to view, then zip). */
const SHOT_URL_MIN_LEFT_MS = 10 * 60_000
/** Assumed life of a URL whose token cannot be read (the server signs for an hour). */
const SHOT_URL_FALLBACK_MS = 50 * 60_000
const SHOT_URL_KEEP_MAX = 1000
/** Read URLs this tab holds, by object (the URL without its token). */
const shotUrls = new Map<string, { url: string; expiresAt: number }>()

/** When a signed URL's token expires (ms), or null when the token cannot be read. */
function signedUrlExpiry(url: string): number | null {
  try {
    const token = new URL(url).searchParams.get('token')
    const part = token?.split('.')[1]
    if (!part) return null
    const exp = (JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as { exp?: unknown }).exp
    return typeof exp === 'number' ? exp * 1000 : null
  } catch {
    return null
  }
}

/**
 * The same URL for each picture across reloads, while the one this tab
 * already holds still has time left. Every load of the Screens page signs new
 * URLs, and a new token is a new download: each picture was downloaded about
 * 13 times a day (storage egress, 2026-12-02). Keyed by the object, so a
 * different check's picture is never confused with this one.
 *
 * Only a check that has ended (`ended`): while one runs, a page can be captured
 * again under the same name, and a kept URL would show the old picture from
 * the browser's cache. Its URLs are passed through and never kept.
 */
export function keepShotUrls(
  shots: Readonly<Record<string, string>> | undefined,
  opts: { ended: boolean; now?: number },
): Record<string, string> | undefined {
  if (!shots || !opts.ended) return shots
  const now = opts.now ?? Date.now()
  const out: Record<string, string> = {}
  for (const [key, url] of Object.entries(shots)) {
    const object = url.split('?')[0]!
    const kept = shotUrls.get(object)
    if (kept && kept.expiresAt - now >= SHOT_URL_MIN_LEFT_MS) {
      out[key] = kept.url
      continue
    }
    shotUrls.delete(object)
    shotUrls.set(object, { url, expiresAt: signedUrlExpiry(url) ?? now + SHOT_URL_FALLBACK_MS })
    out[key] = url
  }
  for (const object of shotUrls.keys()) {
    if (shotUrls.size <= SHOT_URL_KEEP_MAX) break
    shotUrls.delete(object)
  }
  return out
}

// ── A failed upload can be tried again with the same files ─────────────────

/** The last upload this tab started, kept in memory (never stored) so "Try again" needs no new drop. */
let lastAttempt: { projectId: string; prepared: PreparedScreens } | null = null

export function rememberAttempt(projectId: string, prepared: PreparedScreens): void {
  lastAttempt = { projectId, prepared }
}

/** The files of this app's last upload, while this tab still holds them. */
export function lastAttemptFor(projectId: string): PreparedScreens | null {
  return lastAttempt?.projectId === projectId ? lastAttempt.prepared : null
}

export function forgetAttempt(): void {
  lastAttempt = null
}

// ── Upload: the ADR 0073 routes, with the console session ──────────────────

type UploadStep = 'sending' | 'uploading' | 'reviewing' | 'grouping' | 'done'

export interface UploadProgress {
  step: UploadStep
  done: number
  total: number
  /** The server reviews the screens: the page only watches, and may be closed. */
  server?: boolean
  /**
   * Screens with a score, when `done` counts every screen the review has
   * finished (a score, or recorded as not reviewed).
   */
  scored?: number
  /** Why the server's last close request was refused, while it retries. */
  closeError?: string | null
}

/** The count on the upload line. `done` is screens finished; `scored` is named when it is lower. */
export function uploadProgressCount(p: Pick<UploadProgress, 'step' | 'done' | 'total' | 'scored'>): string {
  if (p.step !== 'uploading' && p.step !== 'reviewing') return ''
  const base = ` · ${p.done} of ${p.total}`
  return p.step === 'reviewing' && typeof p.scored === 'number' && p.scored !== p.done ? `${base}, ${p.scored} scored` : base
}

/** How often the page asks the server how far a folder's review got. */
const REVIEW_POLL_MS = 3000
/** Progress calls that may fail in a row before the page stops watching (the review goes on). */
const REVIEW_POLL_MISSES = 5

type ReviewAnswer = { status?: string; total?: number; scored?: number; handled?: number; failed?: Array<{ page: string; why: string }>; step?: string; closeError?: string | null }

/** What uploadScreens returns. `contact: 'lost'` means the review was not confirmed finished. */
export interface FolderUploadResult {
  runId: string
  reviewed: number
  errors: string[]
  /** The page could not confirm the start, or lost the server's progress. The review may still be running. */
  contact?: 'lost'
  /** The server could not prove it owns the review. Retry this same run. */
  handoff?: 'unconfirmed'
  /** The page reviewed the screens itself (a server without the review route). */
  by?: 'page'
}

const REVIEW_LOST = 'This page lost contact with the review. It may still be running. Open the saved check to see it.'
const REVIEW_UNCONFIRMED = 'The review may have started, but this page could not confirm it. Open the saved check to see it.'

/** The server itself verified that the review route is absent. Proxy 404s are ambiguous. */
function reviewRouteUnavailable(error: { code?: string; message?: string } | undefined): boolean {
  return error?.message === 'No such route.'
}

/** The route answered and refused. Scoring in the page would run beside that answer. */
function reviewRefused(error: { code?: string; message?: string } | undefined): boolean {
  return !!error && (error.code === 'NOT_AN_UPLOAD' || error.code === 'NOT_YOURS' || error.code === 'NO_SCREENS' || error.code === 'FORBIDDEN' || error.code === 'VALIDATION_ERROR' || (error.code === 'NOT_FOUND' && error.message !== 'No such route.'))
}

/** Screens with a score. An answer without `handled` still counts `scored` as finished, and the failures come off it. */
function reviewedOf(d: ReviewAnswer, total: number): number {
  if (typeof d.handled === 'number') return Math.max(0, d.scored ?? 0)
  return Math.max(0, (d.scored ?? total) - (d.failed?.length ?? 0))
}

/**
 * Hand a stored folder to the server's review (report 7e8b054a: the review ran
 * in this tab, 2 of 70 after 3 minutes, and stopped when the tab closed), then
 * watch it. Null only when this server has no review route: the caller reviews
 * in the page, as before. Any other unsuccessful start is retried once (the
 * handoff is idempotent) and then reported, never scored from the page.
 */
async function reviewOnServer(
  projectId: string,
  runId: string,
  app: string,
  total: number,
  onProgress: (p: UploadProgress) => void,
  pollMs = REVIEW_POLL_MS,
  allowBrowserFallback = true,
): Promise<Omit<FolderUploadResult, 'runId'> | null> {
  const path = `/v1/admin/projects/${projectId}/ux-scorecard/${encodeURIComponent(runId)}/review`
  const post = (idempotencyKey?: string) => apiFetchMutate<ReviewAnswer>(path, { method: 'POST', body: JSON.stringify({ app }), ...(idempotencyKey ? { idempotencyKey } : {}) })
  const startKey = crypto.randomUUID()
  let r = await post(startKey)
  if (!r.ok || !r.data?.status) {
    if (reviewRouteUnavailable(r.error) && allowBrowserFallback) return null
    if (reviewRefused(r.error)) throw new Error(r.error?.message ?? 'The review did not start.')
    r = await post(startKey)
    if (!r.ok || !r.data?.status) {
      if (reviewRefused(r.error)) throw new Error(r.error?.message ?? 'The review did not start.')
      return { reviewed: 0, errors: [REVIEW_UNCONFIRMED], contact: 'lost', handoff: 'unconfirmed' }
    }
  }
  let misses = 0
  for (;;) {
    const d = r.ok ? r.data : null
    if (d?.status) {
      misses = 0
      const n = d.total || total
      const failed = d.failed ?? []
      const finished = Math.min(typeof d.handled === 'number' ? d.handled : (d.scored ?? 0), n)
      if (d.status !== 'running') {
        onProgress({ step: 'done', done: n, total: n, server: true, ...(typeof d.scored === 'number' ? { scored: d.scored } : {}) })
        if (d.status === 'stopped') return { reviewed: reviewedOf(d, n), errors: ['The review was stopped.'] }
        if (d.status !== 'done') return { reviewed: reviewedOf(d, n), errors: ['The review did not finish. Its reason is shown on the check.'] }
        return { reviewed: reviewedOf(d, n), errors: failed.map((f) => `${f.page}: ${f.why}`) }
      }
      onProgress({
        step: d.step === 'group' || d.step === 'done' ? 'grouping' : 'reviewing',
        done: finished,
        total: n,
        server: true,
        ...(typeof d.handled === 'number' && typeof d.scored === 'number' ? { scored: d.scored } : {}),
        ...(d.closeError ? { closeError: d.closeError } : {}),
      })
    } else if (++misses >= REVIEW_POLL_MISSES) {
      return { reviewed: 0, errors: [REVIEW_LOST], contact: 'lost' }
    }
    await new Promise((res) => setTimeout(res, pollMs))
    r = await post()
  }
}

/** Retry an unconfirmed server handoff without uploading the pictures into a second run. */
export async function resumeUploadReview(
  projectId: string,
  runId: string,
  app: string,
  total: number,
  onProgress: (p: UploadProgress) => void,
): Promise<FolderUploadResult> {
  const result = await reviewOnServer(projectId, runId, app, total, onProgress, REVIEW_POLL_MS, false)
  return {
    runId,
    ...(result ?? {
      reviewed: 0,
      errors: [REVIEW_UNCONFIRMED],
      contact: 'lost' as const,
      handoff: 'unconfirmed' as const,
    }),
  }
}

/**
 * Finish a folder's review whose page closed part way (P-UP1, live 2026-12-05:
 * a 10-screen review stopped at 3 and read "checking now" for good). The
 * check's GET gives each waiting page its facts and screenshot names; each is
 * reviewed as the upload would have, then the causes are grouped and the check
 * closes from the pages the server holds.
 */
export async function finishUploadReview(
  projectId: string,
  runId: string,
  app: string,
  onProgress: (p: UploadProgress) => void,
): Promise<{ reviewed: number; errors: string[] }> {
  const read = await apiFetch<{ run?: { started_at?: string } | null; rows?: Array<{ label?: string }>; unscored?: Array<{ label: string; status: string; facts?: unknown; shots?: string[] }> }>(
    `/v1/admin/projects/${projectId}/ux-scorecard?run=${encodeURIComponent(runId)}`,
  )
  if (!read.ok) throw new Error(read.error?.message ?? 'The check could not be read. Try again.')
  const waiting = (read.data?.unscored ?? []).filter((p) => p.status === 'pending' && p.facts && p.shots?.length)
  const labels = [...(read.data?.rows ?? []).map((r) => r.label ?? ''), ...waiting.map((p) => p.label)].filter(Boolean)
  const total = waiting.length
  const errors: string[] = []
  let reviewed = 0
  let next = 0
  onProgress({ step: 'reviewing', done: 0, total })
  const worker = async () => {
    while (next < waiting.length) {
      const p = waiting[next++]!
      const ask = () =>
        apiFetchMutate<{ score?: { overall: number } }>(`/v1/admin/projects/${projectId}/ux-scorecard/${runId}/score`, {
          method: 'POST',
          body: JSON.stringify({ facts: p.facts, shots: p.shots, app, other_pages: labels.filter((l) => l !== p.label) }),
        })
      let r = await ask()
      if (!r.ok && r.error?.code !== 'RUN_BUDGET_SPENT') r = await ask()
      if (!r.ok || !r.data?.score) errors.push(`${p.label}: ${r.error?.message ?? 'not reviewed'}`)
      onProgress({ step: 'reviewing', done: ++reviewed, total })
    }
  }
  await Promise.all([worker(), worker(), worker()])
  onProgress({ step: 'grouping', done: total, total })
  const grouped = await apiFetchMutate<{ causes?: unknown[] }>(`/v1/admin/projects/${projectId}/ux-scorecard/${runId}/group`, { method: 'POST', body: '{}' })
  if (!grouped.ok) errors.push(`grouping: ${grouped.error?.message ?? 'failed'}`)
  const closed = await closeUploadReview(projectId, runId, 'done', read.data?.run?.started_at, grouped.ok ? (grouped.data?.causes ?? []) : [], grouped.ok ? null : `Grouping did not finish: ${grouped.error?.message ?? 'failed'}`)
  if (!closed.ok) errors.push(`closing: ${closed.message}`)
  onProgress({ step: 'done', done: total, total })
  return { reviewed: total - errors.filter((e) => !e.startsWith('grouping') && !e.startsWith('closing')).length, errors }
}

/** @internal Exported for tests only. Pure: what "Score the rest" may hold, the most it can cost: one call a screen and the grouping (the server's scorecardReserveUsd). */
export function scoreTheRestUsd(screens: number): number {
  return Math.round((Math.max(1, screens) * 0.05 + 0.08) * 100) / 100
}

/**
 * "Score the rest" (g17, hhtp 2026-12-05: the budget held for 1 screen, the capture took 25):
 * only on the person's press, hold more AI budget for this check, review each screen its
 * budget left out as the capture would have, group the causes again, and close the check
 * from the pages the server holds (which gives back what was not used).
 * With `anyway` ("Score it anyway"): only those screens, which look like the launch screen.
 */
export async function scoreTheRest(
  projectId: string,
  runId: string,
  app: string,
  onProgress: (p: UploadProgress) => void,
  anyway?: readonly string[],
): Promise<{ reviewed: number; errors: string[] }> {
  const held = await apiFetchMutate<{ screens: number; reservedUsd: number }>(`/v1/admin/projects/${projectId}/ux-scorecard/${runId}/more-budget`, { method: 'POST', body: JSON.stringify(anyway ? { keys: anyway } : {}) })
  if (!held.ok) throw new Error(held.error?.message ?? 'More AI budget could not be held. Try again.')
  const read = await apiFetch<{ run?: { started_at?: string } | null; rows?: Array<{ label?: string }>; unscored?: Array<{ key: string; label: string; status: string; budgetLeft?: boolean; looksLikeHome?: boolean; facts?: unknown; shots?: string[]; shotHash?: string | null }> }>(
    `/v1/admin/projects/${projectId}/ux-scorecard?run=${encodeURIComponent(runId)}`,
  )
  if (!read.ok) throw new Error(read.error?.message ?? 'The check could not be read. Try again.')
  const waiting = (read.data?.unscored ?? []).filter((p) => (anyway ? p.looksLikeHome && anyway.includes(p.key) : p.budgetLeft) && p.facts && p.shots?.length)
  const labels = [...(read.data?.rows ?? []).map((r) => r.label ?? ''), ...waiting.map((p) => p.label)].filter(Boolean)
  const total = waiting.length
  const errors: string[] = []
  let reviewed = 0
  let done = 0
  let next = 0
  let spent = false
  onProgress({ step: 'reviewing', done: 0, total })
  const worker = async () => {
    while (next < waiting.length && !spent) {
      const p = waiting[next++]!
      const ask = () =>
        apiFetchMutate<{ score?: { overall: number } }>(`/v1/admin/projects/${projectId}/ux-scorecard/${runId}/score`, {
          method: 'POST',
          // The stored picture hash goes back with it, or the score would drop it.
          body: JSON.stringify({ facts: p.facts, shots: p.shots, app, other_pages: labels.filter((l) => l !== p.label), ...(p.shotHash ? { shot_hash: p.shotHash } : {}), ...(anyway ? { anyway: true } : {}) }),
        })
      let r = await ask()
      if (!r.ok && r.error?.code !== 'RUN_BUDGET_SPENT') r = await ask()
      if (r.ok && r.data?.score) reviewed++
      else if (r.error?.code === 'RUN_BUDGET_SPENT') spent = true
      else errors.push(`${p.label}: ${r.error?.message ?? 'not reviewed'}`)
      onProgress({ step: 'reviewing', done: ++done, total })
    }
  }
  await Promise.all([worker(), worker(), worker()])
  if (spent) errors.push(`${total - reviewed} screen(s) still not scored: the budget held for them ran out.`)
  onProgress({ step: 'grouping', done: total, total })
  const grouped = await apiFetchMutate<{ causes?: unknown[] }>(`/v1/admin/projects/${projectId}/ux-scorecard/${runId}/group`, { method: 'POST', body: '{}' })
  if (!grouped.ok) errors.push(`grouping: ${grouped.error?.message ?? 'failed'}`)
  const closed = await closeUploadReview(projectId, runId, 'done', read.data?.run?.started_at, grouped.ok ? (grouped.data?.causes ?? []) : [], grouped.ok ? null : `Grouping did not finish: ${grouped.error?.message ?? 'failed'}`)
  if (!closed.ok) errors.push(`closing: ${closed.message}`)
  onProgress({ step: 'done', done: total, total })
  return { reviewed, errors }
}

/** Stop a folder's review that lost its page: it closes with the screens already reviewed, and gives back the budget it held. */
export async function stopUploadReview(projectId: string, runId: string, startedAt?: string): Promise<{ ok: boolean; message: string }> {
  return closeUploadReview(projectId, runId, 'stopped', startedAt, [], null)
}

async function closeUploadReview(projectId: string, runId: string, status: 'done' | 'stopped', startedAt: string | undefined, causes: unknown[], error: string | null): Promise<{ ok: boolean; message: string }> {
  const r = await apiFetchMutate(`/v1/admin/projects/${projectId}/ux-scorecard/${runId}`, {
    method: 'PUT',
    body: JSON.stringify({
      status,
      // Required by the sync; a folder's check has no address, so neither is written to it.
      viewport: '1440x900',
      scored_by: 'server',
      started_at: startedAt ?? new Date().toISOString(),
      finished_at: new Date().toISOString(),
      error,
      // Closes from the pages the server holds; pages never reviewed say "Not reviewed."
      pages: [],
      fromSaved: true,
      causes,
    }),
  })
  return r.ok ? { ok: true, message: '' } : { ok: false, message: r.error?.message ?? 'The check was not closed. Try again.' }
}

/**
 * Put screens into a new run and have Claude review them: one run per
 * upload, a capped budget, each screen scored, the causes grouped, the run
 * closed. Once the pictures are stored the server does the review and this
 * page only watches; against a server without that route, the page reviews
 * as before. Returns the run id the page then opens.
 */
export async function uploadScreens(
  projectId: string,
  screens: readonly PreparedScreen[],
  opts: { platform: string; device?: string; app?: string; maxCostUsd?: number; build?: ScreensBuild; pollMs?: number },
  onProgress: (p: UploadProgress) => void,
): Promise<FolderUploadResult> {
  const total = screens.length
  onProgress({ step: 'sending', done: 0, total })
  const startedAt = new Date().toISOString()
  // One check, sent in parts of 60: the first part opens it for every screen (and holds their budget), the rest add to it.
  const parts = uploadParts(screens)
  let runId = ''
  const uploads: Array<{ page: string; name: string; signedUrl: string }> = []
  for (const [i, part] of parts.entries()) {
    const sent = await apiFetchMutate<{ runId: string; uploads: Array<{ page: string; name: string; signedUrl: string }> }>('/v1/ux/captures', {
      method: 'POST',
      body: JSON.stringify({
        projectId,
        ...(i > 0 ? { runId } : {}),
        platform: opts.platform,
        ...(opts.device ? { device: opts.device } : {}),
        source: 'other',
        ...(opts.app ? { app: opts.app } : {}),
        ...(opts.maxCostUsd ? { maxCostUsd: opts.maxCostUsd } : {}),
        ...(i === 0 && parts.length > 1 ? { totalPages: screens.length } : {}),
        ...readBuild(opts.build),
        pages: part.map((s) => ({ facts: s.facts, shots: ['settled'] })),
      }),
    })
    if (!sent.ok || !sent.data?.runId) throw new Error(`${sent.error?.message ?? 'The screens were not accepted.'}${i > 0 ? ` (part ${i + 1} of ${parts.length})` : ''}`)
    runId = sent.data.runId
    uploads.push(...(sent.data.uploads ?? []))
  }
  const byKey = new Map(screens.map((s) => [s.key, s]))
  const shotNames = new Map<string, string[]>()
  let up = 0
  for (const u of uploads ?? []) {
    const s = byKey.get(u.page) ?? byKey.get(pageKeyOf(u.page))
    // Never skip a picture quietly: a screen with no upload would be reviewed blind.
    if (!s) throw new Error(`The server named a screen this upload does not have (${u.page.slice(0, 80)}). Start over and try again.`)
    // Storage keeps the Cache-Control it is sent (else no-cache), so the Screens page can read the picture from the browser's cache.
    const put = await fetch(u.signedUrl, { method: 'PUT', headers: { 'Content-Type': 'image/png', 'Cache-Control': 'max-age=31536000' }, body: s.file })
    if (!put.ok) throw new Error(`Screen ${s.key} was not stored (${put.status}). Try again.`)
    shotNames.set(u.page, [u.name])
    onProgress({ step: 'uploading', done: ++up, total })
  }
  // Every picture is stored: the server reviews them, and closing this page no longer stops it.
  const onServer = await reviewOnServer(projectId, runId, opts.app ?? 'this app', total, onProgress, opts.pollMs)
  if (onServer) return { runId, ...onServer }
  const errors: string[] = []
  const scores = new Map<string, unknown>()
  let reviewed = 0
  const labels = screens.map((s) => s.facts.label)
  let next = 0
  const worker = async () => {
    while (next < screens.length) {
      const s = screens[next++]!
      const ask = () =>
        apiFetchMutate<{ score?: { overall: number } }>(`/v1/admin/projects/${projectId}/ux-scorecard/${runId}/score`, {
          method: 'POST',
          body: JSON.stringify({ facts: s.facts, shots: shotNames.get(s.key) ?? [], app: opts.app ?? 'this app', other_pages: labels.filter((l) => l !== s.facts.label), ...(s.shotHash ? { shot_hash: s.shotHash } : {}) }),
        })
      let r = await ask()
      if (!r.ok && r.error?.code !== 'RUN_BUDGET_SPENT') r = await ask()
      if (r.ok && r.data?.score) scores.set(s.key, r.data.score)
      else errors.push(`${s.facts.label}: ${r.error?.message ?? 'not reviewed'}`)
      onProgress({ step: 'reviewing', done: ++reviewed, total })
    }
  }
  await Promise.all([worker(), worker(), worker()])
  onProgress({ step: 'grouping', done: total, total })
  const grouped = await apiFetchMutate<{ causes?: unknown[] }>(`/v1/admin/projects/${projectId}/ux-scorecard/${runId}/group`, { method: 'POST', body: '{}' })
  const causes = grouped.ok ? (grouped.data?.causes ?? []) : []
  if (!grouped.ok) errors.push(`grouping: ${grouped.error?.message ?? 'failed'}`)
  const first = screens[0]!.facts.viewport
  const closed = await apiFetchMutate(`/v1/admin/projects/${projectId}/ux-scorecard/${runId}`, {
    method: 'PUT',
    body: JSON.stringify({
      status: 'done',
      viewport: `${first.width}x${first.height}`,
      scored_by: 'server',
      started_at: startedAt,
      finished_at: new Date().toISOString(),
      error: null,
      // A check sent in parts closes from the pages the server holds; one part sends them, as before.
      ...(parts.length > 1
        ? { pages: [], fromSaved: true }
        : { pages: screens.map((s) => ({ facts: s.facts, score: scores.get(s.key) ?? null, shots: shotNames.get(s.key) ?? [], ...(scores.has(s.key) ? {} : { error: 'Not reviewed.' }) })) }),
      causes,
    }),
  })
  if (!closed.ok) errors.push(`closing: ${closed.error?.message ?? 'failed'}`)
  onProgress({ step: 'done', done: total, total })
  return { runId, reviewed: scores.size, errors, by: 'page' }
}
