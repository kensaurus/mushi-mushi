/**
 * FILE: packages/server/supabase/functions/_shared/verdict-commit-check.ts
 * PURPOSE: "Check this commit" on a report an agent called already fixed
 *          (ADR 0104, beside ADR 0082).
 *
 * ADR 0082 leaves an unproven "already fixed" verdict open: "nothing
 * confirmed it: the report names no file a commit could be checked against".
 * The person then checked the commit outside Mushi (live walk 2026-12-04, P2).
 * This check reads the commit the agent named from the app's connected GitHub
 * repositories and answers one of:
 *
 *   no_commit       the agent named no commit
 *   no_github       no GitHub repository is connected to the app
 *   no_access       repositories are connected, but Mushi holds no token for them
 *   not_found       the commit could not be read (not there, or GitHub did not answer)
 *   not_on_default  the commit exists but is not on the default branch yet
 *   on_default      it is on the default branch: the page offers "Close as fixed"
 *                   with `closeNote` as the evidence
 *
 * Only the commit the agent named is checked, never a sha the caller sends,
 * so the route cannot be used to look around a repository. A person decides;
 * nothing here closes the report.
 */

import type { getServiceClient } from './db.ts'
import { namedCommits } from './already-fixed-proof.ts'
import { readNamedCommit, type GithubRepoRef } from './github.ts'
import { connectedRepoRefs, repoTokenResolver } from './github-pr-checks.ts'

type Db = ReturnType<typeof getServiceClient>

export type CommitCheckState = 'no_commit' | 'no_github' | 'no_access' | 'not_found' | 'not_on_default' | 'on_default'

export interface CommitCheck {
  state: CommitCheckState
  /** One or two plain sentences for the report page. */
  message: string
  sha: string | null
  repo: string | null
  commitUrl: string | null
  /** For on_default: the evidence "Close as fixed" keeps with the close. */
  closeNote: string | null
}

export interface CommitCheckDeps {
  refs: (db: Db, projectId: string) => Promise<GithubRepoRef[]>
  tokenFor: (db: Db, projectId: string) => Promise<(ref: GithubRepoRef) => Promise<string | null>>
  readCommit: typeof readNamedCommit
}

const DEFAULT_DEPS: CommitCheckDeps = {
  refs: (db, projectId) => connectedRepoRefs(db as never, projectId),
  tokenFor: (db, projectId) => repoTokenResolver(db as never, projectId),
  readCommit: readNamedCommit,
}

function result(state: CommitCheckState, message: string, extra: Partial<CommitCheck> = {}): CommitCheck {
  return { state, message, sha: null, repo: null, commitUrl: null, closeNote: null, ...extra }
}

/** The agent's words on the report's latest "already fixed" attempt, or null. */
async function verdictReason(db: Db, reportId: string, projectId: string): Promise<string | null | undefined> {
  const { data, error } = await db
    .from('fix_attempts')
    .select('error, completed_at, created_at')
    .eq('report_id', reportId)
    .eq('project_id', projectId)
    .eq('failure_category', 'already_fixed')
    .order('created_at', { ascending: false })
    .limit(1)
  if (error) throw new Error(error.message)
  const row = ((data ?? []) as Array<{ error: string | null }>)[0]
  return row ? row.error : undefined
}

export async function checkVerdictCommit(
  db: Db,
  report: { id: string; project_id: string; created_at: string | null },
  deps: CommitCheckDeps = DEFAULT_DEPS,
): Promise<CommitCheck> {
  const reason = await verdictReason(db, report.id, report.project_id)
  if (reason === undefined) return result('no_commit', 'No agent said this is already fixed, so there is no commit to check.')
  const shas = namedCommits(reason)
  if (shas.length === 0) return result('no_commit', 'The agent named no commit, so there is nothing to check. Look at the code yourself, then close it.')

  const refs = await deps.refs(db, report.project_id)
  if (refs.length === 0) {
    return result('no_github', `No GitHub repository is connected to this app, so Mushi Mushi cannot read commit ${shas[0]!.slice(0, 9)}. Connect GitHub for this app, or check the commit yourself.`, { sha: shas[0]! })
  }
  const tokenFor = await deps.tokenFor(db, report.project_id)
  let anyToken = false
  let notOnDefault: CommitCheck | null = null
  for (const sha of shas) {
    for (const ref of refs.slice(0, 3)) {
      const token = await tokenFor(ref)
      if (!token) continue
      anyToken = true
      const commit = await deps.readCommit(token, ref, sha).catch(() => null)
      if (!commit) continue
      const repo = `${ref.owner}/${ref.repo}`
      const short = commit.sha.slice(0, 9)
      const commitUrl = `https://github.com/${repo}/commit/${commit.sha}`
      if (!commit.onDefaultBranch) {
        notOnDefault ??= result('not_on_default', `Commit ${short} is in ${repo} but not on its default branch, so the fix has not shipped. Close the report once it is merged.`, { sha: commit.sha, repo, commitUrl })
        continue
      }
      const at = Date.parse(commit.committedAt ?? '')
      const filed = Date.parse(report.created_at ?? '')
      const older = Number.isFinite(at) && Number.isFinite(filed) && at <= filed
      return result(
        'on_default',
        `Commit ${short} is on the default branch of ${repo}.${older ? ' It is older than the report, so make sure it really fixes this.' : ''}`,
        { sha: commit.sha, repo, commitUrl, closeNote: `commit ${short} on the default branch of ${repo} (${commitUrl}), checked by Mushi Mushi` },
      )
    }
  }
  if (notOnDefault) return notOnDefault
  if (!anyToken) {
    return result('no_access', `Mushi Mushi has no GitHub access to this app's repositories, so it cannot read commit ${shas[0]!.slice(0, 9)}. Reconnect GitHub for this app, or check the commit yourself.`, { sha: shas[0]! })
  }
  return result('not_found', `Commit ${shas[0]!.slice(0, 9)} could not be read in this app's repositories: it may not be there, or GitHub did not answer. Try again in a minute, or check it yourself.`, { sha: shas[0]! })
}
