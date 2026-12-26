/**
 * FILE: packages/server/supabase/functions/_shared/github-job-scope.ts
 * PURPOSE: The GitHub App token each write-capable job mints: limited to the
 *          one repo it acts on and the permissions that job needs (ADR 0088).
 *          `mintInstallationAccess` / `resolveProjectGithubToken` (github.ts)
 *          take the scope this module builds.
 *
 * Two lists per job:
 *   - `permissions`: required. If the installation does not grant one, the
 *     mint is refused with GithubAppScopeError naming it. No other token is
 *     tried in its place.
 *   - `optional`: requested only when the installation grants it. The code
 *     that uses each one already works without it (see the notes), so an
 *     installation that never granted it keeps working as before. The token
 *     never holds more than the installation grants.
 * `metadata: read` comes with every installation token; it is not listed.
 *
 * This file imports only types from github.ts: many tests replace github.ts
 * with a stub, and the callers import the scope from here.
 */

export type GithubPermissionLevel = 'read' | 'write'

/** The scope argument of mintInstallationAccess / resolveProjectGithubToken. */
export interface GithubTokenScope {
  /** Repo names without the owner. */
  repositories?: string[]
  /** Required: the mint is refused when the installation lacks one. */
  permissions?: Record<string, GithubPermissionLevel>
  /** Requested only when the installation grants them. */
  optionalPermissions?: Record<string, GithubPermissionLevel>
}

export type GithubJob =
  | 'read'
  | 'merge'
  | 'merge_queue'
  | 'fix_worker'
  | 'upkeep'
  | 'pr_review'
  | 'fix_verifier'
  | 'revert_pr'
  | 'ci_cost_fix'
  | 'sdk_upgrade'
  | 'release_rollback'
  | 'sdk_lockfile_helper'
  | 'pr_check'
  | 'fix_pr_body'

interface JobPermissions {
  permissions: Record<string, GithubPermissionLevel>
  optional?: Record<string, GithubPermissionLevel>
}

/**
 * Job → permissions. Each entry lists the GitHub calls that need it.
 *
 * PR comments and labels go through `/issues/{n}/…`; GitHub accepts either
 * Issues or Pull requests write there, so `pull_requests: write` covers them.
 * @internal Exported for tests only; callers use githubJobScope.
 */
export const GITHUB_JOB_PERMISSIONS: Readonly<Record<GithubJob, JobPermissions>> = Object.freeze({
  /** Reading a PR and the repo's files (no writes). */
  read: { permissions: { contents: 'read', pull_requests: 'read' } },

  /**
   * The console's merge routes (fixes, Pull requests page, UX runs, SDK
   * upgrades) through gated-merge.ts / fix-merge.ts:
   *   contents: write       PUT /pulls/{n}/merge
   *   pull_requests: write  PR and PR files reads, ready-for-review mutation, update-branch
   *   checks: read          check runs of the head (commitWasTested)
   * optional:
   *   statuses: read        commit statuses; the read already counts a refusal as "no statuses"
   *   workflows: write      GitHub refuses to merge a PR that changes .github/workflows without it
   */
  merge: {
    permissions: { contents: 'write', pull_requests: 'write', checks: 'read' },
    optional: { statuses: 'read', workflows: 'write' },
  },

  /**
   * merge-queue: the merge above, plus the release train (branch create and
   * delete, POST /merges, the train PR and its comments) and CI re-runs.
   * optional:
   *   actions: write          re-run failed jobs; a refused re-run leaves the row waiting
   *   administration: read    classic branch protection (linear history); a 403 already means "not required"
   */
  merge_queue: {
    permissions: { contents: 'write', pull_requests: 'write', checks: 'read' },
    optional: { statuses: 'read', workflows: 'write', actions: 'write', administration: 'read' },
  },

  /**
   * fix-worker: reads files and code search at the base commit, creates the
   * branch and commits, opens the draft PR, marks it ready, adds labels, and
   * posts the cross-repo comment. A fix never edits .github/** (ADR 0035), so
   * no workflows permission.
   */
  fix_worker: { permissions: { contents: 'write', pull_requests: 'write' } },

  /**
   * skill-runs, at the end of an upkeep run (ADR 0161): reads the run's commits, creates the run's branch at the
   * last of them, opens the one pull request, and marks it ready and labels it when the app's setting allows. It
   * pushes no commit, changes no branch that exists and merges nothing.
   */
  upkeep: { permissions: { contents: 'write', pull_requests: 'write' } },

  /**
   * agent-pr-review: reads the PR and its diff, posts or edits its one
   * comment, marks the PR ready for review.
   */
  pr_review: { permissions: { pull_requests: 'write' } },

  /**
   * fix-verifier: reads checks and the diff, merges through the merge path
   * (same needs as `merge`), opens a revert PR (branch, commit, PR) and reads
   * merged fixes for the live sweep (compare, PR).
   */
  fix_verifier: {
    permissions: { contents: 'write', pull_requests: 'write', checks: 'read' },
    optional: { statuses: 'read', workflows: 'write' },
  },

  /** revert-prs: reads, closes and reopens a revert PR. */
  revert_pr: { permissions: { pull_requests: 'write' } },

  /**
   * CI cost fixes: read a workflow file and the branch's required checks,
   * commit the edited workflow on a branch, open a draft PR. Editing a
   * workflow file needs workflows: write, so it is required here.
   */
  ci_cost_fix: { permissions: { contents: 'write', pull_requests: 'write', workflows: 'write' } },

  /**
   * sdk-upgrade-runner: reads the repo, its tree and package.json files,
   * commits the bumped manifests on a branch, opens the PR.
   */
  sdk_upgrade: { permissions: { contents: 'write', pull_requests: 'write' } },

  /**
   * "Roll back this release" (ADR 0102): reads the release merge, commits the
   * revert on a branch, opens the revert PR. Actions write runs the app's
   * deploy workflow at the commit before the release; without it the
   * rollback stops at the revert PR and says so.
   */
  release_rollback: { permissions: { contents: 'write', pull_requests: 'write' }, optional: { actions: 'write' } },

  /**
   * The console's "Add the lockfile workflow" (ADR 0108): one PR that adds
   * .github/workflows/mushi-sdk-lockfile.yml for the owner to review. Adding a
   * workflow file needs workflows: write, so it is required here.
   */
  sdk_lockfile_helper: { permissions: { contents: 'write', pull_requests: 'write', workflows: 'write' } },

  /**
   * "Mushi check" on every pull request (ADR 0116): read the PR, its files and
   * the head's screen files; post the check run.
   *   contents: read        GET /contents/{path}?ref=head (the whole screen file)
   *   pull_requests: read   GET /pulls/{n}/files
   * optional:
   *   checks: write         POST/PATCH /check-runs. Without it the check is
   *                         computed and shown in the console, with the step
   *                         to accept the permission (never dropped silently).
   */
  pr_check: { permissions: { contents: 'read', pull_requests: 'read' }, optional: { checks: 'write' } },
  /**
   * The expectation contract in a Mushi fix PR's body (ADR 0124): only for a
   * PR a Mushi fix attempt owns, never a person's PR.
   *   pull_requests: write  GET and PATCH /pulls/{n} (the body)
   */
  fix_pr_body: { permissions: { pull_requests: 'write' } },
})

/**
 * The scope for one job on one repo. `repoFullName` is `owner/repo` (a bare
 * `repo` is accepted too); the token names only that repo.
 */
export function githubJobScope(job: GithubJob, repoFullName: string): GithubTokenScope {
  const name = repoFullName.includes('/') ? repoFullName.slice(repoFullName.indexOf('/') + 1) : repoFullName
  if (!name || name.includes('/')) throw new Error(`githubJobScope: not a repo name: ${repoFullName}`)
  const entry = GITHUB_JOB_PERMISSIONS[job]
  return {
    repositories: [name],
    permissions: { ...entry.permissions },
    ...(entry.optional ? { optionalPermissions: { ...entry.optional } } : {}),
  }
}

/**
 * A scoped token could not be minted. `missing` names the permissions the
 * installation does not grant, or `repository` the repo it cannot reach.
 * Callers show the message; there is no fallback to a broader token.
 */
export class GithubAppScopeError extends Error {
  readonly code = 'GITHUB_APP_SCOPE'
  readonly detail: { installationId: number; missing?: string[]; repositories?: string[]; status?: number }
  constructor(message: string, detail: GithubAppScopeError['detail']) {
    super(message)
    this.name = 'GithubAppScopeError'
    this.detail = detail
  }
}

/** Plain words for a permission key, as GitHub's settings page names it. */
export function githubPermissionLabel(key: string, level: GithubPermissionLevel): string {
  const words: Record<string, string> = {
    contents: 'Contents',
    pull_requests: 'Pull requests',
    checks: 'Checks',
    statuses: 'Commit statuses',
    workflows: 'Workflows',
    actions: 'Actions',
    administration: 'Administration',
    issues: 'Issues',
    secrets: 'Secrets',
    actions_variables: 'Variables',
  }
  const name = words[key] ?? key
  return `${name}: ${level === 'write' ? 'Read and write' : 'Read'}`
}
