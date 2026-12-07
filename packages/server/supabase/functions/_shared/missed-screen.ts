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

/** Pure: the link the capture tried. A full app URI in facts.link wins over the route. */
export function deepLinkOf(facts: unknown, key: string): string {
  const rec = facts && typeof facts === 'object' ? (facts as { link?: unknown; path?: unknown }) : {}
  const link = typeof rec.link === 'string' ? rec.link.trim() : ''
  if (link && ATTEMPTED_LINK.test(link)) return link.slice(0, 300)
  const path = typeof rec.path === 'string' ? rec.path.trim() : ''
  const chosen = path && path !== '/' ? path : key
  return chosen.slice(0, 300)
}

/** Pure: the deep link in a missed-screen note, or null when the note is something else. */
export function deepLinkFromNote(note: string | null | undefined): string | null {
  if (!note?.startsWith(NOT_REACHED_NOTE)) return null
  return note.slice(NOT_REACHED_NOTE.length).trim().slice(0, 300) || null
}

/** Pure: the note stored on a screen the capture did not reach. */
export function notReachedNote(deepLink: string): string {
  return `${NOT_REACHED_NOTE}${deepLink}`.slice(0, 300)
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

/**
 * Pure: the same picture. Only the 16-hex picture hash counts. The score-cache
 * hash includes the path, so two routes never share it.
 */
export function sameCapture(a: ShotPage, b: ShotPage): boolean {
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
 * Pure: screens whose picture is the home screen. The home screen is kept.
 * A match against another named screen is not a miss: nothing says which
 * route actually opened, so that score stays.
 */
export function missedScreens(pages: readonly ShotPage[]): MissedScreen[] {
  const missed = new Map<string, MissedScreen>()
  const home = pages.find((p) => isHomeScreen(p.key, p.label) && !!normalizeShot(p.shotHash))
  if (!home) return []
  for (const p of pages) if (p.key !== home.key && sameCapture(p, home)) mark(missed, p, home.label)
  return [...missed.values()]
}

/** Pure: a stored page row as a picture to compare. */
export function shotPageFromRow(row: { path: string; label?: string | null; capture_hash?: string | null; thumbs?: unknown; facts?: unknown }): ShotPage {
  return {
    key: row.path,
    label: row.label || row.path,
    shotHash: shotHashOf(row.thumbs),
    captureHash: typeof row.capture_hash === 'string' ? row.capture_hash : null,
    deepLink: deepLinkOf(row.facts, row.path),
  }
}
