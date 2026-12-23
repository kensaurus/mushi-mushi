/**
 * FILE: packages/server/supabase/functions/_shared/screen-pair.ts
 * PURPOSE: Did a fix make its screens worse? (ADR 0112.) A local worker serves
 *          the fix's merge-base and its head in the same sandbox, captures the
 *          same pages from both, and the server's judge scores them. This
 *          module compares the two sides page by page and gives one verdict,
 *          its reasons and the fix row's line ("Screens: 7 → 5 on /settings
 *          (held)").
 *
 *          The judge is noisy: the same build judged twice moves a page by
 *          about half a point and at times by 3 (live data, 2026-12-04). So:
 *            - a page whose picture did not change is not compared at all
 *              (the score cache gives it the same verdict on both sides);
 *            - a changed page counts as worse only when its score fell by the
 *              app's threshold (2 by default) and a second judgment of both
 *              sides, averaged, still shows it;
 *            - a page that stopped loading on the head is worse at once;
 *            - a deterministic signal is worse at once, whatever the judge says
 *              (ADR 0116): new sideways scroll, new console errors, more
 *              serious accessibility problems (contrast included), a button or
 *              link of the base that is gone;
 *            - the judge swings by up to 3 on one page with no change (glot "/"
 *              6 → 3 → 8, 2026-12-05). Each side's score is the MEDIAN of its
 *              judgments, and a page holds only when its drop is at least the
 *              hold line AND larger than the page's own measured spread (from
 *              this run's repeat judgments and earlier ones). A drop inside
 *              the spread is "Not conclusive: the score varies by ±N", never
 *              a pass;
 *            - a page Mushi could not compare (no base, not scored, needs a
 *              sign-in or secrets the sandbox does not have) is Not checked,
 *              which is never a pass.
 *
 *          - behind the release flag pairwise_screen_hold (ADR 0122), a
 *            confirmed drop past the hold line holds only when the judge,
 *            shown both screens side by side 3 times with the order
 *            swapped, prefers the old one at least twice; else it is Not
 *            conclusive (screen-pairwise.ts).
 *
 * Pure: no I/O. Vitest imports it directly.
 */

import { pairwiseOutcome, type PairwiseRecord } from './screen-pairwise.ts'

/** Mean |Δ| when the same build is judged twice (0.48 and 0.61 on live data, 2026-12-04). Shown beside a result. */
export const JUDGE_NOISE = 0.5
/** A changed page must fall at least this far, on two judgments, to hold the fix. Above the noise's p90 (1.7). */
export const DEFAULT_SCREEN_DROP = 2
/**
 * ADR 0116: a changed page that falls below this score (from at or above it) holds, if it fell by more than FLOOR_MARGIN.
 * The column default for apps created from 2026-12-05 (apps that existed then keep 0, no floor).
 * @internal read by the migration test; the database holds the value.
 */
export const DEFAULT_SCREEN_FLOOR = 6
/** Twice the judge's mean noise: a page sitting on the floor does not hold by wobbling across it. */
export const FLOOR_MARGIN = 1

/** What a capture measured without the judge (mushi-ux facts). */
export interface PageSignals {
  overflowX: boolean
  consoleErrors: number
  /** Each different error once; null when the capture kept only the count (older uploads). */
  errorTexts?: readonly string[] | null
  /** Serious and critical axe results, and their rule ids (color-contrast among them). */
  axeSerious: number
  axeRules: readonly string[]
  /** Visible button and link labels. */
  controls: readonly string[]
  /** The address behind each link's words (a fingerprint); absent when the capture kept only words (older CLI). */
  links?: ReadonlyArray<{ label: string; to: string }> | null
}

export interface PairSide {
  /** The judge's scores for this page (0-10, higher is better); a second one confirms a drop. */
  judgments: readonly number[]
  /** The settled screenshot's perceptual hash; equal on both sides means the picture did not change. */
  shotHash: string | null
  /** The page did not load: an error page, a blank page or a failed navigation. */
  broken: boolean
  /** The page sits behind a sign-in the capture did not have. */
  signInNeeded: boolean
  /** The picture was taken while the page still loaded: it shows the app's menu and nothing of the page itself. */
  unfinished?: boolean
  /** Deterministic facts of the capture; absent on older uploads. */
  signals?: PageSignals | null
}

export interface PairPage {
  path: string
  /** The merge-base's capture of this page; null when the base was not captured. */
  base: PairSide | null
  /** The fix head's capture of this page; null when the head was not captured. */
  head: PairSide | null
  /** The page's own judge spread measured before (max gap between two judgments of one picture); null when never measured. */
  spread?: number | null
  /** The side-by-side judgments of this head (ADR 0122); null or absent when none were asked. */
  pairwise?: PairwiseRecord | null
}

export type NotCheckedWhy = 'no_base' | 'no_head' | 'unscored' | 'broken' | 'loading' | 'sign_in' | 'confirming' | 'noisy' | 'comparing' | 'side_by_side_failed' | 'side_by_side_disagrees' | 'side_by_side_timed_out'

export interface PairResult {
  verdict: 'ship' | 'hold' | 'needs_you'
  /** Pages compared on both sides (unchanged pictures included). */
  compared: number
  /** Compared pages whose picture changed. */
  changed: number
  /** The largest confirmed drop, or the page that stopped loading. */
  worst: { path: string; before: number | null; after: number | null; drop: number | null; stoppedLoading: boolean; belowFloor?: boolean; signals?: string[] } | null
  /** Every page that got worse and why, the lead one first (30 at most). Absent when none did. */
  worse?: Array<{ path: string; why: string }>
  notChecked: Array<{ path: string; why: NotCheckedWhy; spread?: number }>
  /** Pages that fell past the threshold on one judgment: the worker asks the judge once more on both sides. */
  needsConfirm: string[]
  /** With `pairwise`: confirmed drops still waiting for their side-by-side look (screen-pairwise-db.ts asks it). */
  needsPairwise: string[]
  /** The fix row's line. */
  line: string
  /** The panel's sentence: the drop against the noise, and what was not checked and why. */
  detail: string
  /** The links that only got new words, as `detail` says it (ADR 0152): shown on a pass too. Absent when none did. */
  renamed?: string
}

/** The middle judgment (the mean of the two middle ones for an even count): one wild judgment cannot move it far. */
export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}
const range = (xs: readonly number[]): number => (xs.length < 2 ? 0 : Math.max(...xs) - Math.min(...xs))

/** A side that lists this many different errors may have dropped one (mushi-ux MAX_ERROR_TEXTS). */
const ERROR_TEXTS_FULL = 20

/**
 * Pure: the errors the head has and the base does not. By their words when both
 * captures kept them (numbers aside: ports, line numbers and ids differ on every
 * load), else by the count. The same error printed once more is not a new error.
 */
function newConsoleErrors(base: PageSignals, head: PageSignals): { count: number; first: string | null } {
  if (base.errorTexts && head.errorTexts && base.errorTexts.length < ERROR_TEXTS_FULL) {
    // A number the server's scrub took for a phone number on one side counts as a number too.
    const plain = (t: string) => t.replace(/\[REDACTED_[A-Z0-9_]+\]|[0-9a-f]*\d[0-9a-f]*/gi, '#')
    const known = new Set(base.errorTexts.map(plain))
    const fresh = head.errorTexts.filter((t) => !known.has(plain(t)))
    return { count: fresh.length, first: fresh[0] ?? null }
  }
  return { count: Math.max(0, head.consoleErrors - base.consoleErrors), first: null }
}

/**
 * Pure: the base's buttons and links the head does not show, and the links among them that only got
 * new words (ADR 0152): every address the old words led to is still there under a name that address
 * did not have. One new name accounts for one old one. A button has no address, so it is gone.
 */
function goneControls(base: PageSignals, head: PageSignals): { gone: string[]; renamed: Array<{ from: string; to: string[] }> } {
  const missing = base.controls.filter((c) => c.trim() && !head.controls.includes(c))
  if (missing.length === 0 || !base.links || !head.links) return { gone: missing, renamed: [] }
  const baseLinks = base.links
  const newNames = new Map<string, string[]>()
  for (const l of head.links) {
    if (!baseLinks.some((b) => b.to === l.to && b.label === l.label)) newNames.set(l.to, [...(newNames.get(l.to) ?? []), l.label])
  }
  const gone: string[] = []
  const renamed: Array<{ from: string; to: string[] }> = []
  for (const from of missing) {
    const addresses = [...new Set(baseLinks.filter((l) => l.label === from).map((l) => l.to))]
    if (addresses.length > 0 && addresses.every((a) => newNames.get(a)?.length)) renamed.push({ from, to: [...new Set(addresses.map((a) => newNames.get(a)!.shift()!))] })
    else gone.push(from)
  }
  return { gone, renamed }
}

/** How many renamed links the note names; the rest are counted. */
const MAX_NAMED_RENAMED = 3

/** Pure: "Renamed link on /guide, same address: "New year" is now "Year-end money"." Empty when none was renamed. */
function renamedNote(pages: ReadonlyArray<{ path: string; from: string; to: string[] }>): string {
  if (pages.length === 0) return ''
  const quote = (t: string) => `"${t.slice(0, 40)}"`
  const paths = [...new Set(pages.map((p) => p.path))]
  const where = paths.length === 1 ? `on ${paths[0]}` : `on ${paths.length} pages`
  const named = pages.slice(0, MAX_NAMED_RENAMED).map((p) => `${quote(p.from)} is now ${p.to.slice(0, 2).map(quote).join(' and ')}`)
  const rest = pages.length - named.length
  return `Renamed ${pages.length === 1 ? 'link' : 'links'} ${where}, same address: ${named.join(', ')}${rest > 0 ? `, and ${rest} more` : ''}.`
}

/** Pure: what got worse on the head without asking the judge. Plain words, empty when nothing did. */
export function signalRegressions(base: PageSignals | null | undefined, head: PageSignals | null | undefined): string[] {
  if (!base || !head) return []
  const out: string[] = []
  if (head.overflowX && !base.overflowX) out.push('it scrolls sideways now')
  const errors = newConsoleErrors(base, head)
  if (errors.count > 0) out.push(`${errors.count} more console ${errors.count === 1 ? 'error' : 'errors'}${errors.first ? ` ("${errors.first.slice(0, 120)}")` : ''}`)
  if (head.axeSerious > base.axeSerious) {
    const fresh = head.axeRules.filter((r) => !base.axeRules.includes(r))
    out.push(`${head.axeSerious - base.axeSerious} more serious accessibility ${head.axeSerious - base.axeSerious === 1 ? 'problem' : 'problems'}${fresh.length ? ` (${fresh.slice(0, 3).join(', ')})` : ''}`)
  }
  const { gone } = goneControls(base, head)
  if (gone.length > 0) out.push(`${gone.length === 1 ? 'a button or link is' : `${gone.length} buttons or links are`} gone (${gone.slice(0, 3).map((c) => `"${c.slice(0, 40)}"`).join(', ')})`)
  return out
}

/** 7, 6.5: one decimal only when needed. */
export function fmtScore(n: number): string {
  const r = Math.round(n * 10) / 10
  return Number.isInteger(r) ? String(r) : r.toFixed(1)
}

const WHY_WORDS: Record<NotCheckedWhy, (one: boolean) => string> = {
  no_base: () => 'no base capture',
  no_head: () => 'no capture of the fix',
  unscored: () => 'not scored yet',
  broken: () => 'did not load without secrets',
  loading: () => 'had not finished loading on the main version',
  sign_in: (one) => (one ? 'needs a sign-in' : 'need a sign-in'),
  confirming: (one) => (one ? 'drop waits for a second look' : 'drops wait for a second look'),
  noisy: (one) => (one ? 'is not conclusive (its score varies too much)' : 'are not conclusive (their scores vary too much)'),
  comparing: (one) => (one ? 'drop waits for a side-by-side look' : 'drops wait for a side-by-side look'),
  side_by_side_failed: (one) => (one ? 'could not be compared side by side' : 'could not be compared side by side'),
  side_by_side_timed_out: (one) => (one ? 'was not compared side by side in time' : 'were not compared side by side in time'),
  side_by_side_disagrees: (one) => (one ? 'is not conclusive (side by side, the old screen did not win)' : 'are not conclusive (side by side, the old screen did not win)'),
}

/** "2 need a sign-in, 1 did not load without secrets": the not-checked pages by reason, biggest first. */
export function notCheckedSummary(items: ReadonlyArray<{ why: NotCheckedWhy }>): string {
  const counts = new Map<NotCheckedWhy, number>()
  for (const i of items) counts.set(i.why, (counts.get(i.why) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1]).map(([why, n]) => `${n} ${WHY_WORDS[why](n === 1)}`).join(', ')
}

/** How many worse pages a hold names after the first; the rest are counted. */
const MAX_NAMED_WORSE = 5

export function pairVerdict(
  pages: readonly PairPage[],
  /** pairwiseTimedOut: a look still missing is no longer awaited (side_by_side_timed_out, a person decides). */
  opts: { scoreDrop?: number; floor?: number; pairwise?: boolean; pairwiseTimedOut?: boolean } = {},
): PairResult {
  const threshold = opts.scoreDrop ?? DEFAULT_SCREEN_DROP
  // 0 or unset: no floor (a fix's gate before ADR 0116 passed none).
  const floor = opts.floor ?? 0
  const notChecked: PairResult['notChecked'] = []
  const needsConfirm: string[] = []
  const needsPairwise: string[] = []
  const drops: Array<{ path: string; before: number; after: number; drop: number; belowFloor: boolean }> = []
  const stopped: string[] = []
  const flagged: Array<{ path: string; signals: string[] }> = []
  const renamed: Array<{ path: string; from: string; to: string[] }> = []
  let compared = 0
  let changed = 0

  for (const p of pages) {
    if (!p.base) { notChecked.push({ path: p.path, why: 'no_base' }); continue }
    if (!p.head) { notChecked.push({ path: p.path, why: 'no_head' }); continue }
    if (p.base.signInNeeded || p.head.signInNeeded) { notChecked.push({ path: p.path, why: 'sign_in' }); continue }
    // The base itself did not load (most often: the sandbox has no secrets): nothing to compare against.
    if (p.base.broken) { notChecked.push({ path: p.path, why: 'broken' }); continue }
    // It loaded before the fix and not after: worse, whatever the scores say.
    if (p.head.broken) { stopped.push(p.path); compared++; changed++; continue }
    // The base picture shows only the menu, so everything the head shows would read as "new" or "gone"
    // (glot.it /literacy, 2026-12-22: "8 buttons gone" was the menu a loaded lesson hides). Never a pass either.
    if (p.base.unfinished) { notChecked.push({ path: p.path, why: 'loading' }); continue }
    // Measured, not judged: these count whatever the scores say.
    const signals = signalRegressions(p.base.signals, p.head.signals)
    if (p.base.signals && p.head.signals) renamed.push(...goneControls(p.base.signals, p.head.signals).renamed.map((r) => ({ path: p.path, ...r })))
    if (signals.length > 0) { flagged.push({ path: p.path, signals }); compared++; changed++; continue }
    const sameShot = !!p.base.shotHash && p.base.shotHash === p.head.shotHash
    if (sameShot) { compared++; continue }
    if (p.base.judgments.length === 0 || p.head.judgments.length === 0) { notChecked.push({ path: p.path, why: 'unscored' }); continue }
    compared++
    changed++
    const before = median(p.base.judgments)
    const after = median(p.head.judgments)
    const drop = before - after
    const confirmed = p.base.judgments.length >= 2 && p.head.judgments.length >= 2
    // The page's own spread: this run's repeat judgments and any measured before.
    const spread = Math.max(p.spread ?? 0, range(p.base.judgments), range(p.head.judgments))
    const belowFloor = floor > 0 && before >= floor && after < floor && drop > FLOOR_MARGIN
    const pastLine = drop >= threshold || belowFloor
    // Not conclusive: a drop past the line but inside the page's spread, or any drop on a page that swings
    // by the hold line or more (a small fall there may hide a real one).
    if (drop > 0 && ((pastLine && confirmed && drop <= spread) || (!pastLine && spread >= threshold))) {
      // The judge cannot tell a drop this size from its own swing on this page: never a pass.
      compared--
      changed--
      notChecked.push({ path: p.path, why: 'noisy', spread })
      continue
    }
    if (!pastLine) continue
    if (confirmed && opts.pairwise) {
      // ADR 0122: a judge drop holds only when the side-by-side look agrees; never a pass otherwise.
      const outcome = pairwiseOutcome(p.pairwise)
      if (outcome !== 'base') {
        compared--
        changed--
        const late = outcome === 'pending' && !!opts.pairwiseTimedOut
        if (outcome === 'pending' && !late) needsPairwise.push(p.path)
        notChecked.push({ path: p.path, why: late ? 'side_by_side_timed_out' : outcome === 'pending' ? 'comparing' : outcome === 'failed' ? 'side_by_side_failed' : 'side_by_side_disagrees' })
        continue
      }
    }
    if (confirmed) drops.push({ path: p.path, before, after, drop, belowFloor: belowFloor && drop < threshold })
    else {
      // One judgment can be noise: ask again before holding anyone's fix.
      compared--
      changed--
      needsConfirm.push(p.path)
      notChecked.push({ path: p.path, why: 'confirming' })
    }
  }

  drops.sort((a, b) => b.drop - a.drop)
  const total = pages.length
  // A note, never a hold: last, so a cut-off detail keeps what holds.
  const renamedText = renamedNote(renamed)
  const renamedPart = renamedText ? { renamed: renamedText } : {}
  const notCheckedText = notChecked.length ? `${notChecked.length} not checked: ${notCheckedSummary(notChecked)}.` : ''

  if (stopped.length > 0 || flagged.length > 0 || drops.length > 0) {
    const worst = stopped.length > 0
      ? { path: stopped[0]!, before: null, after: null, drop: null, stoppedLoading: true }
      : flagged.length > 0
        ? { path: flagged[0]!.path, before: null, after: null, drop: null, stoppedLoading: false, signals: flagged[0]!.signals }
        : { path: drops[0]!.path, before: drops[0]!.before, after: drops[0]!.after, drop: drops[0]!.drop, stoppedLoading: false, belowFloor: drops[0]!.belowFloor }
    const line = worst.stoppedLoading
      ? `Screens: ${worst.path} no longer loads (held)`
      : worst.signals
        ? `Screens: ${worst.path} got worse: ${worst.signals[0]} (held)`
        : `Screens: ${fmtScore(worst.before!)} → ${fmtScore(worst.after!)} on ${worst.path}${worst.belowFloor ? `, below the floor of ${floor}` : ''} (held)`
    // Every page that got worse, in the order `worst` was picked from; the first one is the lead.
    const others = [
      ...stopped.map((path) => `${path} (no longer loads)`),
      ...flagged.map((f) => `${f.path} (${f.signals.join('; ')})`),
      ...drops.map((d) => `${d.path} (${fmtScore(d.before)} → ${fmtScore(d.after)})`),
    ].slice(1)
    const worse = [
      ...stopped.map((path) => ({ path, why: 'It loaded before the change and does not load with it' })),
      ...flagged.map((f) => ({ path: f.path, why: f.signals.join('; ').slice(0, 300) })),
      ...drops.map((d) => ({
        path: d.path,
        why: `The score fell from ${fmtScore(d.before)} to ${fmtScore(d.after)} of 10${d.belowFloor ? `, below this app's floor of ${floor}` : ''}${opts.pairwise ? ', and side by side the old screen won' : ''}`,
      })),
    ].slice(0, 30)
    const unnamed = others.length - MAX_NAMED_WORSE
    const alsoWorse = others.length === 0
      ? ''
      : `Also worse: ${others.slice(0, MAX_NAMED_WORSE).join(', ')}${unnamed > 0 ? `, and ${unnamed} more` : ''}.`
    const lead = worst.stoppedLoading
      ? `${worst.path} loaded before this change and does not load with it.`
      : worst.signals
        ? `On ${worst.path}, measured without the judge: ${worst.signals.join('; ')}.`
        : worst.belowFloor
        ? `${worst.path} fell from ${fmtScore(worst.before!)} to ${fmtScore(worst.after!)}, below this app's floor of ${floor}, on two judgments of each side (noise ±${JUDGE_NOISE}).`
        : `${worst.path} fell ${fmtScore(worst.drop!)} on two judgments of each side (noise ±${JUDGE_NOISE}; the hold line is ${threshold})${opts.pairwise ? ', and side by side the old screen won' : ''}.`
    return {
      verdict: 'hold',
      compared,
      changed,
      worst,
      worse,
      notChecked,
      needsConfirm,
      needsPairwise,
      line,
      detail: [lead, alsoWorse, notCheckedText, renamedText].filter(Boolean).join(' '),
      ...renamedPart,
    }
  }

  if (total === 0 || notChecked.length > 0) {
    const line = total === 0
      ? 'Screens: not checked (no page was captured)'
      : needsConfirm.length > 0 && needsConfirm.length === notChecked.length
        ? `Screens: a drop on ${needsConfirm[0]} waits for a second look`
        : needsPairwise.length > 0 && needsPairwise.length === notChecked.length
        ? `Screens: a drop on ${needsPairwise[0]} waits for a side-by-side look`
        : notChecked.every((n) => n.why === 'noisy')
          ? `Screens: not conclusive on ${notChecked[0]!.path} (the score varies by ±${fmtScore(notChecked[0]!.spread ?? 0)} there)`
          : `Screens: not checked on ${notChecked.length} of ${total} ${total === 1 ? 'page' : 'pages'}`
    return {
      verdict: 'needs_you',
      compared,
      changed,
      worst: null,
      notChecked,
      needsConfirm,
      needsPairwise,
      line,
      detail: total === 0
        ? 'No page of this fix was captured, so a person looks before it ships.'
        : `${compared} of ${total} compared, none worse. ${notCheckedText} A page Mushi Mushi could not compare is never a pass.${renamedText ? ` ${renamedText}` : ''}`,
      ...renamedPart,
    }
  }

  return {
    verdict: 'ship',
    compared,
    changed,
    worst: null,
    notChecked,
    needsConfirm,
    needsPairwise,
    line: `Screens: ${compared} ${compared === 1 ? 'page' : 'pages'}, none worse`,
    detail: [
      changed === 0
        ? 'No captured page changed its picture.'
        : `${changed} changed ${changed === 1 ? 'page' : 'pages'} kept their score within the hold line of ${threshold} (noise ±${JUDGE_NOISE}).`,
      renamedText,
    ].filter(Boolean).join(' '),
    ...renamedPart,
  }
}
