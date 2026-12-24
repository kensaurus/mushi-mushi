/**
 * FILE: packages/server/supabase/functions/_shared/revert-prs.ts
 * PURPOSE: Revert PRs Mushi opened after a regression (fix-verifier, ADR 0047):
 *          keep `fix_regressions.revert_state` true to GitHub, and let the
 *          console close the stale ones (and undo that).
 *
 * REGRESSION (live data, 2026-12-01): 152 fix_regressions rows (42 revert
 * PRs) sat at revert_state 'pr_opened' forever. Nothing read the PR again, so
 * a revert merged or closed on GitHub still read "opened", and the 7 still
 * open on glot.it since 7-8 Nov showed nowhere a person would act on them.
 *
 *   syncRevertPrs   the ci-sync tick: up to `limit` revert PRs, each read once
 *                   from GitHub (many regression rows share one revert PR),
 *                   oldest-checked first, every REVERT_RECHECK_MS. Merged →
 *                   'pr_merged', closed → 'pr_closed', open → stamped only.
 *   closeRevertPrs  "Close them" (console): close each PR on GitHub, branch
 *                   kept, then 'pr_closed'. The fix stays on main.
 *   reopenRevertPrs its Undo: reopen on GitHub, then 'pr_opened' again.
 *
 * GitHub calls are injected (RevertGithub) so tests run without a token.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

export type RevertPrState = 'pr_opened' | 'pr_merged' | 'pr_closed'

/** How often an open revert PR is read again. */
export const REVERT_RECHECK_MS = 6 * 3600_000
/** Revert PRs read per tick (one GitHub call each). */
export const REVERT_SYNC_LIMIT = 15

export interface RevertRow {
  id: string
  project_id: string
  fix_attempt_id: string
  revert_pr_url: string | null
  revert_state: string
  created_at: string
}

export interface RevertGithub {
  /** A token for the app's repo, or null. */
  token: (projectId: string, prUrl: string) => Promise<string | null>
  /** The PR's state on GitHub, or null when it cannot be read. */
  pull: (token: string, prUrl: string) => Promise<{ state: string; merged: boolean } | null>
  /** Close or reopen the PR (PATCH state); true when GitHub did it. Branches are never touched. */
  setState: (token: string, prUrl: string, state: 'open' | 'closed') => Promise<boolean>
}

/** The state a revert row takes from GitHub's answer. */
export function revertStateFromPull(pr: { state: string; merged: boolean }): RevertPrState {
  if (pr.merged) return 'pr_merged'
  return pr.state === 'closed' ? 'pr_closed' : 'pr_opened'
}

/** One entry per revert PR: the rows that share it, oldest first. */
export function groupByRevertPr<T extends Pick<RevertRow, 'revert_pr_url' | 'created_at'>>(rows: readonly T[]): Array<{ url: string; rows: T[] }> {
  const by = new Map<string, T[]>()
  for (const r of rows) {
    if (!r.revert_pr_url) continue
    by.set(r.revert_pr_url, [...(by.get(r.revert_pr_url) ?? []), r])
  }
  return [...by.entries()]
    .map(([url, list]) => ({ url, rows: [...list].sort((a, b) => a.created_at.localeCompare(b.created_at)) }))
    .sort((a, b) => a.rows[0]!.created_at.localeCompare(b.rows[0]!.created_at))
}

async function setRows(db: SupabaseClient, projectId: string, url: string, patch: Record<string, unknown>, fromState: string): Promise<number> {
  const { data, error } = await db
    .from('fix_regressions')
    .update(patch)
    .eq('project_id', projectId)
    .eq('revert_pr_url', url)
    .eq('revert_state', fromState)
    .select('id')
  if (error) throw new Error(`fix_regressions update failed: ${error.message}`)
  return Array.isArray(data) ? data.length : 0
}

/** The ci-sync phase: bring open revert PRs in line with GitHub. Never throws per PR. */
export async function syncRevertPrs(
  db: SupabaseClient,
  gh: RevertGithub,
  /** `passOver`: reading these was cut twice in a row; they move to the back unread (ci-steps.ts). */
  opts: { now: Date; limit?: number; passOver?: boolean },
): Promise<{ read: number; merged: number; closed: number; open: number; unread: number }> {
  const out = { read: 0, merged: 0, closed: 0, open: 0, unread: 0 }
  const stale = new Date(opts.now.getTime() - REVERT_RECHECK_MS).toISOString()
  const { data, error } = await db
    .from('fix_regressions')
    .select('id, project_id, fix_attempt_id, revert_pr_url, revert_state, created_at')
    .eq('revert_state', 'pr_opened')
    .not('revert_pr_url', 'is', null)
    .or(`revert_checked_at.is.null,revert_checked_at.lt.${stale}`)
    .order('revert_checked_at', { ascending: true, nullsFirst: true })
    .limit(500)
  if (error) throw new Error(`fix_regressions read failed: ${error.message}`)
  const prs = groupByRevertPr((data ?? []) as RevertRow[]).slice(0, opts.limit ?? REVERT_SYNC_LIMIT)
  const tokens = new Map<string, string | null>()
  const nowIso = opts.now.toISOString()
  for (const pr of prs) {
    const projectId = pr.rows[0]!.project_id
    try {
      // One token per project and repo: the token is limited to the PR's repo (ADR 0088).
      const tokenKey = `${projectId}|${pr.url.split('/pull/')[0]!.toLowerCase()}`
      if (!tokens.has(tokenKey)) tokens.set(tokenKey, await gh.token(projectId, pr.url).catch(() => null))
      const token = tokens.get(tokenKey)
      const live = token && !opts.passOver ? await gh.pull(token, pr.url) : null
      if (!live) {
        out.unread++
        // Stamped, so an unreadable PR moves to the back instead of refilling every tick.
        await setRows(db, projectId, pr.url, { revert_checked_at: nowIso }, 'pr_opened')
        continue
      }
      out.read++
      const state = revertStateFromPull(live)
      if (state === 'pr_merged') out.merged++
      else if (state === 'pr_closed') out.closed++
      else out.open++
      await setRows(db, projectId, pr.url, { revert_state: state, revert_checked_at: nowIso, ...(state === 'pr_closed' ? { revert_closed_at: nowIso } : {}) }, 'pr_opened')
    } catch {
      out.unread++
    }
  }
  return out
}

export interface RevertActionResult {
  id: string
  ok: boolean
  message: string
  url?: string | null
}

/**
 * Close (or reopen, for Undo) the revert PRs behind these regression rows.
 * `rows` are already checked for access by the caller. One GitHub call per PR.
 */
export async function setRevertPrs(
  db: SupabaseClient,
  gh: RevertGithub,
  rows: readonly RevertRow[],
  to: 'closed' | 'open',
  now: Date,
): Promise<RevertActionResult[]> {
  const results: RevertActionResult[] = []
  const from = to === 'closed' ? 'pr_opened' : 'pr_closed'
  for (const r of rows) {
    const url = r.revert_pr_url
    if (!url) {
      results.push({ id: r.id, ok: false, message: 'No revert PR.' })
      continue
    }
    if (r.revert_state !== from) {
      results.push({ id: r.id, ok: false, message: to === 'closed' ? 'This revert PR is not open any more.' : 'This revert PR was not closed from here.', url })
      continue
    }
    const token = await gh.token(r.project_id, url).catch(() => null)
    if (!token) {
      results.push({ id: r.id, ok: false, message: 'No GitHub access for this app: check the GitHub connection.', url })
      continue
    }
    const done = await gh.setState(token, url, to).catch(() => false)
    if (!done) {
      results.push({ id: r.id, ok: false, message: to === 'closed' ? 'GitHub did not close the pull request.' : 'GitHub did not reopen the pull request.', url })
      continue
    }
    const nowIso = now.toISOString()
    await setRows(db, r.project_id, url, to === 'closed' ? { revert_state: 'pr_closed', revert_closed_at: nowIso, revert_checked_at: nowIso } : { revert_state: 'pr_opened', revert_closed_at: null, revert_checked_at: nowIso }, from)
    results.push({ id: r.id, ok: true, message: to === 'closed' ? 'Revert closed; the fix stays on your main branch. The revert branch is kept.' : 'Revert PR reopened.', url })
  }
  return results
}
