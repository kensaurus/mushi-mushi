/**
 * FILE: packages/server/supabase/functions/_shared/ci-live-code.ts
 * PURPOSE: Did this CI job test the code people have? A check that fails on a pull request is work in
 *          progress, and GitHub's own update bot ("dynamic") tests nothing of the app. All apps said
 *          "5 code checks failing" for an app whose live code was fine (2027-01-01).
 */

const NOT_LIVE_EVENT = /^(pull_request|merge_group|dynamic)/

/** `defaults`: the repo's default branches. Unknown branches count, so a real failure is never hidden. */
export function testsLiveCode(job: { event?: string | null; head_branch?: string | null }, defaults?: ReadonlySet<string>): boolean {
  if (NOT_LIVE_EVENT.test(job.event ?? '')) return false
  return !defaults?.size || !job.head_branch || defaults.has(job.head_branch)
}

/** Each app's default branches, from its `project_repos` rows. */
export function defaultBranches(repos: ReadonlyArray<{ project_id: string; default_branch?: string | null }>): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  const unknown = new Set<string>()
  for (const r of repos) {
    if (!r.default_branch) unknown.add(r.project_id)
    else out.set(r.project_id, (out.get(r.project_id) ?? new Set<string>()).add(r.default_branch))
  }
  // One repo without a known branch: its failures could not be told apart, so none is left out.
  for (const id of unknown) out.delete(id)
  return out
}
