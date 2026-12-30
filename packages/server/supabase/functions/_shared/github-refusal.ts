/**
 * FILE: packages/server/supabase/functions/_shared/github-refusal.ts
 * PURPOSE: Why GitHub refused a call, in plain words with the next step.
 *
 * A 403 or 404 alone does not say which setting is wrong. GitHub answers 403
 * for a rate limit, a suspended App, an archived repo, a run that is too old
 * and a missing permission, and 404 both for a repo that is gone and for one
 * the token cannot see. This reads the sentence and the headers GitHub sends
 * with the status. What they do not settle is said as such, never guessed.
 *
 * NOTES:
 * - X-Accepted-GitHub-Permissions is the same for a missing Contents and a
 *   missing Workflows permission ("contents=write; contents=write,workflows=write").
 *   Only the order of the calls separates them: `contentsWriteWorked` is set
 *   when the same token had just made the branch (createPrFromFiles).
 */

import { GithubApiError, type AnswerLike } from './github-api-error.ts'
import { githubPermissionLabel } from './github-job-scope.ts'

export type GithubRefusalCode =
  | 'GITHUB_RATE_LIMITED'
  | 'GITHUB_APP_SUSPENDED'
  | 'GITHUB_REPO_ARCHIVED'
  | 'GITHUB_REPO_NOT_FOUND'
  | 'GITHUB_WORKFLOWS_WRITE_MISSING'
  | 'GITHUB_PERMISSION_MISSING'
  | 'GITHUB_ACCESS_ENDED'
  | 'GITHUB_REFUSED'

export interface GithubRefusal {
  code: GithubRefusalCode
  /** What happened and what to do next; no URL and no raw answer. */
  message: string
  /** For our own answer: 429 for a limit, 403 for a missing permission, else 409. Never a 5xx: nothing broke here. */
  status: 403 | 409 | 429
  /** Seconds to wait, for a rate limit. */
  retryAfterSec?: number
}

/** The refusal is about a permission, so the caller's own sentence about that permission is right. */
export function isPermissionRefusal(r: GithubRefusal): boolean {
  return r.code === 'GITHUB_PERMISSION_MISSING' || r.code === 'GITHUB_WORKFLOWS_WRITE_MISSING'
}

/** The stored text of a GitHub call says GitHub limited it. Every such text starts with "GitHub"; an AI provider's never does. */
export function isGithubLimitText(text: string): boolean {
  return text.startsWith('GitHub ') && (/rate limit/i.test(text) || /(?:→|Agent Tasks) 429\b/.test(text))
}

const WORKFLOWS_MISSING =
  'The GitHub access Mushi Mushi uses cannot change workflow files. Give the GitHub App "Workflows: Read and write" (or use a token with the workflow scope), then try again.'

const APP_CALL = /^https:\/\/[^/]+(\/api\/v3)?\/app\//
const TOKEN_ENDED =
  'GitHub no longer accepts the token Mushi Mushi uses for this repository. It has expired or was taken back. Connect GitHub again with a new token, then try again.'
const APP_REMOVED =
  'The GitHub App is no longer installed on the account that owns this repository. Connect GitHub again, then try again.'
/** 409, never 401: a 401 of ours tells the console that the person is signed out. */
const accessEnded = (message: string): GithubRefusal => ({ code: 'GITHUB_ACCESS_ENDED', message, status: 409 })

/** Seconds until GitHub takes calls again, by the rules in its rate limit docs; null when it names no time. */
function namedWait(err: GithubApiError, now: Date): number | null {
  const after = Number(err.header('retry-after') ?? NaN)
  if (Number.isFinite(after) && after > 0) return Math.ceil(after)
  const reset = Number(err.header('x-ratelimit-reset') ?? NaN)
  if (err.header('x-ratelimit-remaining') === '0' && Number.isFinite(reset) && reset > 0) {
    return Math.max(1, Math.ceil(reset - now.getTime() / 1000))
  }
  return null
}

function rateLimit(err: GithubApiError, now: Date): GithubRefusal | null {
  const limited =
    err.status === 429 ||
    (err.status === 403 && (err.header('x-ratelimit-remaining') === '0' || err.header('retry-after') !== null || /rate limit/i.test(err.said)))
  if (!limited) return null
  const wait = namedWait(err, now)
  // Rounded up to the minute, so the time shown is never too early.
  const until = wait === null ? null : new Date(Math.ceil((now.getTime() + wait * 1000) / 60_000) * 60_000)
  return {
    code: 'GITHUB_RATE_LIMITED',
    message: `GitHub is limiting how many requests Mushi Mushi may send right now. ${
      until ? `Try again after ${until.toISOString().slice(0, 16).replace('T', ' ')} UTC.` : 'Wait a few minutes, then try again.'
    }`,
    status: 429,
    // GitHub's docs ask for at least a minute when it names no time.
    retryAfterSec: wait ?? 60,
  }
}

/** The permission sets GitHub accepts for the call, as its settings page names them. */
function acceptedPermissions(err: GithubApiError): string[] {
  const names = new Set<string>()
  for (const pair of (err.header('x-accepted-github-permissions') ?? '').split(/[;,]/)) {
    const [key, level] = pair.trim().split('=')
    if (key && level) names.add(githubPermissionLabel(key, level === 'read' ? 'read' : 'write'))
  }
  return [...names]
}

function writesWorkflowFile(url: string): boolean {
  try {
    return decodeURIComponent(url).includes('/contents/.github/workflows/')
  } catch {
    return false
  }
}

/**
 * Pure: why GitHub refused, or null when it did not refuse (its own failure,
 * a validation error, no answer at all), which keeps the caller's own words.
 */
export function githubRefusalOf(err: unknown, now: Date = new Date()): GithubRefusal | null {
  if (!(err instanceof GithubApiError)) return null
  const { status, said } = err

  // The one sentence that names the permission; GitHub sends it with a 403 or a 422.
  if ((status === 403 || status === 404 || status === 422) && /without `?workflows?`? (permission|scope)/i.test(said)) {
    return { code: 'GITHUB_WORKFLOWS_WRITE_MISSING', message: WORKFLOWS_MISSING, status: 403 }
  }
  const limit = rateLimit(err, now)
  if (limit) return limit

  // 401: GitHub does not know this token any more. An App token is made new for
  // the next attempt, and a 401 for a call about the App itself is about the
  // server's own App key, so neither is something to connect again.
  if (status === 401) return err.appToken || APP_CALL.test(err.url) ? null : accessEnded(TOKEN_ENDED)
  // GitHub has no such installation of the App: it was removed, or it belongs to another App.
  if (status === 404 && /\/app\/installations\/\d+\/access_tokens$/.test(err.url)) return accessEnded(APP_REMOVED)
  if (status !== 403 && status !== 404) return null

  if (/installation\b.*\bsuspended/i.test(said)) {
    return {
      code: 'GITHUB_APP_SUSPENDED',
      message:
        'The GitHub App is suspended for the account that owns this repository, so Mushi Mushi cannot reach it. Unsuspend it in that account\'s GitHub settings, under Applications, then try again. If GitHub shows no way to unsuspend it there, the owner of the App suspended it and has to lift it.',
      status: 409,
    }
  }
  if (/archived so is read-only/i.test(said)) {
    return {
      code: 'GITHUB_REPO_ARCHIVED',
      message: 'This repository is archived on GitHub, so nobody can change it. Unarchive it in its GitHub settings, then try again.',
      status: 409,
    }
  }

  const workflowFile = writesWorkflowFile(err.url)
  // A classic token states its scopes with every answer. Without `workflow` it cannot write this file.
  const scopes = err.header('x-oauth-scopes')
  const classicWithoutScope = !!scopes && !scopes.split(',').some((s) => s.trim() === 'workflow')
  const noAccess = /^Resource not accessible by /i.test(said)
  if (workflowFile && (classicWithoutScope || (noAccess && err.contentsWriteWorked))) {
    return { code: 'GITHUB_WORKFLOWS_WRITE_MISSING', message: WORKFLOWS_MISSING, status: 403 }
  }

  if (noAccess || /^Must have admin rights/i.test(said)) {
    const names = acceptedPermissions(err)
    const missing =
      names.length === 1
        ? `is missing "${names[0]}". Add it to the GitHub App or the token, then try again.`
        : names.length > 1
          ? `is missing ${names.map((n) => `"${n}"`).join(' or ')}; GitHub does not say which. Give it ${names.length === 2 ? 'both' : 'all of them'}, then try again.`
          : 'has no right to do this, and GitHub does not say which one is missing. Check the permissions of the GitHub App or the token, then try again.'
    return { code: 'GITHUB_PERMISSION_MISSING', message: `The GitHub access Mushi Mushi uses ${missing}`, status: 403 }
  }

  if (status === 404) {
    if (err.contentsWriteWorked) {
      return {
        code: 'GITHUB_REFUSED',
        message:
          'GitHub answered "Not Found" after Mushi Mushi had already made the branch. So the repository is there, and part of the access is probably missing, but GitHub does not say which part. Check that the GitHub App or the token has Contents, Pull requests and Workflows, each Read and write, then try again.',
        status: 409,
      }
    }
    // Only a call about a repo can say that a repo is not there.
    if (!/\/repos\//.test(err.url)) return null
    return {
      code: 'GITHUB_REPO_NOT_FOUND',
      message:
        'GitHub did not find this repository, or the access Mushi Mushi uses cannot see it. GitHub gives the same answer for both. If it was renamed, moved or deleted, connect the right repository. If it is still there, give the GitHub App or the token access to it.',
      status: 409,
    }
  }

  const quote = said.replace(/https?:\/\/\S+/g, '').replace(/\s+/g, ' ').trim().slice(0, 200)
  return {
    code: 'GITHUB_REFUSED',
    message: quote
      ? `GitHub refused this, and Mushi Mushi does not know this answer. GitHub says: "${quote}" If that does not help, check the repository's rules and the GitHub connection.`
      : "GitHub refused this and gave no reason, so Mushi Mushi cannot tell why. Check the repository's rules and the GitHub connection, then try again.",
    status: 409,
  }
}

/** The same question for a caller that reads the answer itself; `body` is the answer's text. */
export function githubRefusalOfAnswer(url: string, res: AnswerLike, body: string, token: string, now: Date = new Date()): GithubRefusal | null {
  return githubRefusalOf(new GithubApiError(`GitHub answered ${res.status}`, url, res, body, token), now)
}
