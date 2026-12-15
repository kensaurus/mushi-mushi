/**
 * FILE: packages/server/supabase/functions/_shared/github-comment-ask.ts
 * PURPOSE: "@cursor" on a Mushi fix's open pull request, written on GitHub, starts the same ask for changes as
 *          the console's "Ask for changes". The report: a Cursor pull request opened by Mushi could not be
 *          continued from GitHub, and the console's "Ask for changes" closed it. Rules (least privilege):
 *          - only issue_comment "created" on a pull request, mentioning @cursor; bots never start work;
 *          - the commenter may already change the repository (admin, maintain or write), or is the organization's
 *            admin (an active admin membership); anyone else, or a failed GitHub read, is refused;
 *          - each delivery and each comment is handled once (github_comment_asks, unique on both);
 *          - the account that paid for the fix pays, and only while it passes the console's own check; a comment
 *            never chooses a payer and never falls back to another account;
 *          - the ask stores the commenter's login, id and comment id, with source github_comment;
 *          - at most COMMENT_ASKS_PER_REPO_PER_HOUR accepted asks per repository per hour.
 *          A refusal gets a short reply on the pull request that never quotes the comment and never names the
 *          check that failed beyond the permission line. Bots get no reply, so two bots cannot talk to each other.
 *
 * Pure: the database, GitHub and the review follow-up kick come in through `deps`
 * (github-comment-ask-live.ts wires them). vitest imports this file directly.
 */

import { parsePersonAnswer, PERSON_ANSWER_MAX } from './person-answer.ts'
import { canonicalPrUrl } from './pr-substance.ts'
import { startWithOf } from './cursor-payer.ts'

/** The mention that asks Cursor for changes, the way people already write to Cursor on GitHub. */
export const COMMENT_ASK_MENTION = /@cursor\b/i
export const COMMENT_ASKS_PER_REPO_PER_HOUR = 5
/** Roles that may already change the repository. */
const WRITE_ROLES: ReadonlySet<string> = new Set(['admin', 'maintain', 'write'])

export const PERMISSION_REFUSAL = 'Only people with write access to this repository can ask Mushi Mushi for changes here. Nothing was started, and the pull request is still open.'
export const PAYER_REFUSAL = 'The account that paid for this fix cannot pay now, so nothing was started. Use Ask for changes in the Mushi Mushi console to choose who pays. The pull request is still open.'

export interface CommentAskUser {
  login?: string
  id?: number
  type?: string
}

/** The fields of GitHub's issue_comment payload this module reads. */
export interface IssueCommentPayload {
  action?: string
  issue?: { number?: number; pull_request?: unknown }
  comment?: { id?: number; body?: string | null; user?: CommentAskUser | null }
  repository?: { full_name?: string; owner?: { login?: string; type?: string } }
  installation?: { id?: number }
}

/** The Mushi fix that owns the pull request, as the comment path needs it. */
export interface CommentFix {
  id: string
  project_id: string
  report_id: string | null
  /** Every report the fix covers (a combined fix's others included). */
  reportIds: string[]
  pr_url: string
  pr_number: number | null
  pr_state: string | null
  merged_at: string | null
  external_agent_ref: unknown
  repo_id: string | null
}

export interface LivePull {
  open: boolean
  headSha: string | null
  headRepoId: number | null
  baseRepoId: number | null
  mergeable?: boolean | null
}

export interface CommentPayer {
  /** The pool key that pays; null for the app's own Integrations key. */
  keyId: string | null
  kind: 'pool' | 'legacy'
}

export type CommentAskOutcome =
  | { outcome: 'ignored'; reason: string }
  | { outcome: 'duplicate'; reason: string }
  | { outcome: 'refused'; reason: string }
  | { outcome: 'queued'; reason: string; askId: string }

export interface CommentAskDeps {
  /** The project whose repository this is, bound to this installation; null when none. */
  projectFor(repoFullName: string, installationId: number): Promise<string | null>
  /** The open, unmerged Cursor fix that owns this pull request in the project; null when none. */
  fixFor(projectId: string, prUrl: string): Promise<CommentFix | null>
  /** Stores the delivery and comment as handled. false: already handled (a redelivery). */
  claim(row: { deliveryId: string; commentId: number; projectId: string; repoFullName: string; prUrl: string; login: string; userId: number }): Promise<boolean>
  settle(deliveryId: string, outcome: 'queued' | 'refused' | 'failed', reason: string, askId: string | null): Promise<void>
  /** The commenter's repository role (admin, maintain, write, triage, read), 'none' when GitHub has no such collaborator, 'failed' when the read failed. */
  collaboratorRole(owner: string, repo: string, login: string): Promise<string | 'none' | 'failed'>
  /** Whether the login is an active admin of the organization: true, false, or 'failed'. */
  orgAdmin(org: string, login: string): Promise<boolean | 'failed'>
  flagOn(projectId: string): Promise<boolean>
  /** Accepted comment asks for this repository since the given time; null when it cannot be read. */
  recentAsks(repoFullName: string, sinceIso: string): Promise<number | null>
  /** The account that paid for this fix, if it can pay now. */
  payerFor(projectId: string, fix: CommentFix, repoFullName: string): Promise<{ ok: true; payer: CommentPayer } | { ok: false }>
  readPull(fix: CommentFix): Promise<LivePull | null>
  createAsk(input: {
    projectId: string
    fix: CommentFix
    reportIds: string[]
    prUrl: string
    body: string
    headSha: string
    payer: CommentPayer
    requestedBy: { login: string; userId: number; commentId: number }
  }): Promise<{ ok: true; askId: string } | { ok: false; duplicate: boolean }>
  kick(): Promise<void>
  /** Posts the short reply on the pull request. Never throws. */
  reply(owner: string, repo: string, prNumber: number, body: string): Promise<void>
}

const isBot = (u: CommentAskUser | null | undefined): boolean => !u || u.type === 'Bot' || (u.login ?? '').toLowerCase().endsWith('[bot]')

/**
 * Decides what one issue_comment delivery does. Each step that can refuse replies once and records why.
 */
export async function handleCommentAsk(
  payload: IssueCommentPayload,
  deliveryId: string,
  deps: CommentAskDeps,
  now: Date = new Date(),
): Promise<CommentAskOutcome> {
  if (payload.action !== 'created') return { outcome: 'ignored', reason: `action ${payload.action ?? 'unknown'}: only a new comment starts work` }
  if (!payload.issue?.pull_request) return { outcome: 'ignored', reason: 'not a pull request' }
  const user = payload.comment?.user
  if (isBot(user)) return { outcome: 'ignored', reason: 'a bot account starts no work' }
  const repoFullName = (payload.repository?.full_name ?? '').toLowerCase()
  const [owner, repo] = repoFullName.split('/')
  const number = payload.issue.number
  const commentId = payload.comment?.id
  const installationId = payload.installation?.id
  const login = user?.login ?? ''
  const userId = user?.id
  if (!owner || !repo || !number || !commentId || !installationId || !login || typeof userId !== 'number') {
    return { outcome: 'ignored', reason: 'the delivery is missing fields' }
  }
  const body = payload.comment?.body ?? ''
  if (!COMMENT_ASK_MENTION.test(body)) return { outcome: 'ignored', reason: 'no @cursor in the comment' }
  const prUrl = canonicalPrUrl(`https://github.com/${repoFullName}/pull/${number}`)
  if (!prUrl) return { outcome: 'ignored', reason: 'the pull request address is not one Mushi Mushi stores' }

  const projectId = await deps.projectFor(repoFullName, installationId)
  if (!projectId) return { outcome: 'ignored', reason: 'the repository is not connected to a Mushi Mushi app' }
  const fix = await deps.fixFor(projectId, prUrl)
  if (!fix) return { outcome: 'ignored', reason: 'not an open Cursor pull request of Mushi Mushi' }

  const refuse = async (reason: string, text: string = PERMISSION_REFUSAL): Promise<CommentAskOutcome> => {
    await deps.settle(deliveryId, 'refused', reason, null)
    await deps.reply(owner, repo, number, text)
    return { outcome: 'refused', reason }
  }

  const claimed = await deps.claim({ deliveryId, commentId, projectId, repoFullName, prUrl, login, userId })
  if (!claimed) return { outcome: 'duplicate', reason: 'this delivery or comment was already handled' }

  const parsed = parsePersonAnswer(body, PERSON_ANSWER_MAX)
  if (!parsed.ok) {
    return refuse('the comment is longer than the limit', `That comment is longer than Mushi Mushi takes (${PERSON_ANSWER_MAX} characters). Use Ask for changes in the Mushi Mushi console. The pull request is still open.`)
  }
  if (!parsed.text || !parsed.text.replace(COMMENT_ASK_MENTION, '').trim()) {
    return refuse('the comment says nothing to change', 'Write what to change after @cursor. Nothing was started, and the pull request is still open.')
  }

  const ownerIsUser = payload.repository?.owner?.type === 'User' && owner === login.toLowerCase()
  if (!ownerIsUser) {
    const role = await deps.collaboratorRole(owner, repo, login)
    if (role === 'failed') return refuse('the permission read failed')
    if (role === 'none') return refuse('not a collaborator on the repository')
    if (!WRITE_ROLES.has(role)) {
      if (payload.repository?.owner?.type !== 'Organization') return refuse(`role ${role}`)
      const admin = await deps.orgAdmin(owner, login)
      if (admin === 'failed') return refuse('the membership read failed')
      if (!admin) return refuse(`role ${role}, not an organization admin`)
    }
  }

  if (!(await deps.flagOn(projectId))) {
    return refuse('the app does not continue pull requests yet', 'Mushi Mushi does not add changes to pull requests for this app yet. Nothing was started, and the pull request is still open.')
  }

  const since = new Date(now.getTime() - 3600_000).toISOString()
  const accepted = await deps.recentAsks(repoFullName, since)
  if (accepted === null) return refuse('the hourly count could not be read')
  if (accepted >= COMMENT_ASKS_PER_REPO_PER_HOUR) {
    return refuse('the hourly limit for this repository is reached', 'Mushi Mushi has reached its limit of changes for this repository this hour. Nothing was started. Try again later, or use Ask for changes in the Mushi Mushi console.')
  }

  if (!startWithOf(fix.external_agent_ref)) return refuse('no account paid for the fix', PAYER_REFUSAL)
  const payer = await deps.payerFor(projectId, fix, repoFullName)
  if (!payer.ok) return refuse('the paying account cannot pay now', PAYER_REFUSAL)

  const live = await deps.readPull(fix)
  if (!live?.headSha) return refuse('the pull request was not read', 'Mushi Mushi could not read the pull request on GitHub. Nothing was started. Try again in a minute.')
  if (!live.open) return refuse('the pull request is closed', 'The pull request is already closed or merged on GitHub. Nothing was started.')
  if (!live.headRepoId || live.headRepoId !== live.baseRepoId) return refuse('the branch is gone or in a fork', "The pull request's branch is gone or in a fork, so nobody can add to it. Nothing was started.")
  if (live.mergeable === false) return refuse('the pull request conflicts', 'The pull request conflicts with its base branch. Resolve that on GitHub first. Nothing was started.')

  const created = await deps.createAsk({
    projectId,
    fix,
    reportIds: fix.reportIds,
    prUrl,
    body: parsed.text,
    headSha: live.headSha,
    payer: payer.payer,
    requestedBy: { login, userId, commentId },
  })
  if (!created.ok) {
    return created.duplicate
      ? refuse('changes are already being made', 'Changes are already being made to this pull request. Wait for them, or use Ask for changes in the Mushi Mushi console.')
      : refuse('the request could not be saved', 'Your request could not be saved. Nothing was started. Try again.')
  }
  await deps.settle(deliveryId, 'queued', '', created.askId)
  await deps.kick()
  return { outcome: 'queued', reason: '', askId: created.askId }
}
