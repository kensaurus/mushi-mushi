/**
 * FILE: packages/server/supabase/functions/_shared/fix-close.ts
 * PURPOSE: Close a fix's pull request without merging, the one way Mushi does
 *          it: GitHub closes the PR, the merge queue drops it, the fix and its
 *          report record "closed unmerged", and the reason becomes a team
 *          note on the report. Used by /pipeline's `close` action and by the
 *          repo clean-up's `close_prs` act (ADR 0051), so both leave the same
 *          trail.
 */

import type { getServiceClient } from './db.ts'
import { fetchWithTimeout } from './http.ts'
import { finalizeFixClosedUnmerged } from './fix-closed-unmerged.ts'
import { postTeamNote } from './reporter-comms.ts'
import { log } from './logger.ts'
import type { GithubRepoRef } from './github.ts'
import type { Decider } from './fix-decisions.ts'

type Db = ReturnType<typeof getServiceClient>

export interface ClosableFix {
  id: string
  project_id: string
  report_id: string | null
  agent: string | null
  branch: string | null
  commit_sha: string | null
  pr_url: string | null
  pr_number: number | null
}

/** PATCH the pull request to closed; true when GitHub took it. */
export async function closePullRequest(token: string, ref: GithubRepoRef, n: number): Promise<boolean> {
  const res = await fetchWithTimeout(`https://api.github.com/repos/${ref.owner}/${ref.repo}/pulls/${n}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: 'closed' }),
  }).catch(() => null)
  return res?.ok === true
}

/** Post a comment on the pull request (Close's opt-in reason); true when GitHub took it. */
export async function commentOnPull(token: string, ref: GithubRepoRef, n: number, body: string): Promise<boolean> {
  const res = await fetchWithTimeout(`https://api.github.com/repos/${ref.owner}/${ref.repo}/issues/${n}/comments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body }),
  }).catch(() => null)
  return res?.ok === true
}

/** PATCH the pull request back to open (the console's Undo of a close); true when GitHub took it. */
export async function reopenPullRequest(token: string, ref: GithubRepoRef, n: number): Promise<boolean> {
  const res = await fetchWithTimeout(`https://api.github.com/repos/${ref.owner}/${ref.repo}/pulls/${n}`, {
    method: 'PATCH',
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: 'open' }),
  }).catch(() => null)
  return res?.ok === true
}

/**
 * Close and record. `closePull` does the GitHub call (injected so tests and
 * callers with their own fetch can run it); everything after it is the same
 * for every caller. The note is "Pull request #n closed without merging: <reason>".
 */
export async function closeFixPullRequest(
  db: Db,
  input: {
    fix: ClosableFix
    prNumber: number
    reason: string
    author: string
    now: Date
    source: 'console'
    decider?: Decider | null
    /**
     * The PR this one was folded into: the person's "Folded into #N", else GitHub's answer
     * (fix-release-ship.ts findFoldingPr), as the webhook asks. A fold is recorded as folded
     * (ADR 0124), not rejected, and the report stays in Fixing behind it.
     */
    findFold?: () => Promise<{ number: number; url: string; replaces?: true } | null>
  },
  closePull: () => Promise<boolean>,
): Promise<{ ok: boolean; message: string }> {
  const { fix, prNumber, reason, author, now } = input
  const closed = await closePull()
  if (!closed) return { ok: false, message: 'GitHub did not close the pull request.' }
  await db
    .from('fix_merge_queue')
    .update({ state: 'removed', detail: `Closed from the console: ${reason}`.slice(0, 500), updated_at: now.toISOString(), claimed_until: null })
    .eq('fix_attempt_id', fix.id)
    .in('state', ['queued', 'waiting', 'resolving', 'blocked'])
  let foldedInto: { number: number; url: string } | null = null
  if (fix.report_id) {
    const done = await finalizeFixClosedUnmerged(
      db,
      { id: fix.id, project_id: fix.project_id, report_id: fix.report_id, agent: fix.agent, branch: fix.branch, commit_sha: fix.commit_sha, pr_url: fix.pr_url, pr_number: fix.pr_number },
      { prNumber, closedAt: now.toISOString(), source: input.source, decider: input.decider ?? null, ...(input.findFold ? { findFold: input.findFold } : {}) },
    ).catch((err) => {
      log.child('fix-close').warn('finalize after a console close failed', { fixId: fix.id, err: String(err).slice(0, 200) })
      return null
    })
    foldedInto = done?.foldedInto ?? null
  }
  let noteErr: string | null = 'No report to keep the note on.'
  if (fix.report_id) {
    const res = await postTeamNote(db, { projectId: fix.project_id, reportId: fix.report_id, body: `Pull request #${prNumber} closed without merging: ${reason}`, authorName: author })
    noteErr = res.ok ? null : `The note was not saved: ${res.error}`
  }
  const fold = foldedInto ? ` Folded into #${foldedInto.number}: the bug stays in Fixing until it ships.` : ''
  return { ok: true, message: noteErr ? `Closed.${fold} ${noteErr}` : `Closed; the reason is a note on the report.${fold}` }
}
