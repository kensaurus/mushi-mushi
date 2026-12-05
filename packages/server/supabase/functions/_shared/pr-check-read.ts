/**
 * FILE: packages/server/supabase/functions/_shared/pr-check-read.ts
 * PURPOSE: Reading "Mushi check" rows (ADR 0116) where the full check is not
 *          needed: the console's Pull requests list and its Merge button.
 *          No rules, no GitHub: the api function stays within its upload
 *          budget (scripts/deploy-edge-function.test.mjs).
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { QualityMode } from './quality-gate.ts'
import type { PrCheckItem, PrCheckOutcome } from './pr-check.ts'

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
}

export function mushiCheckView(row: PrCheckRow, currentHead: string | null): MushiCheckView {
  return {
    id: row.id,
    headSha: row.head_sha,
    stale: currentHead !== null && currentHead !== row.head_sha,
    status: row.status,
    outcome: row.outcome,
    reasons: (row.reasons ?? []).slice(0, 10),
    checks: (row.checks ?? []).slice(0, 10),
    postError: row.post_error,
    override: row.override_reason && row.overridden_at ? { reason: row.override_reason, at: row.overridden_at } : null,
    checkedAt: row.completed_at ?? row.updated_at,
  }
}

/** May the console merge this head without a person's override? (The console's Merge button, ADR 0088.) */
export function prCheckBlocksMerge(row: Pick<PrCheckRow, 'outcome' | 'status' | 'override_reason'> | null, mode: QualityMode): string | null {
  if (mode !== 'block' || !row) return null
  if (row.override_reason) return null
  if (row.status !== 'done') return 'Mushi check is still running on this head. Wait for it, or override it with a reason.'
  if (row.outcome === 'hold') return 'Mushi check holds this head. Fix it, or override it with a reason.'
  if (row.outcome === 'not_checked') return 'Mushi check could not check this head. Look yourself, then override it with a reason.'
  return null
}
