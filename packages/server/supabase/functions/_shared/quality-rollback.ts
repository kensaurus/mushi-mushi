/**
 * FILE: packages/server/supabase/functions/_shared/quality-rollback.ts
 * PURPOSE: "Revert this fix" and "Roll back this release" from the console
 *          (ADR 0102). Both end in a result a person can read: every step
 *          that ran, what it did, what failed and why, and what was not done.
 *
 *   revertFix        a merged fix → the revert PR the regression path opens
 *                    (fix-verify-github.ts openRevertPr), recorded as a
 *                    fix_regressions row with signal 'person_asked'. Asking
 *                    twice returns the open revert PR. A fix that shipped
 *                    inside a batch is reverted file by file: when another
 *                    fix of that batch changed one of its files, the revert
 *                    would undo that fix too, so it stops and names them
 *                    until the person confirms exactly that list.
 *   rollbackRelease  a merged release train → one revert PR of the release
 *                    merge, and, when the app set a deploy workflow, a run of
 *                    it on a branch at the commit before the release. Stored
 *                    in release_rollbacks; the row is claimed before anything
 *                    runs, so a second request for the same release returns
 *                    the first instead of redeploying again.
 *
 * Mushi never merges a revert on its own. A revert is refused when a later
 * commit on the default branch touched the same files (revertSafety): it
 * would undo that work too.
 *
 * GitHub is injected (RollbackGithub), so tests run without a token.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { revertSafety, type CompareSummary } from './fix-verify.ts'
import type { GithubRepoRef } from './github.ts'

export type StepStatus = 'done' | 'failed' | 'skipped'

export interface RollbackStep {
  /** Plain words: "Opened the revert pull request". */
  label: string
  status: StepStatus
  /** What happened, or why it failed or was skipped. */
  detail: string
  url?: string | null
}

export interface RollbackResult {
  ok: boolean
  /** One sentence for the result screen's headline. */
  headline: string
  steps: RollbackStep[]
  revertPrUrl: string | null
  deployRunUrl: string | null
  /**
   * Revert of a batch-merged fix: the other fixes of the batch it would also
   * undo (they changed the same files). Non-empty with `needsConfirm` when
   * nothing ran yet: send their ids back as `alsoUndo` to go ahead.
   */
  alsoUndoes?: AlsoUndone[]
  needsConfirm?: boolean
  /** Roll back: this release was already rolled back (or is being); nothing ran again. */
  alreadyStarted?: boolean
}

/** Another fix a batch revert would undo with this one. */
export interface AlsoUndone {
  id: string
  title: string
  prUrl: string | null
  /** The files both fixes changed (at most 20). */
  files: string[]
}

export interface RollbackGithub {
  /** A token for the repo with contents + pull requests write; null when the app has no GitHub access. */
  token: (projectId: string, repo: GithubRepoRef) => Promise<string | null>
  defaultBranch: (token: string, ref: GithubRepoRef) => Promise<string | null>
  /** Files a PR changed (the fix's own files); null when it cannot be read. */
  prFiles: (token: string, ref: GithubRepoRef, n: number) => Promise<string[] | null>
  /** Files a commit changed against its first parent, and that parent; null when it cannot be read. */
  commitFiles: (token: string, ref: GithubRepoRef, sha: string) => Promise<{ files: string[]; parent: string | null } | null>
  compare: (token: string, ref: GithubRepoRef, base: string, head: string) => Promise<CompareSummary | null>
  openRevert: (input: { token: string; ref: GithubRepoRef; defaultBranch: string; mergeSha: string; paths: readonly string[]; title: string; prUrl: string | null }) => Promise<{ url: string; number: number; branch: string }>
  /** Point a branch at a commit (create or move). */
  setBranch: (token: string, ref: GithubRepoRef, branch: string, sha: string) => Promise<void>
  /** Run a workflow_dispatch workflow on a branch; the run's page when GitHub tells it, else the workflow's runs page. */
  dispatch: (token: string, ref: GithubRepoRef, workflowPath: string, branch: string) => Promise<{ url: string }>
}

function repoRef(full: string): GithubRepoRef | null {
  const m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(full.trim())
  return m ? { owner: m[1], repo: m[2] } : null
}

function prRef(prUrl: string | null | undefined): { ref: GithubRepoRef; n: number } | null {
  const m = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/pull\/(\d+)/.exec(prUrl ?? '')
  return m ? { ref: { owner: m[1], repo: m[2] }, n: Number(m[3]) } : null
}

function msg(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 240)
}

const MAX_REVERT_FILES = 200

// ─────────────────────────────────────────────────────────────────────────────
// Revert this fix
// ─────────────────────────────────────────────────────────────────────────────

export interface RevertFixAttempt {
  id: string
  project_id: string
  pr_url: string | null
  pr_number: number | null
  summary: string | null
  merged_at: string | null
  merge_commit_sha: string | null
  merged_via_pr_number: number | null
  merged_via_pr_url: string | null
}

/** The merge commit a fix reached the default branch with: its own merge, else its batch's merge, else unknown. */
export async function fixMergeSha(db: SupabaseClient, attempt: RevertFixAttempt): Promise<{ sha: string; viaBatch: boolean } | null> {
  if (attempt.merge_commit_sha && !attempt.merged_via_pr_number) return { sha: attempt.merge_commit_sha, viaBatch: false }
  if (attempt.merged_via_pr_number) {
    // A fix folded into a batch PR merges with the batch: the train that carried that PR.
    const { data } = await db
      .from('release_trains')
      .select('merge_sha')
      .eq('project_id', attempt.project_id)
      .eq('pr_number', attempt.merged_via_pr_number)
      .not('merge_sha', 'is', null)
      .limit(1)
    const sha = ((data ?? []) as Array<{ merge_sha: string }>)[0]?.merge_sha ?? attempt.merge_commit_sha
    return sha ? { sha, viaBatch: true } : null
  }
  const { data: gate } = await db.from('fix_merge_gates').select('merge_sha').eq('fix_attempt_id', attempt.id).not('merge_sha', 'is', null).limit(1)
  const sha = ((gate ?? []) as Array<{ merge_sha: string }>)[0]?.merge_sha
  return sha ? { sha, viaBatch: false } : null
}

export interface RevertFixInput {
  attempt: RevertFixAttempt
  now: Date
  /** The ids of other batch fixes the person agreed to undo too (exactly the list a first answer named). */
  alsoUndo?: readonly string[]
  /**
   * Runs right before the first write (the regression row, then the revert PR).
   * False stops the revert with nothing written: the route's audit row could not be written.
   */
  beforeWrite?: (also: readonly AlsoUndone[]) => Promise<boolean>
}

/** The batch's other fixes that changed any of `files`; null when one of them cannot be read (then nothing is reverted). */
async function batchOverlap(db: SupabaseClient, gh: RollbackGithub, token: string, attempt: RevertFixAttempt, files: readonly string[]): Promise<AlsoUndone[] | { unreadable: string }> {
  const { data, error } = await db
    .from('fix_attempts')
    .select('id, pr_url, pr_number, summary, merged_via_pr_url')
    .eq('project_id', attempt.project_id)
    .eq('merged_via_pr_number', attempt.merged_via_pr_number as number)
    .neq('id', attempt.id)
    .limit(50)
  if (error) return { unreadable: 'Mushi Mushi could not list the other fixes in that batch.' }
  // PR numbers are per repository: the same batch is the same batch PR, else a fix of the same repo.
  const repoOf = (url: string | null | undefined) => {
    const r = prRef(url)
    return r ? `${r.ref.owner}/${r.ref.repo}`.toLowerCase() : null
  }
  const batchUrl = attempt.merged_via_pr_url?.toLowerCase() ?? null
  const myRepo = repoOf(attempt.merged_via_pr_url) ?? repoOf(attempt.pr_url)
  const sameBatch = (f: { pr_url: string | null; merged_via_pr_url: string | null }) =>
    batchUrl && f.merged_via_pr_url ? f.merged_via_pr_url.toLowerCase() === batchUrl : myRepo !== null && (repoOf(f.merged_via_pr_url) ?? repoOf(f.pr_url)) === myRepo
  const mine = new Set(files)
  const out: AlsoUndone[] = []
  for (const f of ((data ?? []) as Array<{ id: string; pr_url: string | null; pr_number: number | null; summary: string | null; merged_via_pr_url: string | null }>).filter(sameBatch)) {
    const title = (f.summary ?? '').trim().split('\n')[0]!.slice(0, 120) || (f.pr_number ? `fix #${f.pr_number}` : `fix ${f.id.slice(0, 8)}`)
    const pr = prRef(f.pr_url)
    if (!pr) return { unreadable: `Mushi Mushi cannot read which files "${title}" changed, so it cannot tell whether this revert would undo it too.` }
    const theirs = await gh.prFiles(token, pr.ref, pr.n).catch(() => null)
    if (!theirs) return { unreadable: `Mushi Mushi could not list the files "${title}" changed, so it cannot tell whether this revert would undo it too.` }
    const shared = theirs.filter((p) => mine.has(p))
    if (shared.length) out.push({ id: f.id, title, prUrl: f.pr_url, files: shared.slice(0, 20) })
  }
  return out
}

const sameIds = (a: readonly string[], b: readonly string[]) => a.length === b.length && [...a].sort().every((x, i) => x === [...b].sort()[i])

export async function revertFix(db: SupabaseClient, gh: RollbackGithub, input: RevertFixInput): Promise<RollbackResult> {
  const { attempt } = input
  const steps: RollbackStep[] = []
  let alsoUndoes: AlsoUndone[] = []
  const done = (ok: boolean, headline: string, revertPrUrl: string | null = null, extra: Partial<RollbackResult> = {}): RollbackResult => ({ ok, headline, steps, revertPrUrl, deployRunUrl: null, ...(alsoUndoes.length ? { alsoUndoes } : {}), ...extra })

  if (!attempt.merged_at && !attempt.merged_via_pr_number) {
    steps.push({ label: 'Find the merge', status: 'failed', detail: 'This fix is not merged, so there is nothing to revert. Close its pull request instead.' })
    return done(false, 'Nothing to revert: this fix is not merged.')
  }
  // Asked before: the open revert PR is the answer.
  const { data: prior } = await db.from('fix_regressions').select('id, revert_state, revert_pr_url').eq('fix_attempt_id', attempt.id).eq('signal', 'person_asked').maybeSingle()
  const priorRow = prior as { id: string; revert_state: string; revert_pr_url: string | null } | null
  if (priorRow?.revert_state === 'pr_opened' && priorRow.revert_pr_url) {
    steps.push({ label: 'Open the revert pull request', status: 'done', detail: 'A revert for this fix is already open.', url: priorRow.revert_pr_url })
    return done(true, 'A revert pull request for this fix is already open.', priorRow.revert_pr_url)
  }

  const merge = await fixMergeSha(db, attempt)
  if (!merge) {
    steps.push({ label: 'Find the merge', status: 'failed', detail: 'Mushi Mushi does not know which commit this fix merged as. Revert it on GitHub by hand.' })
    return done(false, 'The revert could not start: the merge commit is unknown.')
  }
  steps.push({
    label: 'Find the merge',
    status: 'done',
    detail: merge.viaBatch
      ? `The fix shipped inside batch #${attempt.merged_via_pr_number} (commit ${merge.sha.slice(0, 7)}). Only its own files are restored, to before that batch.`
      : `Merged as commit ${merge.sha.slice(0, 7)}.`,
  })

  const pr = prRef(attempt.pr_url) ?? prRef(attempt.merged_via_pr_url)
  if (!pr) {
    steps.push({ label: 'List the files', status: 'failed', detail: 'The fix has no GitHub pull request Mushi Mushi can read.' })
    return done(false, 'The revert could not start: no pull request to read.')
  }
  const token = await gh.token(attempt.project_id, pr.ref).catch(() => null)
  if (!token) {
    steps.push({ label: 'Reach GitHub', status: 'failed', detail: 'No GitHub access for this app with write rights. Check the GitHub connection in Settings.' })
    return done(false, 'The revert could not start: no GitHub access.')
  }

  const ownPr = prRef(attempt.pr_url)
  const files = ownPr ? await gh.prFiles(token, ownPr.ref, ownPr.n).catch(() => null) : null
  if (!files || files.length === 0) {
    steps.push({ label: 'List the files', status: 'failed', detail: 'Mushi Mushi could not list every file the fix changed.' })
    return done(false, 'Not reverted: the changed files could not be listed.')
  }
  if (files.length > MAX_REVERT_FILES) {
    steps.push({ label: 'List the files', status: 'failed', detail: `The fix changed ${files.length} files; Mushi Mushi reverts at most ${MAX_REVERT_FILES}. Revert it on GitHub.` })
    return done(false, 'Not reverted: the fix is too large to revert from here.')
  }
  steps.push({ label: 'List the files', status: 'done', detail: `${files.length} ${files.length === 1 ? 'file' : 'files'}.` })

  // A batch-merged fix is reverted by restoring its files to before the batch: any other fix of the
  // batch that changed one of those files is undone with it. Say which, and go on only when the
  // person confirmed exactly those.
  if (merge.viaBatch) {
    const overlap = await batchOverlap(db, gh, token, attempt, files)
    if ('unreadable' in overlap) {
      steps.push({ label: 'Check the other fixes in the batch', status: 'failed', detail: `${overlap.unreadable} Revert it on GitHub by hand.` })
      return done(false, 'Not reverted: Mushi Mushi could not check the other fixes in that batch.')
    }
    alsoUndoes = overlap
    if (overlap.length === 0) {
      steps.push({ label: 'Check the other fixes in the batch', status: 'done', detail: 'No other fix in the batch changed these files, so the revert undoes only this fix.' })
    } else if (!sameIds(input.alsoUndo ?? [], overlap.map((o) => o.id))) {
      const names = overlap.map((o) => `"${o.title}"`).join(', ')
      steps.push({ label: 'Check the other fixes in the batch', status: 'skipped', detail: `This revert would also undo ${overlap.length === 1 ? 'another fix' : `${overlap.length} other fixes`} from the same batch, because they changed the same files: ${names}. Nothing was reverted.` })
      return done(false, `Not reverted yet: it would also undo ${overlap.length === 1 ? '1 other fix' : `${overlap.length} other fixes`}. Confirm to revert them together, or revert only this fix's lines on GitHub.`, null, { needsConfirm: true })
    } else {
      steps.push({ label: 'Check the other fixes in the batch', status: 'done', detail: `You confirmed: the revert also undoes ${overlap.map((o) => `"${o.title}"`).join(', ')}.` })
    }
  }

  if (input.beforeWrite && !(await input.beforeWrite(alsoUndoes))) {
    steps.push({ label: 'Record it in the audit log', status: 'failed', detail: 'Mushi Mushi could not record this revert in the audit log, so it stopped. Nothing was changed.' })
    return done(false, 'Not reverted: the audit log could not be written. Try again in a minute.', null, { needsConfirm: false })
  }

  const regressionId = await upsertPersonAsked(db, attempt, merge.sha, priorRow?.id ?? null)
  const result = await openSafeRevert(gh, { token, ref: pr.ref, mergeSha: merge.sha, paths: files, title: (attempt.summary ?? '').trim() || `fix #${attempt.pr_number ?? ''}`, prUrl: attempt.pr_url }, steps)
  if (regressionId) {
    await db
      .from('fix_regressions')
      .update({ revert_state: result.url ? 'pr_opened' : result.notSafe ? 'not_safe' : 'failed', revert_pr_url: result.url, detail: result.url ? 'A person asked to revert it from the console.' : result.reason })
      .eq('id', regressionId)
  }
  if (result.url) {
    await db.from('fix_events').insert({
      fix_attempt_id: attempt.id,
      project_id: attempt.project_id,
      kind: 'revert_opened',
      status: 'pending',
      label: 'Revert PR opened (asked from the console)',
      detail: `${result.url} (Mushi Mushi never merges a revert on its own)`,
      at: input.now.toISOString(),
      dedupe_key: `revert_opened:${attempt.id}:${merge.sha}:person`,
      payload: { url: result.url, signal: 'person_asked' },
    })
    return done(true, 'Revert pull request opened. Merge it on GitHub to undo the fix.', result.url)
  }
  return done(false, result.notSafe ? 'Not reverted: a later change touched the same files.' : 'Not reverted: GitHub refused a step.')
}

async function upsertPersonAsked(db: SupabaseClient, attempt: RevertFixAttempt, mergeSha: string, priorId: string | null): Promise<string | null> {
  if (priorId) {
    await db.from('fix_regressions').update({ merge_sha: mergeSha, revert_state: 'none', revert_pr_url: null }).eq('id', priorId)
    return priorId
  }
  const { data } = await db
    .from('fix_regressions')
    .insert({ fix_attempt_id: attempt.id, project_id: attempt.project_id, merge_sha: mergeSha, signal: 'person_asked', detail: 'A person asked to revert it from the console.', revert_state: 'none' })
    .select('id')
    .maybeSingle()
  return (data as { id?: string } | null)?.id ?? null
}

/** Safety check, then the revert PR. Pushes its steps; never throws. */
async function openSafeRevert(
  gh: RollbackGithub,
  r: { token: string; ref: GithubRepoRef; mergeSha: string; paths: string[]; title: string; prUrl: string | null },
  steps: RollbackStep[],
): Promise<{ url: string | null; notSafe: boolean; reason: string }> {
  const defaultBranch = await gh.defaultBranch(r.token, r.ref).catch(() => null)
  if (!defaultBranch) {
    steps.push({ label: 'Check later changes', status: 'failed', detail: 'Mushi Mushi could not read the default branch.' })
    return { url: null, notSafe: false, reason: 'Mushi Mushi could not read the default branch.' }
  }
  const compare = await gh.compare(r.token, r.ref, r.mergeSha, defaultBranch).catch(() => null)
  const safety = revertSafety(r.paths, compare)
  if (!safety.safe) {
    steps.push({ label: 'Check later changes', status: 'failed', detail: `${safety.reason} Revert it on GitHub by hand, keeping the later work.` })
    return { url: null, notSafe: true, reason: safety.reason }
  }
  steps.push({ label: 'Check later changes', status: 'done', detail: 'No later commit touched these files.' })
  try {
    const pr = await gh.openRevert({ token: r.token, ref: r.ref, defaultBranch, mergeSha: r.mergeSha, paths: r.paths, title: r.title, prUrl: r.prUrl })
    steps.push({ label: 'Open the revert pull request', status: 'done', detail: `#${pr.number} on ${pr.branch}. Mushi Mushi never merges a revert on its own.`, url: pr.url })
    return { url: pr.url, notSafe: false, reason: '' }
  } catch (err) {
    steps.push({ label: 'Open the revert pull request', status: 'failed', detail: `GitHub refused: ${msg(err)}` })
    return { url: null, notSafe: false, reason: `GitHub refused: ${msg(err)}` }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Roll back this release
// ─────────────────────────────────────────────────────────────────────────────

export interface RollbackTrain {
  id: string
  project_id: string
  repo: string
  pr_number: number | null
  state: string
  merge_sha: string | null
}

/** Branch the redeploy runs on: `mushi/rollback-<short merge sha>`. */
export function rollbackBranchName(mergeSha: string): string {
  return `mushi/rollback-${mergeSha.slice(0, 12)}`
}

/** A rollback row as the result screen shows it again (a second request for the same release). */
export interface StoredRollback {
  id: string
  state: string
  steps: unknown
  revert_pr_url: string | null
  deploy_run_url: string | null
  created_at: string
}

/** This release's rollback that still stands: running, done or partial, and not lifted. Null when none. */
export async function standingRollback(db: SupabaseClient, trainId: string): Promise<StoredRollback | null> {
  const { data } = await db
    .from('release_rollbacks')
    .select('id, state, steps, revert_pr_url, deploy_run_url, created_at')
    .eq('train_id', trainId)
    .neq('state', 'failed')
    .is('lifted_at', null)
    .order('created_at', { ascending: false })
    .limit(1)
  return ((data ?? []) as StoredRollback[])[0] ?? null
}

/** The answer for a release already rolled back: what the first request did, and that nothing ran again. */
export function alreadyRolledBack(row: StoredRollback): RollbackResult {
  const steps = (Array.isArray(row.steps) ? row.steps : []) as RollbackStep[]
  return {
    ok: row.state !== 'failed',
    headline: row.state === 'running'
      ? 'This release is being rolled back already. Nothing was started again.'
      : 'This release was already rolled back. Nothing was started again; lift its freeze first to roll it back once more.',
    steps,
    revertPrUrl: row.revert_pr_url,
    deployRunUrl: row.deploy_run_url,
    alreadyStarted: true,
  }
}

export async function rollbackRelease(
  db: SupabaseClient,
  gh: RollbackGithub,
  input: { train: RollbackTrain; workflowPath: string | null; userId: string; now: Date },
): Promise<RollbackResult> {
  const { train } = input
  const steps: RollbackStep[] = []
  let revertPrUrl: string | null = null
  let deployRunUrl: string | null = null
  let claimId: string | null = null

  const finish = async (headline: string): Promise<RollbackResult> => {
    const anyFailed = steps.some((s) => s.status === 'failed')
    const anyDone = steps.some((s) => s.status === 'done' && (s.url ?? null) !== null)
    const state = !anyFailed ? 'done' : anyDone ? 'partial' : 'failed'
    if (train.merge_sha) {
      // The stored row is the freeze: no fix merges and no train opens on this repo until it lifts.
      steps.push({
        label: 'Freeze merges',
        status: 'done',
        detail: revertPrUrl
          ? `Mushi Mushi merges no fix on ${train.repo} until the revert pull request merges, so the next release cannot ship this change again.`
          : `Mushi Mushi merges no fix on ${train.repo} until an owner or admin lifts the freeze in Fixes → Quality gate.`,
      })
      const outcome = { state, steps: steps.slice(0, 10), revert_pr_url: revertPrUrl, deploy_run_url: deployRunUrl }
      if (claimId) await db.from('release_rollbacks').update(outcome).eq('id', claimId)
      // Before migration 20261205900000 there is no claim: the row is written at the end, as before.
      else await db.from('release_rollbacks').insert({ project_id: train.project_id, train_id: train.id, repo: train.repo, merge_sha: train.merge_sha, requested_by: input.userId, ...outcome })
    }
    return { ok: state !== 'failed', headline, steps, revertPrUrl, deployRunUrl }
  }

  if (train.state !== 'merged' || !train.merge_sha) {
    steps.push({ label: 'Find the release', status: 'failed', detail: 'This release is not merged, so there is nothing to roll back.' })
    return { ok: false, headline: 'Nothing to roll back: this release is not merged.', steps, revertPrUrl, deployRunUrl }
  }

  // Claim the release first (unique while it stands, migration 20261205900000): a second request,
  // a double click or a retry gets the first one back and never redeploys twice.
  const { data: claimed, error: claimErr } = await db
    .from('release_rollbacks')
    .insert({ project_id: train.project_id, train_id: train.id, repo: train.repo, merge_sha: train.merge_sha, state: 'running', steps: [], requested_by: input.userId })
    .select('id')
    .single()
  const claimCode = (claimErr as { code?: string } | null)?.code
  if (claimCode === '23505') {
    const first = await standingRollback(db, train.id)
    if (first) return alreadyRolledBack(first)
  }
  // 23514: the state check from before migration 20261205900000 has no 'running'. Go on without a
  // claim (the route already returned a standing rollback) and write the row at the end, as before.
  if ((claimErr || !claimed) && claimCode !== '23514') {
    steps.push({ label: 'Start the rollback', status: 'failed', detail: 'Mushi Mushi could not record the rollback, so it did nothing. Try again in a minute.' })
    return { ok: false, headline: 'Not rolled back: nothing ran.', steps, revertPrUrl, deployRunUrl }
  }
  claimId = claimCode === '23514' ? null : (claimed as { id: string }).id
  const ref = repoRef(train.repo)
  if (!ref) {
    steps.push({ label: 'Find the release', status: 'failed', detail: `"${train.repo}" is not a GitHub repository name.` })
    return finish('The rollback could not start.')
  }
  steps.push({ label: 'Find the release', status: 'done', detail: `Release${train.pr_number ? ` #${train.pr_number}` : ''} merged as commit ${train.merge_sha.slice(0, 7)}.` })

  const token = await gh.token(train.project_id, ref).catch(() => null)
  if (!token) {
    steps.push({ label: 'Reach GitHub', status: 'failed', detail: 'No GitHub access for this app with write rights. Check the GitHub connection in Settings.' })
    return finish('The rollback could not start: no GitHub access.')
  }
  const commit = await gh.commitFiles(token, ref, train.merge_sha).catch(() => null)
  if (!commit || commit.files.length === 0) {
    steps.push({ label: 'List the files', status: 'failed', detail: 'Mushi Mushi could not list the files the release changed.' })
    return finish('Not rolled back: the release\'s files could not be listed.')
  }
  if (commit.files.length > MAX_REVERT_FILES) {
    steps.push({ label: 'List the files', status: 'failed', detail: `The release changed ${commit.files.length} files; Mushi Mushi reverts at most ${MAX_REVERT_FILES}. Revert it on GitHub.` })
    return finish('Not rolled back: the release is too large to revert from here.')
  }
  steps.push({ label: 'List the files', status: 'done', detail: `${commit.files.length} ${commit.files.length === 1 ? 'file' : 'files'}.` })

  const prUrl = train.pr_number ? `https://github.com/${ref.owner}/${ref.repo}/pull/${train.pr_number}` : null
  const revert = await openSafeRevert(gh, { token, ref, mergeSha: train.merge_sha, paths: commit.files, title: `release${train.pr_number ? ` #${train.pr_number}` : ''}`, prUrl }, steps)
  revertPrUrl = revert.url

  // The redeploy: the app's deploy workflow on a branch at the commit before the release.
  if (!input.workflowPath) {
    steps.push({ label: 'Redeploy the version before', status: 'skipped', detail: 'No deploy workflow is set for this app, so the live site changes when the revert merges. Set one in Fixes → Quality gate to redeploy at once.' })
  } else if (!commit.parent) {
    steps.push({ label: 'Redeploy the version before', status: 'failed', detail: 'Mushi Mushi could not read the commit before the release.' })
  } else {
    const branch = rollbackBranchName(train.merge_sha)
    try {
      await gh.setBranch(token, ref, branch, commit.parent)
      const run = await gh.dispatch(token, ref, input.workflowPath, branch)
      deployRunUrl = run.url
      steps.push({ label: 'Redeploy the version before', status: 'done', detail: `Started ${input.workflowPath} on ${branch} (commit ${commit.parent.slice(0, 7)}). Watch it finish on GitHub.`, url: run.url })
    } catch (err) {
      steps.push({ label: 'Redeploy the version before', status: 'failed', detail: `GitHub refused: ${msg(err)}. The app's GitHub connection may lack Actions write.` })
    }
  }

  const headline = revertPrUrl && deployRunUrl
    ? 'Rolling back: the version before is deploying, and a revert pull request keeps the code in step.'
    : revertPrUrl
      ? 'Revert pull request opened. Merge it on GitHub to roll the release back.'
      : deployRunUrl
        ? 'The version before is deploying, but the revert pull request was not opened.'
        : 'Not rolled back. See the steps for why.'
  return finish(headline)
}
