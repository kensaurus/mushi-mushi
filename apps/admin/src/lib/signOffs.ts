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
import type { HeldFinding, HeldFixRow } from './heldFixes'
import { REVIEW_TIME_WORDS, type ReviewTimeBucket } from './diffRead'

export const SIGN_OFFS_PATH = '/sign-offs'

/**
 * @internal Minutes to read one high-risk held fix's diff when it has no reading-time bucket, from the
 * fixed lookup of ADR 0124 (`_shared/expectation-contract.ts` BUCKET_WORDS): a high-risk change never
 * gets "about 2 minutes", so its least is "about 10 minutes". A floor, said as one.
 */
export const HIGH_RISK_READ_MINUTES = 10

/**
 * The least each bucket takes, in minutes (review r4 P1-4): "About 30 minutes" and "More than
 * 30 minutes" are both at least 30. The total is the sum of these, never one floor times the count.
 */
const BUCKET_LEAST_MINUTES: Readonly<Record<ReviewTimeBucket, number>> = { le2: 2, le10: 10, le30: 30, gt30: 30 }

/**
 * The least the unread high-risk rows take to read (r4 P1-4): each row's own bucket, else the
 * high-risk floor. Null when none is unread.
 */
function unreadHighRiskMinutes(rows: ReadonlyArray<Pick<HeldFixRow, 'high' | 'person' | 'readBucket'>>): number | null {
  const unread = rows.filter((r) => r.high && (r.person === null || r.person === 'acknowledged'))
  if (unread.length === 0) return null
  return unread.reduce((sum, r) => sum + (r.readBucket ? BUCKET_LEAST_MINUTES[r.readBucket] : HIGH_RISK_READ_MINUTES), 0)
}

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

/**
 * The pane lists at most this many things to look at in the diff (spec §3.4: "3 things").
 * @internal Exported for tests.
 */
export const LOOK_FOR_MAX = 3

const SEVERITY_ORDER: Record<HeldFinding['severity'], number> = { blocker: 0, major: 1, minor: 2 }

/** One thing to look at in a held fix's diff, and where. */
interface LookForItem {
  key: string
  /** The AI review's words for a finding (untrusted model output, shown as text), or ours for a risk file. */
  text: string
  /** "src/lib/auth/session.ts:12", or null when the finding names no file. */
  where: string | null
  source: 'finding' | 'risk_file'
}

/** `known: false`: the server sent no findings (an older server), which is not "nothing to look at". */
export type LookFor = { known: false } | { known: true; items: LookForItem[] }

/**
 * What to look at in the diff (spec §3.4): the AI review's findings, blocker first, then the high-risk
 * files no finding named, at most LOOK_FOR_MAX. Never padded: fewer exist, fewer are listed. A local
 * reading aid only; nothing here feeds a gate or a decision.
 */
export function signOffLookFor(row: Pick<HeldFixRow, 'findings' | 'highFiles'>): LookFor {
  if (!Array.isArray(row.findings)) return { known: false }
  const items: LookForItem[] = []
  const seen = new Set<string>()
  const named = new Set<string>()
  const findings = row.findings
    .map((f, i) => ({ f, i }))
    .sort((a, b) => SEVERITY_ORDER[a.f.severity] - SEVERITY_ORDER[b.f.severity] || a.i - b.i)
    .map((x) => x.f)
  for (const f of findings) {
    const issue = f.issue.trim()
    if (!issue) continue
    const where = f.file ? (f.line ? `${f.file}:${f.line}` : f.file) : null
    const key = `finding:${where ?? ''}:${issue}`
    if (seen.has(key)) continue
    seen.add(key)
    if (f.file) named.add(f.file)
    items.push({ key, text: issue, where, source: 'finding' })
  }
  for (const file of row.highFiles) {
    if (named.has(file)) continue
    named.add(file)
    items.push({ key: `risk:${file}`, text: 'What changed in this high-risk file', where: file, source: 'risk_file' })
  }
  return { known: true, items: items.slice(0, LOOK_FOR_MAX) }
}

/**
 * Why the AI review held it (spec §3.4), in one paragraph: the review's summary, then the question it
 * left to a person. The review's own words (untrusted model output): the page labels them and renders
 * them as text. Null when it stored neither.
 */
export function signOffWhy(row: Pick<HeldFixRow, 'reviewSummary' | 'needsHumanDecision'>): string | null {
  const summary = row.reviewSummary?.trim() || null
  const ask = row.needsHumanDecision?.trim() || null
  if (!summary && !ask) return null
  return [summary, ask ? `It leaves this to a person: ${ask}` : null].filter(Boolean).join(' ')
}

/** How long this fix's diff takes to read (G9), on what it rests, or why it is not known. */
export function signOffReadTime(row: Pick<HeldFixRow, 'readBucket' | 'readBasis'>): string {
  if (row.readBucket === undefined) return 'Reading time not sent by this server yet'
  if (row.readBucket === null) return 'Reading time not known: no file list was stored for this fix'
  const words = `${REVIEW_TIME_WORDS[row.readBucket]} to read`
  return row.readBasis === 'file_list' ? `${words}, from its file list` : words
}

/**
 * "at least 8½ hours" for a lower bound in minutes (r4 P1-4): a sum of lower bounds is said as one,
 * to the half hour below, never rounded up past what was summed.
 * @internal Exported for tests.
 */
export function atLeastWords(minutes: number): string {
  if (minutes < 60) return `at least ${minutes} minutes`
  const halves = Math.floor(minutes / 30) / 2
  const whole = Math.floor(halves)
  const words = halves === whole ? `${whole}` : whole === 0 ? '½' : `${whole}½`
  return `at least ${words} ${halves === 1 ? 'hour' : 'hours'}`
}

/** G9: how long the unread high-risk fixes take to read, from the count alone (no rows): the floor. */
function highRiskReadTime(highUnread: number): string {
  return `${atLeastWords(highUnread * HIGH_RISK_READ_MINUTES)}, at ${HIGH_RISK_READ_MINUTES} minutes or more each`
}

/** G9 with the rows (r4 P1-4): the sum of each unread high-risk fix's own reading time. */
export function highRiskReadTimeFromRows(rows: ReadonlyArray<Pick<HeldFixRow, 'high' | 'person' | 'readBucket'>>): string | null {
  const minutes = unreadHighRiskMinutes(rows)
  return minutes == null ? null : `${atLeastWords(minutes)}, adding up each fix's reading time`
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
  /** "at least 2½ hours, at 10 minutes or more each" (counts only), or null when none is left. */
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
  return s.kind === 'ready' && leadCount(s.counts) > 0 && !opts.setupOpen
}

/**
 * The unread held fixes Home leads with (r4 P1-5): unknown risk, or high risk in tier 1–2 (sign-in,
 * payments, the database, server functions, dependencies, deploy config). A check's own baseline
 * (tier 3) is listed, never the lead. An older server sends no tiers: every high-risk one leads.
 * @internal Exported for tests.
 */
export function leadCount(c: Pick<HeldCounts, 'highUnreviewed' | 'leadUnreviewed'>): number {
  return c.leadUnreviewed ?? c.highUnreviewed
}

/**
 * The hero's headline: "17 high-risk fixes shipped past a hold, and nobody read the diff since".
 * A fix with no stored file list counts with the high-risk ones and is named apart (heldRiskWords,
 * r8 #2a), so one count is never said two ways.
 */
export function signOffHeadline(c: Pick<HeldCounts, 'highUnreviewed' | 'riskUnknownUnreviewed' | 'leadUnreviewed'>): string {
  const lead = leadCount(c)
  const unknown = Math.min(lead, c.riskUnknownUnreviewed ?? 0)
  const known = lead - unknown
  const fixes = (n: number) => (n === 1 ? 'fix' : 'fixes')
  const what = [known > 0 ? `${known} high-risk ${fixes(known)}` : null, unknown > 0 ? `${unknown} ${fixes(unknown)} of unknown risk` : null].filter(Boolean).join(' and ')
  return `${what} shipped past a hold, and nobody read the diff since`
}

/** The hero's second line: how long those take, and what else waits. */
export function signOffDetail(c: HeldCounts): string {
  const p = signOffProgress(c)
  const lead = leadCount(c)
  const baseline = Math.max(0, c.highUnreviewed - lead)
  // "Them" is the headline's fixes: the lead ones (tier 1–2 and unknown), not the baseline-only ones.
  const parts = [lead > 0 ? `Reading them takes ${highRiskReadTime(lead)}` : null]
  if (baseline > 0) parts.push(`${baseline} more only change a check's own baseline or settings`)
  if (p.otherUnread > 0) parts.push(`${p.otherUnread} more held ${p.otherUnread === 1 ? 'fix' : 'fixes'} to read later`)
  return parts.filter(Boolean).join(' · ')
}

/** The hero's second line in marks (text walls round 2): "≥30 min · +3 to read later"; the sentence is its tooltip. */
export function signOffDetailShort(c: HeldCounts): string {
  const p = signOffProgress(c)
  const lead = leadCount(c)
  const baseline = Math.max(0, c.highUnreviewed - lead)
  const mins = lead * HIGH_RISK_READ_MINUTES
  const time = mins < 60 ? `${mins} min` : `${Math.floor(mins / 30) / 2} h`
  const parts = [lead > 0 ? `≥${time}` : null]
  if (baseline > 0) parts.push(`+${baseline} baseline only`)
  if (p.otherUnread > 0) parts.push(`+${p.otherUnread} to read later`)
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
