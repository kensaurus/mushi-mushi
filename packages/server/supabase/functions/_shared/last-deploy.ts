/**
 * FILE: packages/server/supabase/functions/_shared/last-deploy.ts
 * PURPOSE: The last production deploy before a bug was first reported: a fact to start from, in the
 *          diagnosis and in the fix packet. It says "before", never "caused by": Mushi Mushi does not
 *          know that. Nothing is said when no such deploy was seen or a read failed.
 *
 *          A file is named only when a fix stored with that deploy changed it and the diagnosis names it.
 *          No such file is no statement: most deploys have no stored list of files.
 */
import type { getServiceClient } from './db.ts'
import { filesNamedByReport, touchesNamedFile } from './already-fixed-proof.ts'
import { isLiveObservation } from './live-observation.ts'

type Db = ReturnType<typeof getServiceClient>

export interface LastDeploy {
  at: string
  commit: string
  /** Files that deploy changed and the diagnosis names; empty = not known. */
  files: string[]
  /** The same in one line: the page and every prompt say it in these words. */
  line: string
}

const MAX_FILES = 3
/** Newest first; staging deploys and failed ones in between are passed over. */
const DEPLOYS_READ = 50

/** `row`: the report, with project_id, created_at, report_group_id and what filesNamedByReport reads. Never throws. */
export async function lastDeployBefore(db: Db, row: Record<string, unknown>): Promise<LastDeploy | null> {
  const { project_id: projectId, created_at: createdAt, report_group_id: groupId } = row
  if (typeof projectId !== 'string' || typeof createdAt !== 'string') return null
  try {
    let first = createdAt
    if (typeof groupId === 'string') {
      const { data, error } = await db.from('reports').select('created_at').eq('project_id', projectId).eq('report_group_id', groupId).order('created_at', { ascending: true }).limit(1)
      if (error) return null
      const earliest = (data as Array<{ created_at: string }> | null)?.[0]?.created_at
      if (earliest && Date.parse(earliest) < Date.parse(first)) first = earliest
    }
    const { data, error } = await db
      .from('deploy_observations')
      .select('observed_at, observed_commit, source, environment, ok')
      .eq('project_id', projectId)
      .eq('ok', true)
      .lt('observed_at', first)
      .order('observed_at', { ascending: false })
      .limit(DEPLOYS_READ)
    if (error) return null
    const deploy = ((data ?? []) as Array<{ observed_at: string; observed_commit: string | null; source: string; environment: string | null; ok: boolean }>).find(
      (d) => isLiveObservation(d) && /^[0-9a-f]{7,40}$/i.test(d.observed_commit!),
    )
    if (!deploy) return null
    const facts = { at: deploy.observed_at, commit: deploy.observed_commit!, files: await namedFilesOf(db, projectId, deploy.observed_commit!, row) }
    return { ...facts, line: lineOf(facts) }
  } catch {
    return null
  }
}

async function namedFilesOf(db: Db, projectId: string, commit: string, row: Record<string, unknown>): Promise<string[]> {
  const text = (v: unknown) => (typeof v === 'string' ? v : null)
  const s2 = (row.stage2_analysis as Record<string, unknown> | null) ?? {}
  // The diagnosis only: a file the reporter typed is not what the diagnosis names.
  const named = filesNamedByReport({ summary: text(row.summary), component: text(row.component), stage2_analysis: { rootCause: text(s2.rootCause), suggestedFix: text(s2.suggestedFix) } })
  if (named.length === 0) return []
  const { data, error } = await db.from('fix_attempts').select('files_changed').eq('project_id', projectId).or(`merge_commit_sha.eq.${commit},live_commit.eq.${commit}`).limit(20)
  if (error) return []
  const changed = ((data ?? []) as Array<{ files_changed: string[] | null }>).flatMap((a) => a.files_changed ?? [])
  return [...new Set(changed)].filter((f) => touchesNamedFile([f], named)).slice(0, MAX_FILES)
}

function lineOf(d: Omit<LastDeploy, 'line'>): string {
  const line = `Last deploy before the first report: ${new Date(d.at).toISOString().slice(0, 16).replace('T', ' ')} UTC, commit ${d.commit.slice(0, 12)}.`
  return d.files.length > 0 ? `${line} It changed ${d.files.join(', ')}, which the diagnosis names.` : line
}
