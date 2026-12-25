/**
 * FILE: packages/server/supabase/functions/story-mapper/base-ref.ts
 * PURPOSE: The branch the Cursor refinement of a story map starts from: the linked repo's own default
 *          branch, else the one saved in Settings, else main, and always one GitHub has. Until
 *          24 Dec 2026 it was a fixed "main", so it failed in a repo without that branch.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { confirmBaseRef, type FetchLike } from '../_shared/github-branch.ts'
import { repoFullName } from '../_shared/repo-target.ts'

export async function refineBaseRef(
  db: SupabaseClient,
  projectId: string,
  repoUrl: string,
  opts: { saved: string | null; token: string | null; fetchImpl?: FetchLike },
): Promise<string> {
  const name = repoFullName(repoUrl)
  const { data } = await db.from('project_repos').select('repo_url, default_branch').eq('project_id', projectId)
  const linked = ((data ?? []) as Array<{ repo_url: string | null; default_branch: string | null }>).find(
    (r) => !!name && repoFullName(r.repo_url)?.toLowerCase() === name.toLowerCase(),
  )
  const branch = linked?.default_branch || opts.saved || 'main'
  const [owner, repo] = (name ?? '').split('/')
  if (!owner || !repo) return branch
  return (await confirmBaseRef({ token: opts.token, owner, repo, branch, fetchImpl: opts.fetchImpl })).branch
}
