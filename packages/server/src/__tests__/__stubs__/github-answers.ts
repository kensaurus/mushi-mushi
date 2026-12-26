/**
 * FILE: github-answers.ts
 * PURPOSE: GitHub's REST answers when it refuses a call, for tests.
 *
 * From GitHub's docs: the two rate limits and their headers (rest/using-the-rest-api/
 * rate-limits-for-the-rest-api), "Resource not accessible by integration" with
 * X-Accepted-GitHub-Permissions (troubleshooting-the-rest-api), 404 for a repo
 * the token cannot see (same page) and X-OAuth-Scopes (scopes-for-oauth-apps).
 * The docs do not print the bodies of the others. Those are copied from answers
 * people posted in public issues; the source stands on each.
 */

import { GithubApiError } from '../../../supabase/functions/_shared/github-api-error.ts'

export interface Answer { status: number; body: unknown; headers?: Record<string, string> }

export const response = (a: Answer): Response => new Response(JSON.stringify(a.body), { status: a.status, headers: a.headers })

/** The error ghFetch throws for an answer, for a test that stubs the call above it. */
export const refusedCall = (a: Answer, path = 'contents/.github%2Fworkflows%2Fci.yml', method = 'PUT', token = 'ghp_stored'): GithubApiError => {
  const url = `https://api.github.com/repos/acme/app/${path}`
  const body = JSON.stringify(a.body)
  return new GithubApiError(`GitHub ${method} ${url} → ${a.status}: ${body.slice(0, 200)}`, url, response(a), body, `Bearer ${token}`)
}

const docs = 'https://docs.github.com/rest'
/** 2026-12-25T12:30:00Z, in the epoch seconds GitHub uses. */
const RESET = String(Date.parse('2026-12-25T12:30:00Z') / 1000)
const SECONDARY = 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again. If you reach out to GitHub Support for help, please include the request ID C877:3596:1DB78AD:3C701FD:6531505C.'

/** Body: protontypes/LibreSelery#109; headers: the docs. */
export const PRIMARY_LIMIT: Answer = {
  status: 403,
  headers: { 'x-ratelimit-limit': '5000', 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': RESET },
  body: { message: 'API rate limit exceeded for installation ID 5930145.', documentation_url: `${docs}/overview/rate-limits-for-the-rest-api`, status: '403' },
}
export const TOO_MANY: Answer = { ...PRIMARY_LIMIT, status: 429 }
/** EndBug/label-sync#232, with a longer wait. */
export const SECONDARY_LIMIT_WAIT: Answer = { status: 403, headers: { 'retry-after': '90' }, body: { message: SECONDARY } }
/** octoherd/cli#69: calls left, no retry-after; only the sentence says it. */
export const SECONDARY_LIMIT: Answer = {
  status: 403,
  headers: { 'x-ratelimit-limit': '30', 'x-ratelimit-remaining': '28', 'x-ratelimit-reset': RESET },
  body: { message: 'You have exceeded a secondary rate limit. Please wait a few minutes before you try again.', documentation_url: `${docs}/overview/resources-in-the-rest-api#secondary-rate-limits` },
}
/** Read from api.github.com on 2026-12-24 for a repo that does not exist. */
export const NOT_FOUND: Answer = {
  status: 404,
  headers: { 'x-ratelimit-remaining': '59' },
  body: { message: 'Not Found', documentation_url: `${docs}/repos/repos#get-a-repository`, status: '404' },
}
/** 401 for a token that expired or was taken back: status from the docs (rest/authentication), body from Josverl/mpflash#51 and jakehildreth/Mainstay#3. */
export const BAD_CREDENTIALS: Answer = { status: 401, body: { message: 'Bad credentials', documentation_url: docs, status: '401' } }
/** probot/probot#1482, both wordings. */
export const SUSPENDED: Answer = { status: 403, body: { message: 'This installation has been suspended', documentation_url: `${docs}/apps/apps#create-an-installation-access-token-for-an-app` } }
export const SUSPENDED_BY_OWNER: Answer = { status: 403, body: { message: 'Sorry. This installation owned by acme suspended your access at 2021-03-02T22:29:29Z.' } }
/** Szer/bots#371. */
export const ARCHIVED: Answer = { status: 403, body: { message: 'Repository was archived so is read-only.', documentation_url: `${docs}/issues/issues#create-an-issue`, status: '403' } }
/** mmogr/gglib#1683 (Workflows missing) and daniel-ospina/agent-infra#3453 (Contents missing): the same answer. */
export const NO_CONTENTS_OR_WORKFLOWS: Answer = {
  status: 403,
  headers: { 'x-accepted-github-permissions': 'contents=write; contents=write,workflows=write' },
  body: { message: 'Resource not accessible by integration', documentation_url: `${docs}/repos/contents#create-or-update-file-contents`, status: '403' },
}
/** daniel-ospina/agent-infra#3453. */
export const NO_PULL_REQUESTS: Answer = {
  status: 403,
  headers: { 'x-accepted-github-permissions': 'pull_requests=write' },
  body: { message: 'Resource not accessible by personal access token', documentation_url: `${docs}/pulls/pulls#create-a-pull-request`, status: '403' },
}
/** The one answer that names it, and it is a 422 (djbender/floci#7). */
export const WORKFLOW_REFUSED_BY_NAME: Answer = {
  status: 422,
  body: { message: 'refusing to allow a GitHub App to create or update workflow `.github/workflows/ci.yml` without `workflows` permission', documentation_url: `${docs}/branches/branches`, status: '422' },
}
/** A classic token states its scopes (docs); a workflow file needs `workflow`. */
export const CLASSIC_TOKEN_404: Answer = { ...NOT_FOUND, headers: { 'x-oauth-scopes': 'read:org, repo', 'x-accepted-oauth-scopes': '' } }
/** aquasecurity/tfsec-action#24. */
export const IP_ALLOW_LIST: Answer = {
  status: 403,
  body: { message: 'Although you appear to have the correct authorization credentials, the `acme` organization has an IP allow list enabled, and your IP address is not permitted to access this resource.', documentation_url: 'https://docs.github.com/organizations' },
}
/** What createPrFromFiles already matches on for a retried run. */
export const BRANCH_EXISTS: Answer = { status: 422, body: { message: 'Reference already exists', documentation_url: `${docs}/git/refs#create-a-reference`, status: '422' } }
export const BAD_GATEWAY: Answer = { status: 502, body: { message: 'Server Error' } }
/** HTTP 403 for a run that is too old, or still running: no permission is missing (public issues, not in the docs). */
export const RUN_TOO_OLD: Answer = { status: 403, body: { message: 'Unable to retry this workflow run because it was created over a month ago', documentation_url: `${docs}/actions/workflow-runs#re-run-failed-jobs-from-a-workflow-run`, status: '403' } }
export const RUN_ALREADY_RUNNING: Answer = { status: 403, body: { message: 'This workflow is already running', documentation_url: `${docs}/actions/workflow-runs#re-run-failed-jobs-from-a-workflow-run`, status: '403' } }
export const NO_ACTIONS_WRITE: Answer = {
  status: 403,
  headers: { 'x-accepted-github-permissions': 'actions=write' },
  body: { message: 'Resource not accessible by integration', documentation_url: `${docs}/actions/workflow-runs#re-run-failed-jobs-from-a-workflow-run`, status: '403' },
}
