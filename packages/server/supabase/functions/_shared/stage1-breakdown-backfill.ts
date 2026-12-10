/**
 * FILE: packages/server/supabase/functions/_shared/stage1-breakdown-backfill.ts
 * PURPOSE: The rules of the one-off Stage 1 breakdown backfill (P0-1 of the 2026-12-09 review):
 *          which recent reports get a provisional breakdown, and how a call is sized. The run
 *          itself is fast-filter's `stage1_breakdown_backfill` mode
 *          (fast-filter/stage1-breakdown-backfill.ts); the operator's driver is
 *          scripts/backfill-stage1-breakdowns.mjs.
 *
 *          It re-runs ONLY the breakdown step, with live Stage 1's own input: the report itself
 *          and the reporter's "What happened?" choice (fast-filter/stage1-input.ts). No Slack, no
 *          points, no dedup, no Stage 2, and only the breakdown columns are written. Idempotent:
 *          a report with any breakdown is skipped, and the write only lands while it still has
 *          none.
 *
 *          `redo` (review r3 P0-1, 2026-12-10): until 2026-12-10 the backfill read only the stored
 *          extract, and 184 of the 190 stored first reads came from it (κ 0.52 against the
 *          consensus, 0.69 for the body read). A redo call reads them again from the body: first
 *          reads (`experience.source` stage1) not marked `first_read_input: 'body'` and with a
 *          successful line of the extract-only backfill in llm_invocations. Its write lands only
 *          while the report still carries that same first read.
 *
 *          `redoDead` (review r7 S4, 2026-12-11): border rule R1 is checked in code since r7
 *          (refuseDeadWithWorkaround): a `dead` first read is refused when the person can still
 *          reach the goal another way. First reads written before that were never asked, so this
 *          reads every stored `dead` first read again with today's prompt, whatever it was read
 *          from. Same guard as a redo: the write lands only while that first read is still there,
 *          and a changed code keeps the old one in `experience.history`.
 *
 * Check findings (a security check, an advisory, a library update) get `none` by fixed rule in the
 * same run, without a model (experience-writeback.ts checkFindingExperienceColumns).
 *
 * Pure: no Deno, database or npm imports.
 */

import { deferDiagnosisForSignal } from './report-signal.ts'
import { FIRST_READ_INPUTS, type FirstReadInput } from './experience-breakdown.ts'

export const STAGE1_BACKFILL_MODE = 'stage1_breakdown_backfill'
/** Only the last week: the window Home's coverage line counts. */
const STAGE1_BACKFILL_DAYS_MAX = 7
/** A redo reaches every extract-only first read: the extract-only backfill ran from 2026-12-09. */
const STAGE1_REDO_DAYS_MAX = 30
/** Reports per call: about 2 s each at concurrency 3 stays well inside cron_http_post's 150 s. */
const STAGE1_BACKFILL_LIMIT_DEFAULT = 25
/** @internal Exported for unit tests. */
export const STAGE1_BACKFILL_LIMIT_MAX = 40
/** Model calls in flight at once inside one call. */
export const STAGE1_BACKFILL_CONCURRENCY = 3
/** The whole backfill stops at 500 reports: scripts/backfill-stage1-breakdowns.mjs counts across calls. */
/** `functionName` in llm_invocations, so the backfill's cost is its own line (a body read). */
export const STAGE1_BACKFILL_FUNCTION = 'fast-filter:first-read-backfill'
/**
 * The extract-only backfill's line in llm_invocations (2026-12-09 to 2026-12-10). No code writes
 * it any more; a redo reads it to find the first reads that came from the extract alone.
 */
export const STAGE1_EXTRACT_BACKFILL_FUNCTION = 'fast-filter:breakdown-backfill'

export interface Stage1BackfillRequest {
  /** One app, or null for every app with ebt_v1 on. */
  projectId: string | null
  days: number
  limit: number
  /** Only reports created before this time (the previous call's `nextBefore`), so each call moves on. */
  before: string | null
  /** Count what would run, call no model, write nothing. */
  dryRun: boolean
  /** Read the extract-only first reads again, from the report itself (see the file header). */
  redo: boolean
  /** Read every stored `dead` first read again, so R1 is checked on it (see the file header). */
  redoDead: boolean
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
  if (b.redo !== undefined && typeof b.redo !== 'boolean') return { ok: false, message: 'redo is true or false' }
  if (b.redoDead !== undefined && typeof b.redoDead !== 'boolean') return { ok: false, message: 'redoDead is true or false' }
  const redo = b.redo === true
  const redoDead = b.redoDead === true
  if (redo && redoDead) return { ok: false, message: 'redo and redoDead are separate runs: send one' }
  const daysMax = redo || redoDead ? STAGE1_REDO_DAYS_MAX : STAGE1_BACKFILL_DAYS_MAX
  const days = int(b.days, daysMax, 1, daysMax, 'days')
  if (typeof days === 'string') return { ok: false, message: days }
  const limit = int(b.limit, STAGE1_BACKFILL_LIMIT_DEFAULT, 1, STAGE1_BACKFILL_LIMIT_MAX, 'limit')
  if (typeof limit === 'string') return { ok: false, message: limit }
  let before: string | null = null
  if (b.before !== undefined && b.before !== null) {
    if (typeof b.before !== 'string' || Number.isNaN(Date.parse(b.before))) return { ok: false, message: 'before must be a date' }
    before = new Date(Date.parse(b.before)).toISOString()
  }
  if (b.dryRun !== undefined && typeof b.dryRun !== 'boolean') return { ok: false, message: 'dryRun is true or false' }
  return { ok: true, value: { projectId, days, limit, before, dryRun: b.dryRun === true, redo, redoDead } }
}

/**
 * The report columns the backfill reads: the selector's, what live Stage 1's prompt reads
 * (stage1-prompt.ts buildStage1UserPrompt, the native playbook), and what the grade counts.
 * `summary` is not read: live Stage 1 runs before any summary exists.
 */
export const STAGE1_BACKFILL_COLUMNS = [
  'id', 'project_id', 'created_at', 'status', 'lane', 'source', 'signal_kind', 'signal_promoted_at',
  'restricted_at', 'stage1_model', 'extracted_symptoms', 'eb_primary', 'experience', 'reporter_feeling',
  'user_category',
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
  user_intent?: string | null
}

type Stage1BackfillSkip = 'has_breakdown' | 'dismissed' | 'restricted' | 'signal' | 'no_model' | 'no_text' | 'not_first_read' | 'read_body'

const said = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '' && v.trim().toLowerCase() !== 'unknown'

/** Why a report gets no model call in either mode (the shared part of the two skip rules). */
function commonSkip(row: Stage1BackfillRow, heuristicModel: string): Stage1BackfillSkip | null {
  if ((row.status ?? '').toLowerCase() === 'dismissed') return 'dismissed'
  if (row.restricted_at) return 'restricted'
  if (row.signal_promoted_at || deferDiagnosisForSignal(row)) return 'signal'
  if (!row.stage1_model || row.stage1_model === heuristicModel) return 'no_model'
  // Live Stage 1 reads the person's words; with none at all there is nothing to read again.
  if (!said(row.description) && !said(row.user_intent)) return 'no_text'
  return null
}

/**
 * Why a report gets no backfilled breakdown, or null when it does. Mirrors fast-filter's own rule:
 * a Signal's code comes from a fixed rule (and a promoted one goes to Stage 2), a report under a
 * legal hold gets no AI, a heuristic Stage 1 had no model, and a breakdown already there (a
 * person's, a rule's, a diagnosis) is never replaced.
 */
export function stage1BackfillSkip(row: Stage1BackfillRow, heuristicModel: string): Stage1BackfillSkip | null {
  if (row.eb_primary) return 'has_breakdown'
  return commonSkip(row, heuristicModel)
}

/** What a stored first read says it was read from; null when it predates the marker. */
function firstReadInputOf(experience: unknown): FirstReadInput | null {
  const v = experience && typeof experience === 'object' ? (experience as { first_read_input?: unknown }).first_read_input : null
  return (FIRST_READ_INPUTS as readonly unknown[]).includes(v) ? (v as FirstReadInput) : null
}

/**
 * Why a redo leaves a report alone, or null when it reads it again. Only a first read that came
 * from the extract alone: marked `extract`, or unmarked with a successful line of the extract-only
 * backfill (`extractRead`). An unmarked first read with no such line was live Stage 1's, read
 * from the body already. A diagnosis, a rule's or a person's breakdown is never touched.
 */
export function stage1RedoSkip(row: Stage1BackfillRow, heuristicModel: string, extractRead: boolean): Stage1BackfillSkip | null {
  const exp = row.experience && typeof row.experience === 'object' ? (row.experience as { source?: unknown }) : null
  if (!row.eb_primary || exp?.source !== 'stage1') return 'not_first_read'
  const input = firstReadInputOf(row.experience)
  if (input === 'body' || (input === null && !extractRead)) return 'read_body'
  return commonSkip(row, heuristicModel)
}

/**
 * Why a dead redo leaves a report alone, or null when it reads it again: only a first read that
 * still names `dead`, whatever it was read from.
 */
export function stage1RedoDeadSkip(row: Stage1BackfillRow, heuristicModel: string): Stage1BackfillSkip | null {
  const exp = row.experience && typeof row.experience === 'object' ? (row.experience as { source?: unknown }) : null
  if (row.eb_primary !== 'dead' || exp?.source !== 'stage1') return 'not_first_read'
  return commonSkip(row, heuristicModel)
}

export interface Stage1BackfillResult {
  dryRun: boolean
  redo: boolean
  /** Reports read in this call. */
  scanned: number
  /** Breakdowns written (dry run: would be asked). A redo counts every first read it rewrote. */
  written: number
  /** Redo only: first reads read again whose code changed. */
  changed: number
  /** The model named no known code. */
  noCode: number
  /** The model call or the write failed, or (a redo) a diagnosis or a person replaced the first read meanwhile. */
  failed: number
  skipped: Partial<Record<Stage1BackfillSkip | 'flag_off', number>>
  /** Pass as `before` in the next call; null when this call read the last of the window. */
  nextBefore: string | null
  /**
   * Mushi Mushi's own check findings stamped `none` by fixed rule (no model), on the first call of
   * a run only (no `before`), never in a redo. Dry run: would be stamped.
   */
  ruleWritten: number
}

/** Check findings stamped per call at most: one update each, no model. */
export const STAGE1_BACKFILL_RULE_LIMIT = 500
