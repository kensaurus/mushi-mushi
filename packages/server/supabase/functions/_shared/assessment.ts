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
  EB_SOURCES,
  EVIDENCE_LEVELS,
  RELABEL_REASON_MAX,
  SIGN_KINDS,
  isEbCode,
  normalizeExperience,
  normalizeRelabels,
  type AssessmentStatus,
  type EbCode,
  type EbSource,
  type EvidenceLevel,
  type Experience,
  type Grade,
  type Relabel,
  type SignKind,
} from './experience-breakdown.ts'
import { isLocalDevUrl } from './report-origin.ts'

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
export function fromCheck(r: AssessableReport): boolean {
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

// ---- E4: confirmed live (ADR 0139) ----------------------------------------------------------

/**
 * Who proved the fix works in production:
 *   person     — the report's status is `verified`: the reporter tapped "it works" in the app, or
 *                someone on the team set it;
 *   check      — `verified` by a re-run of the check that found it (`ai_rescan`, `ai_probe`, `security_recheck`);
 *   acceptance — an acceptance check made from this report (a QA story with `origin_report_id`),
 *                run by a cloud runner against a deployed address, passed after the fix went
 *                live, and has not failed since. A check made at triage from the report's
 *                acceptance criteria (`qa_stories.acceptance_check`) counts only when its first
 *                result, before the fix went live, was a failure (delegated decision D20, a
 *                falsifiable check): one that passed first could not tell the bug from the fix.
 *                It also needs a person's approval: one triage made on its own never counts;
 *   signal     — the report came with a stop signal (linked Sentry issues) and Sentry has not seen
 *                any of them since the fix went live, for at least SIGNAL_QUIET_MS, and somebody
 *                used the app since then: silence from an app nobody opened proves nothing.
 * fix-verifier writes `verified` with `resolution.kind` `acceptance` or `signal` once one of the last
 * two lands (live-proof.ts), and the route stays the same after that write.
 */
export type ConfirmedBy = 'person' | 'check' | 'acceptance' | 'signal'

export interface LiveConfirmation {
  by: ConfirmedBy
  /** When it was proved (ISO); null when the row does not say (a `verified` row with no `verified_at`). */
  at: string | null
}

/**
 * How long a stopped signal stays quiet after the fix went live: the 72 h regression watch (ADR 0116).
 * @internal Exported for unit tests.
 */
export const SIGNAL_QUIET_MS = 72 * 60 * 60 * 1000

/** Acceptance-check run statuses that are a verdict; pending, running and skipped runs say nothing. */
const RUN_VERDICTS: ReadonlySet<string> = new Set(['passed', 'failed', 'error', 'timeout'])

/**
 * QA story runners that run in the cloud against the story's address. `local` runs on someone's
 * machine through the CLI against any address, so it proves nothing about production.
 */
const CLOUD_RUNNERS: ReadonlySet<string> = new Set(['browserbase', 'firecrawl_actions'])

/** The story ran in the cloud against a deployed http(s) address, never localhost or a dev host. */
function againstProduction(run: { provider?: string | null; target_url?: string | null }): boolean {
  const url = run.target_url ?? ''
  return CLOUD_RUNNERS.has(run.provider ?? '') && /^https?:\/\//i.test(url) && !isLocalDevUrl(url)
}

export interface LiveProofInput {
  status?: string | null
  verified_at?: string | null
  /** `custom_metadata.resolution.kind` (ai_rescan, ai_probe, security_recheck, acceptance, signal, …). */
  resolution_kind?: string | null
  /** `custom_metadata.resolution.at`: when the automatic proof landed (ISO). */
  resolution_at?: string | null
  /** The first production deploy containing the fix (fix-live.ts `live_at`), ISO. */
  live_at?: string | null
  /** Someone reopened it (`reports.reopened_at`; the reporter's reply keeps the first one, COALESCE). */
  reopened_at?: string | null
  /** Times a reporter said "not fixed" (`reports.regression_count`); it carries no time of its own. */
  regression_count?: number | null
  /**
   * Runs of the acceptance checks made from this report (`qa_story_runs` of its QA stories), each
   * with its story's runner (`qa_stories.browser_provider`) and address (`target_url`).
   */
  acceptance_runs?: ReadonlyArray<AcceptanceProofRun> | null
  /** The report's linked Sentry issues (`report_external_issues`). A report with none has no stop signal. */
  sentry_links?: ReadonlyArray<{ last_seen_at?: string | null }> | null
  /** The first recorded visit to the app after the fix went live (live-proof.ts readFirstVisit). Null or absent: none known. */
  first_visit_at?: string | null
  now?: number
}

const ms = (v: string | null | undefined): number => (v ? Date.parse(v) : NaN)

/** One run of an acceptance check made from the report. */
export interface AcceptanceProofRun {
  status?: string | null
  finished_at?: string | null
  /** The story's runner (`qa_stories.browser_provider`). */
  provider?: string | null
  /** The story's address (`qa_stories.target_url`). */
  target_url?: string | null
  /**
   * Only on a check made at triage from the report's acceptance criteria (`qa_stories.acceptance_check`):
   * its first result from a cloud runner (`acceptance_baseline_status`, `acceptance_baseline_at`)
   * and when a person approved it (`acceptance_approved_at`), null when it has no first result yet.
   * Absent on every other story, which keeps the older rule.
   */
  baseline?: { status: string | null; at: string | null; approved_at?: string | null } | null
}

/**
 * A check made at triage proves the fix only when it failed first, before the fix went live: it
 * could then tell the bug from the fix. A check that passed first, never ran before the deploy, or
 * ran first after it cannot (D20). And only when a person approved it: a check triage made on its
 * own in `auto` mode runs and shows its results but proves nothing until then (the lead's
 * decision, 2026-12-09; fail closed). Stories not made at triage keep the older rule.
 */
export function baselineFalsifies(baseline: AcceptanceProofRun['baseline'], liveAt: string | null | undefined): boolean {
  if (baseline === undefined) return true
  if (!baseline || baseline.status !== 'failed') return false
  if (!Number.isFinite(ms(baseline.approved_at))) return false
  const at = ms(baseline.at)
  const live = ms(liveAt)
  return Number.isFinite(at) && Number.isFinite(live) && at < live
}

/** `resolution.kind` values that say the check that found the bug ran again and passed. */
const RECHECK_KINDS: ReadonlySet<string> = new Set(['ai_rescan', 'ai_probe', 'security_recheck'])

/**
 * Who confirmed a report whose status is `verified`. The one rule: the bug page, the lists, the
 * counts and the MCP answers all read it, so none says a person saw it work when nobody did.
 * (2027-01-02: Home said "Someone saw it work" for bugs whose error had only stayed away, and the
 * bug page "A person confirmed it works" for those a security re-check closed.)
 */
export function confirmedBy(r: Pick<LiveProofInput, 'verified_at' | 'resolution_kind' | 'resolution_at'>): ConfirmedBy {
  const kind = r.resolution_kind ?? ''
  if (RECHECK_KINDS.has(kind)) return 'check'
  if (kind !== 'acceptance' && kind !== 'signal') return 'person'
  // fix-verifier wrote it (live-proof.ts) and left verified_at alone. A later verified_at is a
  // person's own confirmation (the reporter's "it works" stamps it), after a reopen and a new fix.
  const proved = ms(r.resolution_at)
  const confirmed = ms(r.verified_at)
  return Number.isFinite(confirmed) && (!Number.isFinite(proved) || confirmed > proved) ? 'person' : kind
}

/**
 * E4, or null. Kinds with no stop signal (lang, void, body, hab, most exp) reach it only through a
 * person or an acceptance check; a report with a stop signal also through the signal stopping.
 * Without a production deploy (`live_at`) only `verified` proves it: an acceptance check that passed
 * before the fix was live proves nothing about the fix, and neither does one run on a dev machine.
 * A reopen after the fix went live beats every automatic proof; so does any "not fixed" from a
 * reporter, because the reply has no time of its own to compare with the deploy (fail closed:
 * only a person can confirm such a report).
 */
export function liveConfirmation(input: LiveProofInput): LiveConfirmation | null {
  const status = (input.status ?? '').toLowerCase()
  if (status === 'verified') {
    const by = confirmedBy(input)
    return { by, at: (by === 'person' ? input.verified_at : by === 'check' ? (input.verified_at ?? input.resolution_at) : input.resolution_at) ?? null }
  }
  if (status !== 'fixed' && status !== 'resolved') return null
  const live = ms(input.live_at)
  if (!Number.isFinite(live)) return null
  const reopened = ms(input.reopened_at)
  if (Number.isFinite(reopened) && reopened >= live) return null
  if ((input.regression_count ?? 0) > 0) return null

  // The newest verdict after the fix went live passed: the trailing passes since the last failure.
  // A pass from a triage check that never failed before the deploy says nothing and is left out;
  // its failures still count against the fix (fail closed).
  const runs = (input.acceptance_runs ?? [])
    .filter(againstProduction)
    .map((r) => ({ status: (r.status ?? '').toLowerCase(), at: ms(r.finished_at), falsifiable: baselineFalsifies(r.baseline, input.live_at) }))
    .filter((r) => RUN_VERDICTS.has(r.status) && Number.isFinite(r.at) && r.at >= live)
    .filter((r) => r.status !== 'passed' || r.falsifiable)
    .sort((a, b) => a.at - b.at)
  if (runs.length > 0 && runs[runs.length - 1].status === 'passed') {
    let i = runs.length - 1
    while (i > 0 && runs[i - 1].status === 'passed') i -= 1
    return { by: 'acceptance', at: new Date(runs[i].at).toISOString() }
  }

  const links = input.sentry_links ?? []
  const now = input.now ?? Date.now()
  if (links.length > 0 && now - live >= SIGNAL_QUIET_MS) {
    // Every linked issue was last seen before the fix went live. Unknown (no last_seen_at) is not quiet.
    const quiet = links.every((l) => {
      const seen = ms(l.last_seen_at)
      return Number.isFinite(seen) && seen < live
    })
    // And somebody used the app since: an app nobody opened is quiet too. Unknown is not a visit.
    const visit = ms(input.first_visit_at)
    if (quiet && Number.isFinite(visit) && visit >= live) return { by: 'signal', at: new Date(Math.max(live + SIGNAL_QUIET_MS, visit)).toISOString() }
  }
  return null
}

/** What the bug page says for each kind of proof. @internal Exported for the console parity test. */
export const CONFIRMED_BY_LINE: Readonly<Record<ConfirmedBy, string>> = {
  person: 'A person confirmed it works.',
  check: 'The check that found it ran again and passed.',
  acceptance: 'Its acceptance check passed in production after the fix went live.',
  signal: 'The error has not come back for 3 days since the fix went live, and people used the app.',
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
  const from = isEbCode(prev.eb_primary) ? prev.eb_primary : null
  // Who set the replaced label, read before `source` becomes `person` (judge-breakdown.ts personAgreement).
  const fromSource = from && (EB_SOURCES as readonly unknown[]).includes(exp.source) ? (exp.source as EbSource) : null
  const relabel: Relabel = {
    from,
    to: update.primary,
    by: 'person',
    reason: update.reason,
    at,
    ...(fromPRaw !== null ? { from_p_raw: fromPRaw } : {}),
    ...(fromSource ? { from_source: fromSource } : {}),
  }
  const n = normalizeExperience(
    { ...exp, primary: update.primary, secondary: update.secondary, p_raw: null, p_method: null, relabels: [...normalizeRelabels(exp.relabels), relabel] },
    'person',
  )
  // Keys this module does not own (such as `sys1`, an old shadow answer) are kept as they were.
  return { eb_primary: update.primary, eb_secondary: n.secondary, experience: { ...exp, ...n.experience } as Experience }
}
