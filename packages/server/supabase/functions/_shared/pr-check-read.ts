/**
 * FILE: packages/server/supabase/functions/_shared/pr-check-read.ts
 * PURPOSE: Reading "Mushi check" rows (ADR 0116) where the full check is not
 *          needed: the console's Pull requests list and its Merge button.
 *          No rules, no GitHub: the api function stays within its upload
 *          budget (scripts/deploy-edge-function.test.mjs).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { onlyAdvisoryGaps, type PrCheckItem, type PrCheckMode, type PrCheckOutcome } from './pr-check-types.ts'

export interface PrCheckRow {
  id: string
  project_id: string
  repo: string
  pr_number: number
  head_sha: string
  base_ref: string | null
  title: string | null
  author: string | null
  from_fork: boolean
  status: 'running' | 'waiting' | 'done'
  outcome: PrCheckOutcome
  checks: PrCheckItem[]
  reasons: string[]
  ui_touched: boolean
  screens_run_id: string | null
  check_run_id: number | null
  post_error: string | null
  override_by: string | null
  override_reason: string | null
  overridden_at: string | null
  created_at: string
  updated_at: string
  completed_at: string | null
}

export const PR_CHECK_COLUMNS = 'id, project_id, repo, pr_number, head_sha, base_ref, title, author, from_fork, status, outcome, checks, reasons, ui_touched, screens_run_id, check_run_id, post_error, override_by, override_reason, overridden_at, created_at, updated_at, completed_at'

/** The newest check of each PR (any head), keyed `owner/repo#number` (lower-case repo). */
export async function latestPrChecks(db: SupabaseClient, projectId: string, prs: ReadonlyArray<{ repo: string; number: number }>): Promise<Map<string, PrCheckRow>> {
  const out = new Map<string, PrCheckRow>()
  if (prs.length === 0) return out
  const numbers = [...new Set(prs.map((p) => p.number))].slice(0, 200)
  const { data, error } = await db
    .from('pr_checks')
    .select(PR_CHECK_COLUMNS)
    .eq('project_id', projectId)
    .in('pr_number', numbers)
    .order('created_at', { ascending: false })
    .limit(600)
  // A server without the table (before its migration) shows no check.
  if (error) return out
  for (const r of (data ?? []) as PrCheckRow[]) {
    const key = `${r.repo}#${r.pr_number}`
    if (!out.has(key)) out.set(key, r)
  }
  return out
}

/** What the console shows for a PR: its check of the CURRENT head; an older head's check is stale. */
export interface MushiCheckView {
  id: string
  headSha: string
  stale: boolean
  status: PrCheckRow['status']
  outcome: PrCheckOutcome
  reasons: string[]
  checks: PrCheckItem[]
  postError: string | null
  override: { reason: string; at: string } | null
  checkedAt: string
  /** Its screens run still holds a picture of at least one side (GET …/pr-checks/:checkId/screens shows them). */
  hasScreens?: boolean
}

/** Runs read in one query: a capture has at most 8 pages on 2 sides (branch-capture.ts), so 50 stay under the 1,000 rows a read returns. */
const RUNS_PER_READ = 50

/** The checks (by id) whose screens run still holds a picture. A read that fails names none: the link is only missing. */
export async function checksWithPictures(db: SupabaseClient, projectId: string, rows: ReadonlyArray<Pick<PrCheckRow, 'id' | 'screens_run_id'>>): Promise<Set<string>> {
  const runIds = [...new Set(rows.map((r) => r.screens_run_id).filter((id): id is string => Boolean(id)))]
  const parts = Array.from({ length: Math.ceil(runIds.length / RUNS_PER_READ) }, (_, i) => runIds.slice(i * RUNS_PER_READ, (i + 1) * RUNS_PER_READ))
  const stored = new Set<string>()
  await Promise.all(parts.map(async (ids) => {
    const { data } = await db.from('ux_surfaces').select('run_id, thumbs').eq('project_id', projectId).in('run_id', ids).limit(1000)
    for (const s of (data ?? []) as Array<{ run_id: string; thumbs: { scorecard?: unknown } | null }>) {
      if (Array.isArray(s.thumbs?.scorecard) && s.thumbs.scorecard.length > 0) stored.add(s.run_id)
    }
  }))
  return new Set(rows.filter((r) => r.screens_run_id && stored.has(r.screens_run_id)).map((r) => r.id))
}

export function mushiCheckView(row: PrCheckRow, currentHead: string | null): MushiCheckView {
  return {
    id: row.id,
    headSha: row.head_sha,
    stale: currentHead !== null && currentHead !== row.head_sha,
    status: row.status,
    outcome: row.outcome,
    // Every stored item: the write (pr-check-db.ts) and the table bound the lists. A second, lower
    // limit here once cut the last two, so a hold could reach the console without the item it is from.
    // A check stored before 2026-12-24 can hold an empty reason: never shown as a line of its own.
    reasons: (row.reasons ?? []).filter((r) => r.trim() !== ''),
    checks: row.checks ?? [],
    postError: row.post_error,
    override: row.override_reason && row.overridden_at ? { reason: row.override_reason, at: row.overridden_at } : null,
    checkedAt: row.completed_at ?? row.updated_at,
  }
}

/** May the console merge this head without a person's override? (The console's Merge button, ADR 0088.) */
export function prCheckBlocksMerge(row: (Pick<PrCheckRow, 'outcome' | 'status' | 'override_reason'> & { checks?: PrCheckRow['checks'] | null }) | null, mode: PrCheckMode): string | null {
  if (mode !== 'block' || !row) return null
  if (row.override_reason) return null
  if (row.status !== 'done') return 'Mushi check is still running on this head. Wait for it, or override it with a reason.'
  if (row.outcome === 'hold') return 'Mushi check holds this head. Fix it, or override it with a reason.'
  // ADR 0122: a side-by-side look that timed out is the only gap: neutral, never a merge stop.
  if (row.outcome === 'not_checked' && onlyAdvisoryGaps(row.checks)) return null
  if (row.outcome === 'not_checked') return 'Mushi check could not check this head. Look yourself, then override it with a reason.'
  return null
}

// ─────────────────────────────────────────────────────────────────────────────
// CI and workflow configuration (ADR 0116): a change to it always waits for a person
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Files that decide what CI runs, who must review and what ships: a change to
 * one always holds for a person, whoever opened the pull request (the Mushi
 * App included), and Mushi never merges it on its own. The merge audit found
 * the App changing 8 workflows (release-mobile.yml among them) on a repo
 * whose ruleset required only `gate`, then merging its own PR.
 */
const CI_CONFIG = [
  /^\.github\/(workflows|actions)\//i,
  /^\.github\/(dependabot\.ya?ml|CODEOWNERS)$/i,
  /^(docs\/)?CODEOWNERS$/,
  /(^|\/)\.gitlab-ci\.ya?ml$/i,
  /^\.circleci\//i,
  /^\.buildkite\//i,
  /(^|\/)azure-pipelines[^/]*\.ya?ml$/i,
  /(^|\/)bitbucket-pipelines\.ya?ml$/i,
  /(^|\/)\.travis\.ya?ml$/i,
  /(^|\/)Jenkinsfile$/,
  /(^|\/)codemagic\.ya?ml$/i,
  /^\.husky\//,
  /(^|\/)lefthook(-local)?\.ya?ml$/i,
]

export function isCiConfigPath(path: string): boolean {
  return CI_CONFIG.some((re) => re.test(path))
}

/** One gate that refused a merge (gated-merge.ts GateFailure). */
interface MushiGateFailure {
  code: 'CI_CONFIG_NEEDS_PERSON' | 'MUSHI_CHECK_HOLD' | 'MUSHI_CHECK_NOT_RUN'
  message: string
  overridable: boolean
}

/**
 * What "Mushi check" says about merging this head (ADR 0116), for every merge
 * path (gated-merge.ts: the console, the merge queue, verified merges, trains).
 *   - Mushi merging on its own never merges a CI or workflow change.
 *   - In block mode a Hold, a Not checked or a check still running stops
 *     every merge; the one way past is an owner's override on the check
 *     itself (audited, shown on GitHub), not a second override at merge time.
 *   - Mushi merging on its own also waits for a check of this exact head.
 */
export async function mushiCheckMergeRefusals(
  db: SupabaseClient,
  input: { projectId: string; repo: string; number: number; headSha: string; service: boolean; files: () => Promise<readonly string[] | null> },
): Promise<MushiGateFailure[]> {
  const out: MushiGateFailure[] = []
  if (input.service) {
    const files = await input.files()
    if (files === null) out.push({ code: 'CI_CONFIG_NEEDS_PERSON', message: 'Mushi Mushi could not list this pull request\'s files, so it cannot tell whether it changes CI; a person merges it.', overridable: true })
    else if (files.some(isCiConfigPath)) {
      out.push({ code: 'CI_CONFIG_NEEDS_PERSON', message: `It changes CI or workflow files (${files.filter(isCiConfigPath).slice(0, 3).join(', ')}): a person reviews and merges it, never Mushi Mushi on its own.`, overridable: true })
    }
  }
  const { data: s } = await db.from('project_settings').select('pr_check_mode').eq('project_id', input.projectId).maybeSingle()
  if ((s as { pr_check_mode?: string } | null)?.pr_check_mode !== 'block') return out
  const { data: row } = await db
    .from('pr_checks')
    .select('outcome, status, override_reason, checks')
    .eq('project_id', input.projectId)
    .eq('repo', input.repo.toLowerCase())
    .eq('pr_number', input.number)
    .eq('head_sha', input.headSha)
    .maybeSingle()
  if (!row) {
    if (input.service) out.push({ code: 'MUSHI_CHECK_NOT_RUN', message: 'Mushi check has not checked this commit yet, so Mushi Mushi does not merge it on its own.', overridable: true })
    return out
  }
  const why = prCheckBlocksMerge(row as Pick<PrCheckRow, 'outcome' | 'status' | 'override_reason' | 'checks'>, 'block')
  if (why) out.push({ code: 'MUSHI_CHECK_HOLD', message: `${why} The override is on the pull request's Mushi check line (Fixes, Pull requests).`, overridable: false })
  return out
}
