/**
 * FILE: packages/ux/src/missed-screen.ts
 * PURPOSE: A capture that shows the home screen, or another named screen in
 *          the same check, did not open the screen it was asked for (Cheezu
 *          2026-12-07). The upload marks those screens and does not score them.
 *
 *          The same rules live in
 *          packages/server/supabase/functions/_shared/missed-screen.ts for the
 *          scorecard read. Keep the two copies the same.
 */

/** The page note a missed screen closes with. The Screens page reads this prefix. */
export const NOT_REACHED_NOTE = "Didn't reach this screen: "

/** Bits a 64-bit picture hash may differ and still be the same screen. */
export const NEAR_PICTURE_BITS = 6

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
}

export interface MissedScreen {
  key: string
  /** The screen the picture actually is. */
  shown: string
  deepLink: string
}

/** Pure: a 16-hex shot hash, or null. */
export function normalizeShot(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const s = raw.trim().toLowerCase()
  return SHOT_RE.test(s) ? s : null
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

/** Pure: the note stored on a screen the capture did not reach. */
export function notReachedNote(deepLink: string): string {
  return `${NOT_REACHED_NOTE}${deepLink}`.slice(0, 300)
}

export function isHomeScreen(key: string, label: string): boolean {
  const path = (key.split('?')[0] ?? key).replace(/\/+$/, '') || '/'
  return HOME_KEY.test(path) || HOME_LABEL.test(label.trim())
}

/** Pure: the same picture. A 16-hex hash may be a few bits off (a clock, a badge). */
export function sameCapture(a: ShotPage, b: ShotPage): boolean {
  if (a.captureHash && b.captureHash && a.captureHash === b.captureHash) return true
  const x = normalizeShot(a.shotHash)
  const y = normalizeShot(b.shotHash)
  if (!x || !y) return false
  return x === y || hammingHex(x, y) <= NEAR_PICTURE_BITS
}

function mark(out: Map<string, MissedScreen>, page: ShotPage, shown: string): void {
  if (out.has(page.key)) return
  out.set(page.key, { key: page.key, shown, deepLink: (page.deepLink || page.key).slice(0, 300) })
}

/**
 * Pure: screens whose picture is the home screen, or another named screen in
 * this check. The home screen is kept when it is one of them; otherwise the
 * first key is the picture and the later names did not reach.
 */
export function missedScreens(pages: readonly ShotPage[]): MissedScreen[] {
  const missed = new Map<string, MissedScreen>()
  const pictured = (p: ShotPage) => !!(normalizeShot(p.shotHash) || (p.captureHash && p.captureHash.length >= 16))
  const home = pages.find((p) => isHomeScreen(p.key, p.label) && pictured(p))
  if (home) {
    for (const p of pages) if (p.key !== home.key && sameCapture(p, home)) mark(missed, p, home.label)
  }
  const rest = pages.filter((p) => p.key !== home?.key && !missed.has(p.key)).sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const kept: ShotPage[] = home ? [home] : []
  for (const p of rest) {
    const hit = kept.find((k) => sameCapture(p, k))
    if (hit) mark(missed, p, hit.label)
    else kept.push(p)
  }
  return [...missed.values()]
}
