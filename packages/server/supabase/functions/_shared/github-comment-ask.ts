/**
 * FILE: packages/server/supabase/functions/_shared/github-comment-ask.ts
 * PURPOSE: A "/mushi change" comment on a pull request Mushi opened starts the same ask for changes as the
 *          console's "Ask for changes". The report: a Cursor pull request opened by Mushi could not be
 *          continued from GitHub, and the console's "Ask for changes" closed it. Rules (least privilege):
 *          - only issue_comment "created" on a pull request, whose first line starts with "/mushi change"
 *            (any case). The text after that command is the request. Every other comment is ignored,
 *            including @cursor, which belongs to Cursor, so the two never act on the same comment;
 *          - bots never start work;
 *          - the commenter may already change the repository (admin, maintain or write), or is the
 *            organization's admin (an active admin membership); anyone else, or a failed GitHub read, is refused;
 *          - the fix is the one open Cursor pull request among the projects bound to this repository and
 *            installation. None: ignore. More than one: refuse, and queue nothing;
 *          - each delivery and each comment is recorded once (github_comment_asks, unique on both) and then
 *            the ask is created in one database transaction (admit_github_comment_ask). A redelivery after a
 *            crash resumes a row that has no ask, and no-ops once the ask exists. It is never lost and never doubled;
 *          - the account that paid for the fix pays, and only while it passes the console's own check and still
 *            matches the credential recorded on that run; a comment never chooses a payer and never falls back
 *            to another account;
 *          - at most COMMENT_ASKS_PER_REPO_PER_HOUR accepted asks per repository per hour, counted in that
 *            same transaction.
 *          A refusal gets a short reply on the pull request that never quotes the comment. Bots get no reply,
 *          so two bots cannot talk to each other.
 *
 * Pure: the database, GitHub and the review follow-up kick come in through `deps`
 * (github-comment-ask-live.ts wires them). vitest imports this file directly.
 */

import { parsePersonAnswer, PERSON_ANSWER_MAX } from './person-answer.ts'
import { canonicalPrUrl } from './pr-substance.ts'
import { startWithOf } from './cursor-payer.ts'

/** First line, after trimming, starts with this. The rest of the comment is the request. */
const MUSHI_CHANGE = /^\/mushi[ \t]+change\b/i
/** Also hardcoded in admit_github_comment_ask (migration 20261220110000). */
export const COMMENT_ASKS_PER_REPO_PER_HOUR = 5
/** Roles that may already change the repository. */
const WRITE_ROLES: ReadonlySet<string> = new Set(['admin', 'maintain', 'write'])

export const PERMISSION_REFUSAL = 'Only people with write access to this repository can ask Mushi Mushi for changes here. Nothing was started, and the pull request is still open.'
export const PAYER_REFUSAL = 'The account that paid for this fix cannot pay now, so nothing was started. Use Ask for changes in the Mushi Mushi console to choose who pays. The pull request is still open.'
export const AMBIGUOUS_REFUSAL = 'This pull request is connected to more than one Mushi Mushi app, so nothing was started. The pull request is still open.'
const EMPTY_REFUSAL = 'Write what to change after /mushi change. Nothing was started, and the pull request is still open.'
const LIMIT_REFUSAL = 'Mushi Mushi has reached its limit of changes for this repository this hour. Nothing was started. Try again later, or use Ask for changes in the Mushi Mushi console.'
const BUSY_REFUSAL = 'Changes are already being made to this pull request. Wait for them, or use Ask for changes in the Mushi Mushi console.'
const SAVE_REFUSAL = 'Your request could not be saved. Nothing was started. Try again.'

/**
 * The request after a "/mushi change" command, or null when the comment is not that command.
 * The command is the start of the first line, any case. A mention of @cursor is not a command.
 */
export function mushiChangeRequest(body: string): string | null {
  const text = body.replace(/^\uFEFF/, '')
  const breakAt = text.search(/\r?\n/)
  const first = (breakAt < 0 ? text : text.slice(0, breakAt)).trim()
  const match = MUSHI_CHANGE.exec(first)
  if (!match) return null
  const restOfFirst = first.slice(match[0].length).trim()
  const after = breakAt < 0 ? '' : text.slice(breakAt).replace(/^\r?\n/, '')
  return [restOfFirst, after].filter((part) => part.trim().length > 0).join('\n').trim()
}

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
  /** SHA-256 of the Integrations key that paid for the original fix. Null for a pool key. */
  legacyKeySha256?: string | null
}

/** A delivery already recorded. `received` or `failed` with no ask is resumed, not treated as done. */
export interface StoredComment {
  outcome: 'received' | 'queued' | 'refused' | 'failed'
  askId: string | null
}

export type AdmitResult =
  | { status: 'queued'; askId: string }
  | { status: 'duplicate'; askId: string | null }
  | { status: 'limited' }
  | { status: 'busy' }
  | { status: 'failed' }

export type CommentAskOutcome =
  | { outcome: 'ignored'; reason: string }
  | { outcome: 'duplicate'; reason: string }
  | { outcome: 'refused'; reason: string }
  | { outcome: 'queued'; reason: string; askId: string }

export interface CommentClaimRow {
  deliveryId: string
  commentId: number
  projectId: string | null
  repoFullName: string
  prUrl: string
  login: string
  userId: number
}

export interface CommentAskDeps {
  /** Open Cursor fixes for this pull request among the projects bound to the repository and installation. */
  fixesFor(repoFullName: string, installationId: number, prUrl: string): Promise<CommentFix[]>
  /** The stored handling of this delivery or this comment, if either was recorded. */
  prior(deliveryId: string, commentId: number): Promise<StoredComment | null>
  /** Records the delivery and the comment. 'conflict': one of them is already stored. */
  claim(row: CommentClaimRow): Promise<'inserted' | 'conflict'>
  settle(deliveryId: string, outcome: 'queued' | 'refused' | 'failed', reason: string, askId: string | null): Promise<void>
  /** The commenter's repository role (admin, maintain, write, triage, read), 'none' when GitHub has no such collaborator, 'failed' when the read failed. */
  collaboratorRole(owner: string, repo: string, login: string): Promise<string | 'none' | 'failed'>
  /** Whether the login is an active admin of the organization: true, false, or 'failed'. */
  orgAdmin(org: string, login: string): Promise<boolean | 'failed'>
  flagOn(projectId: string): Promise<boolean>
  /** The account that paid for this fix, if it can pay now. Never another account. */
  payerFor(projectId: string, fix: CommentFix, repoFullName: string): Promise<{ ok: true; payer: CommentPayer } | { ok: false }>
  readPull(fix: CommentFix): Promise<LivePull | null>
  /**
   * Reserves the hourly slot and creates the ask, in one transaction. A second call for the same
   * comment returns the ask that already exists.
   */
  admitCommentAsk(input: {
    deliveryId: string
    commentId: number
    projectId: string
    repoFullName: string
    prUrl: string
    login: string
    userId: number
    fix: CommentFix
    reportIds: string[]
    body: string
    headSha: string
    payer: CommentPayer
  }): Promise<AdmitResult>
  kick(): Promise<void>
  /** Posts the short reply on the pull request. Never throws. */
  reply(owner: string, repo: string, prNumber: number, body: string): Promise<void>
}

const isBot = (u: CommentAskUser | null | undefined): boolean => !u || u.type === 'Bot' || (u.login ?? '').toLowerCase().endsWith('[bot]')
const finished = (row: StoredComment | null): boolean => !!row && (row.outcome === 'queued' || row.outcome === 'refused' || !!row.askId)

/**
 * Decides what one issue_comment delivery does. Each step that can refuse replies once and records why.
 */
export async function handleCommentAsk(
  payload: IssueCommentPayload,
  deliveryId: string,
  deps: CommentAskDeps,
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
  const request = mushiChangeRequest(payload.comment?.body ?? '')
  if (request === null) return { outcome: 'ignored', reason: 'not a /mushi change comment' }
  const prUrl = canonicalPrUrl(`https://github.com/${repoFullName}/pull/${number}`)
  if (!prUrl) return { outcome: 'ignored', reason: 'the pull request address is not one Mushi Mushi stores' }

  const fixes = await deps.fixesFor(repoFullName, installationId, prUrl)
  if (fixes.length === 0) return { outcome: 'ignored', reason: 'not an open Cursor pull request of Mushi Mushi' }

  const claimRow = (projectId: string | null): CommentClaimRow => ({ deliveryId, commentId, projectId, repoFullName, prUrl, login, userId })
  /** 'done': this delivery or comment was already finished. Otherwise the caller continues, including a stale claim. */
  const begin = async (projectId: string | null): Promise<'continue' | 'done'> => {
    const seen = await deps.prior(deliveryId, commentId)
    if (finished(seen)) return 'done'
    if (!seen) {
      const claimed = await deps.claim(claimRow(projectId))
      if (claimed === 'conflict' && finished(await deps.prior(deliveryId, commentId))) return 'done'
    }
    return 'continue'
  }

  const duplicate = { outcome: 'duplicate' as const, reason: 'this delivery or comment was already handled' }
  const refuse = async (reason: string, text: string = PERMISSION_REFUSAL): Promise<CommentAskOutcome> => {
    await deps.settle(deliveryId, 'refused', reason, null)
    await deps.reply(owner, repo, number, text)
    return { outcome: 'refused', reason }
  }

  if (fixes.length > 1) {
    if ((await begin(null)) === 'done') return duplicate
    return refuse('the pull request is connected to more than one app', AMBIGUOUS_REFUSAL)
  }
  const fix = fixes[0]!
  if ((await begin(fix.project_id)) === 'done') return duplicate

  const parsed = parsePersonAnswer(request, PERSON_ANSWER_MAX)
  if (!parsed.ok) {
    return refuse('the comment is longer than the limit', `That comment is longer than Mushi Mushi takes (${PERSON_ANSWER_MAX} characters). Use Ask for changes in the Mushi Mushi console. The pull request is still open.`)
  }
  if (!parsed.text) return refuse('the comment says nothing to change', EMPTY_REFUSAL)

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

  if (!(await deps.flagOn(fix.project_id))) {
    return refuse('the app does not continue pull requests yet', 'Mushi Mushi does not add changes to pull requests for this app yet. Nothing was started, and the pull request is still open.')
  }

  if (!startWithOf(fix.external_agent_ref)) return refuse('no account paid for the fix', PAYER_REFUSAL)
  const payer = await deps.payerFor(fix.project_id, fix, repoFullName)
  if (!payer.ok) return refuse('the paying account cannot pay now', PAYER_REFUSAL)

  const live = await deps.readPull(fix)
  if (!live?.headSha) return refuse('the pull request was not read', 'Mushi Mushi could not read the pull request on GitHub. Nothing was started. Try again in a minute.')
  if (!live.open) return refuse('the pull request is closed', 'The pull request is already closed or merged on GitHub. Nothing was started.')
  if (!live.headRepoId || live.headRepoId !== live.baseRepoId) return refuse('the branch is gone or in a fork', "The pull request's branch is gone or in a fork, so nobody can add to it. Nothing was started.")
  if (live.mergeable === false) return refuse('the pull request conflicts', 'The pull request conflicts with its base branch. Resolve that on GitHub first. Nothing was started.')

  const admitted = await deps.admitCommentAsk({
    deliveryId,
    commentId,
    projectId: fix.project_id,
    repoFullName,
    prUrl,
    login,
    userId,
    fix,
    reportIds: fix.reportIds,
    body: parsed.text,
    headSha: live.headSha,
    payer: payer.payer,
  })
  if (admitted.status === 'duplicate') return duplicate
  if (admitted.status === 'limited') return refuse('the hourly limit for this repository is reached', LIMIT_REFUSAL)
  if (admitted.status === 'busy') return refuse('changes are already being made', BUSY_REFUSAL)
  if (admitted.status === 'failed') return refuse('the request could not be saved', SAVE_REFUSAL)
  await deps.settle(deliveryId, 'queued', '', admitted.askId)
  await deps.kick()
  return { outcome: 'queued', reason: '', askId: admitted.askId }
}
