/**
 * FILE: apps/admin/src/lib/contentIssues.ts
 * PURPOSE: One piece of content that needs a look (GET /v1/admin/content-quality), in words: what it is,
 *          why it is here, where it stands, and what may be done with it. Pure: no React.
 */

import type { RunStatus } from '../components/signal/StatusMark'
import { pluralizeWithCount } from './format'

interface ContentFeedback {
  avg_star: number | null
  total_ratings: number
  upvotes: number
  downvotes: number
  flag_count: number
  flagged_for_review: boolean
  judge_score: number | null
  ai_feedback: { positive: number; negative: number; neutral: number }
  top_comments: Array<{ id: string; body: string; vote_score: number; created_at: string }>
}

export interface ContentIssue {
  id: string
  project_id: string
  content_ref: string
  content_type: string
  content_key: string
  reason: string
  judge_score: number | null
  avg_star: number | null
  downvote_ratio: number | null
  flag_count: number
  langfuse_trace_id: string | null
  source_deeplink: string | null
  feedback_summary: ContentFeedback | null
  source: string | null
  source_description: string | null
  status: string
  regen_status: string | null
  regen_requested_at: string | null
  regen_completed_at: string | null
  regen_result: Record<string, unknown> | null
  created_at: string
  updated_at: string
}

// `low_judge_score` means the score the source app sent was low. That score is
// not always an AI grade: glot.it, for one, sends its up/down vote score.
export const REASON_LABELS: Record<string, string> = {
  low_judge_score: 'Low score',
  user_flag: 'User flagged',
  low_star_rating: 'Low stars',
  high_downvote_ratio: 'Many downvotes',
}

export const SCORE_BANDS: ReadonlyArray<{ value: string; label: string }> = [
  { value: 'unscored', label: 'No score' },
  { value: 'below_0_3', label: 'Score below 30%' },
  { value: '0_3_to_0_6', label: 'Score 30–60%' },
  { value: '0_6_and_up', label: 'Score 60% and up' },
]

const LANG_NAMES: Record<string, string> = {
  vi: 'Vietnamese', zh: 'Chinese', ja: 'Japanese',
  de: 'German', fr: 'French', es: 'Spanish',
  ko: 'Korean', th: 'Thai', en: 'English',
  ru: 'Russian', ar: 'Arabic', hi: 'Hindi',
  pt: 'Portuguese', it: 'Italian', nl: 'Dutch',
  tr: 'Turkish', pl: 'Polish', sv: 'Swedish',
  ms: 'Malay', id: 'Indonesian',
}

const percent = (score: number) => `${Math.round(score * 100)}%`

/** The language at the end of a "sha256hash:vi" or "lesson-42:en" key. */
export function contentLanguage(key: string): string | null {
  const code = /:([a-z]{2})$/.exec(key)?.[1]
  return code ? (LANG_NAMES[code] ?? code.toUpperCase()) : null
}

export function contentTypeWords(type: string): string {
  const words = type.replace(/_/g, ' ')
  return words.charAt(0).toUpperCase() + words.slice(1)
}

/** Its own name: a key a person wrote, else the first thing the source app says about it, else what it is. */
export function contentTitle(issue: Pick<ContentIssue, 'content_key' | 'content_type' | 'source_description'>): string {
  const key = issue.content_key.replace(/:[a-z]{2}$/, '')
  if (key && !/^[0-9a-f]{32,}$/.test(key)) return key
  // A whole row id hid what was different between 25 rows of the same sentence (walk of 2026-12-27): its start tells them apart.
  const line = issue.source_description?.split('\n').map((l) => l.replace(/\*\*/g, '').replace(/\b([0-9a-f]{8})-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '$1').trim()).find(Boolean)
  if (line) return line.length > 120 ? `${line.slice(0, 119)}…` : line
  const language = contentLanguage(issue.content_key)
  return `${contentTypeWords(issue.content_type)}${language ? ` in ${language}` : ''}`
}

/** Why it is here, with the number that says how bad: "Low score, 23%". */
export function contentReasonWords(issue: Pick<ContentIssue, 'reason' | 'judge_score' | 'avg_star' | 'downvote_ratio' | 'flag_count'>): string {
  const label = REASON_LABELS[issue.reason] ?? issue.reason
  const flags = issue.flag_count > 0 ? pluralizeWithCount(issue.flag_count, 'flag') : null
  const more =
    issue.reason === 'user_flag' ? flags
    : issue.reason === 'low_star_rating' && issue.avg_star != null ? `${issue.avg_star.toFixed(1)} of 5`
    : issue.reason === 'high_downvote_ratio' && issue.downvote_ratio != null ? `${percent(1 - issue.downvote_ratio)} like it`
    : issue.judge_score != null ? percent(issue.judge_score)
    : null
  return [label, more, issue.reason === 'user_flag' ? null : flags].filter(Boolean).join(', ')
}

/** The reading behind the reason as a share of the best one (0 to 1); null for a flag, which has none. */
export function contentReading(issue: Pick<ContentIssue, 'reason' | 'judge_score' | 'avg_star' | 'downvote_ratio'>): number | null {
  if (issue.reason === 'user_flag') return null
  if (issue.reason === 'low_star_rating') return issue.avg_star == null ? null : issue.avg_star / 5
  if (issue.reason === 'high_downvote_ratio') return issue.downvote_ratio == null ? null : 1 - issue.downvote_ratio
  return issue.judge_score
}

export function isRegenerating(issue: Pick<ContentIssue, 'regen_status'>): boolean {
  return issue.regen_status === 'queued' || issue.regen_status === 'running'
}

/** The server takes a new request once the last one had no answer this long (REGEN_STALE_MS). */
const NO_ANSWER_MS = 15 * 60_000

export function regenerationUnanswered(issue: Pick<ContentIssue, 'regen_status' | 'regen_requested_at'>, now: number = Date.now()): boolean {
  if (!isRegenerating(issue) || !issue.regen_requested_at) return false
  return now - Date.parse(issue.regen_requested_at) >= NO_ANSWER_MS
}

export function canRegenerate(issue: Pick<ContentIssue, 'status' | 'regen_status' | 'regen_requested_at'>, now: number = Date.now()): boolean {
  if (issue.status === 'resolved' || issue.status === 'dismissed') return false
  return !isRegenerating(issue) || regenerationUnanswered(issue, now)
}

/** Where it stands, as the console's one mark for a state. */
export function contentState(issue: Pick<ContentIssue, 'status' | 'regen_status' | 'regen_requested_at'>, now: number = Date.now()): { status: RunStatus; label: string } {
  if (issue.status === 'resolved') return { status: 'passed', label: 'Resolved' }
  if (issue.status === 'dismissed') return { status: 'cancelled', label: 'Dismissed' }
  if (regenerationUnanswered(issue, now)) return { status: 'slow', label: 'No answer' }
  if (isRegenerating(issue)) return { status: 'running', label: 'Regenerating' }
  if (issue.regen_status === 'failed') return { status: 'failed', label: 'Regeneration failed' }
  return { status: 'waiting', label: issue.status === 'in_review' ? 'In review' : 'Open' }
}

/** Scores before and after a finished regeneration; null when the source app sent something else. */
export function regenerationScores(result: Record<string, unknown> | null): { before: number; after: number; live: boolean } | null {
  if (typeof result?.old_score !== 'number' || typeof result.new_score !== 'number') return null
  return { before: result.old_score, after: result.new_score, live: result.action === 'promoted' }
}

/** The piece itself in the source app; the address comes from that app, so only a web address is a link. */
export function contentPlace(issue: Pick<ContentIssue, 'source_deeplink'>): string | null {
  return issue.source_deeplink && /^https?:\/\//i.test(issue.source_deeplink) ? issue.source_deeplink : null
}
