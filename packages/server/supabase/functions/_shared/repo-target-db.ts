/**
 * FILE: packages/server/supabase/functions/_shared/repo-target-db.ts
 * PURPOSE: repo-target.ts against the database, for fix-worker: an app with several linked
 *          repositories and a dispatch that names none goes to the one the report points to.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { log as rootLog } from './logger.ts'
import { dispatchRepoId, pickRepo, repoNames, type LinkedRepo, type RepoEvidence } from './repo-target.ts'

const log = rootLog.child('repo-target')

/** Report columns pickRepo reads (PostgREST select). */
export const REPO_EVIDENCE_COLUMNS = 'component, title, summary, description, root_cause:stage2_analysis->>rootCause, suggested_fix:stage2_analysis->>suggestedFix'

/**
 * Choose the repository for a dispatch that names none, and keep it on the job as `routed_repo_id`
 * (and on `dispatch`, so this run uses it even if the write fails). The primary repository stays the
 * answer when the report does not single one out, or when a read fails.
 */
export async function routeDispatchToRepo(db: SupabaseClient, dispatch: { id: string; project_id: string; report_id: string; dispatch_metadata?: unknown }): Promise<void> {
  const meta = (dispatch.dispatch_metadata as Record<string, unknown> | null) ?? {}
  if (dispatchRepoId(meta)) return
  const { data: repos } = await db.from('project_repos').select('id, repo_url, is_primary, path_globs').eq('project_id', dispatch.project_id)
  const linked = (repos ?? []) as LinkedRepo[]
  if (linked.length < 2) return
  const { data: report } = await db.from('reports').select(REPO_EVIDENCE_COLUMNS).eq('id', dispatch.report_id).eq('project_id', dispatch.project_id).maybeSingle()
  const pick = report ? pickRepo(report as unknown as RepoEvidence, linked) : null
  if (!pick || pick.repo.is_primary) return
  const next = { ...meta, routed_repo_id: pick.repo.id, routed_why: pick.why }
  dispatch.dispatch_metadata = next
  const { error } = await db.from('fix_dispatch_jobs').update({ dispatch_metadata: next }).eq('id', dispatch.id)
  if (error) log.warn('routed repository not stored on the job (this run still uses it)', { dispatchId: dispatch.id, err: error.message })
  log.info('fix routed by the report', { dispatchId: dispatch.id, repo: repoNames(pick.repo.repo_url)?.slug, why: pick.why })
}
