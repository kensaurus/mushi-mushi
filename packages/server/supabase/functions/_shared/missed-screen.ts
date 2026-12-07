/**
 * FILE: packages/server/supabase/functions/_shared/missed-screen.ts
 * PURPOSE: A capture whose picture is the home screen did not open the page
 *          it was asked for (Cheezu 2026-12-07). A match against some other
 *          named screen is not enough: that does not say which route opened.
 *
 *          The same rules live in packages/ux/src/missed-screen.ts for the
 *          upload that reads the pictures. Keep the two copies the same.
 *
 * No I/O. Vitest and the edge function both load it as is.
 *
 * Two kinds of match (Mushi's review of #1415): CONFIRMED is the home picture
 * (within 2 bits) and the same captured words; PICTURE is the home picture where
 * a side read no words. A confirmed miss is never scored as its page, and a
 * score it was given before is cleared. A picture-only match is a POSSIBLE miss:
 * a score already given stays, and a screen with none "looks like the launch
 * screen". It waits, with no link claimed, until a person presses Score it anyway.
 *
 * The link shown is the one the capture recorded (facts.link). Without it no
 * link is shown: a route or a screen key is not the link that was tried.
 */

/** The page note a missed screen closes with. The Screens page reads this prefix. */
export const NOT_REACHED_NOTE = "Didn't reach this screen: "

/**
 * Bits a 64-bit picture hash may differ and still be the home screen.
 * Two bits is a clock or a badge (packages/ux image test: a nudged picture
 * is within 2). A different layout is far past that, so it keeps its score.
 */
export const NEAR_PICTURE_BITS = 2

const SHOT_RE = /^[0-9a-f]{16}$/
const HOME_KEY = /^\/(home|index|launch|today)?$/
const HOME_LABEL = /^(home|launch|launch screen|today)$/i

export interface ShotPage {
  key: string
  label: string
  /** 16-hex perceptual hash of the settled picture. */
  shotHash?: string | null
  /** Score-cache hash. Equal means the same capture, path and all. */
  captureHash?: string | null
  /** The link or route the capture opened. */
  deepLink?: string | null
  /** Visible words the capture read. Empty means none were captured. */
  text?: string | null
  controls?: readonly string[] | null
}

export interface MissedScreen {
  key: string
  /** The screen the picture actually is. */
  shown: string
  /** The link the capture recorded, or null when it recorded none. */
  deepLink: string | null
  /** The same picture and the same words as home. False: the picture alone (a side read no words). */
  confirmed: boolean
}

/** Pure: a 16-hex shot hash, or null. */
export function normalizeShot(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().toLowerCase()
  return SHOT_RE.test(s) ? s : null
}

/** Pure: the shot hash stored on a page row's thumbs, or null. */
export function shotHashOf(thumbs: unknown): string | null {
  if (!thumbs || typeof thumbs !== 'object') return null
  return normalizeShot((thumbs as { shot?: unknown }).shot)
}

/** Pure: bits that differ between two equal-length hex strings. */
export function hammingHex(a: string, b: string): number {
  if (a.length !== b.length || a.length % 2 !== 0) return 64
  let d = 0
  for (let i = 0; i < a.length; i += 2) {
    let x = Number.parseInt(a.slice(i, i + 2), 16) ^ Number.parseInt(b.slice(i, i + 2), 16)
    while (x) {
      d += x & 1
      x >>= 1
    }
  }
  return d
}

const ATTEMPTED_LINK = /^(?:[a-z][a-z0-9+.-]*:\/\/\S+|\/\S+)$/i

/** Pure: the link the capture recorded (facts.link), or null. A route or a key is not the link that was tried. */
export function deepLinkOf(facts: unknown, _key?: string): string | null {
  const rec = facts && typeof facts === 'object' ? (facts as { link?: unknown }) : {}
  const link = typeof rec.link === 'string' ? rec.link.trim() : ''
  return link && ATTEMPTED_LINK.test(link) ? link.slice(0, 300) : null
}

/** Pure: the deep link in a missed-screen note, or null when the note is something else. */
function deepLinkFromNote(note: string | null | undefined): string | null {
  if (!note?.startsWith(NOT_REACHED_NOTE)) return null
  return note.slice(NOT_REACHED_NOTE.length).trim().slice(0, 300) || null
}

/** The note of a possible miss: home's picture, with no words to compare. It names no link. */
export const LOOKS_LIKE_HOME_NOTE = 'Looks like the launch screen.'

/** Pure: the note stored on a screen the capture did not reach, with its link when one was recorded. */
export function notReachedNote(deepLink: string | null): string {
  return deepLink ? `${NOT_REACHED_NOTE}${deepLink}`.slice(0, 300) : "Didn't reach this screen."
}

/** Pure: a page note that says the capture did not reach the screen, with or without a link. */
function isNotReachedNote(note: string | null | undefined): boolean {
  return !!note?.startsWith("Didn't reach this screen")
}

/** Pure: thumbs with the picture hash kept beside the screenshot names. */
export function thumbsWithShot(names: readonly string[], shot: string | null): { scorecard?: string[]; shot?: string } | null {
  const scorecard = names.length ? [...names] : undefined
  if (!scorecard && !shot) return null
  return { ...(scorecard ? { scorecard } : {}), ...(shot ? { shot } : {}) }
}

export function isHomeScreen(key: string, label: string): boolean {
  const path = (key.split('?')[0] ?? key).replace(/\/+$/, '') || '/'
  return HOME_KEY.test(path) || HOME_LABEL.test(label.trim())
}

function flatWords(s: string): string {
  return s.trim().replace(/\s+/g, ' ')
}

/**
 * Pure: the words a capture read, or null when none were. A picture match
 * uses these only when both screens have some.
 */
function capturedWords(page: ShotPage): string | null {
  const text = typeof page.text === 'string' ? flatWords(page.text) : ''
  const controls = (page.controls ?? []).map((c) => (typeof c === 'string' ? flatWords(c) : '')).filter(Boolean)
  if (!text && controls.length === 0) return null
  return `${text}\0${controls.join('\x01')}`
}

/**
 * Pure: the same picture, and the same words when both captures read some.
 * A picture within 2 bits of home can be a real tab that shares home's
 * layout, so different words keep the score. No words: the picture decides.
 * The score-cache hash includes the path, so it never counts.
 */
export function captureMatch(a: ShotPage, b: ShotPage): 'confirmed' | 'picture' | null {
  const x = normalizeShot(a.shotHash)
  const y = normalizeShot(b.shotHash)
  if (!x || !y || (x !== y && hammingHex(x, y) > NEAR_PICTURE_BITS)) return null
  const wa = capturedWords(a)
  const wb = capturedWords(b)
  if (wa && wb) return wa === wb ? 'confirmed' : null
  return 'picture'
}


const PICTURE_PLATFORMS = new Set(['', 'ios', 'android', 'flutter', 'react_native', 'capacitor', 'web', 'other'])

/**
 * Pure: this check's pictures may be compared with its home screen.
 * The CLI link walk uploads with `--platform android`
 * (packages/cli/src/worker/capture.ts). A folder upload must pass
 * `--platform` (packages/ux/src/cli.ts); 'web' and 'other' folders count too,
 * since different words always keep a screen. A row with no platform is an
 * older phone capture. A website check has a start address. A branch
 * capture is a fix's before and after, not a walk of the app.
 */
export function comparesPictures(run: { start_url?: string | null; platform?: string | null; current_progress?: unknown }): boolean {
  if (run.start_url) return false
  if (((run.current_progress ?? null) as { kind?: unknown } | null)?.kind === 'branch_capture') return false
  return PICTURE_PLATFORMS.has((run.platform ?? '').trim())
}

function mark(out: Map<string, MissedScreen>, page: ShotPage, shown: string, confirmed: boolean): void {
  if (out.has(page.key)) return
  out.set(page.key, { key: page.key, shown, deepLink: page.deepLink ? page.deepLink.slice(0, 300) : null, confirmed })
}

/**
 * Pure: screens whose picture is the home screen. The home screen is kept.
 * A match against another named screen is not a miss: nothing says which
 * route actually opened, so that score stays.
 */
export function missedScreens(pages: readonly ShotPage[]): MissedScreen[] {
  const missed = new Map<string, MissedScreen>()
  const home = pages.find((p) => isHomeScreen(p.key, p.label) && !!normalizeShot(p.shotHash))
  if (!home) return []
  for (const p of pages) {
    // Another address of home ("/home" beside "/") is home, not a miss.
    if (p.key === home.key || isHomeScreen(p.key, p.label)) continue
    const m = captureMatch(p, home)
    if (m) mark(missed, p, home.label, m === 'confirmed')
  }
  return [...missed.values()]
}

/** Pure: a stored page row as a picture to compare. */
export function shotPageFromRow(row: { path: string; label?: string | null; capture_hash?: string | null; thumbs?: unknown; facts?: unknown }): ShotPage {
  const facts = row.facts && typeof row.facts === 'object' ? (row.facts as { text?: unknown; controls?: unknown }) : {}
  return {
    key: row.path,
    label: row.label || row.path,
    shotHash: shotHashOf(row.thumbs),
    captureHash: typeof row.capture_hash === 'string' ? row.capture_hash : null,
    deepLink: deepLinkOf(row.facts, row.path),
    text: typeof facts.text === 'string' ? facts.text : null,
    controls: Array.isArray(facts.controls) ? facts.controls.filter((c): c is string => typeof c === 'string') : null,
  }
}

/** A stored page row, as classifyMisses reads it. */
interface StoredPage {
  path: string
  label?: string | null
  capture_hash?: string | null
  thumbs?: unknown
  facts?: unknown
  score?: number | null
  note?: string | null
}

/**
 * Pure: the check's screens that are set aside, by path. `confirmed` is "Didn't reach";
 * otherwise it only looks like the launch screen and a person may score it anyway. The one
 * place that decides, for the page read, the settle and Score the rest. A possible miss
 * never replaces a score, nor a capture's own "Not checked: why".
 */
export function classifyMisses(rows: readonly StoredPage[]): Map<string, MissedScreen> {
  const out = new Map<string, MissedScreen>()
  const byPath = new Map(rows.map((r) => [r.path, r]))
  for (const m of missedScreens(rows.map((r) => shotPageFromRow(r)))) {
    const row = byPath.get(m.key)
    if (m.confirmed) out.set(m.key, m)
    else if (row?.score == null && !row?.note?.startsWith('Not checked')) out.set(m.key, { ...m, deepLink: null })
  }
  // A note saved by the upload or the score route stands when no hash is stored to compare.
  for (const r of rows) {
    if (r.score != null || out.has(r.path)) continue
    if (isNotReachedNote(r.note)) out.set(r.path, { key: r.path, shown: '', deepLink: deepLinkFromNote(r.note), confirmed: true })
    else if (r.note === LOOKS_LIKE_HOME_NOTE) out.set(r.path, { key: r.path, shown: '', deepLink: null, confirmed: false })
  }
  return out
}

/** Pure: the note a set-aside screen is stored with. */
export function missNote(m: MissedScreen): string {
  return m.confirmed ? notReachedNote(m.deepLink) : LOOKS_LIKE_HOME_NOTE
}
