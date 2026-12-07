/**
 * FILE: packages/ux/src/missed-screen.ts
 * PURPOSE: A capture whose picture is the home screen did not open the page
 *          it was asked for (Cheezu 2026-12-07). A match against some other
 *          named screen is not enough: that does not say which route opened.
 *
 *          The same rules live in
 *          packages/server/supabase/functions/_shared/missed-screen.ts for the
 *          scorecard read. Keep the two copies the same.
 */

/** The page note a missed screen closes with. The Screens page reads this prefix. */
const NOT_REACHED_NOTE = "Didn't reach this screen: "

/** Bits a picture hash may differ and still be the home screen. A different layout is far past 2. */
const NEAR_PICTURE_BITS = 2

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
  deepLink: string
}

/** Pure: a 16-hex shot hash, or null. */
function normalizeShot(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().toLowerCase()
  return SHOT_RE.test(s) ? s : null
}

/** Pure: bits that differ between two equal-length hex strings. */
function hammingHex(a: string, b: string): number {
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

/** Pure: the link the capture tried. A full app URI wins over the route. */
export function attemptedLink(facts: { link?: string; path?: string }, key: string): string {
  const link = facts.link?.trim() ?? ''
  if (link && ATTEMPTED_LINK.test(link)) return link.slice(0, 300)
  const path = facts.path?.trim() ?? ''
  const chosen = path && path !== '/' ? path : key
  return chosen.slice(0, 300)
}

/** Pure: the note stored on a screen the capture did not reach. */
export function notReachedNote(deepLink: string): string {
  return `${NOT_REACHED_NOTE}${deepLink}`.slice(0, 300)
}

function isHomeScreen(key: string, label: string): boolean {
  const path = (key.split('?')[0] ?? key).replace(/\/+$/, '') || '/'
  return HOME_KEY.test(path) || HOME_LABEL.test(label.trim())
}

function flatWords(s: string): string {
  return s.trim().replace(/\s+/g, ' ')
}

/** Pure: the words a capture read, or null when none were. */
function capturedWords(page: ShotPage): string | null {
  const text = typeof page.text === 'string' ? flatWords(page.text) : ''
  const controls = (page.controls ?? []).map((c) => (typeof c === 'string' ? flatWords(c) : '')).filter(Boolean)
  if (!text && controls.length === 0) return null
  return `${text}\0${controls.join('\x01')}`
}

/**
 * Pure: the same picture, and the same words when both captures read some.
 * Different words keep the screen: a near picture can be a real tab.
 * No words: the picture decides.
 */
function sameCapture(a: ShotPage, b: ShotPage): boolean {
  const x = normalizeShot(a.shotHash)
  const y = normalizeShot(b.shotHash)
  if (!x || !y || (x !== y && hammingHex(x, y) > NEAR_PICTURE_BITS)) return false
  const wa = capturedWords(a)
  const wb = capturedWords(b)
  if (wa && wb) return wa === wb
  return true
}

function mark(out: Map<string, MissedScreen>, page: ShotPage, shown: string): void {
  if (out.has(page.key)) return
  out.set(page.key, { key: page.key, shown, deepLink: (page.deepLink || page.key).slice(0, 300) })
}

/**
 * Pure: screens whose picture is the home screen. The home screen is kept.
 * A match against another named screen is not a miss.
 */
export function missedScreens(pages: readonly ShotPage[]): MissedScreen[] {
  const missed = new Map<string, MissedScreen>()
  const home = pages.find((p) => isHomeScreen(p.key, p.label) && !!normalizeShot(p.shotHash))
  if (!home) return []
  for (const p of pages) if (p.key !== home.key && sameCapture(p, home)) mark(missed, p, home.label)
  return [...missed.values()]
}
