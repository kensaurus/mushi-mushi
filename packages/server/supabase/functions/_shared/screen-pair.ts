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
 *            - a page Mushi could not compare (no base, not scored, needs a
 *              sign-in or secrets the sandbox does not have) is Not checked,
 *              which is never a pass.
 *
 * Pure: no I/O. Vitest imports it directly.
 */

/** Mean |Δ| when the same build is judged twice (0.48 and 0.61 on live data, 2026-12-04). Shown beside a result. */
export const JUDGE_NOISE = 0.5
/** A changed page must fall at least this far, on two judgments, to hold the fix. Above the noise's p90 (1.7). */
export const DEFAULT_SCREEN_DROP = 2
/** ADR 0116: a changed page that falls below this score (from at or above it) holds, if it fell by more than FLOOR_MARGIN. */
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
  /** The page sits behind a sign-in the capture did not have. */
  signInNeeded: boolean
}

export interface PairPage {
  path: string
  /** The merge-base's capture of this page; null when the base was not captured. */
  base: PairSide | null
  /** The fix head's capture of this page; null when the head was not captured. */
  head: PairSide | null
}

export type NotCheckedWhy = 'no_base' | 'no_head' | 'unscored' | 'broken' | 'sign_in' | 'confirming'

export interface PairResult {
  verdict: 'ship' | 'hold' | 'needs_you'
  /** Pages compared on both sides (unchanged pictures included). */
  compared: number
  /** Compared pages whose picture changed. */
  changed: number
  /** The largest confirmed drop, or the page that stopped loading. */
  worst: { path: string; before: number | null; after: number | null; drop: number | null; stoppedLoading: boolean; belowFloor?: boolean } | null
  notChecked: Array<{ path: string; why: NotCheckedWhy }>
  /** Pages that fell past the threshold on one judgment: the worker asks the judge once more on both sides. */
  needsConfirm: string[]
  /** The fix row's line. */
  line: string
  /** The panel's sentence: the drop against the noise, and what was not checked and why. */
  detail: string
}

const mean = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0) / xs.length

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
  sign_in: (one) => (one ? 'needs a sign-in' : 'need a sign-in'),
  confirming: (one) => (one ? 'drop waits for a second look' : 'drops wait for a second look'),
}

/** "2 need a sign-in, 1 did not load without secrets": the not-checked pages by reason, biggest first. */
export function notCheckedSummary(items: ReadonlyArray<{ why: NotCheckedWhy }>): string {
  const counts = new Map<NotCheckedWhy, number>()
  for (const i of items) counts.set(i.why, (counts.get(i.why) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1]).map(([why, n]) => `${n} ${WHY_WORDS[why](n === 1)}`).join(', ')
}

export function pairVerdict(pages: readonly PairPage[], opts: { scoreDrop?: number; floor?: number } = {}): PairResult {
  const threshold = opts.scoreDrop ?? DEFAULT_SCREEN_DROP
  // 0 or unset: no floor (a fix's gate before ADR 0116 passed none).
  const floor = opts.floor ?? 0
  const notChecked: PairResult['notChecked'] = []
  const needsConfirm: string[] = []
  const drops: Array<{ path: string; before: number; after: number; drop: number; belowFloor: boolean }> = []
  const stopped: string[] = []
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
    const sameShot = !!p.base.shotHash && p.base.shotHash === p.head.shotHash
    if (sameShot) { compared++; continue }
    if (p.base.judgments.length === 0 || p.head.judgments.length === 0) { notChecked.push({ path: p.path, why: 'unscored' }); continue }
    compared++
    changed++
    const before = mean(p.base.judgments)
    const after = mean(p.head.judgments)
    const drop = before - after
    const belowFloor = floor > 0 && before >= floor && after < floor && drop > FLOOR_MARGIN
    if (drop < threshold && !belowFloor) continue
    if (p.base.judgments.length >= 2 && p.head.judgments.length >= 2) drops.push({ path: p.path, before, after, drop, belowFloor: belowFloor && drop < threshold })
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
  const notCheckedText = notChecked.length ? `${notChecked.length} not checked: ${notCheckedSummary(notChecked)}.` : ''

  if (stopped.length > 0 || drops.length > 0) {
    const worst = stopped.length > 0
      ? { path: stopped[0]!, before: null, after: null, drop: null, stoppedLoading: true }
      : { path: drops[0]!.path, before: drops[0]!.before, after: drops[0]!.after, drop: drops[0]!.drop, stoppedLoading: false, belowFloor: drops[0]!.belowFloor }
    const line = worst.stoppedLoading
      ? `Screens: ${worst.path} no longer loads (held)`
      : `Screens: ${fmtScore(worst.before!)} → ${fmtScore(worst.after!)} on ${worst.path}${worst.belowFloor ? `, below the floor of ${floor}` : ''} (held)`
    const worse = stopped.length + drops.length
    const lead = worst.stoppedLoading
      ? `${worst.path} loaded before this change and does not load with it.`
      : worst.belowFloor
        ? `${worst.path} fell from ${fmtScore(worst.before!)} to ${fmtScore(worst.after!)}, below this app's floor of ${floor}, on two judgments of each side (noise ±${JUDGE_NOISE}).`
        : `${worst.path} fell ${fmtScore(worst.drop!)} on two judgments of each side (noise ±${JUDGE_NOISE}; the hold line is ${threshold}).`
    return {
      verdict: 'hold',
      compared,
      changed,
      worst,
      notChecked,
      needsConfirm,
      line,
      detail: [lead, worse > 1 ? `${worse - 1} more ${worse === 2 ? 'page' : 'pages'} got worse.` : '', notCheckedText].filter(Boolean).join(' '),
    }
  }

  if (total === 0 || notChecked.length > 0) {
    const line = total === 0
      ? 'Screens: not checked (no page was captured)'
      : needsConfirm.length > 0 && needsConfirm.length === notChecked.length
        ? `Screens: a drop on ${needsConfirm[0]} waits for a second look`
        : `Screens: not checked on ${notChecked.length} of ${total} ${total === 1 ? 'page' : 'pages'}`
    return {
      verdict: 'needs_you',
      compared,
      changed,
      worst: null,
      notChecked,
      needsConfirm,
      line,
      detail: total === 0
        ? 'No page of this fix was captured, so a person looks before it ships.'
        : `${compared} of ${total} compared, none worse. ${notCheckedText} A page Mushi could not compare is never a pass.`,
    }
  }

  return {
    verdict: 'ship',
    compared,
    changed,
    worst: null,
    notChecked,
    needsConfirm,
    line: `Screens: ${compared} ${compared === 1 ? 'page' : 'pages'}, none worse`,
    detail: changed === 0
      ? 'No captured page changed its picture.'
      : `${changed} changed ${changed === 1 ? 'page' : 'pages'} kept their score within the hold line of ${threshold} (noise ±${JUDGE_NOISE}).`,
  }
}
