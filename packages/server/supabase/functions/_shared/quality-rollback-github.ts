/**
 * FILE: packages/server/supabase/functions/_shared/quality-rollback-github.ts
 * PURPOSE: The live GitHub side of quality-rollback.ts (ADR 0102): a token
 *          limited to the one repo and the rollback job (ADR 0088), the
 *          files of a PR or a commit, the revert PR (fix-verify-github.ts),
 *          a branch at the commit before a release, and a workflow_dispatch
 *          run of the app's deploy workflow on it.
 */

import type { getServiceClient } from './db.ts'
import { fetchPullRequestFiles, installationIdForRepo, resolveProjectGithubToken, type GithubRepoRef } from './github.ts'
import { githubJobScope } from './github-job-scope.ts'
import { compareCommits, fetchDefaultBranch, openRevertPr } from './fix-verify-github.ts'
import { fetchWithTimeout } from './http.ts'
import type { RollbackGithub } from './quality-rollback.ts'

function headers(token: string): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Content-Type': 'application/json',
    'User-Agent': 'mushi-mushi/1.0',
  }
}

const api = (ref: GithubRepoRef) => `https://api.github.com/repos/${ref.owner}/${ref.repo}`

async function failText(res: Response): Promise<string> {
  const text = await res.text().catch(() => '')
  return `${res.status} ${text.slice(0, 160)}`.trim()
}

export function liveRollbackGithub(db: ReturnType<typeof getServiceClient>): RollbackGithub {
  return {
    token: async (projectId, ref) => {
      const full = `${ref.owner}/${ref.repo}`
      return resolveProjectGithubToken(db, projectId, await installationIdForRepo(db, projectId, full), { scope: githubJobScope('release_rollback', full) })
    },
    defaultBranch: (token, ref) => fetchDefaultBranch(token, ref),
    prFiles: async (token, ref, n) => {
      const listed = await fetchPullRequestFiles(token, ref, n, { maxPages: 3 })
      // A truncated list would revert only part of the fix: refuse instead.
      if (!listed || !listed.complete) return null
      return listed.files.flatMap((f) => (f.previousFilename && f.status === 'renamed' ? [f.filename, f.previousFilename] : [f.filename]))
    },
    commitFiles: async (token, ref, sha) => {
      const res = await fetchWithTimeout(`${api(ref)}/commits/${encodeURIComponent(sha)}?per_page=300`, { headers: headers(token) })
      if (!res.ok) return null
      const body = (await res.json().catch(() => null)) as { parents?: Array<{ sha?: string }>; files?: Array<{ filename?: string; previous_filename?: string; status?: string }> } | null
      if (!body || !Array.isArray(body.files)) return null
      // GitHub lists at most 300 files here; at that size the list may be cut, so refuse.
      if (body.files.length >= 300) return null
      const files = body.files.flatMap((f) => (typeof f.filename !== 'string' ? [] : f.status === 'renamed' && typeof f.previous_filename === 'string' ? [f.filename, f.previous_filename] : [f.filename]))
      return { files, parent: body.parents?.[0]?.sha ?? null }
    },
    compare: (token, ref, base, head) => compareCommits(token, ref, base, head),
    openRevert: (input) =>
      openRevertPr({
        token: input.token,
        ref: input.ref,
        defaultBranch: input.defaultBranch,
        mergeSha: input.mergeSha,
        paths: input.paths,
        title: input.title,
        signal: 'person_asked',
        detail: 'A person asked for this revert from the Mushi Mushi console.',
        prUrl: input.prUrl,
      }),
    setBranch: async (token, ref, branch, sha) => {
      const create = await fetchWithTimeout(`${api(ref)}/git/refs`, { method: 'POST', headers: headers(token), body: JSON.stringify({ ref: `refs/heads/${branch}`, sha }) })
      if (create.ok) return
      const why = await failText(create)
      if (create.status !== 422 || !/already exists/i.test(why)) throw new Error(`could not create ${branch}: ${why}`)
      const move = await fetchWithTimeout(`${api(ref)}/git/refs/heads/${branch.split('/').map(encodeURIComponent).join('/')}`, { method: 'PATCH', headers: headers(token), body: JSON.stringify({ sha, force: true }) })
      if (!move.ok) throw new Error(`could not move ${branch}: ${await failText(move)}`)
    },
    dispatch: async (token, ref, workflowPath, branch) => {
      const file = workflowPath.split('/').pop() ?? workflowPath
      const res = await fetchWithTimeout(`${api(ref)}/actions/workflows/${encodeURIComponent(file)}/dispatches`, {
        method: 'POST',
        headers: headers(token),
        body: JSON.stringify({ ref: branch }),
      })
      // 204 No Content on success (newer API versions may answer 200 with the run).
      if (!res.ok) throw new Error(await failText(res))
      const body = res.status === 200 ? ((await res.json().catch(() => null)) as { html_url?: string; run_url?: string } | null) : null
      return { url: body?.html_url ?? `https://github.com/${ref.owner}/${ref.repo}/actions/workflows/${encodeURIComponent(file)}?query=branch%3A${encodeURIComponent(branch)}` }
    },
  }
}
