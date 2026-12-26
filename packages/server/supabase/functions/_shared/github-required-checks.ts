/**
 * FILE: packages/server/supabase/functions/_shared/github-required-checks.ts
 * PURPOSE: Which status checks a branch requires, with "GitHub may not tell us" (null) kept apart from "GitHub could
 *          not answer just now" (GithubBusy). Upkeep's look (ADR 0162) and the CI cost fixes read them here.
 */

import type { GithubRepoRef } from './github.ts'
import { GithubApiError } from './github-api-error.ts'
import { fetchWithTimeout } from './http.ts'

/** GitHub could not answer just now: no answer in time, 5xx, or no calls left. A token that may not read is something else. */
export class GithubBusy extends Error {}

/** GitHub says "no calls left" with 429, or with a 403 that otherwise means "you may not"
 *  (https://docs.github.com/en/rest/using-the-rest-api/rate-limits-for-the-rest-api). Reads the body of a 403. */
export async function githubIsBusy(res: Response): Promise<boolean> {
  if (res.status === 408 || res.status === 429 || res.status >= 500) return true
  if (res.status !== 403) return false
  return res.headers.has('retry-after') || res.headers.get('x-ratelimit-remaining') === '0' || /rate limit/i.test(await res.text().catch(() => ''))
}

/** Whether a token of the GitHub App could not be made (mintInstallationToken) because GitHub did not answer. Not so for
 *  an installation that is gone, or a server without an App: waiting does not help there. */
export function mintWasBusy(err: unknown): boolean {
  if (!(err instanceof Error)) return false
  // A 403 that only means "no calls left", as in githubIsBusy. The error keeps GitHub's headers and sentence.
  if (err instanceof GithubApiError && err.status === 403) return Boolean(err.header('retry-after')) || err.header('x-ratelimit-remaining') === '0' || /rate limit/i.test(err.said)
  return err.name === 'TimeoutError' || err.name === 'AbortError' || err instanceof TypeError || /mint failed: (?:408|429|5\d\d)$/.test(err.message)
}

/**
 * Status check names the branch requires: rulesets (`GET /rules/branches`)
 * plus classic branch protection (`GET /branches/{b}`). Null when this token
 * may not read them, or the branch is protected but its required checks are
 * not visible. Throws when GitHub could not answer just now.
 */
export async function readRequiredChecks(token: string, ref: GithubRepoRef, branch: string): Promise<string[] | null> {
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' }
  const base = `https://api.github.com/repos/${ref.owner}/${ref.repo}`
  const read = async (path: string): Promise<unknown> => {
    const res = await fetchWithTimeout(`${base}${path}`, { headers }, 10_000)
    if (res.ok) return await res.json()
    if (await githubIsBusy(res)) throw new GithubBusy(`GitHub answered ${res.status}`)
    return null
  }
  const out = new Set<string>()
  const rules = (await read(`/rules/branches/${encodeURIComponent(branch)}`)) as Array<{ type?: string; parameters?: { required_status_checks?: Array<{ context?: string }> } }> | null
  if (!Array.isArray(rules)) return null
  for (const r of rules) {
    if (r.type !== 'required_status_checks') continue
    for (const c of r.parameters?.required_status_checks ?? []) if (c.context) out.add(c.context)
  }
  const b = (await read(`/branches/${encodeURIComponent(branch)}`)) as {
    protected?: boolean
    protection?: { required_status_checks?: { contexts?: string[]; checks?: Array<{ context?: string }> } }
  } | null
  if (!b || (b.protected && !b.protection)) return null
  for (const c of b.protection?.required_status_checks?.contexts ?? []) out.add(c)
  for (const c of b.protection?.required_status_checks?.checks ?? []) if (c.context) out.add(c.context)
  return [...out]
}
