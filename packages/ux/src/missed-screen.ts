/**
 * FILE: packages/ux/src/missed-screen.ts
 * PURPOSE: A capture whose picture is the home screen did not open the page
 *          it was asked for (Cheezu 2026-12-07). A match against some other
 *          named screen is not enough: that does not say which route opened.
 *
 *          The same rules live in
 *          packages/server/supabase/functions/_shared/missed-screen.ts for the
 *          scorecard read. Keep the two copies the same
 *          (missed-screen-copies.test.ts runs the same cases through both).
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
  /** The link the capture recorded, or null when it recorded none. */
  deepLink: string | null
  /** The same picture and the same words as home. False: the picture alone (a side read no words). */
  confirmed: boolean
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

/** Pure: the link the capture recorded (facts.link), or null. A route or a key is not the link that was tried. */
export function attemptedLink(facts: { link?: string }, _key?: string): string | null {
  const link = facts.link?.trim() ?? ''
  return link && ATTEMPTED_LINK.test(link) ? link.slice(0, 300) : null
}

/** The note of a possible miss: home's picture, with no words to compare. It names no link. */
export const LOOKS_LIKE_HOME_NOTE = 'Looks like the launch screen.'

/** Pure: the note stored on a screen the capture did not reach, with its link when one was recorded. */
export function notReachedNote(deepLink: string | null): string {
  return deepLink ? `${NOT_REACHED_NOTE}${deepLink}`.slice(0, 300) : "Didn't reach this screen."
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
function captureMatch(a: ShotPage, b: ShotPage): 'confirmed' | 'picture' | null {
  const x = normalizeShot(a.shotHash)
  const y = normalizeShot(b.shotHash)
  if (!x || !y || (x !== y && hammingHex(x, y) > NEAR_PICTURE_BITS)) return null
  const wa = capturedWords(a)
  const wb = capturedWords(b)
  if (wa && wb) return wa === wb ? 'confirmed' : null
  return 'picture'
}

function mark(out: Map<string, MissedScreen>, page: ShotPage, shown: string, confirmed: boolean): void {
  if (out.has(page.key)) return
  out.set(page.key, { key: page.key, shown, deepLink: page.deepLink ? page.deepLink.slice(0, 300) : null, confirmed })
}

/**
 * Pure: screens whose picture is the home screen. The home screen is kept.
 * A match against another named screen is not a miss.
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
