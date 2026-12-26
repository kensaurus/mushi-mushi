/**
 * FILE: packages/server/supabase/functions/_shared/ci-upkeep-look-deps.ts
 * PURPOSE: How upkeep's look at a CI (ci-upkeep-look.ts, ADR 0162) reaches GitHub. The daily look and "Check now" use
 *          the same, so both see the same things.
 */

import type { CiLookDeps } from './ci-upkeep-look.ts'
import { mintInstallationToken, resolveProjectGithubToken } from './github.ts'
import { mintWasBusy, readRequiredChecks } from './github-required-checks.ts'

export const ciLookDeps: CiLookDeps = {
  resolveToken: async (db, projectId, installationId) => {
    if (installationId) {
      try {
        return await mintInstallationToken(installationId)
      } catch (err) {
        // A stored token may read less, so a look with it would find less: wait for GitHub instead.
        if (mintWasBusy(err)) throw err
      }
    }
    return await resolveProjectGithubToken(db as never, projectId)
  },
  requiredChecks: (token, repo, branch) => {
    const [owner, name] = repo.split('/') as [string, string]
    return readRequiredChecks(token, { owner, repo: name }, branch)
  },
}
