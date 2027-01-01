/**
 * FILE: packages/server/supabase/functions/_shared/fix-replaced.ts
 * PURPOSE: A merged PR that says it replaces a fix PR ("Supersedes #1197", "Fixes MUSHI-57f0c6ba").
 *          Its report stayed "in flight" for good: nobody was told that another PR had done the work
 *          (BL-254: #1203 superseded #1197 and #1201; owner, 2026-12-30).
 *
 * The words of a PR are no proof that it carries the fix, so nothing is closed or marked fixed here.
 * The merge is written on the report (custom_metadata.folded_into, `replaces: true`) and the bug asks
 * "Did #N ship this fix?" (bug-state.ts). The person's yes goes through linkShippedIn.
 */

import type { getServiceClient } from './db.ts'
import { foldedIntoOf, type FoldedInto } from './fix-loop-status.ts'
import { holdReportsFoldedLate } from './fix-merge.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { isRevertTitle, replacesFix, saysItReplaces } from './release-ship.ts'
import type { PullFacts } from './release-ship-github.ts'

type Db = ReturnType<typeof getServiceClient>
const log = rootLog.child('fix-replaced')

/** Fixes opened longer ago than this are not asked about. */
const WINDOW_MS = 30 * 24 * 60 * 60_000

interface ReplacedAttempt {
  id: string
  project_id: string
  report_id: string
  pr_url: string | null
  pr_number: number | null
  pr_state: string | null
  created_at: string | null
}

const inRepo = (prUrl: string | null, repo: string) => (prUrl ?? '').toLowerCase().includes(`github.com/${repo.toLowerCase()}/pull/`)

/**
 * A PR merged into the default branch: write on every unshipped fix it says it replaces that the
 * bug should ask about it. Reads GitHub's own payload only. Returns the reports asked. Never throws.
 */
export async function askAboutReplacedFixes(
  db: Db,
  input: { repo: string; release: PullFacts; projectIds: string[]; defaultBranch: string | null; now: Date },
): Promise<string[]> {
  const { repo, release, now } = input
  try {
    if (!release.merged || !release.mergedAt || release.fromFork || isRevertTitle(release.title)) return []
    if (!input.defaultBranch || release.baseRef !== input.defaultBranch || input.projectIds.length === 0) return []
    if (!saysItReplaces(release.title, release.body)) return []
    const { data, error } = await db
      .from('fix_attempts')
      .select('id, project_id, report_id, pr_url, pr_number, pr_state, created_at')
      .in('project_id', input.projectIds)
      .is('merged_at', null)
      .is('shipped_at', null)
      .not('pr_url', 'is', null)
      .gte('created_at', new Date(now.getTime() - WINDOW_MS).toISOString())
      .order('created_at', { ascending: false })
      .limit(500)
    if (error) throw new Error(error.message)
    const asked: string[] = []
    const seen = new Set<string>()
    for (const a of (data ?? []) as ReplacedAttempt[]) {
      // Only a report's newest fix PR is asked about: an older one is history.
      if (seen.has(a.report_id)) continue
      seen.add(a.report_id)
      const n = a.pr_number ?? Number(/\/pull\/(\d+)/.exec(a.pr_url ?? '')?.[1] ?? 0)
      if (!n || n === release.number || !inRepo(a.pr_url, repo)) continue
      const opened = Date.parse(a.created_at ?? '')
      if (Number.isFinite(opened) && Date.parse(release.mergedAt) < opened) continue
      if (!replacesFix(release.title, release.body, n, a.report_id)) continue
      if (a.pr_state === 'closed') {
        // The close put the bug back to Diagnosed: it waits in Fixing for the answer, as a late fold does.
        await holdReportsFoldedLate(db as never, {
          repo,
          batch: { number: release.number, url: release.url },
          reportIds: [a.report_id],
          projectIds: [a.project_id],
          now,
          replaces: true,
        })
      }
      if (await noteReplaced(db, a, n, release, now)) asked.push(a.report_id)
    }
    if (asked.length > 0) log.info('a merged PR says it replaces open fixes: asking', { repo, pr: release.number, reports: asked.length })
    return asked
  } catch (err) {
    log.warn('replaced fixes not checked (non-fatal)', { repo, pr: release.number, err: errorForLog(err) })
    return []
  }
}

/** Once per fix and merged PR: an answer already given is not asked for again. */
async function noteReplaced(db: Db, a: ReplacedAttempt, fixNumber: number, release: PullFacts, now: Date): Promise<boolean> {
  const { data } = await db.from('reports').select('status, custom_metadata').eq('id', a.report_id).eq('project_id', a.project_id).maybeSingle()
  const row = data as { status?: string; custom_metadata?: Record<string, unknown> | null } | null
  if (row?.status !== 'fixing') return false
  const fold = foldedIntoOf(row.custom_metadata)
  if (fold?.merged_at && fold.pr_number === release.number && fold.from_pr_number === fixNumber) return false
  const note: FoldedInto = { pr_number: release.number, pr_url: release.url, from_pr_number: fixNumber, at: now.toISOString(), merged_at: release.mergedAt!, replaces: true }
  const { data: done, error } = await db
    .from('reports')
    .update({ custom_metadata: { ...(row.custom_metadata ?? {}), folded_into: note } })
    .eq('id', a.report_id)
    .eq('project_id', a.project_id)
    .eq('status', 'fixing')
    .select('id')
    .maybeSingle()
  if (error) log.warn('replaced fix not noted (non-fatal)', { reportId: a.report_id, err: errorForLog(error) })
  return !!done
}
