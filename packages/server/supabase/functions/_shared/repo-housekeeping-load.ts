/**
 * FILE: packages/server/supabase/functions/_shared/repo-housekeeping-load.ts
 * PURPOSE: Database and GitHub reads for the repo clean-up (ADR 0051): what
 *          Mushi recorded for a project, and the preview built from it and
 *          from fresh GitHub lists. The run (repo-housekeeping-run.ts) reads
 *          the same rows again before it changes anything.
 *
 * A failed read never becomes "nothing to clean": it throws, and the route
 * answers an error. A table that is not there yet (ci_cost_fix_jobs on an
 * older database) counts as no rows.
 */

import type { getServiceClient } from './db.ts'
import { parseGithubRepoUrl } from './github.ts'
import { isHousekeepingAction, HOUSEKEEPING_ACTIONS } from './repo-housekeeping-acts.ts'
import {
  branchCandidates,
  prCandidates,
  type BranchCandidate,
  type FixAttemptPr,
  type GhPull,
  type KeptItem,
  type PrCandidate,
  type RecordedBranch,
  type RepoFacts,
  type ReviewRow,
} from './repo-housekeeping.ts'
import { ghClient, headCommitDates, listBranches, listPulls, readPull, readRepo, type FetchLike } from './repo-housekeeping-github.ts'

type Db = ReturnType<typeof getServiceClient>

const PAGE = 1000
const MAX_ROWS = 10_000
/**
 * Closed PRs read per repo by list, then one by one for recorded numbers the
 * list missed. It was 5 pages and 20 reads: most of glot.it's 307 "kept" rows
 * were PRs Mushi had not read (live walk 2026-12-01). The pages are read at
 * once from the Link header.
 */
const CLOSED_PAGES = 15
const CLOSED_SINGLE_READS = 40
const OPEN_PAGES = 5
/** GitHub API calls left below which the preview stops (other Mushi work shares the token's quota). */
export const PREVIEW_GITHUB_FLOOR = 300
export const NO_TOKEN =
  'No GitHub token is stored for this app. Store a fine-grained token with "Contents: Read and write" and "Pull requests: Read and write" on the repository in the app’s GitHub settings (add "Administration: Read and write" to turn on automatic branch deletion). The Mushi Mushi GitHub App is not used for clean-up.'
/** Kept items returned per repo (the rest are counted). */
const KEPT_SHOWN = 100

/** Fix statuses after which the agent no longer pushes. Anything else counts as running. */
const FIX_TERMINAL = new Set(['completed', 'completed_no_pr', 'failed', 'skipped_no_context', 'cancelled', 'canceled', 'no_change', 'superseded'])

export function isMissingTable(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  if (error.code === '42P01' || error.code === 'PGRST205' || error.code === '42703' || error.code === 'PGRST204') return true
  return /does not exist|could not find the table|schema cache/i.test(error.message ?? '')
}

export function repoFromPrUrl(prUrl: string | null | undefined): string | null {
  if (!prUrl) return null
  const ref = parseGithubRepoUrl(prUrl.split('/pull/')[0])
  return ref ? `${ref.owner}/${ref.repo}`.toLowerCase() : null
}

function prNumberOf(prUrl: string | null | undefined, n: number | null | undefined): number | null {
  if (typeof n === 'number' && n > 0) return n
  const m = /\/pull\/(\d+)/.exec(prUrl ?? '')
  return m ? Number(m[1]) : null
}

class MissingColumnError extends Error {}

async function readAll<T>(db: Db, table: string, columns: string, projectId: string, opts: { optional?: boolean; orderBy?: string; missingColumn?: boolean } = {}): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; from < MAX_ROWS; from += PAGE) {
    const { data, error } = await db.from(table).select(columns).eq('project_id', projectId).order(opts.orderBy ?? 'created_at', { ascending: false }).range(from, from + PAGE - 1)
    if (error) {
      // Before isMissingTable, which also reads 42703 as "no table".
      if (opts.missingColumn && isMissingColumn(error)) throw new MissingColumnError(`${table}: ${error.message}`)
      if (opts.optional && isMissingTable(error)) return []
      throw new Error(`${table} read failed: ${error.message}`)
    }
    const rows = (data ?? []) as T[]
    out.push(...rows)
    if (rows.length < PAGE) break
  }
  return out
}

export interface Recorded {
  branches: RecordedBranch[]
  attempts: FixAttemptPr[]
  /** Branch names a running Mushi row may still push to (any repo of the project). */
  activeBranches: Set<string>
}

/** Everything Mushi recorded for the project's branches and fix PRs. */
// A branch is done once its change shipped, through its own PR or a batch (merged_at reads shipped_at).
const FIX_COLUMNS = 'id, report_id, status, branch, branch_name, pr_url, pr_number, pr_state, merged_at:shipped_at, created_at'

/** A column the database does not have yet (a migration not applied): 42703 / PGRST204. */
export function isMissingColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false
  if (error.code === '42703' || error.code === 'PGRST204') return true
  return /column .* does not exist|could not find the .* column/i.test(error.message ?? '')
}

/**
 * Fix attempts with merged_via_pr_number (migration 20261201100000), or
 * without it on a database that does not have the column yet.
 */
async function readFixes<T>(db: Db, projectId: string): Promise<T[]> {
  try {
    return await readAll<T>(db, 'fix_attempts', `${FIX_COLUMNS}, merged_via_pr_number`, projectId, { missingColumn: true })
  } catch (err) {
    if (!(err instanceof MissingColumnError)) throw err
    return await readAll<T>(db, 'fix_attempts', FIX_COLUMNS, projectId)
  }
}

export async function loadRecorded(db: Db, projectId: string): Promise<Recorded> {
  type Fix = { id: string; report_id: string | null; status: string | null; branch: string | null; branch_name: string | null; pr_url: string | null; pr_number: number | null; pr_state: string | null; merged_at: string | null; created_at: string; merged_via_pr_number?: number | null }
  type Train = { id: string; repo: string | null; branch: string | null; pr_number: number | null; state: string | null }
  type Run = { id: string; branch: string | null; pr_url: string | null; pr_number: number | null; status: string | null }
  type Cost = { id: string; repo: string | null; branch: string | null; pr_number: number | null; status: string | null }
  const [fixes, trains, uxRuns, upgrades, costs] = await Promise.all([
    readFixes<Fix>(db, projectId),
    readAll<Train>(db, 'release_trains', 'id, repo, branch, pr_number, state', projectId),
    readAll<Run>(db, 'ux_runs', 'id, branch, pr_url, pr_number, status', projectId, { optional: true, orderBy: 'started_at' }),
    readAll<Run>(db, 'sdk_upgrade_jobs', 'id, branch, pr_url, pr_number, status', projectId, { optional: true }),
    readAll<Cost>(db, 'ci_cost_fix_jobs', 'id, repo, branch, pr_number, status', projectId, { optional: true }),
  ])
  // A fix whose attempt finished can still get pushes: a cloud review follow-up
  // (ADR 0032) or a merge-queue conflict agent (ADR 0041) working on its PR.
  const busy = new Set<string>()
  const followups = await db.from('fix_review_followups').select('fix_attempt_id, status').eq('project_id', projectId).in('status', ['queued', 'dispatched', 'running'])
  if (followups.error && !isMissingTable(followups.error)) throw new Error(`fix_review_followups read failed: ${followups.error.message}`)
  for (const r of (followups.data ?? []) as Array<{ fix_attempt_id: string | null }>) if (r.fix_attempt_id) busy.add(r.fix_attempt_id)
  const conflicts = await db.from('fix_merge_queue').select('fix_attempt_id, state').eq('project_id', projectId).eq('state', 'resolving')
  if (conflicts.error) throw new Error(`fix_merge_queue read failed: ${conflicts.error.message}`)
  for (const r of (conflicts.data ?? []) as Array<{ fix_attempt_id: string | null }>) if (r.fix_attempt_id) busy.add(r.fix_attempt_id)

  const branches: RecordedBranch[] = []
  const attempts: FixAttemptPr[] = []
  const activeBranches = new Set<string>()
  const add = (source: RecordedBranch['source'], id: string, repo: string | null, branch: string | null, pr: number | null, active: boolean, shipped?: { shippedIn: number; shippedAt: string | null }) => {
    if (!branch) return
    if (active) activeBranches.add(branch)
    if (repo) branches.push({ source, sourceId: id, repo: repo.toLowerCase(), branch, prNumber: pr, active, ...(shipped ?? {}) })
  }
  for (const f of fixes) {
    const active = !FIX_TERMINAL.has((f.status ?? '').toLowerCase()) || busy.has(f.id)
    const repo = repoFromPrUrl(f.pr_url)
    const pr = prNumberOf(f.pr_url, f.pr_number)
    const via = typeof f.merged_via_pr_number === 'number' && f.merged_via_pr_number > 0 && f.merged_at ? { shippedIn: f.merged_via_pr_number, shippedAt: f.merged_at } : undefined
    for (const b of new Set([f.branch, f.branch_name].filter((x): x is string => !!x))) add('fix_attempt', f.id, repo, b, pr, active, via)
    if (repo && pr) {
      const merged = !!f.merged_at || (f.pr_state ?? '').toLowerCase() === 'merged'
      attempts.push({ id: f.id, reportId: f.report_id, repo, prNumber: pr, createdAt: f.created_at, active, merged })
    }
  }
  for (const t of trains) add('release_train', t.id, t.repo, t.branch, t.pr_number, t.state === 'building' || t.state === 'testing')
  for (const r of uxRuns) add('ux_run', r.id, repoFromPrUrl(r.pr_url), r.branch, prNumberOf(r.pr_url, r.pr_number), r.status === 'running')
  for (const r of upgrades) add('sdk_upgrade', r.id, repoFromPrUrl(r.pr_url), r.branch, prNumberOf(r.pr_url, r.pr_number), r.status === 'queued' || r.status === 'running')
  for (const r of costs) add('ci_cost_fix', r.id, r.repo, r.branch, r.pr_number, r.status === 'queued' || r.status === 'running')
  return { branches, attempts, activeBranches }
}

/** Latest AI reviews of the given fixes. */
export async function loadReviews(db: Db, projectId: string, fixIds: string[]): Promise<ReviewRow[]> {
  const out: ReviewRow[] = []
  const chunks: string[][] = []
  for (let i = 0; i < fixIds.length; i += 100) chunks.push(fixIds.slice(i, i + 100))
  // Five reads at a time: one after another, a big app's reviews added seconds to the clean-up list.
  for (let i = 0; i < chunks.length; i += 5) {
    const results = await Promise.all(
      chunks.slice(i, i + 5).map((ids) =>
        db.from('fix_reviews').select('fix_attempt_id, verdict, head_sha, summary, reviewed_at, created_at').eq('project_id', projectId).in('fix_attempt_id', ids),
      ),
    )
    for (const { data, error } of results) {
      if (error) throw new Error(`fix_reviews read failed: ${error.message}`)
      for (const r of (data ?? []) as Array<{ fix_attempt_id: string; verdict: string | null; head_sha: string | null; summary: string | null; reviewed_at: string | null; created_at: string }>) {
        out.push({ fixAttemptId: r.fix_attempt_id, verdict: r.verdict, headSha: r.head_sha, summary: r.summary, at: r.reviewed_at ?? r.created_at })
      }
    }
  }
  return out
}

/** PR numbers riding (or queued for) a release train, by repo. */
export async function loadRiding(db: Db, projectId: string): Promise<Map<string, Set<number>>> {
  const { data, error } = await db.from('fix_merge_queue').select('repo, pr_number, state, train_id').eq('project_id', projectId).not('train_id', 'is', null)
  if (error) throw new Error(`fix_merge_queue read failed: ${error.message}`)
  const out = new Map<string, Set<number>>()
  for (const r of (data ?? []) as Array<{ repo: string | null; pr_number: number | null; state: string }>) {
    if (!r.repo || !r.pr_number || r.state === 'merged' || r.state === 'removed') continue
    const k = r.repo.toLowerCase()
    out.set(k, new Set([...(out.get(k) ?? []), r.pr_number]))
  }
  return out
}

export interface HousekeepingActionRow {
  id: string
  organization_id: string
  project_id: string | null
  action: string
  payload: Record<string, unknown>
  payload_sha256: string
  reason: string | null
  status: string
  requested_by: string
  requested_at: string
  approved_by: string | null
  approved_at: string | null
  expires_at: string | null
  executed_at: string | null
  result: Record<string, unknown> | null
  error: string | null
  connector_kind?: string | null
}

export const ACTION_COLUMNS = 'id, organization_id, project_id, action, payload, payload_sha256, reason, status, requested_by, requested_at, approved_by, approved_at, expires_at, executed_at, result, error, connector_kind'

/** A run ends itself after two minutes, and the platform stops one long before this: still running then means it was cut off. */
const RUN_CUT_OFF_MS = 10 * 60_000
const RUN_STOPPED = 'Stopped before it finished. Ask again for what is left.'

/**
 * End the runs that were cut off, or their items count as "already waiting" for ever and nobody can
 * reject them (BL-141). An item whose commit was kept stays restorable: its branch may be gone.
 */
async function endCutOffRuns(db: Db, rows: HousekeepingActionRow[], now: Date): Promise<HousekeepingActionRow[]> {
  const before = new Date(now.getTime() - RUN_CUT_OFF_MS).toISOString()
  const cut = rows.filter((r) => r.status === 'executing' && r.executed_at && Date.parse(r.executed_at) < Date.parse(before)).map((r) => r.id)
  if (cut.length === 0) return rows
  const end = { status: 'failed', error: RUN_STOPPED, result: { detail: RUN_STOPPED, code: 'RUN_STOPPED' } }
  const { data } = await db.from('connector_actions').update(end).in('id', cut).eq('status', 'executing').lt('executed_at', before).select('id')
  const ended = new Set(((data ?? []) as Array<{ id: string }>).map((r) => r.id))
  if (ended.size > 0) {
    await db.from('repo_housekeeping_items')
      .update({ outcome: 'failed', detail: RUN_STOPPED, updated_at: now.toISOString() })
      .in('action_id', [...ended]).eq('outcome', 'pending').is('deleted_sha', null)
    // The same entry as a run that failed by itself; no person did this one.
    await db.from('org_audit_events').insert(rows.filter((r) => ended.has(r.id)).map((r) => ({
      organization_id: r.organization_id, project_id: r.project_id, actor_id: null, action: 'connector_action.failed',
      resource_type: 'connector_action', resource_id: r.id, metadata: { action: r.action, detail: RUN_STOPPED },
    }))).then(() => {}, () => {})
  }
  return rows.map((r) => (ended.has(r.id) ? { ...r, ...end } : r))
}

/** The project's clean-up actions, newest first; a run that was cut off is ended first. */
export async function loadActions(db: Db, projectId: string, now: Date, limit = 30): Promise<HousekeepingActionRow[]> {
  const { data, error } = await db
    .from('connector_actions')
    .select(ACTION_COLUMNS)
    .eq('project_id', projectId)
    .in('action', [...HOUSEKEEPING_ACTIONS])
    .order('requested_at', { ascending: false })
    .limit(limit)
  if (error) throw new Error(`connector_actions read failed: ${error.message}`)
  const rows = ((data ?? []) as HousekeepingActionRow[]).filter((r) => r.connector_kind === 'github' && isHousekeepingAction(r.action))
  return await endCutOffRuns(db, rows, now)
}

/** `repo|key` of every item in a clean-up still waiting or running. */
export function pendingKeys(actions: HousekeepingActionRow[]): Set<string> {
  const out = new Set<string>()
  for (const a of actions) {
    if (!['pending_approval', 'approved', 'executing'].includes(a.status)) continue
    const repo = String((a.payload as { repo?: unknown }).repo ?? '').toLowerCase()
    const items = (a.payload as { items?: unknown }).items
    if (Array.isArray(items)) for (const it of items) if (it && typeof (it as { key?: unknown }).key === 'string') out.add(`${repo}|${(it as { key: string }).key}`)
    if (a.action === 'set_delete_branch_on_merge') out.add(`${repo}|setting:delete_branch_on_merge`)
  }
  return out
}

/** Bound GitHub repos of a project, owner/name lower case. */
export async function boundRepos(db: Db, projectId: string): Promise<string[]> {
  const { data, error } = await db.from('project_repos').select('repo_url').eq('project_id', projectId)
  if (error) throw new Error(`project_repos read failed: ${error.message}`)
  const out = new Set<string>()
  for (const r of (data ?? []) as Array<{ repo_url: string | null }>) {
    const ref = parseGithubRepoUrl(r.repo_url ?? '')
    if (ref) out.add(`${ref.owner}/${ref.repo}`.toLowerCase())
  }
  return [...out]
}

export interface RepoPreview {
  repo: string
  /** Why this repo could not be read; the lists are empty then. */
  error: string | null
  defaultBranch: string | null
  deleteBranchOnMerge: boolean | null
  /** The token can turn the setting on. */
  canChangeSetting: boolean
  settingPending: boolean
  branches: BranchCandidate[]
  prs: PrCandidate[]
  kept: KeptItem[]
  keptCount: number
  /** Recorded branches already gone from GitHub. */
  gone: number
  /** A GitHub list stopped at its page cap: some candidates may be missing. */
  truncated: boolean
}

export interface PreviewDeps {
  fetch: FetchLike
  now: () => Date
  /** The project's stored GitHub token (ADR 0037's legacy-backed path: never the App installation or the platform token). */
  token: (db: Db, projectId: string) => Promise<string | null>
}

/** One repo's preview: fresh GitHub lists against what Mushi recorded. */
export async function previewRepo(
  db: Db,
  deps: PreviewDeps,
  input: { projectId: string; repo: string; recorded: Recorded; reviews: ReviewRow[]; riding: Set<number>; pending: Set<string>; staleDays: number },
): Promise<RepoPreview> {
  const repo = input.repo
  const empty: RepoPreview = { repo, error: null, defaultBranch: null, deleteBranchOnMerge: null, canChangeSetting: false, settingPending: input.pending.has(`${repo}|setting:delete_branch_on_merge`), branches: [], prs: [], kept: [], keptCount: 0, gone: 0, truncated: false }
  const token = await deps.token(db, input.projectId)
  if (!token) return { ...empty, error: NO_TOKEN }
  const gh = ghClient(deps.fetch, token)
  const recordedHere = input.recorded.branches.filter((b) => b.repo === repo)
  // The repo, its branches and its open and closed PRs are read at once: one
  // after another, a big repo's list took longer than the console waits
  // (TIMEOUT at 15 s on glot.it and Solo Boss, live walk 2026-12-01).
  const [info, branchList, openList, closedList] = await Promise.all([
    readRepo(gh, repo),
    listBranches(gh, repo),
    listPulls(gh, repo, 'open', OPEN_PAGES),
    recordedHere.some((b) => b.prNumber) ? listPulls(gh, repo, 'closed', CLOSED_PAGES) : Promise.resolve(null),
  ])
  if (!info.info) return { ...empty, error: info.status === 404 ? 'GitHub did not find this repository with the stored token.' : `GitHub answered ${info.status || 'nothing'} when Mushi Mushi read the repository.` }
  if (!branchList.ok || !openList.ok) return { ...empty, defaultBranch: info.info.defaultBranch, deleteBranchOnMerge: info.info.deleteBranchOnMerge, error: 'GitHub did not list the branches or open pull requests. Try again in a minute.' }
  const existing = new Set(branchList.branches.map((b) => b.name))
  const wanted = new Set(recordedHere.filter((b) => existing.has(b.branch) && b.prNumber).map((b) => b.prNumber as number))
  const closedPulls = new Map<number, GhPull>()
  const unreadPulls = new Set<number>()
  const missingPulls = new Set<number>()
  let closedTruncated = false
  const openFixNumbers = input.recorded.attempts.filter((a) => a.repo === repo && openList.pulls.some((p) => p.number === a.prNumber)).map((a) => a.prNumber)
  const headCommitAtP = headCommitDates(gh, repo, openFixNumbers)
  if (wanted.size > 0 && closedList) {
    const closed = closedList
    closedTruncated = closed.truncated
    for (const p of closed.pulls) if (wanted.has(p.number)) closedPulls.set(p.number, p)
    // The ones the list missed, read at once (they were read one by one: live walk 2026-12-01).
    const openNumbers = new Set(openList.pulls.map((p) => p.number))
    const notListed = [...wanted].filter((n) => !closedPulls.has(n) && !openNumbers.has(n)).sort((a, b) => b - a)
    const missing = notListed.slice(0, CLOSED_SINGLE_READS)
    for (const n of notListed.slice(CLOSED_SINGLE_READS)) unreadPulls.add(n)
    const singles = await Promise.all(missing.map((n) => readPull(gh, repo, n)))
    singles.forEach((one, i) => {
      if (one.pull && one.pull.state === 'closed') closedPulls.set(missing[i]!, one.pull)
      else if (!one.pull) missingPulls.add(missing[i]!)
    })
  }
  if (gh.remaining < PREVIEW_GITHUB_FLOOR) return { ...empty, defaultBranch: info.info.defaultBranch, deleteBranchOnMerge: info.info.deleteBranchOnMerge, error: `Fewer than ${PREVIEW_GITHUB_FLOOR} GitHub API calls are left this hour for this token. Try again later.` }
  const headCommitAt = await headCommitAtP
  const facts: RepoFacts = { repo, defaultBranch: info.info.defaultBranch, branches: branchList.branches, openPulls: openList.pulls, closedPulls, unreadPulls, missingPulls, headCommitAt, ciState: headCommitAt.ci, truncated: branchList.truncated || openList.truncated || closedTruncated || openFixNumbers.length > 50 }
  const pending = new Set([...input.pending].filter((k) => k.startsWith(`${repo}|`)).map((k) => k.slice(repo.length + 1)))
  const b = branchCandidates(facts, recordedHere, pending)
  const p = prCandidates(facts, input.recorded.attempts, input.reviews, { staleDays: input.staleDays, now: deps.now(), riding: input.riding, pending, activeBranches: input.recorded.activeBranches })
  const kept = [...b.kept, ...p.kept]
  return {
    repo,
    error: null,
    defaultBranch: info.info.defaultBranch,
    deleteBranchOnMerge: info.info.deleteBranchOnMerge,
    canChangeSetting: info.info.canAdmin,
    settingPending: empty.settingPending,
    branches: b.candidates,
    prs: p.candidates,
    kept: kept.slice(0, KEPT_SHOWN),
    keptCount: kept.length,
    gone: b.gone,
    truncated: facts.truncated,
  }
}
