/**
 * FILE: packages/server/supabase/functions/_shared/screen-loads.ts
 * PURPOSE: What got worse on a page, measured without the judge (ADR 0116), when
 *          each side was loaded twice. Two captures of one commit differed on up to
 *          47% of an app's pages (2026-12-23): a list still loading, a request that
 *          failed once. So a difference counts only when both loads before and both
 *          loads after show it. One that only some loads show is neither worse nor
 *          fine: the page could not be compared (`Uncomparable`).
 *
 *          Captures of an older worker have one load a side: the same rules over
 *          one load.
 *
 * Pure: no I/O. Vitest imports it directly.
 */

/** What one load of a page measured without the judge (mushi-ux facts). */
export interface PageSignals {
  overflowX: boolean
  consoleErrors: number
  /** Each different error once; null when the capture kept only the count (older uploads). */
  errorTexts?: readonly string[] | null
  /** Serious and critical axe results, and their rule ids (color-contrast among them). */
  axeSerious: number
  axeRules: readonly string[]
  /** The accessibility check did not run in this load. */
  axeMissing?: boolean
  /** Visible button and link labels. */
  controls: readonly string[]
  /** The address behind each link's words (a fingerprint); absent when the capture kept only words (older CLI). */
  links?: ReadonlyArray<{ label: string; to: string }> | null
}

/**
 * Why a page with a difference could not be compared: it still changed when the
 * capture stopped waiting, its loads disagree, its second load failed, the time
 * was used up before it, it had more errors but the capture kept no words, or
 * the app has no page at that address on either side.
 */
export type Uncomparable = 'still_loading' | 'loads_differ' | 'second_failed' | 'time_up' | 'errors_unnamed' | 'not_found'

export interface LoadsFindings {
  /** Agreed by every load of both sides, in plain words. */
  worse: string[]
  /** What only some loads show, or could not be named. */
  unsure: 'loads_differ' | 'errors_unnamed' | null
}

/** A load that lists this many different errors may have dropped one (mushi-ux MAX_ERROR_TEXTS). */
const ERROR_TEXTS_FULL = 20

/** A request the network refused. The app runs without its backend in the sandbox, so which of these it prints is chance. */
const NETWORK_FAILURE = /\bnet::ERR_|\bFailed to fetch\b|\bNetworkError\b|\bfetch failed\b|\bECONNREFUSED\b|WebSocket connection to/i

/** Numbers aside: ports, line numbers and ids differ on every load. A number the server's scrub took for a phone number counts as one too. */
const plainError = (t: string) => t.replace(/\[REDACTED_[A-Z0-9_]+\]|[0-9a-f]*\d[0-9a-f]*/gi, '#')

type Seen = 'worse' | 'unsure' | 'same'

/** Something that should not appear: worse when no load before has it and every load after does. */
function appeared(before: number, loadsBefore: number, after: number, loadsAfter: number): Seen {
  if (before === 0 && after === loadsAfter) return 'worse'
  return after / loadsAfter > before / loadsBefore ? 'unsure' : 'same'
}

const count = <T>(xs: readonly T[], has: (x: T) => boolean) => xs.filter(has).length

/**
 * Pure: the base's buttons and links the head does not show, and the links among them that only got
 * new words (ADR 0152): every address the old words led to is still there under a name that address
 * did not have. One new name accounts for one old one. A button has no address, so it is gone.
 * `flicker`: some loads of a side show it and some do not, and fewer of the head's.
 */
export function goneControls(base: readonly PageSignals[], head: readonly PageSignals[]): { gone: string[]; renamed: Array<{ from: string; to: string[] }>; flicker: string[] } {
  const missing: string[] = []
  const flicker: string[] = []
  for (const c of new Set(base.flatMap((s) => s.controls))) {
    if (!c.trim()) continue
    const shows = (s: PageSignals) => s.controls.includes(c)
    // A button that left is a button's absence that appeared.
    const seen = appeared(count(base, (s) => !shows(s)), base.length, count(head, (s) => !shows(s)), head.length)
    if (seen === 'worse') missing.push(c)
    else if (seen === 'unsure') flicker.push(c)
  }
  if (missing.length === 0 || [...base, ...head].some((s) => !s.links)) return { gone: missing, renamed: [], flicker }
  const linksOf = (side: readonly PageSignals[]) => {
    const all = side.flatMap((s) => [...s.links!])
    return all.filter((l, i) => all.findIndex((o) => o.to === l.to && o.label === l.label) === i)
  }
  const baseLinks = linksOf(base)
  const newNames = new Map<string, string[]>()
  for (const l of linksOf(head)) {
    if (!baseLinks.some((b) => b.to === l.to && b.label === l.label)) newNames.set(l.to, [...(newNames.get(l.to) ?? []), l.label])
  }
  const gone: string[] = []
  const renamed: Array<{ from: string; to: string[] }> = []
  for (const from of missing) {
    const addresses = [...new Set(baseLinks.filter((l) => l.label === from).map((l) => l.to))]
    if (addresses.length > 0 && addresses.every((a) => newNames.get(a)?.length)) renamed.push({ from, to: [...new Set(addresses.map((a) => newNames.get(a)!.shift()!))] })
    else gone.push(from)
  }
  return { gone, renamed, flicker }
}

/** New console errors, by their words only. A higher number without words says nothing about what is new. */
function newErrors(base: readonly PageSignals[], head: readonly PageSignals[]): { fresh: string[]; seen: Seen; unnamed: boolean } {
  if ([...base, ...head].some((s) => !s.errorTexts) || base.some((s) => s.errorTexts!.length >= ERROR_TEXTS_FULL)) {
    return { fresh: [], seen: 'same', unnamed: Math.min(...head.map((s) => s.consoleErrors)) > Math.max(...base.map((s) => s.consoleErrors)) }
  }
  const wordsOf = (s: PageSignals) => new Map(s.errorTexts!.filter((t) => !NETWORK_FAILURE.test(t)).map((t) => [plainError(t), t]))
  const before = base.map(wordsOf)
  const after = head.map(wordsOf)
  const fresh: string[] = []
  let seen: Seen = 'same'
  for (const [key, text] of new Map(after.flatMap((m) => [...m]))) {
    const s = appeared(count(before, (m) => m.has(key)), before.length, count(after, (m) => m.has(key)), after.length)
    if (s === 'worse') fresh.push(text)
    else if (s === 'unsure') seen = 'unsure'
  }
  return { fresh, seen, unnamed: false }
}

/** New serious accessibility problems, by rule. A capture that kept only their number is compared by it. */
function newAxe(base: readonly PageSignals[], head: readonly PageSignals[]): { more: number; rules: string[]; seen: Seen } {
  const all = [...base, ...head]
  if (all.some((s) => s.axeSerious > 0 && s.axeRules.length === 0)) {
    const more = Math.min(...head.map((s) => s.axeSerious)) - Math.max(...base.map((s) => s.axeSerious))
    return { more: Math.max(0, more), rules: [], seen: 'same' }
  }
  const rules: string[] = []
  let seen: Seen = 'same'
  for (const rule of new Set(head.flatMap((s) => s.axeRules))) {
    const has = (s: PageSignals) => s.axeRules.includes(rule)
    const s = appeared(count(base, has), base.length, count(head, has), head.length)
    if (s === 'worse' && !all.some((l) => l.axeMissing)) rules.push(rule)
    else if (s !== 'same') seen = 'unsure'
  }
  return { more: rules.length, rules, seen }
}

/** Pure: what got worse between the loads before and the loads after. Both lists hold at least one load. */
export function compareLoads(base: readonly PageSignals[], head: readonly PageSignals[]): LoadsFindings {
  if (base.length === 0 || head.length === 0) return { worse: [], unsure: null }
  const worse: string[] = []
  const overflow = appeared(count(base, (s) => s.overflowX), base.length, count(head, (s) => s.overflowX), head.length)
  if (overflow === 'worse') worse.push('it scrolls sideways now')
  const errors = newErrors(base, head)
  if (errors.fresh.length > 0) worse.push(`${errors.fresh.length} more console ${errors.fresh.length === 1 ? 'error' : 'errors'} ("${errors.fresh[0]!.slice(0, 120)}")`)
  const axe = newAxe(base, head)
  if (axe.more > 0) worse.push(`${axe.more} more serious accessibility ${axe.more === 1 ? 'problem' : 'problems'}${axe.rules.length ? ` (${axe.rules.slice(0, 3).join(', ')})` : ''}`)
  const { gone, flicker } = goneControls(base, head)
  if (gone.length > 0) worse.push(`${gone.length === 1 ? 'a button or link is' : `${gone.length} buttons or links are`} gone (${gone.slice(0, 3).map((c) => `"${c.slice(0, 40)}"`).join(', ')})`)
  const differ = overflow === 'unsure' || errors.seen === 'unsure' || axe.seen === 'unsure' || flicker.length > 0
  return { worse, unsure: differ ? 'loads_differ' : errors.unnamed ? 'errors_unnamed' : null }
}
