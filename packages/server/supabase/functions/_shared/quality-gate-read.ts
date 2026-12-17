/**
 * FILE: packages/server/supabase/functions/_shared/quality-gate-read.ts
 * PURPOSE: The small, read-only side of the quality gate (ADR 0102) that the
 *          shared merge gate (gated-merge.ts) needs: the app's gate mode, the
 *          stored verdict of a PR head, and the release freezes a rollback
 *          set. It evaluates nothing: the merge queue, the release trains,
 *          the verified merge and the console's "Check again" evaluate a head
 *          (quality-gate-db.ts) before they merge it, and store the verdict.
 *
 * WHY a separate file: gated-merge.ts is in every api function, and those sit
 * at the Supabase upload limit (scripts/deploy-edge-function.test.mjs). The
 * evaluation code (quality-gate.ts, quality-gate-db.ts) stays out of them.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { isAgentAccount } from './fix-decisions.ts'

export type QualityGateMode = 'off' | 'warn' | 'block'
export type StoredVerdict = 'ship' | 'hold' | 'needs_you'

function isMissing(error: { code?: string } | null | undefined): boolean {
  return error?.code === '42P01' || error?.code === '42703' || error?.code === 'PGRST204' || error?.code === 'PGRST205'
}

/**
 * The app's gate mode; 'off' when the gate's columns are not there yet (the
 * migration is not applied), so every path merges as before the gate. A row
 * without a valid mode reads as the default, block.
 */
export async function readQualityMode(db: SupabaseClient, projectId: string): Promise<QualityGateMode> {
  const { data, error } = await db.from('project_settings').select('quality_gate_mode').eq('project_id', projectId).maybeSingle()
  if (error) {
    if (isMissing(error as { code?: string })) return 'off'
    throw new Error(`quality mode read failed: ${error.message}`)
  }
  const mode = (data as { quality_gate_mode?: unknown } | null)?.quality_gate_mode
  return mode === 'off' || mode === 'warn' || mode === 'block' ? mode : 'block'
}

/**
 * "Only the owner merges" (project_settings.owner_merges_only, off by default; owner, 2026-12-17): in
 * such an app Mushi merges nothing, whatever the review, the risk or "Decide for me" says. A read that
 * fails answers 'unread', which refuses like on; a database before the column answers off.
 */
export async function ownerMergesOnly(db: SupabaseClient, projectId: string): Promise<'on' | 'off' | 'unread'> {
  try {
    const { data, error } = await db.from('project_settings').select('owner_merges_only').eq('project_id', projectId).maybeSingle()
    if (error) return isMissing(error as { code?: string }) ? 'off' : 'unread'
    return (data as { owner_merges_only?: unknown } | null)?.owner_merges_only === true ? 'on' : 'off'
  } catch {
    return 'unread'
  }
}

/** The line a merge, a queue row or a decision shows in such an app. */
export const OWNER_MERGES_MESSAGE = 'Only the owner merges in this app. Open the fix and merge it there, signed in as an owner.'

/**
 * The stored verdict of this exact head (fix_quality_checks), or null when none
 * was stored. An approval is a person's: one an AI agent's account left does not count.
 */
export async function readStoredVerdict(
  db: SupabaseClient,
  fixAttemptId: string,
  headSha: string,
): Promise<{ verdict: StoredVerdict; reasons: string[]; approvedAt: string | null } | null> {
  const { data, error } = await db
    .from('fix_quality_checks')
    .select('verdict, reasons, approved_at, approved_by')
    .eq('fix_attempt_id', fixAttemptId)
    .eq('head_sha', headSha)
    .maybeSingle()
  if (error) {
    if (isMissing(error as { code?: string })) return null
    throw new Error(`quality verdict read failed: ${error.message}`)
  }
  if (!data) return null
  const row = data as { verdict: StoredVerdict; reasons?: unknown; approved_at?: string | null; approved_by?: string | null }
  return { verdict: row.verdict, reasons: Array.isArray(row.reasons) ? (row.reasons as string[]) : [], approvedAt: isAgentAccount(row.approved_by) ? null : (row.approved_at ?? null) }
}

// ─────────────────────────────────────────────────────────────────────────────
// The freeze after a rollback (ADR 0102): once a release of a repository is
// rolled back, Mushi merges no fix and opens no release train there until the
// revert pull request merges (the freeze lifts itself) or an owner or admin
// lifts it with a reason. Otherwise the next train ships the bad change again.
// ─────────────────────────────────────────────────────────────────────────────

export interface ReleaseFreeze {
  id: string
  repo: string
  mergeSha: string
  revertPrUrl: string | null
  createdAt: string
}

/**
 * The open freezes of an app (all its repositories, or one), newest first. A
 * freeze whose revert pull request merged is lifted here. `isMerged` answers
 * null when GitHub cannot be read: the freeze then stays.
 */
export async function activeFreezes(
  db: SupabaseClient,
  input: { projectId: string; repo?: string | null; isMerged?: (prUrl: string) => Promise<boolean | null>; now: Date },
): Promise<ReleaseFreeze[]> {
  const { data, error } = await db
    .from('release_rollbacks')
    .select('id, repo, merge_sha, revert_pr_url, created_at')
    .eq('project_id', input.projectId)
    .is('lifted_at', null)
    .order('created_at', { ascending: false })
    .limit(20)
  if (error) {
    if (isMissing(error as { code?: string })) return []
    throw new Error(`freeze read failed: ${error.message}`)
  }
  const want = input.repo?.toLowerCase() ?? null
  const out: ReleaseFreeze[] = []
  for (const r of (data ?? []) as Array<{ id: string; repo: string; merge_sha: string; revert_pr_url: string | null; created_at: string }>) {
    if (want && r.repo.toLowerCase() !== want) continue
    if (r.revert_pr_url && input.isMerged && (await input.isMerged(r.revert_pr_url).catch(() => null)) === true) {
      await db.from('release_rollbacks').update({ lifted_at: input.now.toISOString(), lift_reason: 'The revert pull request merged.' }).eq('id', r.id).is('lifted_at', null)
      continue
    }
    out.push({ id: r.id, repo: r.repo, mergeSha: r.merge_sha, revertPrUrl: r.revert_pr_url, createdAt: r.created_at })
  }
  return out
}

/** One sentence for a merge refusal, a train row or the console banner. */
export function freezeMessage(f: ReleaseFreeze): string {
  return f.revertPrUrl
    ? `A release of ${f.repo} was rolled back, so Mushi Mushi merges no fix there until its revert pull request merges (${f.revertPrUrl}). An owner or admin can lift the freeze in Fixes → Quality gate.`
    : `A release of ${f.repo} was rolled back, so Mushi Mushi merges no fix there until an owner or admin lifts the freeze in Fixes → Quality gate.`
}

/** An owner or admin lifts a freeze (the route checks the role and audits it). False when it was not open. */
export async function liftFreeze(db: SupabaseClient, input: { projectId: string; id: string; userId: string; reason: string; now: Date }): Promise<boolean> {
  const { data, error } = await db
    .from('release_rollbacks')
    .update({ lifted_at: input.now.toISOString(), lifted_by: input.userId, lift_reason: input.reason.slice(0, 300) })
    .eq('id', input.id)
    .eq('project_id', input.projectId)
    .is('lifted_at', null)
    .select('id')
  if (error) throw new Error(`freeze lift failed: ${error.message}`)
  return Array.isArray(data) && data.length > 0
}
