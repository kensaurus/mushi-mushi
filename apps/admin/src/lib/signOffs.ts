/**
 * FILE: apps/admin/src/lib/signOffs.ts
 * PURPOSE: Sign-offs (owner's North Star UI spec, 2026-12-14, §3.4, G9; N6 "people keep their
 *          judgement"): the held fixes that shipped with no person deciding, as one top-level page
 *          (/sign-offs, the list Fixes › Shipped past a hold used to be), a sidebar count and
 *          Home's lead line while a high-risk one is unread.
 *
 *          Data: GET /v1/admin/projects/:id/held-fixes (rows) and `?view=counts` (counts only),
 *          lib/heldFixes.ts and lib/heldCounts.ts. Who may decide, and how a decision counts, stay
 *          where they are (the server's refuseCaller and the person proof): nothing here changes
 *          them.
 */

import type { HeldCounts } from './heldCounts'
import type { HeldFixRow } from './heldFixes'

export const SIGN_OFFS_PATH = '/sign-offs'

/**
 * @internal Minutes to read one high-risk held fix's diff, from the fixed lookup of ADR 0124
 * (`_shared/expectation-contract.ts` BUCKET_WORDS): a high-risk change never gets "about 2
 * minutes", so its least is "about 10 minutes". A floor, said as one.
 */
export const HIGH_RISK_READ_MINUTES = 10

/** Where a row sits: what came back after shipping, then high risk, then the rest (spec §3.4). */
function rank(r: Pick<HeldFixRow, 'cameBack' | 'high'>): number {
  if (r.cameBack) return 0
  return r.high ? 1 : 2
}

/**
 * The list in reading order. The fix a link opened (`focus`) stays first; otherwise came back,
 * then high risk, then the rest, each keeping the server's order (a stable sort).
 */
export function signOffOrder<T extends Pick<HeldFixRow, 'attemptId' | 'cameBack' | 'high'>>(rows: readonly T[], focus: string | null = null): T[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const fa = a.r.attemptId === focus ? 0 : 1
      const fb = b.r.attemptId === focus ? 0 : 1
      return fa - fb || rank(a.r) - rank(b.r) || a.i - b.i
    })
    .map((x) => x.r)
}

/** "about 3 hours" for a number of minutes (whole hours past 90 minutes). */
function durationWords(minutes: number): string {
  if (minutes < 60) return `about ${minutes} minutes`
  if (minutes < 90) return 'about 1 hour'
  return `about ${Math.round(minutes / 60)} hours`
}

/** G9: how long the unread high-risk fixes take to read, and on what it rests. */
function highRiskReadTime(highUnread: number): string {
  return `${durationWords(highUnread * HIGH_RISK_READ_MINUTES)} at ${HIGH_RISK_READ_MINUTES} minutes or more each`
}

interface SignOffProgress {
  /** High-risk held fixes a person read since they shipped. */
  read: number
  high: number
  highUnread: number
  /** Not-read fixes that are not high risk. */
  otherUnread: number
  /** "0 of 17 high risk read". */
  line: string
  /** "about 3 hours at 10 minutes or more each", or null when none is left. */
  time: string | null
}

/** Progress over the high-risk ones (spec §3.4), from the counts the list and Home share. */
export function signOffProgress(c: HeldCounts): SignOffProgress {
  const read = Math.max(0, c.high - c.highUnreviewed)
  return {
    read,
    high: c.high,
    highUnread: c.highUnreviewed,
    otherUnread: Math.max(0, c.unreviewed - c.highUnreviewed),
    // `high` holds the unknown-risk ones too (heldCounts.ts): the line names both when there are any.
    line: `${read} of ${c.high} ${(c.riskUnknown ?? 0) > 0 ? 'high or unknown risk' : 'high risk'} read`,
    time: c.highUnreviewed > 0 ? highRiskReadTime(c.highUnreviewed) : null,
  }
}

/** Where Home's counts stand: asked and answered with counts, still out, failed, or not asked. */
export type SignOffCountsState =
  | { kind: 'not_asked' }
  | { kind: 'pending' }
  | { kind: 'failed' }
  | { kind: 'ready'; counts: HeldCounts }

/**
 * Home leads with Sign-offs while N6 is broken (spec §3.6 item 1): a high-risk held fix nobody
 * read. Only on counts that arrived, for someone who may decide, and never over an open setup
 * step (one "do this next" on the page).
 */
export function signOffHeroShown(s: SignOffCountsState, opts: { setupOpen: boolean }): boolean {
  return s.kind === 'ready' && s.counts.highUnreviewed > 0 && !opts.setupOpen
}

/**
 * The hero's headline: "17 high-risk fixes shipped past a hold, and nobody read the diff since".
 * A fix with no stored file list counts with the high-risk ones and is named apart (heldRiskWords,
 * r8 #2a), so one count is never said two ways.
 */
export function signOffHeadline(c: Pick<HeldCounts, 'highUnreviewed' | 'riskUnknownUnreviewed'>): string {
  const unknown = Math.min(c.highUnreviewed, c.riskUnknownUnreviewed ?? 0)
  const known = c.highUnreviewed - unknown
  const fixes = (n: number) => (n === 1 ? 'fix' : 'fixes')
  const what = [known > 0 ? `${known} high-risk ${fixes(known)}` : null, unknown > 0 ? `${unknown} ${fixes(unknown)} of unknown risk` : null].filter(Boolean).join(' and ')
  return `${what} shipped past a hold, and nobody read the diff since`
}

/** The hero's second line: how long those take, and what else waits. */
export function signOffDetail(c: HeldCounts): string {
  const p = signOffProgress(c)
  const parts = [p.time ? `Reading them takes ${p.time}` : null]
  if (p.otherUnread > 0) parts.push(`${p.otherUnread} more held ${p.otherUnread === 1 ? 'fix' : 'fixes'} to read later`)
  return parts.filter(Boolean).join(' · ')
}

/** The sidebar badge: held fixes nobody read since they shipped (null: no badge). */
export function signOffBadgeCount(s: SignOffCountsState): number | null {
  return s.kind === 'ready' && s.counts.unreviewed > 0 ? s.counts.unreviewed : null
}

/**
 * Where a `/fixes?view=holds` link goes now: /sign-offs with the `held` and `project` it carried
 * (the Mushi check's "Decide it here" link on GitHub). Null for any other Fixes link.
 */
export function signOffsRedirect(search: string): string | null {
  const params = new URLSearchParams(search)
  if (params.get('view') !== 'holds') return null
  const keep = new URLSearchParams()
  for (const key of ['project', 'held']) {
    const v = params.get(key)
    if (v) keep.set(key, v)
  }
  const q = keep.toString()
  return q ? `${SIGN_OFFS_PATH}?${q}` : SIGN_OFFS_PATH
}
