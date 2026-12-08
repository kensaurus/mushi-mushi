/**
 * The independent AI review of a cloud agent's pull request (ADR 0030), as
 * the console shows it. The server shape is `PublicFixReview` in
 * packages/server/supabase/functions/_shared/fix-review.ts; it rides on
 * GET /v1/admin/fixes/:id/timeline (`data.review`).
 */

import { apiFetch } from './supabase'
import type { DiffReadView } from './diffRead'

/** `stale`: the verdict is about an older commit than the PR's head. */
export type FixReviewState = 'not_reviewed' | 'queued' | 'merge' | 'fix_first' | 'hold' | 'stale' | 'skipped' | 'failed'

/** Server `ReviewExperience` (fix-review.ts). Codes are shown through ebLabel, never raw. */
export interface FixReviewExperience {
  restores_flow: 'yes' | 'partly' | 'no' | 'unknown'
  new_breakdowns: string[]
  vertical_fit: 'yes' | 'no' | 'unknown'
  hypothesis_tested: 'yes' | 'no' | 'unknown'
  hides_useful_seam: boolean
}

interface FixReviewFinding {
  severity: 'blocker' | 'major' | 'minor'
  file: string
  line: number | null
  issue: string
  suggested_fix: string
}

export interface FixReview {
  fixAttemptId?: string | null
  state: FixReviewState
  label: string
  /** The latest completed verdict, also while stale or while a re-review runs. */
  verdict: 'merge' | 'fix_first' | 'hold' | null
  stale?: boolean
  /** A new review is queued or running; the verdict above applies until it finishes. */
  rerunning?: boolean
  /** Model output written from untrusted input: shown as the reviewer's opinion, never as fact. */
  untrustedFields?: readonly string[]
  fixesReport: boolean | null
  risk: 'low' | 'med' | 'high' | null
  findings: FixReviewFinding[]
  scopeCreep: boolean | null
  removesBehavior: string[]
  needsHumanDecision: string | null
  /** A combined fix: the review's result for each report, lead first (server 2026-12-06+). */
  members?: Array<{ reportId: string; outcome: 'fixed' | 'not_fixed' | 'regressed'; note: string }>
  /** ADR 0131: what the review says about the person's flow. Show-only until 2027-01-05; absent on an older server. */
  experience?: FixReviewExperience | null
  summary: string | null
  rulesApplied: string[]
  reason: string | null
  headSha: string | null
  diffTruncated: boolean
  model: string | null
  costUsd: number | null
  commentUrl: string | null
  reviewedAt: string | null
}

const NOT_REVIEWED: FixReview = {
  state: 'not_reviewed',
  label: 'Not reviewed',
  verdict: null,
  fixesReport: null,
  risk: null,
  findings: [],
  scopeCreep: null,
  removesBehavior: [],
  needsHumanDecision: null,
  summary: null,
  rulesApplied: [],
  reason: null,
  headSha: null,
  diffTruncated: false,
  model: null,
  costUsd: null,
  commentUrl: null,
  reviewedAt: null,
}

/** Chip tone per state: a hold (current or about an older commit) is the only one that blocks a merge. */
export function reviewTone(review: Pick<FixReview, 'state' | 'verdict'>): 'ok' | 'warn' | 'danger' | 'neutral' {
  if (review.verdict === 'hold') return 'danger'
  if (review.state === 'merge') return 'ok'
  if (review.state === 'fix_first' || review.state === 'stale') return 'warn'
  return 'neutral'
}

/**
 * True when merging needs the explicit "merge anyway" override: the latest
 * completed verdict is hold, also when it is about an older commit or a
 * re-review is running (the server gate reads it the same way).
 */
export function reviewBlocksMerge(review: Pick<FixReview, 'verdict'> | null | undefined): boolean {
  return review?.verdict === 'hold'
}

/** "Re-run review" is offered unless a review is already queued or running. */
export function canRerunReview(review: Pick<FixReview, 'state' | 'rerunning'> | null | undefined): boolean {
  return review?.state !== 'queued' && review?.rerunning !== true
}

/** The review, and (ADR 0132) whether the change needs a person to read its diff before it merges. */
export async function fetchFixReview(fixId: string): Promise<{ ok: true; review: FixReview; diffRead: DiffReadView | null } | { ok: false; error: string }> {
  const res = await apiFetch<{ review?: FixReview; diff_read?: DiffReadView | null }>(`/v1/admin/fixes/${fixId}/timeline`)
  if (!res.ok) return { ok: false, error: res.error?.message ?? 'Could not load the review' }
  return { ok: true, review: res.data?.review ?? NOT_REVIEWED, diffRead: res.data?.diff_read ?? null }
}

export async function rerunFixReview(fixId: string): Promise<{ ok: true; review: FixReview } | { ok: false; error: string }> {
  const res = await apiFetch<{ review?: FixReview }>(`/v1/admin/fixes/${fixId}/review`, { method: 'POST' })
  if (!res.ok) return { ok: false, error: res.error?.message ?? 'Could not start the review' }
  return { ok: true, review: res.data?.review ?? { ...NOT_REVIEWED, state: 'queued', label: 'Review in progress' } }
}
