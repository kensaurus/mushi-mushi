/**
 * FILE: packages/server/supabase/functions/_shared/revert-prs-github.ts
 * PURPOSE: The live GitHub side of revert-prs.ts: the app's token (the App
 *          installation of the revert PR's repo, else the stored token, the
 *          same resolution the console's PR actions use), a PR read, and the
 *          console's PR close path (fix-close.ts) plus its reopen.
 */

import type { getServiceClient } from './db.ts'
import { fetchPullRequest, installationIdForAttempt, parseGithubRepoUrl, prNumberFromUrl, resolveProjectGithubToken } from './github.ts'
import { closePullRequest, reopenPullRequest } from './fix-close.ts'
import type { RevertGithub } from './revert-prs.ts'

function prOf(url: string) {
  const ref = parseGithubRepoUrl(url.split('/pull/')[0])
  const n = prNumberFromUrl(url)
  return ref && n ? { ref, n } : null
}

export function liveRevertGithub(db: ReturnType<typeof getServiceClient>): RevertGithub {
  return {
    token: async (projectId, prUrl) => resolveProjectGithubToken(db, projectId, await installationIdForAttempt(db, { project_id: projectId, pr_url: prUrl })),
    pull: async (token, prUrl) => {
      const pr = prOf(prUrl)
      if (!pr) return null
      const snap = await fetchPullRequest(token, pr.ref, pr.n).catch(() => null)
      return snap ? { state: snap.state, merged: snap.merged } : null
    },
    setState: async (token, prUrl, state) => {
      const pr = prOf(prUrl)
      if (!pr) return false
      return state === 'closed' ? closePullRequest(token, pr.ref, pr.n) : reopenPullRequest(token, pr.ref, pr.n)
    },
  }
}
