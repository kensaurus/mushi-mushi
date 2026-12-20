/**
 * FILE: packages/server/supabase/functions/_shared/outside-fix-pr.ts
 * PURPOSE: A pull request someone opened themselves (from "Copy fix prompt", or by hand) that names
 *          a report with a `Mushi report: <uuid>` line becomes that report's fix, so CI, merge,
 *          Fixed and "Merge your first fix" follow it (user-walk J1, 2026-12-06).
 *
 *          Before this, only Mushi's own fix attempts were followed: a person's PR for a report whose
 *          cloud fix had failed (no PR) was never linked, and the report stayed open after the merge.
 *
 *          Adopted only when ALL hold:
 *            - the PR's branch is in the same repository (a fork's PR names reports it cannot own);
 *            - the report belongs to a project bound to that repository;
 *            - the report is open and has no live, open or merged attempt;
 *            - no attempt already carries this PR (a second `edited` delivery adds nothing);
 *            - the project is in the `outside_fix_pr_adopt` ring (ring 0 first).
 *          The attempt is recorded as agent `outside`, status `completed`, with the PR's URL, number,
 *          branch and head commit, exactly as a Mushi fix that opened this PR would be.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { mushiReportIds } from './release-ship.ts'
import { canonicalPrUrl } from './pr-substance.ts'
import { releaseFlagOn } from './rollout.ts'
import { OUTSIDE_FIX_AGENT } from './auto-decide.ts'

export const OUTSIDE_FIX_FLAG = 'outside_fix_pr_adopt'

const LIVE_STATUSES = new Set(['queued', 'running', 'pending', 'dispatched'])
const CLOSED_REPORT_STATUSES = new Set(['fixed', 'verified', 'resolved', 'dismissed'])

export interface OutsidePrPayload {
  action?: string
  pull_request?: {
    html_url?: string
    number?: number
    draft?: boolean
    body?: string | null
    head?: { ref?: string; sha?: string; repo?: { full_name?: string } | null }
  }
  repository?: { full_name?: string }
}

export interface OutsidePrCandidate {
  prUrl: string
  prNumber: number | null
  headRef: string | null
  headSha: string | null
  draft: boolean
  reportIds: string[]
}

/** The PR and the reports its body names, when it is a same-repository PR; else null. */
export function outsidePrCandidate(payload: OutsidePrPayload): OutsidePrCandidate | null {
  const pr = payload.pull_request
  const repo = payload.repository?.full_name?.toLowerCase()
  const headRepo = pr?.head?.repo?.full_name?.toLowerCase()
  if (!pr?.html_url || !repo || !headRepo || headRepo !== repo) return null
  const reportIds = mushiReportIds(pr.body ?? '')
  if (reportIds.length === 0) return null
  return {
    prUrl: canonicalPrUrl(pr.html_url) ?? pr.html_url,
    prNumber: typeof pr.number === 'number' ? pr.number : null,
    headRef: pr.head?.ref ?? null,
    headSha: pr.head?.sha ?? null,
    draft: pr.draft === true,
    reportIds,
  }
}

export interface AdoptResult {
  adopted: Array<{ reportId: string; attemptId: string }>
  skipped: Array<{ reportId: string; why: string }>
}

/**
 * Record each report the PR names as fixed by it, when the rules in the header hold.
 * `projectIdsForRepo` returns the projects bound to the PR's repository.
 */
export async function adoptOutsideFixPr(
  db: SupabaseClient,
  payload: OutsidePrPayload,
  projectIdsForRepo: (fullName: string | undefined) => Promise<string[]>,
  now = new Date(),
): Promise<AdoptResult> {
  const out: AdoptResult = { adopted: [], skipped: [] }
  const cand = outsidePrCandidate(payload)
  if (!cand) return out
  const projects = new Set(await projectIdsForRepo(payload.repository?.full_name))
  for (const reportId of cand.reportIds) {
    const { data: report } = await db.from('reports').select('id, project_id, status').eq('id', reportId).maybeSingle()
    const r = report as { id: string; project_id: string; status: string | null } | null
    if (!r || !projects.has(r.project_id)) {
      out.skipped.push({ reportId, why: 'not a report of this repository' })
      continue
    }
    if (CLOSED_REPORT_STATUSES.has((r.status ?? '').toLowerCase())) {
      out.skipped.push({ reportId, why: 'report already closed' })
      continue
    }
    if (!(await releaseFlagOn(db, r.project_id, OUTSIDE_FIX_FLAG).catch(() => false))) {
      out.skipped.push({ reportId, why: 'not in the outside_fix_pr_adopt ring' })
      continue
    }
    const { data: attempts } = await db
      .from('fix_attempts')
      .select('id, status, pr_url, pr_state, merged_at')
      .eq('report_id', reportId)
    const rows = (attempts ?? []) as Array<{ id: string; status: string | null; pr_url: string | null; pr_state: string | null; merged_at: string | null }>
    if (rows.some((a) => (canonicalPrUrl(a.pr_url) ?? a.pr_url) === cand.prUrl)) {
      out.skipped.push({ reportId, why: 'this pull request is already its fix' })
      continue
    }
    const live = rows.find(
      (a) =>
        LIVE_STATUSES.has((a.status ?? '').toLowerCase()) ||
        Boolean(a.merged_at) ||
        a.pr_state === 'merged' ||
        (Boolean(a.pr_url) && (a.pr_state === 'open' || a.pr_state === 'draft')),
    )
    if (live) {
      out.skipped.push({ reportId, why: 'a fix for it is already running or open' })
      continue
    }
    const { data: inserted, error } = await db
      .from('fix_attempts')
      .insert({
        report_id: reportId,
        project_id: r.project_id,
        agent: OUTSIDE_FIX_AGENT,
        status: 'completed',
        pr_url: cand.prUrl,
        pr_number: cand.prNumber,
        pr_state: cand.draft ? 'draft' : 'open',
        branch: cand.headRef,
        commit_sha: cand.headSha,
        summary: 'A pull request opened outside Mushi Mushi names this report.',
        started_at: now.toISOString(),
        completed_at: now.toISOString(),
      })
      .select('id')
      .single()
    if (error || !inserted) {
      out.skipped.push({ reportId, why: `could not record it: ${error?.message ?? 'no row'}`.slice(0, 200) })
      continue
    }
    out.adopted.push({ reportId, attemptId: (inserted as { id: string }).id })
  }
  return out
}
