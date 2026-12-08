/**
 * FILE: packages/server/supabase/functions/_shared/assessment.ts
 * PURPOSE: Honest confidence (ADR 0133, docs/experience/confidence.md). Every judgement Mushi shows
 *          keeps apart how likely it is (`p`, a word, only once calibrated), how much evidence
 *          there is (E0–E4), and what to do. This module is the evidence half:
 *            - signsOf(report): which kinds of sign a report carries (Peirce): `symbol` = a
 *              person's words, `icon` = a picture (screenshot, replay), `index` = a trace that
 *              shows a failure (an error in the console, a failed request, a Sentry event, a
 *              failing backend span, an error breadcrumb);
 *            - evidenceLevel(): E0 guess · E1 one sign · E2 two kinds agree · E3 reproduced ·
 *              E4 confirmed live. A contradiction between kinds lowers it by one;
 *            - qualifierFor(p): the words for a calibrated probability;
 *            - statusFor(report): known (a person said so), likely (Signals), predicted (a check);
 *            - personRelabel / parseBreakdownUpdate: a person's correction of the breakdown, kept
 *              as a relabel (the calibration labels).
 *          The console mirrors the labels and the sign rules in apps/admin/src/lib/assessment.ts;
 *          assessment.test.ts keeps the two in step.
 *
 * WHY: on 2026-12-08, 65% of reports carried a stage 2 confidence of 0.95 or more, and only 47%
 * of their fix attempts shipped. A model's own number is not a probability, so it is kept as
 * `p_raw` and never shown.
 *
 * Signs are counted strictly so the ladder does not become the next "95%": the SDK attaches
 * console and network arrays to almost every report, so only a failure in them is an index, and
 * a stage 2 `test_result: 'supports'` is not a reproduction (the model wrote it, nothing ran).
 *
 * Pure: no Deno, database or zod imports.
 */

import {
  EVIDENCE_LEVELS,
  RELABEL_REASON_MAX,
  SIGN_KINDS,
  isEbCode,
  normalizeExperience,
  normalizeRelabels,
  type AssessmentStatus,
  type EbCode,
  type EvidenceLevel,
  type Experience,
  type Grade,
  type Relabel,
  type SignKind,
} from './experience-breakdown.ts'

/**
 * What a person reads for each level (the console mirror shows them).
 * @internal Exported for unit tests.
 */
export const EVIDENCE_LABEL: Readonly<Record<EvidenceLevel, string>> = {
  E0: 'Guess',
  E1: 'One sign',
  E2: 'Two kinds of evidence agree',
  E3: 'Reproduced',
  E4: 'Confirmed live',
}

/** `reports.source` values a person never wrote (autofix-brakes.ts MACHINE_SOURCES). */
const SENTRY_ALARM_TASK_SOURCES: ReadonlySet<string> = new Set(['sentry', 'cloudwatch', 'sdk_health'])
/** `reports.source` values of Mushi's own checks (report-source-kind.ts SOURCE_VALUES_BY_KIND.check). */
const CHECK_SOURCES: ReadonlySet<string> = new Set([
  'site_watch', 'site_audit', 'code_audit', 'security_advisory', 'security_scan', 'library_modernizer',
  'skill_run', 'fresh_eyes', 'ux_loop', 'ux_scorecard', 'native_config', 'security_check', 'ai_scan',
])
/** SDK triggers that file a report with nobody writing it (fixOffer.ts AUTO_CAPTURE_TRIGGERS). */
const AUTO_CAPTURE_TRIGGERS: ReadonlySet<string> = new Set(['window-error', 'unhandled-rejection', 'captureException', 'captureMessage'])
const CHECK_PLATFORMS: ReadonlySet<string> = new Set(['audit', 'code_audit'])

/** The report columns the evidence is read from. All optional: any row shape works. */
export interface AssessableReport {
  source?: string | null
  description?: string | null
  user_intent?: string | null
  reporter_feeling?: string | null
  proactive_trigger?: string | null
  signal_kind?: string | null
  environment?: { platform?: unknown } | null
  custom_metadata?: Record<string, unknown> | null
  screenshot_url?: string | null
  screenshot_path?: string | null
  sentry_event_id?: string | null
  sentry_issue_url?: string | null
  sentry_replay_id?: string | null
  console_logs?: unknown
  network_logs?: unknown
  breadcrumbs?: unknown
  /** Joined from backend_spans on the bug page only. */
  backend_spans?: unknown
}

const metaSource = (r: AssessableReport): string | null => {
  const s = r.custom_metadata?.source
  return typeof s === 'string' ? s : null
}

/** A check filed it: a site watch, a code audit, a scan. */
function fromCheck(r: AssessableReport): boolean {
  if (r.source && CHECK_SOURCES.has(r.source)) return true
  const ms = metaSource(r)
  if (ms && (CHECK_SOURCES.has(ms) || ms.startsWith('audit-loop'))) return true
  const platform = r.environment?.platform
  return typeof platform === 'string' && CHECK_PLATFORMS.has(platform)
}

/** A person wrote it: the widget, a manual report, the owner's test sample. Mirrors reportFromPerson. */
function writtenByPerson(r: AssessableReport): boolean {
  if (metaSource(r) === 'admin_test_report') return true
  if (r.source && SENTRY_ALARM_TASK_SOURCES.has(r.source)) return false
  if (r.signal_kind) return false
  if (fromCheck(r)) return false
  return !(r.proactive_trigger && AUTO_CAPTURE_TRIGGERS.has(r.proactive_trigger))
}

/** known: a person said so. predicted: a check says it will happen. likely: Signals and captured errors. */
export function statusFor(r: AssessableReport): AssessmentStatus {
  if (writtenByPerson(r)) return 'known'
  return fromCheck(r) ? 'predicted' : 'likely'
}

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const nonEmpty = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0

/** A failure in the traces, not just their presence: the SDK captures logs on nearly every report. */
function hasFailureTrace(r: AssessableReport): boolean {
  if (nonEmpty(r.sentry_event_id) || nonEmpty(r.sentry_issue_url)) return true
  if (arr(r.console_logs).some((e) => obj(e).level === 'error')) return true
  if (arr(r.network_logs).some((e) => {
    const n = obj(e)
    return (typeof n.status === 'number' && (n.status >= 400 || n.status === 0)) || nonEmpty(n.error)
  })) return true
  if (arr(r.breadcrumbs).some((e) => obj(e).level === 'error')) return true
  return arr(r.backend_spans).some((s) => {
    const status = obj(obj(s).span_json).status
    return typeof status === 'string' && /error/i.test(status)
  })
}

/**
 * The kinds of sign a report carries, in SIGN_KINDS order.
 * @internal Exported for unit tests.
 */
export function signsOf(r: AssessableReport): SignKind[] {
  const signs: SignKind[] = []
  // Only a person's words are a sign: a check's or a rule's generated text is not evidence of anything.
  if (writtenByPerson(r) && (nonEmpty(r.description) || nonEmpty(r.user_intent) || nonEmpty(r.reporter_feeling))) signs.push('symbol')
  const meta = r.custom_metadata ?? {}
  if (nonEmpty(r.screenshot_url) || nonEmpty(r.screenshot_path) || nonEmpty(r.sentry_replay_id)
    || Array.isArray(meta.replayEvents) || nonEmpty(meta.replayPath)) signs.push('icon')
  if (hasFailureTrace(r)) signs.push('index')
  return signs
}

/**
 * The level: from the number of different kinds of sign (none → E0, one → E1, two or more → E2),
 * E3 when a test or an agent reproduced it, E4 when a deploy with the fix is live and the signal
 * stopped. A contradiction between kinds lowers it by one (never below E0).
 * @internal Exported for unit tests.
 */
export function evidenceLevel(input: {
  signs: readonly SignKind[]
  reproduced?: boolean
  liveConfirmed?: boolean
  contradiction?: string | null
}): EvidenceLevel {
  const kinds = new Set(input.signs.filter((s) => (SIGN_KINDS as readonly string[]).includes(s))).size
  let i = input.liveConfirmed ? 4 : input.reproduced ? 3 : kinds >= 2 ? 2 : kinds
  if (input.contradiction && nonEmpty(input.contradiction)) i = Math.max(0, i - 1)
  return EVIDENCE_LEVELS[i]
}

/**
 * The word for a calibrated probability; null when there is none (never for a model's own number).
 * @internal Exported for unit tests (the console mirror shows it once `p` is calibrated).
 */
export function qualifierFor(p: number | null | undefined): string | null {
  if (typeof p !== 'number' || !Number.isFinite(p)) return null
  if (p >= 0.95) return 'almost certain'
  if (p >= 0.8) return 'likely'
  if (p >= 0.5) return 'more likely than not'
  if (p >= 0.2) return 'unlikely'
  return 'very unlikely'
}

/** The grade of a report as it stands: signs, level, and any contradiction. */
export function gradeOf(r: AssessableReport, opts: { reproduced?: boolean; liveConfirmed?: boolean; contradiction?: string | null } = {}): Grade {
  const signs = signsOf(r)
  const contradiction = opts.contradiction && nonEmpty(opts.contradiction) ? opts.contradiction.trim().slice(0, 200) : null
  return { level: evidenceLevel({ signs, ...opts, contradiction }), signs, ...(contradiction ? { contradiction } : {}) }
}

// ---- A person's correction ------------------------------------------------------------------

interface BreakdownUpdate {
  primary: EbCode
  secondary: EbCode | null
  reason: string | null
}

/**
 * The `breakdown` field of PATCH /v1/admin/reports/:id: `{ primary, secondary?, reason? }`.
 * Codes must be known; the secondary differs from the primary and is never `none`; the reason is
 * one line of at most 200 characters.
 */
export function parseBreakdownUpdate(v: unknown): { ok: true; value: BreakdownUpdate } | { ok: false; message: string } {
  const o = v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null
  if (!o) return { ok: false, message: 'breakdown is { primary, secondary?, reason? }' }
  if (!isEbCode(o.primary)) return { ok: false, message: 'breakdown.primary is not a known breakdown' }
  let secondary: EbCode | null = null
  if (o.secondary !== undefined && o.secondary !== null && o.secondary !== '') {
    if (!isEbCode(o.secondary) || o.secondary === 'none') return { ok: false, message: 'breakdown.secondary is not a known breakdown' }
    if (o.primary === 'none') return { ok: false, message: 'No experience impact has no second breakdown' }
    secondary = o.secondary === o.primary ? null : o.secondary
  }
  if (o.reason !== undefined && o.reason !== null && typeof o.reason !== 'string') return { ok: false, message: 'breakdown.reason is text' }
  const reason = typeof o.reason === 'string' ? o.reason.replace(/\s+/g, ' ').trim() : ''
  if (reason.length > RELABEL_REASON_MAX) return { ok: false, message: `breakdown.reason is at most ${RELABEL_REASON_MAX} characters` }
  return { ok: true, value: { primary: o.primary, secondary, reason: reason || null } }
}

/**
 * The three columns after a person corrects the breakdown. Source becomes `person`, so no model or
 * rule overwrites it again (experience-writeback.ts). The relabel is appended with the model's own
 * number for the label it replaces (`from_p_raw`, a calibration label). `p_raw` and `p_method`
 * are cleared, because the label is now a person's, not a model's. Everything else is kept. This
 * also works on a report that has no breakdown yet.
 */
export function personRelabel(
  prev: { eb_primary?: unknown; experience?: unknown },
  update: BreakdownUpdate,
  at: string,
): { eb_primary: EbCode; eb_secondary: EbCode | null; experience: Experience } {
  const exp = obj(prev.experience)
  const fromPRaw = typeof exp.p_raw === 'number' && Number.isFinite(exp.p_raw) ? exp.p_raw : null
  const relabel: Relabel = {
    from: isEbCode(prev.eb_primary) ? prev.eb_primary : null,
    to: update.primary,
    by: 'person',
    reason: update.reason,
    at,
    ...(fromPRaw !== null ? { from_p_raw: fromPRaw } : {}),
  }
  const n = normalizeExperience(
    { ...exp, primary: update.primary, secondary: update.secondary, p_raw: null, p_method: null, relabels: [...normalizeRelabels(exp.relabels), relabel] },
    'person',
  )
  // Keys this module does not own (the System One shadow answer under `sys1`) are kept as they were.
  return { eb_primary: update.primary, eb_secondary: n.secondary, experience: { ...exp, ...n.experience } as Experience }
}
