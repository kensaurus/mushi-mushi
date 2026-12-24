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
 *          - behind the operators' feature pairwise_screen_hold (ADR 0122), a
 *            confirmed drop past the hold line holds only when the judge,
 *            shown both screens side by side 3 times with the order
 *            swapped, prefers the old one at least twice; else it is Not
 *            conclusive (screen-pairwise.ts).
 *
 * Pure: no I/O. Vitest imports it directly.
 */

import { compareLoads, goneControls, type PageSignals, type Uncomparable } from './screen-loads.ts'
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

export interface PairSide {
  /** The judge's scores for this page (0-10, higher is better); a second one confirms a drop. */
  judgments: readonly number[]
  /** The settled screenshot's perceptual hash; equal on both sides means the picture did not change. */
  shotHash: string | null
  /** The page did not load: an error page, a blank page or a failed navigation. */
  broken: boolean
  /** The app has no page at this address: it showed its not-found page (`broken` too). */
  notFound?: boolean
  /** The page sits behind a sign-in the capture did not have. */
  signInNeeded: boolean
  /** The picture was taken while the page still loaded: it shows the app's menu and nothing of the page itself. */
  unfinished?: boolean
  /** Deterministic facts of the capture; absent on older uploads. */
  signals?: PageSignals | null
  /** One of its loads still changed when the capture stopped waiting. */
  neverSettled?: boolean
  /** Both of its loads ended with the page still showing that it loads. */
  hangs?: boolean
  /** The page's second load, or why there is none; absent when the capture loads a page once (older CLI). */
  second?: { signals: PageSignals | null; broken: boolean; notFound?: boolean } | { missing: 'failed' | 'time' }
}

export interface PairPage {
  path: string
  /** The merge-base's capture of this page; null when the base was not captured. */
  base: PairSide | null
  /** The fix head's capture of this page; null when the head was not captured. */
  head: PairSide | null
  /** The page's own judge spread measured before (max gap between two judgments of one picture); null when never measured. */
  spread?: number | null
  /** A phone app's screen, never opened: the app's folder, and whether the change touches it. No side is captured. */
  leftOut?: { app: string; changed: boolean }
  /** The side-by-side judgments of this head (ADR 0122); null or absent when none were asked. */
  pairwise?: PairwiseRecord | null
}

export type NotCheckedWhy = 'no_base' | 'no_head' | 'new_page' | 'unscored' | 'broken' | 'loading' | 'sign_in' | 'confirming' | 'noisy' | 'comparing' | 'side_by_side_failed' | 'side_by_side_disagrees' | 'side_by_side_timed_out' | Uncomparable

export interface PairResult {
  verdict: 'ship' | 'hold' | 'needs_you'
  /** Pages compared on both sides (unchanged pictures included). */
  compared: number
  /** Compared pages whose picture changed. */
  changed: number
  /** The largest confirmed drop, or the page that stopped loading. */
  worst: { path: string; before: number | null; after: number | null; drop: number | null; stoppedLoading: boolean; notFound?: boolean; belowFloor?: boolean; signals?: string[] } | null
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
  /** What a reader should know and nothing holds on, as `detail` says it, shown on a pass too: links with new words (ADR 0152), addresses left out. */
  renamed?: string
}

/** The middle judgment (the mean of the two middle ones for an even count): one wild judgment cannot move it far. */
export function median(xs: readonly number[]): number {
  const s = [...xs].sort((a, b) => a - b)
  const m = s.length >> 1
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2
}
const range = (xs: readonly number[]): number => (xs.length < 2 ? 0 : Math.max(...xs) - Math.min(...xs))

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

/** Pure: "Left out: 6 addresses of the phone app in apps/mobile, the web app does not have them." Empty when none was. */
function leftOutNote(pages: readonly PairPage[]): string {
  if (pages.length === 0) return ''
  const one = pages.length === 1
  const app = pages[0]!.leftOut!.app
  return `Left out: ${pages.length} ${one ? 'address' : 'addresses'} of the phone app${app ? ` in ${app}` : ''}, because the web app does not have ${one ? 'it' : 'them'}.`
}

/** 7, 6.5: one decimal only when needed. */
export function fmtScore(n: number): string {
  const r = Math.round(n * 10) / 10
  return Number.isInteger(r) ? String(r) : r.toFixed(1)
}

const WHY_WORDS: Record<NotCheckedWhy, (one: boolean) => string> = {
  no_base: () => 'no base capture',
  no_head: () => 'no capture of the fix',
  new_page: (one) => (one ? 'is new with this change' : 'are new with this change'),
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
  still_loading: (one) => (one ? 'was still loading after 15 s' : 'were still loading after 15 s'),
  loads_differ: () => 'looked different from one load to the next',
  second_failed: () => 'failed on the second load',
  time_up: (one) => (one ? 'had no time left for its second load' : 'had no time left for their second load'),
  errors_unnamed: () => 'had more console errors, but the capture kept no words for them',
  not_found: (one) => (one ? "doesn't exist in the web app" : "don't exist in the web app"),
}

/** The pages whose difference is nobody's fault yet: neither worse nor fine (screen-loads.ts). */
const UNCOMPARABLE: ReadonlySet<NotCheckedWhy> = new Set<NotCheckedWhy>(['still_loading', 'loads_differ', 'second_failed', 'time_up', 'errors_unnamed', 'not_found'])

/** How many of these pages the sentence names for each reason; the rest are counted. */
const MAX_NAMED_UNCOMPARABLE = 4

/**
 * Pure: "Could not be compared: /words was still loading after 15 s; /a, /b looked different from one load to
 * the next. Each page was loaded twice on each side. Run it again, or look at the two pictures." Empty without such a page.
 */
function uncomparableText(items: ReadonlyArray<{ path: string; why: NotCheckedWhy }>, twice: boolean): string {
  if (items.length === 0) return ''
  const by = new Map<NotCheckedWhy, string[]>()
  for (const i of items) by.set(i.why, [...(by.get(i.why) ?? []), i.path])
  const parts = [...by].sort((a, b) => b[1].length - a[1].length).map(([why, paths]) => {
    const more = paths.length - MAX_NAMED_UNCOMPARABLE
    return `${paths.slice(0, MAX_NAMED_UNCOMPARABLE).join(', ')}${more > 0 ? ` and ${more} more` : ''} ${WHY_WORDS[why](paths.length === 1)}`
  })
  // Another run finds no page there either.
  if (items.every((i) => i.why === 'not_found')) return `Could not be compared: ${parts.join('; ')}.`
  return `Could not be compared: ${parts.join('; ')}. ${twice ? 'Pages are loaded twice on each side.' : 'Each page was loaded once on each side.'} Run it again, or look at the two pictures.`
}

/** The loads of one side that were measured. */
const loadsOf = (s: PairSide): PageSignals[] => [s.signals, s.second && 'signals' in s.second ? s.second.signals : null].filter((x): x is PageSignals => !!x)

/** "2 need a sign-in, 1 did not load without secrets": the not-checked pages by reason, biggest first. */
export function notCheckedSummary(items: ReadonlyArray<{ why: NotCheckedWhy }>): string {
  const counts = new Map<NotCheckedWhy, number>()
  for (const i of items) counts.set(i.why, (counts.get(i.why) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1]).map(([why, n]) => `${n} ${WHY_WORDS[why](n === 1)}`).join(', ')
}

/** How many worse pages a hold names after the first; the rest are counted. */
const MAX_NAMED_WORSE = 5

/** How far a page's median judgment fell from base to head, and whether that is past the hold line. */
function fallOf(base: readonly number[], head: readonly number[], threshold: number, floor: number): { before: number; after: number; drop: number; belowFloor: boolean; pastLine: boolean } {
  const before = median(base)
  const after = median(head)
  const drop = before - after
  const belowFloor = floor > 0 && before >= floor && after < floor && drop > FLOOR_MARGIN
  return { before, after, drop, belowFloor, pastLine: drop >= threshold || belowFloor }
}

/**
 * Pure: could this page need a side-by-side look (pairVerdict's needsPairwise)? Only its scores are read, so
 * a yes still goes through pairVerdict; a no is final: without a confirmed fall past the line it never asks one.
 */
export function mayNeedPairwise(base: readonly number[], head: readonly number[], opts: { scoreDrop?: number; floor?: number }): boolean {
  return base.length >= 2 && head.length >= 2 && fallOf(base, head, opts.scoreDrop ?? DEFAULT_SCREEN_DROP, opts.floor ?? 0).pastLine
}

export function pairVerdict(
  all: readonly PairPage[],
  /** pairwiseTimedOut: a look still missing is no longer awaited (side_by_side_timed_out, a person decides). */
  opts: { scoreDrop?: number; floor?: number; pairwise?: boolean; pairwiseTimedOut?: boolean } = {},
): PairResult {
  const leftOut = all.filter((p) => p.leftOut)
  const pages = all.filter((p) => !p.leftOut)
  const threshold = opts.scoreDrop ?? DEFAULT_SCREEN_DROP
  // 0 or unset: no floor (a fix's gate before ADR 0116 passed none).
  const floor = opts.floor ?? 0
  const notChecked: PairResult['notChecked'] = []
  const needsConfirm: string[] = []
  const needsPairwise: string[] = []
  const drops: Array<{ path: string; before: number; after: number; drop: number; belowFloor: boolean }> = []
  const stopped: Array<{ path: string; notFound: boolean }> = []
  const flagged: Array<{ path: string; signals: string[] }> = []
  const renamed: Array<{ path: string; from: string; to: string[] }> = []
  let compared = 0
  let changed = 0

  for (const p of pages) {
    if (!p.base) { notChecked.push({ path: p.path, why: 'no_base' }); continue }
    if (!p.head) { notChecked.push({ path: p.path, why: 'no_head' }); continue }
    if (p.base.signInNeeded || p.head.signInNeeded) { notChecked.push({ path: p.path, why: 'sign_in' }); continue }
    const missing = [p.base, p.head].map((side) => (side.second && 'missing' in side.second ? side.second.missing : null))
    const missed: Uncomparable | null = missing.includes('failed') ? 'second_failed' : missing.includes('time') ? 'time_up' : null
    const brokenLoads = (side: PairSide) => [side.broken, ...(side.second && 'broken' in side.second ? [side.second.broken] : [])]
    const before = brokenLoads(p.base)
    const nowhere = (side: PairSide) => !!side.notFound && !(side.second && 'broken' in side.second && !side.second.notFound)
    if (nowhere(p.base) && nowhere(p.head)) { notChecked.push({ path: p.path, why: 'not_found' }); continue }
    if (nowhere(p.base) && !missed && !brokenLoads(p.head).some(Boolean)) { notChecked.push({ path: p.path, why: 'new_page' }); continue }
    // The base itself did not load (most often: the sandbox has no secrets): nothing to compare against.
    if (before.every(Boolean)) { notChecked.push({ path: p.path, why: 'broken' }); continue }
    if (missed) { notChecked.push({ path: p.path, why: missed }); continue }
    const after = brokenLoads(p.head)
    if (before.some(Boolean) || (after.some(Boolean) && !after.every(Boolean))) { notChecked.push({ path: p.path, why: 'loads_differ' }); continue }
    // It loaded before the fix and in no load after: worse, whatever the scores say.
    if (after.every(Boolean)) { stopped.push({ path: p.path, notFound: nowhere(p.head) }); compared++; changed++; continue }
    // The base picture shows only the menu, so everything the head shows would read as "new" or "gone"
    // (glot.it /literacy, 2026-12-22: "8 buttons gone" was the menu a loaded lesson hides). Never a pass either.
    if (p.base.unfinished) { notChecked.push({ path: p.path, why: 'loading' }); continue }
    const neverSettled = !!p.base.neverSettled || !!p.head.neverSettled
    // Measured, not judged: these count whatever the scores say.
    const [baseLoads, headLoads] = [loadsOf(p.base), loadsOf(p.head)]
    const found = compareLoads(baseLoads, headLoads)
    if (baseLoads.length > 0 && headLoads.length > 0) renamed.push(...goneControls(baseLoads, headLoads).renamed.map((r) => ({ path: p.path, ...r })))
    // It finished in both loads before and hangs in both after: the change did that. A slow page or one load says nothing.
    if (p.head.hangs && !p.base.neverSettled && baseLoads.length > 1) { flagged.push({ path: p.path, signals: ['it never finished loading'] }); compared++; changed++; continue }
    if (neverSettled && (found.worse.length > 0 || found.unsure)) { notChecked.push({ path: p.path, why: 'still_loading' }); continue }
    if (found.worse.length > 0) { flagged.push({ path: p.path, signals: found.worse }); compared++; changed++; continue }
    if (found.unsure) { notChecked.push({ path: p.path, why: found.unsure }); continue }
    const sameShot = !!p.base.shotHash && p.base.shotHash === p.head.shotHash
    if (sameShot) { compared++; continue }
    if (p.base.judgments.length === 0 || p.head.judgments.length === 0) { notChecked.push({ path: p.path, why: 'unscored' }); continue }
    compared++
    changed++
    const { before: scoreBefore, after: scoreAfter, drop, belowFloor, pastLine } = fallOf(p.base.judgments, p.head.judgments, threshold, floor)
    const confirmed = p.base.judgments.length >= 2 && p.head.judgments.length >= 2
    // The page's own spread: this run's repeat judgments and any measured before.
    const spread = Math.max(p.spread ?? 0, range(p.base.judgments), range(p.head.judgments))
    // The two pictures were taken at different moments of a page that still changed.
    if (pastLine && neverSettled) {
      compared--
      changed--
      notChecked.push({ path: p.path, why: 'still_loading' })
      continue
    }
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
    if (confirmed) drops.push({ path: p.path, before: scoreBefore, after: scoreAfter, drop, belowFloor: belowFloor && drop < threshold })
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
  const renamedText = [renamedNote(renamed), leftOutNote(leftOut)].filter(Boolean).join(' ')
  const renamedPart = renamedText ? { renamed: renamedText } : {}
  const unclear = notChecked.filter((n) => UNCOMPARABLE.has(n.why))
  const others = notChecked.filter((n) => !UNCOMPARABLE.has(n.why))
  const notCheckedText = [
    uncomparableText(unclear, pages.some((p) => p.base?.second || p.head?.second)),
    others.length ? `${others.length} not checked: ${notCheckedSummary(others)}.` : '',
  ].filter(Boolean).join(' ')

  if (stopped.length > 0 || flagged.length > 0 || drops.length > 0) {
    const worst: NonNullable<PairResult['worst']> = stopped.length > 0
      ? { path: stopped[0]!.path, before: null, after: null, drop: null, stoppedLoading: true, ...(stopped[0]!.notFound ? { notFound: true } : {}) }
      : flagged.length > 0
        ? { path: flagged[0]!.path, before: null, after: null, drop: null, stoppedLoading: false, signals: flagged[0]!.signals }
        : { path: drops[0]!.path, before: drops[0]!.before, after: drops[0]!.after, drop: drops[0]!.drop, stoppedLoading: false, belowFloor: drops[0]!.belowFloor }
    const line = worst.stoppedLoading
      ? `Screens: ${worst.path} ${worst.notFound ? 'now shows the not-found page' : 'no longer loads'} (held)`
      : worst.signals
        ? `Screens: ${worst.path} got worse: ${worst.signals[0]} (held)`
        : `Screens: ${fmtScore(worst.before!)} → ${fmtScore(worst.after!)} on ${worst.path}${worst.belowFloor ? `, below the floor of ${floor}` : ''} (held)`
    // Every page that got worse, in the order `worst` was picked from; the first one is the lead.
    const alsoNamed = [
      ...stopped.map((s) => `${s.path} (${s.notFound ? 'now shows the not-found page' : 'no longer loads'})`),
      ...flagged.map((f) => `${f.path} (${f.signals.join('; ')})`),
      ...drops.map((d) => `${d.path} (${fmtScore(d.before)} → ${fmtScore(d.after)})`),
    ].slice(1)
    const worse = [
      ...stopped.map((s) => ({ path: s.path, why: s.notFound ? 'It opened before the change and shows the not-found page with it' : 'It loaded before the change and does not load with it' })),
      ...flagged.map((f) => ({ path: f.path, why: f.signals.join('; ').slice(0, 300) })),
      ...drops.map((d) => ({
        path: d.path,
        why: `The score fell from ${fmtScore(d.before)} to ${fmtScore(d.after)} of 10${d.belowFloor ? `, below this app's floor of ${floor}` : ''}${opts.pairwise ? ', and side by side the old screen won' : ''}`,
      })),
    ].slice(0, 30)
    const unnamed = alsoNamed.length - MAX_NAMED_WORSE
    const alsoWorse = alsoNamed.length === 0
      ? ''
      : `Also worse: ${alsoNamed.slice(0, MAX_NAMED_WORSE).join(', ')}${unnamed > 0 ? `, and ${unnamed} more` : ''}.`
    const lead = worst.stoppedLoading
      ? worst.notFound ? `${worst.path} opened before this change and shows the not-found page with it.` : `${worst.path} loaded before this change and does not load with it.`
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
          : others.length === 0
            ? `Screens: ${unclear.length} of ${total} ${total === 1 ? 'page' : 'pages'} could not be compared`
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
        : `${compared === 0 ? `None of ${total} compared.` : `${compared} of ${total} compared, none worse.`} ${notCheckedText} A page Mushi Mushi could not compare is never a pass.${renamedText ? ` ${renamedText}` : ''}`,
      ...renamedPart,
    }
  }

  // The change touches the phone app, and none of its screens was opened: what was compared says nothing about them.
  if (leftOut.some((p) => p.leftOut!.changed)) {
    return {
      verdict: 'needs_you',
      compared,
      changed,
      worst: null,
      notChecked,
      needsConfirm,
      needsPairwise,
      line: 'Screens: the phone app was not checked',
      detail: `${compared} of ${total} web ${total === 1 ? 'page' : 'pages'} compared, none worse. This change touches the phone app, and its screens were not opened. ${renamedText}`,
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
