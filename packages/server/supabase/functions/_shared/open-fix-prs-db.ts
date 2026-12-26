/**
 * FILE: packages/server/supabase/functions/_shared/open-fix-prs-db.ts
 * PURPOSE: The open Mushi fix PRs the open-PR cap counts (autofix-brakes.ts decideOpenPrCap). One read
 *          for both places that apply it: fix-worker (fix-gates.ts) and spend-down (spend-down-db.ts).
 *
 *          Owner's choice, 2026-12-16 (held PRs do not block; operators' feature held_prs_do_not_count, ring 0): a PR that waits only for a person to read it
 *          does not count toward autofix_max_open_prs. It is one whose CI is green and, on its
 *          current head, either the AI review holds it and the fix is not low risk, or the AI review
 *          says merge and the quality gate wants a person (needs_you) whom nobody has been yet.
 *          Everything else still counts: a red or unfinished CI, a review that is missing, running or
 *          of an older commit, "fix first" and a low-risk hold (both go back to the agent, owner
 *          2026-12-17), changes an agent is making, and a hold a person already decided.
 *          Anything that cannot be read counts too, so a failed read only ever starts fewer fixes.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { countOpenFixPrs, isOpenFixPr, type OpenFixPrRow } from './autofix-brakes.ts'
import { HOLD_DECISION_COLUMNS, HOLD_DECISION_TABLE, holdDecisionFromRow, holdState, type HoldState } from './fold-holds.ts'
import { fixRiskOf, personReads, storedPathRisk, type FixRisk } from './fix-risk.ts'
import { fixesWithActiveAsk } from './person-changes-db.ts'
import { releaseFlagOn } from './rollout.ts'
import { withoutUpkeep } from './upkeep-link-db.ts'

export interface OpenFixPrs {
  /** Open PRs that count toward the cap. */
  counted: number
  /** Open PRs left out: they wait only for a person to read them. */
  waitingForRead: number
}

interface Row extends OpenFixPrRow {
  id: string
  agent?: string | null
  commit_sha?: string | null
  check_run_conclusion?: string | null
  expectation?: unknown
}

/** Does this PR wait only for a person to read it? Pure. @internal Exported for tests. */
export function waitsOnlyForRead(pr: {
  head: string | null | undefined
  ci: string | null | undefined
  review: { status?: string | null; verdict?: string | null; head_sha?: string | null } | null | undefined
  quality: { verdict?: string | null; head_sha?: string | null; approved_at?: string | null } | null | undefined
  decided: HoldState
  beingChanged: boolean
  /** The fix's risk (fix-risk.ts): a low-risk hold is the agent's work, never a person's read. */
  risk: FixRisk
}): boolean {
  if (!pr.head || pr.ci !== 'success' || pr.beingChanged || pr.decided !== null) return false
  const r = pr.review
  if (!r || r.status !== 'completed' || r.head_sha !== pr.head) return false
  if (r.verdict === 'hold') return personReads('hold', pr.risk)
  const q = pr.quality
  return r.verdict === 'merge' && !!q && q.verdict === 'needs_you' && q.head_sha === pr.head && !q.approved_at
}

const prKey = (url: string | null | undefined) => (url ?? '').trim().toLowerCase().replace(/\/+$/, '')

/** The attempts (by id) that wait only for a read. Throws when a read failed. */
async function readWaiting(db: SupabaseClient, rows: readonly Row[], now: Date): Promise<Set<string>> {
  const green = rows.filter((r) => r.commit_sha && r.check_run_conclusion === 'success')
  const out = new Set<string>()
  for (let i = 0; i < green.length; i += 100) {
    const part = green.slice(i, i + 100)
    const ids = part.map((r) => r.id)
    const [reviews, quality, decisions, asked] = await Promise.all([
      db.from('fix_reviews').select('fix_attempt_id, status, verdict, risk, head_sha, created_at').in('fix_attempt_id', ids).order('created_at', { ascending: false }).limit(1000),
      db.from('fix_quality_checks').select('fix_attempt_id, verdict, head_sha, approved_at, evaluated_at').in('fix_attempt_id', ids).order('evaluated_at', { ascending: false }).limit(1000),
      db.from(HOLD_DECISION_TABLE).select(HOLD_DECISION_COLUMNS).in('fix_attempt_id', ids).limit(1000),
      fixesWithActiveAsk(db, ids, now),
    ])
    const bad = reviews.error ?? quality.error ?? decisions.error
    if (bad) throw new Error(bad.message)
    // Newest first: the first row of each fix is its latest.
    const first = <T extends { fix_attempt_id: string }>(list: unknown): Map<string, T> => {
      const m = new Map<string, T>()
      for (const x of (list ?? []) as T[]) if (!m.has(x.fix_attempt_id)) m.set(x.fix_attempt_id, x)
      return m
    }
    const review = first<{ fix_attempt_id: string; status: string | null; verdict: string | null; risk: string | null; head_sha: string | null }>(reviews.data)
    const gate = first<{ fix_attempt_id: string; verdict: string | null; head_sha: string | null; approved_at: string | null }>(quality.data)
    const said = first<Record<string, unknown> & { fix_attempt_id: string }>(decisions.data)
    for (const r of part) {
      const waits = waitsOnlyForRead({
        head: r.commit_sha,
        ci: r.check_run_conclusion,
        review: review.get(r.id),
        quality: gate.get(r.id),
        decided: holdState(holdDecisionFromRow(said.get(r.id)), r.commit_sha),
        beingChanged: asked.has(r.id),
        risk: fixRiskOf({ path: storedPathRisk(r.expectation), review: review.get(r.id)?.risk }),
      })
      if (waits) out.add(r.id)
    }
  }
  return out
}

/** The app's open fix PRs, counted as the cap counts them; an error when they could not be read (never "0 open"). */
export async function readOpenFixPrs(db: SupabaseClient, projectId: string, now = new Date()): Promise<OpenFixPrs | { error: string }> {
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, agent, pr_url, pr_number, pr_state, merged_at, status, commit_sha, check_run_conclusion, expectation')
    .eq('project_id', projectId)
    .not('pr_url', 'is', null)
    .is('merged_at', null)
    .or('pr_state.in.(open,draft),pr_state.is.null')
    .limit(1000)
  if (error) return { error: error.message }
  const rows = await withoutUpkeep(db, ((data ?? []) as unknown as Row[]).filter((r) => isOpenFixPr(r)))
  // A combined or retried PR has several attempts: one of them carries its review.
  const on = rows.length > 0 && (await releaseFlagOn(db, projectId, 'held_prs_do_not_count').catch(() => false))
  const waiting = on ? await readWaiting(db, rows, now).catch(() => new Set<string>()) : new Set<string>()
  const waitingPrs = new Set(rows.filter((r) => waiting.has(r.id)).map((r) => prKey(r.pr_url)))
  const waits = (r: Row) => waitingPrs.has(prKey(r.pr_url))
  return { counted: countOpenFixPrs(rows.filter((r) => !waits(r))), waitingForRead: countOpenFixPrs(rows.filter(waits)) }
}
