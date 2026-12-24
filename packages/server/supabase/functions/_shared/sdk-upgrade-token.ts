/**
 * FILE: packages/server/supabase/functions/_shared/sdk-upgrade-token.ts
 * PURPOSE: The one GitHub token answer for every SDK upgrade step.
 *
 * OVERVIEW:
 * - Opening an upgrade PR minted a token from the repo's GitHub App
 *   installation, but checking CI, the 5-minute release sync, the lockfile
 *   wait and the repo scan asked for a stored token only. A project connected
 *   through the GitHub App alone got its PR opened, then "GitHub not
 *   connected" on every later step.
 * - Every step now derives the installation from the repo it touches (the PR
 *   URL or the repo URL), the same way the merge route does, and falls back to
 *   the project's primary installation, then to a stored token.
 */

import type { getServiceClient } from './db.ts'
import { installationIdForRepo, parseGithubRepoUrl, resolveProjectGithubToken } from './github.ts'

type Db = ReturnType<typeof getServiceClient>

/** `owner/repo` from a repo URL or a pull request URL; null when neither parses. */
export function upgradeRepoFullName(url: string | null | undefined): string | null {
  if (!url) return null
  const ref = parseGithubRepoUrl(url.split('/pull/')[0])
  return ref ? `${ref.owner}/${ref.repo}` : null
}

export interface SdkUpgradeTokenDeps {
  installationIdForRepo: (db: Db, projectId: string, repoFullName?: string | null) => Promise<number | null>
  resolveProjectGithubToken: (db: Db, projectId: string, installationId: number | null) => Promise<string | null>
}

const defaultDeps: SdkUpgradeTokenDeps = {
  installationIdForRepo,
  resolveProjectGithubToken: (db, projectId, installationId) => resolveProjectGithubToken(db, projectId, installationId),
}

/**
 * A token that can read (and, with the App's permissions, write) the repo an
 * upgrade job touches. `repoOrPrUrl` is the job's PR URL once it has one, else
 * the repo URL.
 */
export async function sdkUpgradeGithubToken(
  db: Db,
  projectId: string,
  repoOrPrUrl: string | null | undefined,
  deps: SdkUpgradeTokenDeps = defaultDeps,
): Promise<string | null> {
  const fullName = upgradeRepoFullName(repoOrPrUrl)
  const forRepo = fullName ? await deps.installationIdForRepo(db, projectId, fullName) : null
  const installationId = forRepo ?? (await deps.installationIdForRepo(db, projectId, null))
  return deps.resolveProjectGithubToken(db, projectId, installationId)
}

/** What to tell the person when no token reaches the repo: which repo, and what to do. */
export function sdkUpgradeNotConnectedMessage(repoOrPrUrl: string | null | undefined): string {
  const fullName = upgradeRepoFullName(repoOrPrUrl)
  return fullName
    ? `Mushi Mushi cannot reach ${fullName} on GitHub. Install the Mushi Mushi GitHub App on that repo (Integrations → GitHub), then check again.`
    : 'GitHub is not connected for this app. Connect a repo under Integrations → GitHub, then check again.'
}
