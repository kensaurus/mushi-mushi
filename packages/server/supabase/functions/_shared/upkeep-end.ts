/**
 * FILE: packages/server/supabase/functions/_shared/upkeep-end.ts
 * PURPOSE: The end of an upkeep run (ADR 0161): one pull request for all its changes, then waiting until a person
 *          or the app's own merge rules decide about it. `skill-runs` calls this for each open run, one at a time.
 *
 * One call does as much as it can, and every step can be repeated: what is on GitHub and in the tables says how far
 * the last call got. So a crash after any step costs one more look and never a second pull request.
 *   closed for new jobs → the run's branch → the pull request → its report → the run points at the report → the fix
 * The report and the fix have the id of the run, so there can be only one of each, and "is this upkeep" is a lookup
 * by id (upkeep-link.ts).
 *
 * Nothing is opened while upkeep is off for the app, whoever closed the run.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { enqueueFixReview } from './fix-review-db.ts'
import { ownerMergesOnly, OWNER_MERGES_MESSAGE } from './owner-merges.ts'
import { canonicalPrUrl } from './pr-substance.ts'
import { defaultBranch, readUpkeepCommit, upkeepRepo } from './upkeep-github.ts'
import { UPKEEP_AGENT, UPKEEP_REPORT_SOURCE } from './upkeep-link.ts'
import { commitsAhead, ensureUpkeepBranch, openUpkeepPullRequest, upkeepBranch, upkeepPullRequests, upkeepPullRequestText, type UpkeepPr } from './upkeep-pull-request.ts'
import { isKept, upkeepHead, upkeepRunIsFull, type UpkeepJobRow, type UpkeepRunRow, type UpkeepSettings } from './upkeep-queue.ts'
import { closeUpkeepRun, UpkeepDbError, upkeepJobs, upkeepSettings } from './upkeep-store.ts'

type Db = SupabaseClient
export const ENDING_COLUMNS = 'id, project_id, status, base_sha, head_sha, branch, sealed_at, end_as, end_by, current_report_id, stop_reason, created_at'
export interface EndingRun extends UpkeepRunRow {
  project_id: string
  end_by: string | null
}
const REPORTER = 'cron:skill-runs'
interface FixRow {
  id: string
  pr_url: string | null
  pr_number: number | null
  pr_state: string | null
  merged_at: string | null
  shipped_at: string | null
}

function must<T>(r: { data: unknown; error: { message?: string; code?: string } | null }): T {
  if (r.error) throw new UpkeepDbError({ message: r.error.message, code: r.error.code })
  return r.data as T
}
/** An insert that a repeated call finds done already: true when it is new. */
function once(r: { error: { message?: string; code?: string } | null }): boolean {
  if (r.error && r.error.code !== '23505') throw new UpkeepDbError({ message: r.error.message, code: r.error.code })
  return !r.error
}

/** What the person reads while the run waits; written only when it says something new. */
async function waitWith(db: Db, run: EndingRun, text: string | null): Promise<'waiting'> {
  if (text !== run.stop_reason) must(await db.from('skill_runs').update({ stop_reason: text && text.slice(0, 1_000), updated_at: new Date().toISOString() }).eq('id', run.id).eq('status', 'collecting'))
  return 'waiting'
}

async function finish(db: Db, run: EndingRun, status: 'done' | 'stopped', why: string): Promise<'done' | 'stopped'> {
  must(await db.from('skill_runs').update({ status, stop_reason: why, updated_at: new Date().toISOString() }).eq('id', run.id).eq('status', 'collecting'))
  return status
}

/** One look at an open upkeep run; `run` was read after it was claimed. Throws when something failed that is worth another try. */
export async function endUpkeepRun(db: Db, run: EndingRun, now = new Date()): Promise<string> {
  const fix = must<FixRow | null>(await db.from('fix_attempts').select('id, pr_url, pr_number, pr_state, merged_at, shipped_at').eq('id', run.id).eq('project_id', run.project_id).eq('agent', UPKEEP_AGENT).maybeSingle())
  const settings = await upkeepSettings(db, run.project_id)
  if (fix) return await follow(db, run, fix, settings, now)
  if (!settings.enabled) return 'off'

  let kept = await keptJobs(db, run, now)
  let end = run
  if (!run.sealed_at) {
    if (!upkeepRunIsFull(settings, kept, now)) return 'collecting'
    if ((await closeUpkeepRun(db, run.project_id, run.id, { as: 'pull_request', by: null, note: null })) !== 'closed') return 'waiting'
    end = { ...run, sealed_at: now.toISOString(), end_as: 'pull_request', stop_reason: null }
    // A job may have been taken in just before the run closed.
    kept = await keptJobs(db, run, now)
  }
  if (kept.length === 0) return await finish(db, end, 'stopped', 'It held no change.')
  return await open(db, end, kept, settings, now)
}

const keptJobs = async (db: Db, run: EndingRun, now: Date): Promise<UpkeepJobRow[]> =>
  (await upkeepJobs(db, run.project_id, run, now)).filter((j) => j.skill_run_id === run.id && isKept(j)).sort((a, b) => a.job - b.job)

async function open(db: Db, run: EndingRun, kept: UpkeepJobRow[], settings: UpkeepSettings, now: Date): Promise<string> {
  const head = upkeepHead(run, kept)
  const commit = head.sha!
  const branch = upkeepBranch(run.id)
  const yourself = `The changes are on the branch ${head.branch}, up to the commit ${commit}. You can merge them yourself and then close this run as merged by hand, or drop it.`

  const repo = await upkeepRepo(db, run.project_id, 'upkeep')
  if (repo.kind === 'none') return await waitWith(db, run, `This app has no GitHub connection, so Mushi Mushi cannot open the pull request. ${yourself}`)
  if (repo.kind === 'unreadable') return await waitWith(db, run, `GitHub did not let Mushi Mushi work on this repository: ${repo.why}. It tries again. ${yourself}`)
  const later = (why: string) => waitWith(db, run, `Mushi Mushi could not read this repository on GitHub just now: ${why}. It tries again.`)
  const main = await defaultBranch(repo)
  if ('why' in main) return await later(main.why)

  const before = await upkeepPullRequests(repo, branch)
  if ('why' in before) return await later(before.why)
  let pr: UpkeepPr | undefined = before.found.find((p) => p.head === commit)
  if (!pr && before.found.length > 0) {
    return await waitWith(db, run, `There is a pull request #${before.found[0]!.number} from the branch ${branch}, and it is not at the commit this run proved. Mushi Mushi leaves it alone. ${yourself}`)
  }
  if (pr?.state === 'merged') return await finish(db, run, 'done', `Merged with pull request #${pr.number}.`)
  if (pr?.state === 'closed') return await finish(db, run, 'stopped', `Its pull request #${pr.number} was closed without a merge.`)
  if (!pr) {
    // What only a machine vouched for is read now, from the branch of its job.
    for (const j of kept.filter((k) => k.state === 'machine_only')) {
      const read = await readUpkeepCommit(repo, { item: j.item, start: j.start_sha, branch: j.branch! }, j.commit_sha!)
      if (read.kind === 'unreadable') return await later(read.why)
      if (read.kind === 'not_pushed') return await waitWith(db, run, `The branch ${j.branch} of job ${j.job} does not end in its commit on GitHub, so Mushi Mushi cannot check it. Push it there, or drop this run.`)
      if (read.problems.length > 0) return await waitWith(db, run, `The commit of job ${j.job} does not keep the limits of a job, so there is no pull request. ${yourself}`)
    }
    // Exactly the commits of this run, in their order, and nothing that came along with them.
    const ahead = await commitsAhead(repo, main.branch, commit)
    if ('why' in ahead) return await later(ahead.why)
    if (ahead.shas.length === 0) return await finish(db, run, 'done', `Its changes are in ${main.branch} already.`)
    if (ahead.shas.join() !== kept.map((j) => j.commit_sha).join()) {
      return await waitWith(db, run, `Besides the changes of this run, its branch holds commits that ${main.branch} does not have, or misses some. Mushi Mushi opens no pull request for that. ${yourself}`)
    }
    const at = await ensureUpkeepBranch(repo, branch, commit)
    if ('why' in at) return await later(at.why)
    if ('elsewhere' in at) return await waitWith(db, run, `The branch ${branch} exists on GitHub at another commit (${at.elsewhere.slice(0, 10)}). Mushi Mushi leaves it alone. Rename or delete it, and it tries again.`)
  }
  const { data } = await db.from('project_settings').select('ready_local_worker_drafts').eq('project_id', run.project_id).maybeSingle()
  const ready = (data as { ready_local_worker_drafts?: boolean | null } | null)?.ready_local_worker_drafts === true
  // Also when it is there as a draft that should be ready: the last call broke off in between, and this one takes the same.
  if (!pr || (pr.state === 'draft' && ready)) pr = await openUpkeepPullRequest(repo, { base: main.branch, branch, commit, ...upkeepPullRequestText(kept, commit), ready })
  return await record(db, run, kept, pr, commit, settings, now)
}

/** The report, the run's link to it, and the fix, in this order: whoever finds the fix also finds that it is upkeep. */
async function record(db: Db, run: EndingRun, kept: UpkeepJobRow[], pr: UpkeepPr, commit: string, settings: UpkeepSettings, now: Date): Promise<string> {
  const at = now.toISOString()
  const url = canonicalPrUrl(pr.url) ?? pr.url
  const notOurs = (what: string) =>
    waitWith(db, run, `Pull request #${pr.number} is open, but another ${what} has the id of this run, so Mushi Mushi cannot follow it. Merge or close it on GitHub, then close this run as merged by hand, or drop it.`)
  const count = `${kept.length} small change${kept.length === 1 ? '' : 's'}`
  const isNew = once(
    await db.from('reports').insert({
      id: run.id,
      project_id: run.project_id,
      source: 'skill_run',
      category: 'other',
      // Fixed words and numbers: names and reasons of the jobs stay in the jobs.
      summary: `Upkeep: ${count}`,
      description: `${count} that keep the behaviour of the app, one commit each, in one pull request. Nobody reported a bug here. The jobs, their numbers and what was checked are on the page Code clean-up, under Improve.`,
      severity: 'low',
      status: 'fixing',
      confidence: 1,
      tags: ['upkeep'],
      custom_metadata: { source: UPKEEP_REPORT_SOURCE },
      reporter_token_hash: REPORTER,
      environment: { upkeep: { run: run.id, changes: kept.length } },
      fix_pr_url: url,
      fix_branch: upkeepBranch(run.id),
    }),
  )
  if (!isNew) {
    // An app may choose the id of a report it sends, so the one that is there has to be ours.
    const there = must<{ project_id: string; reporter_token_hash: string } | null>(await db.from('reports').select('project_id, reporter_token_hash').eq('id', run.id).maybeSingle())
    if (there?.project_id !== run.project_id || there.reporter_token_hash !== REPORTER) return await notOurs('report')
  }
  must(await db.from('skill_runs').update({ current_report_id: run.id, head_sha: commit, branch: upkeepHead(run, kept).branch, stop_reason: null, updated_at: at }).eq('id', run.id).is('current_report_id', null))
  const files = kept.flatMap((j) => (Array.isArray(j.server_check?.['changed']) ? (j.server_check['changed'] as string[]) : j.item.files))
  const isNewFix = once(
    await db.from('fix_attempts').insert({
      id: run.id,
      report_id: run.id,
      project_id: run.project_id,
      agent: UPKEEP_AGENT,
      status: 'completed',
      pr_url: url,
      pr_number: pr.number,
      pr_state: pr.state,
      branch: upkeepBranch(run.id),
      commit_sha: commit,
      files_changed: [...new Set(files)],
      started_at: at,
      completed_at: at,
    }),
  )
  if (!isNewFix) {
    // "Is this upkeep" is asked by this id everywhere, so no other fix may stand in for ours.
    const there = must<{ id: string } | null>(await db.from('fix_attempts').select('id').eq('id', run.id).eq('project_id', run.project_id).eq('agent', UPKEEP_AGENT).maybeSingle())
    if (there?.id !== run.id) return await notOurs('fix')
  }
  await follow(db, { ...run, head_sha: commit }, { id: run.id, pr_url: url, pr_number: pr.number, pr_state: pr.state, merged_at: null, shipped_at: null }, settings, now)
  return 'opened'
}

/** From here on it is a fix like any other; the run only waits for how it ends. */
async function follow(db: Db, run: EndingRun, fix: FixRow, settings: UpkeepSettings, now: Date): Promise<string> {
  const name = `pull request #${fix.pr_number}`
  if (fix.merged_at || fix.shipped_at || fix.pr_state === 'merged') return await finish(db, run, 'done', `Merged with ${name}.`)
  if (fix.pr_state === 'closed') {
    const report = must<{ status: string } | null>(await db.from('reports').select('status').eq('id', run.id).maybeSingle())
    // Closed because it goes on inside another pull request: the report stays in Fixing until that one ships.
    return report?.status === 'fixing' ? 'waiting' : await finish(db, run, 'stopped', `Its ${name} was closed without a merge.`)
  }
  const review = await enqueueFixReview(db, { fixAttemptId: fix.id, projectId: run.project_id, reportId: run.id, prUrl: fix.pr_url! })
  if (review.error) throw new Error(`the review was not queued: ${review.error}`)
  if (run.end_as !== 'release' || !run.end_by || !settings.enabled) return await waitWith(db, run, null)
  if ((await ownerMergesOnly(db, run.project_id)) !== 'off') return await waitWith(db, run, OWNER_MERGES_MESSAGE)
  const ref = /^https:\/\/github\.com\/([^/]+\/[^/]+)\/pull\/\d+/.exec(fix.pr_url ?? '')
  // Once: a pull request that a person took out of the queue stays out.
  must(
    await db.from('fix_merge_queue').upsert(
      { fix_attempt_id: fix.id, project_id: run.project_id, repo: ref![1]!.toLowerCase(), pr_number: fix.pr_number, state: 'queued', queued_by: run.end_by, head_sha: run.head_sha, queued_at: now.toISOString(), updated_at: now.toISOString() },
      { onConflict: 'fix_attempt_id', ignoreDuplicates: true },
    ),
  )
  return await waitWith(db, run, null)
}
