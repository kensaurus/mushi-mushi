/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-offer.ts
 * PURPOSE: Upkeep (ADR 0161) that a person can take along when they send the app's fixes to the merge queue.
 *          One press each: `close` is POST /v1/admin/projects/:id/upkeep/close with { how: 'release' }, `queue` is
 *          POST /v1/admin/merge-queue with the run's id as the fix. Both name `commit`, the one the person saw.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { isKept, upkeepHead, upkeepLines, type UpkeepJobRow } from './upkeep-queue.ts'

export interface UpkeepOffer {
  projectId: string
  runId: string
  changes: number
  /** Changed lines without tests. */
  lines: number
  press: 'close' | 'queue'
  pullRequest: number | null
  /** The commit that goes: what a person's yes is for. */
  commit: string | null
  /** Somebody works on a job of the run: it can be closed when that job is over. */
  jobOpen: boolean
}

/** Nothing for an app that has upkeep off, lets only its owner merge, or has taken this run along already. One that waits for a new press is offered again. */
export async function upkeepOffers(db: SupabaseClient, projectIds: readonly string[]): Promise<UpkeepOffer[]> {
  try {
    const rows = async <T>(q: PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<T[]> => {
      const { data, error } = await q
      if (error) throw new Error(error.message)
      return (data ?? []) as T[]
    }
    const runs = await rows<{ id: string; project_id: string; end_as: string | null; base_sha: string | null; head_sha: string | null }>(
      db.from('skill_runs').select('id, project_id, end_as, base_sha, head_sha').in('project_id', projectIds).eq('kind', 'upkeep').eq('status', 'collecting'),
    )
    if (runs.length === 0) return []
    const ids = runs.map((r) => r.id)
    const [jobs, fixes, queued, settings] = await Promise.all([
      rows<UpkeepJobRow>(db.from('skill_run_rounds').select('skill_run_id, job, state, commit_sha, branch, server_check, machine_proof').in('skill_run_id', ids)),
      rows<{ id: string; pr_number: number; pr_state: string | null }>(db.from('fix_attempts').select('id, pr_number, pr_state').in('id', ids)),
      rows<{ fix_attempt_id: string; state: string; queued_by: string | null; head_sha: string | null }>(db.from('fix_merge_queue').select('fix_attempt_id, state, queued_by, head_sha').in('fix_attempt_id', ids)),
      rows<{ project_id: string; upkeep_enabled: boolean | null; owner_merges_only: boolean | null }>(
        db.from('project_settings').select('project_id, upkeep_enabled, owner_merges_only').in('project_id', runs.map((r) => r.project_id)),
      ),
    ])
    return runs.flatMap((run) => {
      const mine = jobs.filter((j) => j.skill_run_id === run.id)
      const kept = mine.filter(isKept)
      const fix = fixes.find((f) => f.id === run.id)
      const row = queued.find((q) => q.fix_attempt_id === run.id)
      // Taken out of the queue, or waiting there for a press (upkeep-link.ts): it can be sent on.
      const canGo = !row || row.state === 'removed' || (row.state !== 'merged' && !row.queued_by)
      const app = settings.find((s) => s.project_id === run.project_id)
      if (!app || app.owner_merges_only === true || kept.length === 0) return []
      if (fix ? !['open', 'draft'].includes(fix.pr_state ?? '') || !canGo : run.end_as === 'release' || app.upkeep_enabled !== true) return []
      return [{
        projectId: run.project_id,
        runId: run.id,
        changes: kept.length,
        lines: kept.reduce((sum, j) => sum + upkeepLines(j), 0),
        press: fix ? ('queue' as const) : ('close' as const),
        pullRequest: fix?.pr_number ?? null,
        commit: fix ? (row?.head_sha ?? run.head_sha) : upkeepHead(run, mine).sha,
        jobOpen: !fix && mine.some((j) => j.state === 'held' || j.state === 'awaiting_proof'),
      }]
    })
  } catch (err) {
    // The queue itself is worth showing without this line.
    log.warn('upkeep to take along could not be read', { err: errorForLog(err) })
    return []
  }
}
