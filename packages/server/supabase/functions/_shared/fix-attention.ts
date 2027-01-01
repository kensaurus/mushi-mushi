/**
 * FILE: packages/server/supabase/functions/_shared/fix-attention.ts
 * PURPOSE: Review attention on fix PRs (ADR 0124, phase 0): GitHub reviews
 *          and review comments, and console views of a fix with a dwell
 *          bucket, written to `fix_attention_events`. Actor KIND only (person,
 *          bot, automation), never a login, and never a raw duration. Records
 *          only: nothing reads it to change behaviour yet.
 *
 * GitHub sends `pull_request_review` / `pull_request_review_comment` only once
 * the App subscribes to them; until then `reviewRowsFromList` fills the same
 * rows from GET /pulls/{n}/reviews when a fix PR is decided.
 */

import { isGithubBot, type GithubActor } from './fix-decisions.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'

const log = rootLog.child('fix-attention')

export type AttentionSource = 'github_review' | 'github_review_comment' | 'console_view'
export type AttentionActor = 'person' | 'bot' | 'automation'
export type DwellBucket = 'lt10s' | 'lt1m' | 'lt5m' | 'lt15m' | 'ge15m'

export interface AttentionRow {
  project_id: string
  fix_attempt_id: string
  source: AttentionSource
  actor_kind: AttentionActor
  state: string | null
  dwell_bucket: DwellBucket | null
  head_sha: string | null
  at: string
  external_id: string
}

/** A console view's length as a bucket. Null for a length that is not a finite, non-negative number. */
export function dwellBucket(ms: unknown): DwellBucket | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0) return null
  if (ms < 10_000) return 'lt10s'
  if (ms < 60_000) return 'lt1m'
  if (ms < 300_000) return 'lt5m'
  if (ms < 900_000) return 'lt15m'
  return 'ge15m'
}

/** A reviewer: a bot (Mushi's own AI review included) never counts as a person's attention. */
export function reviewActorKind(user: GithubActor | null | undefined, appSlug: string | null): AttentionActor {
  const login = (user?.login ?? '').toLowerCase()
  if (!login) return 'bot'
  if (appSlug && login === `${appSlug.toLowerCase()}[bot]`) return 'bot'
  return isGithubBot(user) ? 'bot' : 'person'
}

export interface GithubReview {
  id?: number | string | null
  user?: GithubActor | null
  state?: string | null
  submitted_at?: string | null
  commit_id?: string | null
}

export interface GithubReviewComment {
  id?: number | string | null
  user?: GithubActor | null
  created_at?: string | null
  commit_id?: string | null
}

const STATES = new Set(['approved', 'changes_requested', 'commented', 'dismissed'])

/** One review as a row; null without an id or a time (a pending review has no submitted_at). */
export function reviewRow(attempt: { id: string; project_id: string }, review: GithubReview, appSlug: string | null): AttentionRow | null {
  const id = review.id == null ? '' : String(review.id)
  if (!id || !review.submitted_at) return null
  const state = (review.state ?? '').toLowerCase()
  return {
    project_id: attempt.project_id,
    fix_attempt_id: attempt.id,
    source: 'github_review',
    actor_kind: reviewActorKind(review.user, appSlug),
    state: STATES.has(state) ? state : null,
    dwell_bucket: null,
    head_sha: review.commit_id ?? null,
    at: review.submitted_at,
    external_id: `review:${id}`,
  }
}

/** One review comment (a line comment) as a row; null without an id or a time. */
export function reviewCommentRow(attempt: { id: string; project_id: string }, comment: GithubReviewComment, appSlug: string | null): AttentionRow | null {
  const id = comment.id == null ? '' : String(comment.id)
  if (!id || !comment.created_at) return null
  return {
    project_id: attempt.project_id,
    fix_attempt_id: attempt.id,
    source: 'github_review_comment',
    actor_kind: reviewActorKind(comment.user, appSlug),
    state: null,
    dwell_bucket: null,
    head_sha: comment.commit_id ?? null,
    at: comment.created_at,
    external_id: `comment:${id}`,
  }
}

/** Every review of a PR as rows (GET /pulls/{n}/reviews), at most 100. */
export function reviewRowsFromList(attempt: { id: string; project_id: string }, reviews: unknown, appSlug: string | null): AttentionRow[] {
  if (!Array.isArray(reviews)) return []
  return reviews
    .slice(0, 100)
    .map((r) => reviewRow(attempt, (r ?? {}) as GithubReview, appSlug))
    .filter((r): r is AttentionRow => r !== null)
}

/** A console view of a fix: who looked is never stored, only whether the console was automated. */
export function consoleViewRow(
  attempt: { id: string; project_id: string; commit_sha?: string | null },
  input: { viewId: string; dwellMs: number; automated: boolean; at: Date },
): AttentionRow | null {
  const bucket = dwellBucket(input.dwellMs)
  if (!bucket || !/^[A-Za-z0-9_-]{8,64}$/.test(input.viewId)) return null
  return {
    project_id: attempt.project_id,
    fix_attempt_id: attempt.id,
    source: 'console_view',
    actor_kind: input.automated ? 'automation' : 'person',
    state: null,
    dwell_bucket: bucket,
    head_sha: attempt.commit_sha ?? null,
    at: input.at.toISOString(),
    external_id: `view:${input.viewId}`,
  }
}

type UpsertDb = {
  from: (t: string) => {
    upsert: (rows: unknown[], opts: { onConflict: string; ignoreDuplicates: boolean }) => PromiseLike<{ error: { message?: string } | null }>
  }
}

/** Write rows once each (a retry or a second delivery is the same row). Never throws; false when not written. */
export async function recordAttention(db: unknown, rows: readonly AttentionRow[]): Promise<boolean> {
  if (rows.length === 0) return true
  try {
    const { error } = await (db as UpsertDb)
      .from('fix_attention_events')
      .upsert([...rows], { onConflict: 'fix_attempt_id,source,external_id', ignoreDuplicates: true })
    if (error) {
      log.warn('review attention not recorded', { rows: rows.length, err: errorForLog(error) })
      return false
    }
    return true
  } catch (err) {
    log.warn('review attention not recorded', { rows: rows.length, err: errorForLog(err) })
    return false
  }
}

/**
 * The reviews of a decided fix PR, read from GitHub (the fallback while the
 * App does not send review events). Never throws; [] when GitHub could not be read.
 */
export async function fetchPullReviews(
  fetchFn: typeof fetch,
  token: string,
  repo: string,
  prNumber: number,
): Promise<unknown[]> {
  try {
    const res = await fetchFn(`https://api.github.com/repos/${repo}/pulls/${prNumber}/reviews?per_page=100`, {
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' },
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) return []
    const body = await res.json()
    return Array.isArray(body) ? body : []
  } catch {
    return []
  }
}
