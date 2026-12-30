// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * FILE: packages/server/supabase/functions/_shared/fix-per-bug.ts
 * PURPOSE: "Fix selected together" on Cursor, one agent run per bug (ADR 0111 amendment
 *          2026-12-30), pure: the state on fix_attempts.fix_plan, what a finished run means, and
 *          the one pull request's text. fix-per-bug-db.ts starts and moves the runs.
 *
 *          Before, one agent got every bug at once and fixed fewer of them the more it got
 *          (4 to 6 bugs: 10 of 20 fixed; one bug: 83 of 104). Now each bug gets a fresh agent,
 *          one after another on one branch, and Mushi opens the pull request after the last one:
 *
 *            starting ─agent started─▶ running ─run ended─▶ starting (the next bug)
 *                                                       └─▶ closing (no bug left) ─▶ per_bug_done
 *
 *          No Deno globals, no npm: specifiers.
 */

import type { ReadOnlyRun } from './cursor-readonly-agent.ts'
import { changeSummary, fixPrBody, parseEvidence } from './fix-agent-contract.ts'

/** One bug's run is stopped after this. A run over several bugs took 4 to 32 minutes. */
export const PER_BUG_TIMEOUT_MS = 60 * 60_000
/** Cursor can report an end and push minutes later (#1415): wait before the next agent starts. */
export const PER_BUG_LATE_PUSH_MS = 4 * 60_000
/** A start younger than this belongs to whoever is making it. */
export const PER_BUG_START_CLAIM_MS = 4 * 60_000
/** Cursor or GitHub refusing for a passing reason: keep trying to start the next bug this long. */
export const PER_BUG_START_RETRY_MS = 60 * 60_000
const RESULT_MAX = 6_000

/** `pushed`: its run left commits. `not_started`: no agent ever ran for it. */
type PerBugOutcome = 'pushed' | 'no_change' | 'failed' | 'not_started'

export interface PerBugStep {
  report_id: string
  summary: string | null
  /** The whole prompt; dropped once its agent started. */
  prompt: string | null
  agent_id?: string | null
  run_id?: string | null
  /** The run's external_agent_ref: which key pays, for the poll and the stop. */
  ref?: Record<string, unknown> | null
  started_at?: string | null
  ended_at?: string | null
  outcome?: PerBugOutcome | null
  /** Why it is not in the pull request, or what was odd about its run. */
  why?: string | null
  /** The agent's final message, cut. */
  result?: string | null
}

export interface PerBugState {
  status: 'per_bug' | 'per_bug_done'
  /** Raised by every write; a write names the one it read, so two ticks never both move it. */
  rev: number
  phase: 'starting' | 'running' | 'closing'
  phase_since: string
  /** The step of this phase. */
  at: number
  branch: string
  base_ref: string
  owner: string
  repo: string
  /** The branch's head before the current run. */
  head_sha: string
  dispatch_id: string
  model: string | null
  pinned_key_id?: string | null
  chosen_key_id?: string | null
  write_decision_id?: string | null
  steps: PerBugStep[]
  pr_url?: string | null
  /** Why it waits, for whoever reads the row. */
  note?: string | null
}

export function parsePerBugState(raw: unknown): PerBugState | null {
  if (!raw || typeof raw !== 'object') return null
  const s = raw as Partial<PerBugState>
  if (s.status !== 'per_bug' && s.status !== 'per_bug_done') return null
  if (typeof s.rev !== 'number' || typeof s.at !== 'number' || !Array.isArray(s.steps) || s.steps.length === 0) return null
  if (![s.branch, s.base_ref, s.owner, s.repo, s.head_sha, s.dispatch_id, s.phase_since].every((v) => typeof v === 'string' && v)) return null
  return s as PerBugState
}

/** True while the runs go on: no pull request, webhook or poll result may close the fix. */
export function perBugRunning(raw: unknown): boolean {
  return !!raw && typeof raw === 'object' && (raw as { status?: unknown }).status === 'per_bug'
}

/** The next step with no outcome after `from`, or -1. */
function nextStep(steps: readonly PerBugStep[], from: number): number {
  return steps.findIndex((s, i) => i >= from && !s.outcome)
}

/** The current step ended: write it down and go to the next bug, or close. */
export function endStep(state: PerBugState, done: Pick<PerBugStep, 'outcome' | 'why' | 'result'>, headSha: string, nowIso: string): PerBugState {
  const steps = state.steps.map((s, i) =>
    i === state.at ? { ...s, prompt: null, ...done, result: done.result?.slice(0, RESULT_MAX) ?? null, ended_at: s.ended_at ?? nowIso } : s)
  const next = nextStep(steps, state.at + 1)
  return { ...state, steps, head_sha: headSha, phase: next < 0 ? 'closing' : 'starting', at: next < 0 ? state.at : next, phase_since: nowIso, note: null }
}

/** No more agents may start: every bug left is out, with the reason. What is done still ships. */
export function stopSteps(state: PerBugState, why: string, nowIso: string): PerBugState {
  return {
    ...state,
    steps: state.steps.map((s) => (s.outcome ? s : { ...s, prompt: null, outcome: 'not_started' as const, why: `No agent started for it: ${why}`.slice(0, 500) })),
    phase: 'closing',
    phase_since: nowIso,
    note: null,
  }
}

/** Has the current run ended? null: not yet. */
export function runEnd(step: PerBugStep, run: ReadOnlyRun | null, now: Date): 'completed' | 'failed' | 'timed_out' | null {
  if (run?.status === 'completed') return 'completed'
  if (run?.status === 'failed' || run?.status === 'cancelled') return 'failed'
  return now.getTime() - Date.parse(step.started_at ?? now.toISOString()) >= PER_BUG_TIMEOUT_MS ? 'timed_out' : null
}

interface PerBugSplit {
  fixed: PerBugStep[]
  leftOut: PerBugStep[]
  /** The report the pull request's own attempt stands for: the lead's, or the first open bug that was fixed. Null: nothing was. */
  owner: string | null
}

/** `closed`: reports a person closed while the runs went on. They never own the pull request. */
export function splitSteps(state: PerBugState, leadReportId: string, closed: ReadonlySet<string> = new Set()): PerBugSplit {
  const fixed = state.steps.filter((s) => s.outcome === 'pushed')
  const leftOut = state.steps.filter((s) => s.outcome !== 'pushed')
  const owner = fixed.some((s) => s.report_id === leadReportId) ? leadReportId : (fixed.find((s) => !closed.has(s.report_id))?.report_id ?? null)
  return { fixed, leftOut, owner }
}

const oneLine = (t: string | null | undefined, n: number) => {
  const s = (t ?? '').replace(/\s+/g, ' ').trim()
  return s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s
}

/** Why a bug is not in the pull request, in one plain sentence. */
export function leftOutReason(step: PerBugStep): string {
  if (step.why) return step.why
  return step.outcome === 'no_change' ? 'Its agent changed nothing.' : 'Its agent run failed.'
}

/** A commit header too: the subject after "fix: " stays within 72 characters, which commitlint setups enforce (work.ts prTitle). */
export function perBugTitle(summary: string | null, more: number, reportId: string): string {
  const suffix = `${more ? ` and ${more} more` : ''} (MUSHI-${reportId.slice(0, 8)})`
  const clean = oneLine((summary ?? '').replace(/\[[^\]]*\]/g, ''), 72 - suffix.length) || 'fix the reported bug'
  return `fix: ${clean.charAt(0).toLowerCase()}${clean.slice(1)}${suffix}`
}

/** The one pull request: a `Mushi report:` line only for the bugs it fixes, then each bug, then what was left out. */
export function perBugPullRequest(state: PerBugState, split: PerBugSplit): { title: string; body: string; summary: string } {
  const own = split.fixed.find((s) => s.report_id === split.owner)!
  const rest = split.fixed.filter((s) => s !== own)
  const said = (s: PerBugStep) => changeSummary(s.result) ?? 'Its agent left no summary; see its commits.'
  const odd = split.fixed.filter((s) => s.why).map((s) => `${oneLine(s.summary, 80) || s.report_id}: ${s.why}`)
  const title = perBugTitle(own.summary, rest.length, own.report_id)
  const body = fixPrBody({
    reportId: own.report_id,
    whatBroke: oneLine(own.summary, 1_000) || null,
    whatChanged: null,
    files: [],
    evidence: null,
    alsoReports: rest.map((s) => ({ id: s.report_id, summary: s.summary })),
    perReport: [own, ...rest].map((s) => ({ summary: s.summary, whatChanged: said(s), evidence: parseEvidence(s.result ?? '') })),
    leftOut: split.leftOut.map((s) => ({ summary: s.summary, reason: leftOutReason(s) })),
    checkedBy: [`Each bug had its own Cursor agent, one after another on this branch. Mushi Mushi's AI review reads all of it before it can merge.`],
    needsReview: odd.length ? odd.join(' ') : null,
  })
  const summary = [own, ...rest].map((s, i) => `${i + 1}. ${oneLine(s.summary, 120) || s.report_id}: ${oneLine(said(s), 260)}`).join('\n').slice(0, 2_000)
  return { title, body, summary }
}
