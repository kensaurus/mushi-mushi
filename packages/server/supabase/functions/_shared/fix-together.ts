/**
 * FILE: packages/server/supabase/functions/_shared/fix-together.ts
 * PURPOSE: "Fix selected together" (ADR 0111): several findings, one pull
 *          request. Pure: which selected reports go in and why the others do
 *          not, how they split into the fewest pull requests, and the one
 *          combined fix packet (one section per report) an agent works from.
 *
 * Each report keeps its own fix attempt; the lead owns the pull request and
 * the others point at it (fix_attempts.combined_into). The database copies
 * the lead's state onto them; fix-together-fanout.ts moves each report.
 */

import { composeFixPacket, type FixPacketContext } from './fix-packet.ts'
import { FIX_AGENT_CONTRACT } from './fix-agent-contract.ts'
import { withPlainWriting } from './plain-writing.ts'
import { sourceNamedByReport } from './report-seeds.ts'
import { hasLiveAttempt, type AttemptLite } from './work-lanes.ts'
import { signalDispatchBlock } from './report-signal.ts'
import { featureRequestDispatchBlock } from './report-category.ts'
import { UPKEEP_NO_CHANGES } from './upkeep-link.ts'

/** What a daemon sends in its heartbeat's `takes` when it can run a combined fix (work_hosts.takes). */
export const FIX_TOGETHER_TAKE = 'fix_together'
/** Most findings one request takes; the console sends the first ones and says so. */
export const TOGETHER_MAX_SELECTED = 20
/** Most reports in one pull request: past this an agent's attention, and a reviewer's, spreads too thin. */
export const TOGETHER_MAX_PER_PR = 6
/** The combined packet's size, the same budget as one report's packet. */
export const TOGETHER_PACKET_MAX = 40_000
/** Below this a report's section loses its diagnosis: it goes to the next pull request instead. */
export const TOGETHER_SECTION_MIN = 4_000

export type TogetherSkipCode = 'not_found' | 'closed' | 'not_fixable' | 'already_fixing' | 'no_repo' | 'different_repo' | 'confirm_first'

export interface TogetherSkip {
  reportId: string
  code: TogetherSkipCode
  /** One plain sentence for the result panel. */
  reason: string
}

export interface TogetherReport {
  id: string
  project_id: string
  status: string | null
  summary?: string | null
  lane?: string | null
  category?: string | null
  user_category?: unknown
  user_intent?: unknown
  category_confirmed_at?: string | null
  stage1_classification?: unknown
  stage2_analysis?: unknown
}

export interface TogetherAttempt extends AttemptLite {
  /** Its change shipped inside another PR (2026-12-05). */
  shipped_at?: string | null
  pr_number?: number | null
  repo_id?: string | null
  combined_into?: string | null
}

export interface TogetherFacts {
  projectId: string
  /** Every attempt of each selected report. */
  attempts: ReadonlyMap<string, readonly TogetherAttempt[]>
  /** Reports with a queued or running cloud dispatch (their own, or inside another combined one). */
  inFlight: ReadonlySet<string>
  /** Reports a local worker holds now (an unreadable lease counts as held). */
  claimed: ReadonlySet<string>
  /** The app has a GitHub repository to open the pull request in. */
  hasRepo: boolean
  /** Drift findings whose saved removals wait for a person on Security (drift-confirm.ts): the line to show. */
  confirmFirst?: ReadonlyMap<string, string>
  /** Reports of upkeep runs (upkeep-link.ts upkeepReports). */
  upkeep?: ReadonlySet<string>
  /** The repository the pull request opens in (project_repos.id), when the app has several. */
  repoId?: string | null
  /** Its name, for the "different repo" sentence. */
  repoName?: string | null
}

const CLOSED = new Set(['fixed', 'resolved', 'verified', 'completed', 'dismissed', 'closed', 'wont_fix'])

function prOf(attempts: readonly TogetherAttempt[]): number | null {
  const live = [...attempts].reverse().find((a) => !a.merged_at && a.pr_url && (a.pr_state === 'open' || a.pr_state === 'draft' || !a.pr_state))
  if (!live) return null
  if (typeof live.pr_number === 'number') return live.pr_number
  const n = Number(/\/pull\/(\d+)/.exec(live.pr_url ?? '')?.[1])
  return Number.isFinite(n) && n > 0 ? n : null
}

/** Why one selected report does not go into a combined fix, or null when it can. */
export function togetherSkip(report: TogetherReport | null | undefined, id: string, facts: TogetherFacts): TogetherSkip | null {
  const skip = (code: TogetherSkipCode, reason: string): TogetherSkip => ({ reportId: id, code, reason })
  if (!report || report.project_id !== facts.projectId) return skip('not_found', 'Not a report of this app.')
  const confirm = facts.confirmFirst?.get(id)
  if (confirm) return skip('confirm_first', confirm)
  if (facts.upkeep?.has(id)) return skip('not_fixable', UPKEEP_NO_CHANGES)
  const status = (report.status ?? '').toLowerCase()
  if (CLOSED.has(status)) return skip('closed', `Already closed (${status}).`)
  if (signalDispatchBlock(report as { lane?: string | null })) return skip('not_fixable', 'No person reported it yet. Promote it to a bug first.')
  if (featureRequestDispatchBlock(report)) return skip('not_fixable', 'Filed as a feature request. Set its category to fix it.')
  const attempts = facts.attempts.get(id) ?? []
  if (attempts.some((a) => a.merged_at || a.shipped_at)) return skip('not_fixable', 'A merged fix already closed it. Reopen it to fix it again.')
  if (facts.inFlight.has(id) || hasLiveAttempt(attempts)) {
    const pr = prOf(attempts)
    return skip('already_fixing', pr ? `Already being fixed in PR #${pr}.` : 'A fix is already running for it.')
  }
  if (facts.claimed.has(id)) return skip('already_fixing', 'An agent is working on it right now.')
  if (!facts.hasRepo) return skip('no_repo', 'This app has no GitHub repository linked. Link one in Settings.')
  // An earlier fix of this report went to another of the app's repositories: it is fixed there, on its own.
  const other = facts.repoId ? [...attempts].reverse().find((a) => a.repo_id && a.repo_id !== facts.repoId) : undefined
  if (other) return skip('different_repo', `Its code is in another repository${facts.repoName ? ` than ${facts.repoName}` : ''}. Fix it on its own.`)
  return null
}

export interface TogetherPlan {
  /** Report ids per pull request, the lead first, in the order they were selected. */
  groups: string[][]
  skipped: TogetherSkip[]
  /** Set when the reports did not fit in one pull request: why, in one sentence. */
  splitReason: string | null
}

/** The most reports one pull request can hold under the packet budget and the per-PR cap. */
export function togetherPerPr(maxPerPr = TOGETHER_MAX_PER_PR, budget = TOGETHER_PACKET_MAX, sectionMin = TOGETHER_SECTION_MIN): number {
  return Math.max(1, Math.min(maxPerPr, Math.floor(budget / sectionMin)))
}

/**
 * Which of the selected reports go in, in the fewest pull requests. Reports
 * keep their selection order; each group takes the next ones, so groups
 * differ in size by at most one. A combined fix needs two reports: a single
 * eligible report is one ordinary fix.
 */
export function planTogether(
  ids: readonly string[],
  reports: ReadonlyMap<string, TogetherReport>,
  facts: TogetherFacts,
  opts: { maxPerPr?: number } = {},
): TogetherPlan {
  const seen = new Set<string>()
  const ok: string[] = []
  const skipped: TogetherSkip[] = []
  for (const id of ids) {
    if (seen.has(id)) continue
    seen.add(id)
    const s = togetherSkip(reports.get(id), id, facts)
    if (s) skipped.push(s)
    else ok.push(id)
  }
  const per = togetherPerPr(opts.maxPerPr)
  if (ok.length === 0) return { groups: [], skipped, splitReason: null }
  const n = Math.ceil(ok.length / per)
  const groups: string[][] = []
  const base = Math.floor(ok.length / n)
  let extra = ok.length % n
  let at = 0
  for (let g = 0; g < n; g++) {
    const size = base + (extra > 0 ? 1 : 0)
    if (extra > 0) extra--
    groups.push(ok.slice(at, at + size))
    at += size
  }
  const splitReason = n > 1
    ? `${ok.length} reports make ${n} pull requests: at most ${per} go in one, so each gets the agent's full attention and a readable review.`
    : null
  return { groups, skipped, splitReason }
}

/** One `Mushi report: <id>` line per report, the lead first: the indexer and the release check read them. */
export function mushiReportLines(ids: readonly string[]): string {
  return ids.map((id) => `Mushi report: ${id}`).join('\n')
}

/**
 * The combined fix packet: one section per report (each its own fenced
 * diagnosis, cut to its share of the budget), then one task. `task: 'none'`
 * leaves the task to the caller's prompt (a local worker's), as for one report.
 */
export function composeTogetherPacket(
  sections: readonly FixPacketContext[],
  opts: { task?: 'hand_off' | 'none'; maxTotalChars?: number } = {},
): string {
  const ids = sections.map((s) => s.id)
  const handOff = (opts.task ?? 'hand_off') === 'hand_off'
  const task = handOff
    ? [
        '## Your task',
        `Fix all ${ids.length} reports above in ONE pull request, following the steps below for each. They were picked to ship together. If one cannot be fixed (its diagnosis looks wrong, or the cause is not in this repository), leave it out, finish the others, and say which one and why in the pull request.`,
        '',
        FIX_AGENT_CONTRACT,
        '',
        '## The pull request',
        `Open one pull request. Its description starts with these lines, one per report:\n${mushiReportLines(ids)}\nThen, for each report, say what broke and what you changed, and paste the evidence footer.`,
      ].join('\n')
    : ''
  const head = `# Fix these ${ids.length} Mushi Mushi reports in one pull request\n\n${ids.map((id, i) => `${i + 1}. ${id}`).join('\n')}`
  const budget = Math.max(0, (opts.maxTotalChars ?? TOGETHER_PACKET_MAX) - task.length - head.length - 200)
  const share = Math.max(1_000, Math.floor(budget / Math.max(1, sections.length)) - 80)
  const body = sections.map((ctx, i) => {
    const one = composeFixPacket(ctx, { task: 'none', maxTotalChars: share })
    // Each report's own "# Fix this Mushi report" heading becomes a section heading.
    return one.replace(/^# Fix this Mushi report: /, `## Report ${i + 1} of ${sections.length}: `)
  })
  const packet = [head, ...body].join('\n\n')
  return handOff ? `${withPlainWriting(packet)}\n\n${task}` : packet
}

/** The other reports a cloud dispatch fixes with its own (dispatch_metadata.together.report_ids, the lead left out). */
export function togetherReportIdsOf(meta: unknown, leadReportId: string): string[] {
  const t = meta && typeof meta === 'object' ? (meta as Record<string, unknown>).together : null
  const ids = t && typeof t === 'object' ? (t as Record<string, unknown>).report_ids : null
  if (!Array.isArray(ids)) return []
  return [...new Set(ids.filter((x): x is string => typeof x === 'string' && x !== leadReportId))].slice(0, TOGETHER_MAX_PER_PR - 1)
}

const one = (v: unknown, n: number): string => (typeof v === 'string' ? v.trim().slice(0, n) : '')

/**
 * The report the edge fix model reads for a combined fix (ADR 0111): the
 * lead's row (its device, console and network evidence stay), with a summary,
 * description, diagnosis and steps that name every report, numbered. The rest
 * of the fix-worker (code search, context, prompt, PR) then reads one report,
 * as for a single fix.
 */
export function togetherReportView(lead: Record<string, unknown>, others: ReadonlyArray<Record<string, unknown>>): Record<string, unknown> {
  if (others.length === 0) return lead
  const all = [lead, ...others]
  const s2 = (r: Record<string, unknown>) => (r.stage2_analysis as Record<string, unknown> | null) ?? {}
  const steps = (r: Record<string, unknown>) => (Array.isArray(r.reproduction_steps) ? (r.reproduction_steps as unknown[]) : (Array.isArray(s2(r).reproductionSteps) ? (s2(r).reproductionSteps as unknown[]) : []))
  const per = Math.max(400, Math.floor(7_000 / all.length))
  const head = (r: Record<string, unknown>, i: number) => `Report ${i + 1} of ${all.length} (${String(r.id)})`
  return {
    ...lead,
    summary: `${all.length} bugs fixed together: ${all.map((r) => one(r.summary, 120) || 'no summary').join('; ')}`.slice(0, 480),
    description: all.map((r, i) => `${head(r, i)}: ${one(r.summary, 200)}\n${one(r.description, per)}`).join('\n\n'),
    reproduction_steps: all.flatMap((r, i) => steps(r).slice(0, 5).map((s) => `[Report ${i + 1}] ${one(s, 300)}`)),
    stage2_analysis: {
      ...s2(lead),
      rootCause: all.map((r, i) => `${head(r, i)}: ${one(s2(r).rootCause, Math.floor(2_800 / all.length)) || 'not diagnosed'}`).join('\n'),
      suggestedFix: all.map((r, i) => `${head(r, i)}: ${one(s2(r).suggestedFix, Math.floor(2_800 / all.length)) || 'no suggestion'}`).join('\n'),
    },
  }
}

/**
 * A combined fix's code search (ADR 0111, 2026-12-05): each report searches with its own words and
 * page, and the files take turns, so every report's best files are in. One search with the combined
 * summary and the lead's page found the files of neither design finding ("the supplied files do not
 * contain the components").
 */
export function interleaveTogetherFiles<T extends { filePath: string }>(perReport: ReadonlyArray<ReadonlyArray<T>>): T[] {
  const out: T[] = []
  const seen = new Set<string>()
  const longest = Math.max(0, ...perReport.map((l) => l.length))
  for (let i = 0; i < longest; i++) {
    for (const list of perReport) {
      const f = list[i]
      if (!f || seen.has(f.filePath)) continue
      seen.add(f.filePath)
      out.push(f)
    }
  }
  return out
}

/** The code search query of one report: what went wrong, what the person did, and where. */
export function togetherRagQuery(r: Record<string, unknown>): { symptom: string; action: string; component: string; named: string[] } {
  const text = (v: unknown) => (typeof v === 'string' ? v : '')
  return { symptom: text(r.summary) || text(r.description).slice(0, 200), action: text(r.user_intent), component: text(r.component), named: sourceNamedByReport(r) }
}

/** Files a combined fix may read: four more per extra report, at most 16; the byte budget stays the same. */
export function togetherMaxFiles(reportCount: number, base = 8): number {
  return Math.min(16, base + 4 * Math.max(0, reportCount - 1))
}
