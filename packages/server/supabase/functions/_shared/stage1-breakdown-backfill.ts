/**
 * FILE: packages/server/supabase/functions/_shared/stage1-breakdown-backfill.ts
 * PURPOSE: The rules of the one-off Stage 1 breakdown backfill (P0-1 of the 2026-12-09 review):
 *          which recent reports get a provisional breakdown from their stored Stage 1 extract,
 *          and how a call is sized. The run itself is fast-filter's `stage1_breakdown_backfill`
 *          mode (fast-filter/stage1-breakdown-backfill.ts); the operator's driver is
 *          scripts/backfill-stage1-breakdowns.mjs.
 *
 *          It re-runs ONLY the breakdown step, from the extract Stage 1 already stored (the four
 *          fields Stage 2 reads) and the reporter's "What happened?" choice: no Slack, no points,
 *          no dedup, no Stage 2. Idempotent: a report with any breakdown is skipped, and the
 *          write only lands while the report still has none.
 *
 * Check findings (a security check, an advisory, a library update) get `none` by fixed rule in the
 * same run, without a model (experience-writeback.ts checkFindingExperienceColumns).
 *
 * Pure: no Deno, database or npm imports.
 */

import { deferDiagnosisForSignal } from './report-signal.ts'

export const STAGE1_BACKFILL_MODE = 'stage1_breakdown_backfill'
/** Only the last week: the window Home's coverage line counts. */
const STAGE1_BACKFILL_DAYS_MAX = 7
/** Reports per call: about 2 s each at concurrency 3 stays well inside cron_http_post's 150 s. */
const STAGE1_BACKFILL_LIMIT_DEFAULT = 25
/** @internal Exported for unit tests. */
export const STAGE1_BACKFILL_LIMIT_MAX = 40
/** Model calls in flight at once inside one call. */
export const STAGE1_BACKFILL_CONCURRENCY = 3
/** The whole backfill stops at 500 reports: scripts/backfill-stage1-breakdowns.mjs counts across calls. */
/** `functionName` in llm_invocations, so the backfill's cost is its own line. */
export const STAGE1_BACKFILL_FUNCTION = 'fast-filter:breakdown-backfill'

export interface Stage1BackfillRequest {
  /** One app, or null for every app with ebt_v1 on. */
  projectId: string | null
  days: number
  limit: number
  /** Only reports created before this time (the previous call's `nextBefore`), so each call moves on. */
  before: string | null
  /** Count what would run, call no model, write nothing. */
  dryRun: boolean
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The request body of the mode, checked. Anything unknown is refused, not guessed. */
export function parseStage1BackfillRequest(body: unknown): { ok: true; value: Stage1BackfillRequest } | { ok: false; message: string } {
  const b = body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : null
  if (!b || b.mode !== STAGE1_BACKFILL_MODE) return { ok: false, message: `mode must be ${STAGE1_BACKFILL_MODE}` }
  let projectId: string | null = null
  if (b.projectId !== undefined && b.projectId !== null) {
    if (typeof b.projectId !== 'string' || !UUID.test(b.projectId)) return { ok: false, message: 'projectId must be a UUID' }
    projectId = b.projectId
  }
  const int = (v: unknown, def: number, min: number, max: number, name: string): number | string => {
    if (v === undefined || v === null) return def
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) return `${name} must be a whole number from ${min} to ${max}`
    return v
  }
  const days = int(b.days, STAGE1_BACKFILL_DAYS_MAX, 1, STAGE1_BACKFILL_DAYS_MAX, 'days')
  if (typeof days === 'string') return { ok: false, message: days }
  const limit = int(b.limit, STAGE1_BACKFILL_LIMIT_DEFAULT, 1, STAGE1_BACKFILL_LIMIT_MAX, 'limit')
  if (typeof limit === 'string') return { ok: false, message: limit }
  let before: string | null = null
  if (b.before !== undefined && b.before !== null) {
    if (typeof b.before !== 'string' || Number.isNaN(Date.parse(b.before))) return { ok: false, message: 'before must be a date' }
    before = new Date(Date.parse(b.before)).toISOString()
  }
  if (b.dryRun !== undefined && typeof b.dryRun !== 'boolean') return { ok: false, message: 'dryRun is true or false' }
  return { ok: true, value: { projectId, days, limit, before, dryRun: b.dryRun === true } }
}

/** The report columns the backfill reads: the selector's, the extract, and what the grade counts. */
export const STAGE1_BACKFILL_COLUMNS = [
  'id', 'project_id', 'created_at', 'status', 'lane', 'source', 'signal_kind', 'signal_promoted_at',
  'restricted_at', 'stage1_model', 'extracted_symptoms', 'eb_primary', 'experience', 'reporter_feeling',
  // What gradeOf counts (assessment.ts): the person's words, a picture, a failing trace.
  'description', 'user_intent', 'proactive_trigger', 'environment', 'custom_metadata',
  'screenshot_url', 'screenshot_path', 'sentry_event_id', 'sentry_issue_url', 'sentry_replay_id',
  'console_logs', 'network_logs', 'breadcrumbs',
].join(', ')

export interface Stage1BackfillRow {
  id: string
  project_id: string
  created_at: string
  status?: string | null
  lane?: string | null
  source?: string | null
  description?: string | null
  signal_kind?: string | null
  signal_promoted_at?: string | null
  restricted_at?: string | null
  stage1_model?: string | null
  extracted_symptoms?: unknown
  eb_primary?: string | null
  experience?: unknown
  reporter_feeling?: string | null
}

type Stage1BackfillSkip = 'has_breakdown' | 'dismissed' | 'restricted' | 'signal' | 'no_model' | 'no_extract'

const said = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '' && v.trim().toLowerCase() !== 'unknown'

/**
 * Why a report gets no backfilled breakdown, or null when it does. Mirrors fast-filter's own rule:
 * a Signal's code comes from a fixed rule (and a promoted one goes to Stage 2), a report under a
 * legal hold gets no AI, a heuristic Stage 1 had no model, and a breakdown already there (a
 * person's, a rule's, a diagnosis) is never replaced.
 */
export function stage1BackfillSkip(row: Stage1BackfillRow, heuristicModel: string): Stage1BackfillSkip | null {
  if (row.eb_primary) return 'has_breakdown'
  if ((row.status ?? '').toLowerCase() === 'dismissed') return 'dismissed'
  if (row.restricted_at) return 'restricted'
  if (row.signal_promoted_at || deferDiagnosisForSignal(row)) return 'signal'
  if (!row.stage1_model || row.stage1_model === heuristicModel) return 'no_model'
  const x = (row.extracted_symptoms && typeof row.extracted_symptoms === 'object' ? row.extracted_symptoms : {}) as Record<string, unknown>
  if (!['symptom', 'action', 'expected', 'actual'].some((k) => said(x[k]))) return 'no_extract'
  return null
}

export interface Stage1BackfillResult {
  dryRun: boolean
  /** Reports read in this call. */
  scanned: number
  /** Breakdowns written (dry run: would be asked). */
  written: number
  /** The model named no known code. */
  noCode: number
  failed: number
  skipped: Partial<Record<Stage1BackfillSkip | 'flag_off', number>>
  /** Pass as `before` in the next call; null when this call read the last of the window. */
  nextBefore: string | null
  /**
   * Mushi Mushi's own check findings stamped `none` by fixed rule (no model), on the first call of
   * a run only (no `before`). Dry run: would be stamped.
   */
  ruleWritten: number
}

/** Check findings stamped per call at most: one update each, no model. */
export const STAGE1_BACKFILL_RULE_LIMIT = 500
