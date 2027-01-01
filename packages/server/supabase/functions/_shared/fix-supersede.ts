/**
 * FILE: packages/server/supabase/functions/_shared/fix-supersede.ts
 * PURPOSE: Keep one open pull request per bug (ADR 0075 §6). When a newer
 *          attempt opens a PR for a report that already has open Mushi PRs
 *          (a cloud agent named its own branch, or a branch template
 *          changed), each older one gets a comment that links the new PR and
 *          is closed without merging. The fix and report then record "closed
 *          unmerged" the usual way (finalizeFixClosedUnmerged), which leaves
 *          the report alone while the new PR is open.
 *
 *          Used by fix-worker after it opens a PR and by
 *          applyCloudAgentOutcome when a cloud agent's PR is attached. The
 *          selection rule is pure (fix-pr-reuse.ts supersededFixPrs).
 */

import type { getServiceClient } from './db.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { OUTSIDE_FIX_AGENT } from './auto-decide.ts'
import { closePullRequest } from './fix-close.ts'
import { finalizeFixClosedUnmerged } from './fix-closed-unmerged.ts'
import { commentOnPullRequest } from './github-pr.ts'
import { parsePullRequestUrl } from './pr-substance.ts'
import { upkeepAmongFixes } from './upkeep-link-db.ts'
import { supersedeComment, supersededFixPrs, type ReportFixPrRow } from './fix-pr-reuse.ts'

type Db = ReturnType<typeof getServiceClient>

const slog = log.child('fix-supersede')

/** The fix_attempts columns the reuse and supersede rules read. */
const REPORT_FIX_PR_COLUMNS =
  'id, project_id, report_id, agent, branch, branch_name, commit_sha, pr_url, pr_number, pr_state, merged_at, status, created_at, combined_into'

type ReportFixPrFullRow = ReportFixPrRow & {
  project_id: string
  report_id: string | null
  agent: string | null
  commit_sha: string | null
}

/** Every attempt of the report that holds a PR, or null when the read failed. */
export async function loadReportFixPrs(db: Db, projectId: string, reportId: string): Promise<ReportFixPrFullRow[] | null> {
  const { data, error } = await db
    .from('fix_attempts')
    .select(REPORT_FIX_PR_COLUMNS)
    .eq('project_id', projectId)
    .eq('report_id', reportId)
    .not('pr_url', 'is', null)
    .order('created_at', { ascending: false })
    .limit(50)
  if (error) {
    slog.warn('fix PRs of the report not read', { reportId, err: errorForLog(error) })
    return null
  }
  // A combined fix's PR (ADR 0111) fixes other reports too: one report's own
  // fix never reuses it nor closes it. Its children carry combined_into; its
  // lead is the attempt they point at.
  const rows = (data ?? []) as unknown as Array<ReportFixPrFullRow & { combined_into?: string | null }>
  // A person's own pull request (adopted as a fix) is never pushed to nor closed by another fix.
  // Nor is the pull request of an upkeep run (ADR 0161), also while its run cannot be read.
  const { upkeep } = await upkeepAmongFixes(db as never, rows)
  const own = rows.filter((r) => !r.combined_into && r.agent !== OUTSIDE_FIX_AGENT && !upkeep.has(r.id))
  if (own.length === 0) return []
  const { data: kids, error: kidsErr } = await db.from('fix_attempts').select('combined_into').in('combined_into', own.map((r) => r.id))
  if (kidsErr) {
    if (kidsErr.code !== '42703') slog.warn('combined fixes of the report not read', { reportId, err: errorForLog(kidsErr) })
    return kidsErr.code === '42703' ? own : null
  }
  const leads = new Set(((kids ?? []) as Array<{ combined_into: string | null }>).map((k) => k.combined_into))
  return own.filter((r) => !leads.has(r.id))
}

/**
 * Close the report's other open Mushi PRs now that `keep` is its PR.
 * Never throws; returns how many were closed. `token` must reach the repos
 * of those PRs (one project's token, the same one that opened `keep`).
 */
export async function supersedeOlderFixPrs(
  db: Db,
  input: { token: string; projectId: string; reportId: string; keep: { attemptId: string; prUrl: string; prNumber: number } },
): Promise<number> {
  try {
    const rows = await loadReportFixPrs(db, input.projectId, input.reportId)
    if (!rows) return 0
    let closed = 0
    for (const old of supersededFixPrs<ReportFixPrFullRow>(rows, { attemptId: input.keep.attemptId, prUrl: input.keep.prUrl })) {
      const pr = parsePullRequestUrl(old.pr_url)
      if (!pr) continue
      const ref = { owner: pr.owner, repo: pr.repo }
      await commentOnPullRequest(input.token, ref, pr.number, supersedeComment({ url: input.keep.prUrl, number: input.keep.prNumber }))
      const ok = await closePullRequest(input.token, ref, pr.number)
      if (!ok) {
        slog.warn('older fix PR not closed', { prUrl: old.pr_url, keep: input.keep.prUrl })
        continue
      }
      closed++
      await db
        .from('fix_merge_queue')
        .update({ state: 'removed', detail: `Replaced by a newer fix: ${input.keep.prUrl}`.slice(0, 500), updated_at: new Date().toISOString(), claimed_until: null })
        .eq('fix_attempt_id', old.id)
        .in('state', ['queued', 'waiting', 'resolving', 'blocked'])
      await finalizeFixClosedUnmerged(
        db,
        { id: old.id, project_id: old.project_id, report_id: old.report_id ?? input.reportId, agent: old.agent, branch: old.branch ?? null, commit_sha: old.commit_sha, pr_url: old.pr_url, pr_number: old.pr_number },
        { prNumber: old.pr_number, closedAt: new Date().toISOString(), source: 'superseded' },
      ).catch((err) => slog.warn('finalize after supersede failed', { attemptId: old.id, err: errorForLog(err) }))
    }
    if (closed > 0) slog.info('older fix PRs superseded', { reportId: input.reportId, closed, keep: input.keep.prUrl })
    return closed
  } catch (err) {
    slog.warn('supersede failed (non-fatal)', { reportId: input.reportId, err: errorForLog(err) })
    return 0
  }
}
