/**
 * FILE: apps/admin/src/lib/assessment.ts
 * PURPOSE: The console's copy of honest confidence (ADR 0133, docs/experience/confidence.md):
 *          the evidence ladder and its words, which kinds of sign a report carries, and the
 *          words for a calibrated probability. A model's own confidence is never shown as a
 *          number: a judgement shows its evidence words, and a probability word only once `p` is
 *          calibrated (none is yet).
 *          Source of truth: packages/server/supabase/functions/_shared/assessment.ts and
 *          experience-breakdown.ts; packages/server/src/__tests__/assessment.test.ts fails if the
 *          two drift.
 */

export const SIGN_KINDS = ['symbol', 'icon', 'index'] as const
type SignKind = (typeof SIGN_KINDS)[number]

/** Also read by the server parity test. */
export const EVIDENCE_LEVELS = ['E0', 'E1', 'E2', 'E3', 'E4'] as const
type EvidenceLevel = (typeof EVIDENCE_LEVELS)[number]

/** Also read by the server parity test. */
export const EVIDENCE_LABEL: Readonly<Record<EvidenceLevel, string>> = {
  E0: 'Guess',
  E1: 'One sign',
  E2: 'Two kinds of evidence agree',
  E3: 'Reproduced',
  E4: 'Confirmed live',
}

export const SIGN_LABEL: Readonly<Record<SignKind, string>> = {
  symbol: 'Words',
  icon: 'Picture',
  index: 'Trace',
}

/** What each kind of sign is, for a hover. */
export const SIGN_HINT: Readonly<Record<SignKind, string>> = {
  symbol: 'The person’s own words',
  icon: 'A screenshot or a replay',
  index: 'An error in the logs, a failed request, a Sentry event or a failing server span',
}

const SENTRY_ALARM_TASK_SOURCES: ReadonlySet<string> = new Set(['sentry', 'cloudwatch', 'sdk_health'])
const CHECK_SOURCES: ReadonlySet<string> = new Set([
  'site_watch', 'site_audit', 'code_audit', 'security_advisory', 'security_scan', 'library_modernizer',
  'skill_run', 'fresh_eyes', 'ux_loop', 'ux_scorecard', 'native_config', 'security_check', 'ai_scan',
])
const AUTO_CAPTURE_TRIGGERS: ReadonlySet<string> = new Set(['window-error', 'unhandled-rejection', 'captureException', 'captureMessage'])
const CHECK_PLATFORMS: ReadonlySet<string> = new Set(['audit', 'code_audit'])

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
  backend_spans?: unknown
}

const metaSource = (r: AssessableReport): string | null => {
  const s = r.custom_metadata?.source
  return typeof s === 'string' ? s : null
}
/** Written by one of Mushi Mushi's own checks (a scan, an audit, a Screens review), not by a person or a monitor. */
export function fromCheck(r: AssessableReport): boolean {
  if (r.source && CHECK_SOURCES.has(r.source)) return true
  const ms = metaSource(r)
  if (ms && (CHECK_SOURCES.has(ms) || ms.startsWith('audit-loop'))) return true
  const platform = r.environment?.platform
  return typeof platform === 'string' && CHECK_PLATFORMS.has(platform)
}

/**
 * A person wrote it. Mirrors the server's writtenByPerson.
 * @internal Exported for the server parity test.
 */
export function writtenByPerson(r: AssessableReport): boolean {
  if (metaSource(r) === 'admin_test_report') return true
  if (r.source && SENTRY_ALARM_TASK_SOURCES.has(r.source)) return false
  if (r.signal_kind) return false
  if (fromCheck(r)) return false
  return !(r.proactive_trigger && AUTO_CAPTURE_TRIGGERS.has(r.proactive_trigger))
}

const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : [])
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {})
const nonEmpty = (v: unknown): boolean => typeof v === 'string' && v.trim().length > 0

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
 * The kinds of sign a report carries, in SIGN_KINDS order. Mirrors the server's signsOf.
 * @internal Exported for the server parity test.
 */
export function signsOf(r: AssessableReport): SignKind[] {
  const signs: SignKind[] = []
  if (writtenByPerson(r) && (nonEmpty(r.description) || nonEmpty(r.user_intent) || nonEmpty(r.reporter_feeling))) signs.push('symbol')
  const meta = r.custom_metadata ?? {}
  if (nonEmpty(r.screenshot_url) || nonEmpty(r.screenshot_path) || nonEmpty(r.sentry_replay_id)
    || Array.isArray(meta.replayEvents) || nonEmpty(meta.replayPath)) signs.push('icon')
  if (hasFailureTrace(r)) signs.push('index')
  return signs
}

/** @internal Exported for the server parity test. */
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
 * The word for a calibrated probability; null when there is none. Never pass a model's own number.
 * @internal Exported for the server parity test.
 */
export function qualifierFor(p: number | null | undefined): string | null {
  if (typeof p !== 'number' || !Number.isFinite(p)) return null
  if (p >= 0.95) return 'almost certain'
  if (p >= 0.8) return 'likely'
  if (p >= 0.5) return 'more likely than not'
  if (p >= 0.2) return 'unlikely'
  return 'very unlikely'
}

const isProvisional = (level: EvidenceLevel): boolean => EVIDENCE_LEVELS.indexOf(level) < 3

const isLevel = (v: unknown): v is EvidenceLevel => typeof v === 'string' && (EVIDENCE_LEVELS as readonly string[]).includes(v)

/** What a report's evidence is, ready to show. */
interface EvidenceView {
  level: EvidenceLevel
  /** "Guess", "One sign", … */
  label: string
  /** The words for a calibrated `p`, or null (always null until calibration exists). */
  qualifier: string | null
  signs: SignKind[]
  provisional: boolean
  contradiction: string | null
}

/** Who proved the fix works in production (server assessment.ts ConfirmedBy, ADR 0139). */
type ConfirmedBy = 'person' | 'check' | 'acceptance' | 'signal'

/** E4 on the bug page: GET /v1/admin/reports/:id `live_confirmation` (server liveConfirmation). */
export interface LiveConfirmation {
  by: ConfirmedBy
  at: string | null
}

/** @internal Exported for the server parity test. Mirrors the server's CONFIRMED_BY_LINE. */
export const CONFIRMED_BY_LINE: Readonly<Record<ConfirmedBy, string>> = {
  person: 'A person confirmed it works.',
  check: 'The check that found it ran again and passed.',
  acceptance: 'Its acceptance check passed in production after the fix went live.',
  signal: 'Sentry has not seen it since the fix went live, three days or more.',
}

/**
 * E4 for a report: the server's proof, or a `verified` status (the reporter tapped "it works",
 * someone on the team set it, or a re-check passed). Nothing else reaches it (ADR 0139).
 */
export function isConfirmedLive(report: { status?: string | null; live_confirmation?: LiveConfirmation | null }): boolean {
  return report.live_confirmation != null || (report.status ?? '').toLowerCase() === 'verified'
}

/**
 * The evidence for a report, from the row as it is now: its signs counted again (the bug page has
 * the backend spans the write-back could not see). A stored level of E3 or E4 (a reproduction, a
 * live confirmation) and a stored contradiction are kept. E4 also comes from the server's proof
 * that the fix works in production (`live_confirmation`) or a `verified` status (ADR 0139).
 */
export function reportEvidence(report: AssessableReport & { experience?: unknown; status?: string | null; live_confirmation?: LiveConfirmation | null }): EvidenceView {
  const exp = obj(report.experience)
  const stored = obj(exp.grade)
  const storedLevel = isLevel(stored.level) ? stored.level : null
  const contradiction = nonEmpty(stored.contradiction) ? String(stored.contradiction).trim() : null
  const signs = signsOf(report)
  // A live confirmation is not lowered by a contradiction in the report's original evidence.
  if (isConfirmedLive(report)) return { level: 'E4', label: EVIDENCE_LABEL.E4, qualifier: qualifierFor(typeof exp.p === 'number' ? exp.p : null), signs, provisional: false, contradiction }
  // The evidence that it happened, from the signs. A first read (Stage 1) is not held at One sign
  // here any more (P1-C, owner review 2026-12-09: "One sign" beside words and a picture read as if
  // the bug were in doubt): the first read's doubt is about how it broke, and the bug page says so
  // on its own line (lib/evidenceClaims.ts). The server still stores a first read's grade at E1.
  const computed = evidenceLevel({ signs, contradiction })
  const level = storedLevel && EVIDENCE_LEVELS.indexOf(storedLevel) >= 3 && EVIDENCE_LEVELS.indexOf(storedLevel) > EVIDENCE_LEVELS.indexOf(computed) ? storedLevel : computed
  const p = typeof exp.p === 'number' ? exp.p : null
  return { level, label: EVIDENCE_LABEL[level], qualifier: qualifierFor(p), signs, provisional: isProvisional(level), contradiction }
}

/**
 * The evidence a list row can show: only what the write-back stored (a list row does not carry the
 * screenshot or the logs). Null when the row has no stored grade (written before ADR 0133).
 */
export function storedEvidence(experience: unknown): EvidenceView | null {
  const exp = obj(experience)
  const g = obj(exp.grade)
  if (!isLevel(g.level)) return null
  const signs = SIGN_KINDS.filter((k) => Array.isArray(g.signs) && g.signs.includes(k))
  const p = typeof exp.p === 'number' ? exp.p : null
  return {
    level: g.level,
    label: EVIDENCE_LABEL[g.level],
    qualifier: qualifierFor(p),
    signs,
    provisional: isProvisional(g.level),
    contradiction: nonEmpty(g.contradiction) ? String(g.contradiction).trim() : null,
  }
}

/**
 * The evidence that it happened (P1-C, N4): one recount for every surface that says it, the bug
 * page's "What happened" line, a Bugs row's "Check the evidence" hover and the diagnosis graph,
 * so none says One sign beside two kinds. The signs are those the report itself shows plus the
 * stored grade's (a list row has no logs; a first read's stored grade leaves out the picture). A
 * stored reproduction (E3) is kept; a stored live confirmation (E4) is about the fix, so the signs
 * decide. A first read never holds it down.
 */
export function happenedEvidence(report: AssessableReport & { experience?: unknown }): EvidenceView {
  const exp = obj(report.experience)
  const g = obj(exp.grade)
  const own = signsOf(report)
  const signs = SIGN_KINDS.filter((k) => own.includes(k) || (Array.isArray(g.signs) && g.signs.includes(k)))
  const contradiction = nonEmpty(g.contradiction) ? String(g.contradiction).trim() : null
  const counted = evidenceLevel({ signs, contradiction })
  const level: EvidenceLevel = g.level === 'E3' && EVIDENCE_LEVELS.indexOf(counted) < 3 ? 'E3' : counted
  const p = typeof exp.p === 'number' ? exp.p : null
  return { level, label: EVIDENCE_LABEL[level], qualifier: qualifierFor(p), signs, provisional: isProvisional(level), contradiction }
}

/**
 * happenedEvidence where the server graded the report (ADR 0133 write-back), else null: a row
 * written before then has no stored signs, and a list row alone would undercount (no logs).
 */
export function gradedHappenedEvidence(report: AssessableReport & { experience?: unknown }): EvidenceView | null {
  return storedEvidence(report.experience) ? happenedEvidence(report) : null
}

/** "Two kinds of evidence agree", or with a calibrated p "Likely, two kinds of evidence agree". */
export function evidenceSentence(v: Pick<EvidenceView, 'label' | 'qualifier'>): string {
  if (!v.qualifier) return v.label
  return `${v.qualifier[0].toUpperCase()}${v.qualifier.slice(1)}, ${v.label[0].toLowerCase()}${v.label.slice(1)}`
}
