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
import { REVIEW_TIME_WORDS } from './diffRead'
import { factWords, heldReadLeast } from './facts'

export const SIGN_OFFS_PATH = '/sign-offs'

/**
 * Where a row sits: a fix whose bug came back, then high risk, then the rest (spec §3.4). Only a real
 * comeback leads (the lead, 2026-12-17): "broke something after merging" is mostly a failed deploy step
 * on the merge, so it ranks with the rest of its own risk.
 */
function rank(r: Pick<HeldFixRow, 'bugBack' | 'high'>): number {
  if (r.bugBack) return 0
  return r.high ? 1 : 2
}

/**
 * The list in reading order. The fix a link opened (`focus`) stays first; otherwise came back,
 * then high risk, then the rest, each keeping the server's order (a stable sort).
 */
export function signOffOrder<T extends Pick<HeldFixRow, 'attemptId' | 'bugBack' | 'high'>>(rows: readonly T[], focus: string | null = null): T[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const fa = a.r.attemptId === focus ? 0 : 1
      const fb = b.r.attemptId === focus ? 0 : 1
      return fa - fb || rank(a.r) - rank(b.r) || a.i - b.i
    })
    .map((x) => x.r)
}

/** What stands after a group's number: "1 bug came back". */
export function signOffGroupWords(id: SignOffGroup<unknown>['id'], n: number): string {
  if (id === 'first') return 'From your link'
  if (id === 'back') return n === 1 ? 'bug came back' : 'bugs came back'
  return id === 'high' ? 'high or unknown risk' : 'low or medium risk'
}

export interface SignOffGroup<T> {
  id: 'first' | 'back' | 'high' | 'rest'
  title: string
  rows: T[]
}

/** The same order as headings (`signOffOrder` sorted the rows): the fix a link opened stands alone, first. */
export function signOffGroups<T extends Pick<HeldFixRow, 'attemptId' | 'bugBack' | 'high'>>(rows: readonly T[], focus: string | null = null): SignOffGroup<T>[] {
  const of = (r: T): SignOffGroup<T>['id'] => (r.attemptId === focus ? 'first' : (['back', 'high', 'rest'] as const)[rank(r)]!)
  const all: SignOffGroup<T>[] = [
    { id: 'first', title: 'From your link', rows: [] },
    { id: 'back', title: 'The bug came back', rows: [] },
    { id: 'high', title: 'High or unknown risk', rows: [] },
    { id: 'rest', title: 'Low and medium risk', rows: [] },
  ]
  for (const r of rows) all.find((g) => g.id === of(r))!.rows.push(r)
  return all.filter((g) => g.rows.length > 0)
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
 * Why the AI review held it (spec §3.4), in one paragraph: the review's summary, then the check
 * that would settle an unproven cause, then the question it left to a person. The review's own words (untrusted model output): the page labels them and renders
 * them as text. Null when it stored neither.
 */
export function signOffWhy(row: Pick<HeldFixRow, 'reviewSummary' | 'needsHumanDecision' | 'causeCheck'>): string | null {
  const summary = row.reviewSummary?.trim() || null
  const ask = row.needsHumanDecision?.trim() || null
  const check = row.causeCheck?.trim() || null
  if (!summary && !ask && !check) return null
  return [summary, check ? `The cause is not proven yet. To settle it: ${check}` : null, ask ? `It leaves this to a person: ${ask}` : null].filter(Boolean).join(' ')
}

/** How long this fix's diff takes to read (G9), on what it rests, or why it is not known. */
export function signOffReadTime(row: Pick<HeldFixRow, 'readBucket' | 'readBasis'>): string {
  if (row.readBucket === undefined) return 'Reading time not sent by this server yet'
  if (row.readBucket === null) return 'Reading time not known: no file list was stored for this fix'
  const words = `${REVIEW_TIME_WORDS[row.readBucket]} to read`
  return row.readBasis === 'file_list' ? `${words}, from its file list` : words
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
  /**
   * "at least 8½ hours": the one reading-time fact (lib/facts.ts held.read_least_minutes), the
   * server's sum of each unread high-risk fix's own time. Null when none is left, or an older server
   * did not send the sum (never the count times a floor: review 2026-12-16).
   */
  time: string | null
}

function readLeast(c: Pick<HeldCounts, 'highUnreadLeastMinutes'>): string | null {
  const v = heldReadLeast(c)
  return v ? factWords('held.read_least_minutes', v) : null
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
    time: c.highUnreviewed > 0 ? readLeast(c) : null,
  }
}

/** Where Home's counts stand: asked and answered with counts, still out, failed, or not asked. */
export type SignOffCountsState =
  | { kind: 'not_asked' }
  | { kind: 'pending' }
  | { kind: 'failed' }
  | { kind: 'ready'; counts: HeldCounts }

/**
 * The unread held fixes Home leads with (r4 P1-5): unknown risk, or high risk in tier 1–2 (sign-in,
 * payments, the database, server functions, dependencies, deploy config). A check's own baseline
 * (tier 3) is listed, never the lead. An older server sends no tiers: every high-risk one leads.
 * Home's tile shows this number, the same as its headline (console review 2026-12-18, N4a).
 */
export function leadCount(c: Pick<HeldCounts, 'highUnreviewed' | 'leadUnreviewed'>): number {
  return c.leadUnreviewed ?? c.highUnreviewed
}

/**
 * The hero's headline: "17 high-risk fixes went live without an OK, and nobody has read the change since".
 * A fix with no stored file list counts with the high-risk ones and is named apart (heldRiskWords,
 * r8 #2a), so one count is never said two ways.
 */
export function signOffHeadline(c: Pick<HeldCounts, 'highUnreviewed' | 'riskUnknownUnreviewed' | 'leadUnreviewed'>): string {
  const lead = leadCount(c)
  const unknown = Math.min(lead, c.riskUnknownUnreviewed ?? 0)
  const known = lead - unknown
  const fixes = (n: number) => (n === 1 ? 'fix' : 'fixes')
  const what = [known > 0 ? `${known} high-risk ${fixes(known)}` : null, unknown > 0 ? `${unknown} ${fixes(unknown)} of unknown risk` : null].filter(Boolean).join(' and ')
  return `${what} went live without an OK, and nobody has read the change since`
}

/**
 * The hero's second line: how long the unread high-risk ones take to read (the same time Sign-offs
 * shows), and what else waits. Plain words, no marks (review 2026-12-16: "+1 baseline only" was a code).
 */
export function signOffDetail(c: HeldCounts): string {
  const p = signOffProgress(c)
  const baseline = Math.max(0, c.highUnreviewed - leadCount(c))
  const lead = leadCount(c)
  const parts: string[] = []
  // The headline counts the lead ones; the time covers them and the baseline-only ones, said so the
  // two numbers add up on screen (live walk 2026-12-16: "16 high-risk …" above "all 17 high-risk").
  if (p.time) {
    parts.push(
      baseline > 0
        ? `${p.time} to read these ${lead} and ${baseline} more that only ${baseline === 1 ? 'changes' : 'change'} a check's own baseline`
        : `${p.time} to read ${lead === 1 ? 'it' : `these ${lead}`}`,
    )
  } else if (baseline > 0) parts.push(`${baseline} more only ${baseline === 1 ? 'changes' : 'change'} a check's own baseline`)
  if (p.otherUnread > 0) parts.push(`${p.otherUnread} more held ${p.otherUnread === 1 ? 'fix' : 'fixes'} to read later`)
  return parts.join(' · ')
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
