/**
 * FILE: packages/server/supabase/functions/_shared/report-signal.ts
 * PURPOSE: People's reports and machine guesses are separate (ADR 0075 §7).
 *          A machine guess is a "signal": it goes to the Signals tab of the
 *          Bugs page, has no Fix button, is not diagnosed or counted against
 *          the plan until a person promotes it, and leaves after 14 days.
 *
 * Measured on glot.it, 2026-11-30 (last 30 days): the code audit filed 393
 * reports and 136 were dismissed (35%), against 1 report from a person.
 * Sentry's "Rage click: 3x on …" guesses each carried a Fix button.
 *
 * What is a signal:
 *   - a code-audit finding (`source = 'code_audit'`);
 *   - a behaviour guess: a Sentry event titled "Rage click" or "Dead click"
 *     (or tap). The app's own tap detector sends these; nobody wrote them.
 *   - a Sentry issue intake filed with a `signal_kind` (ADR 0076, amending
 *     0075 §7). Not all are guesses: a web vital ("Poor INP …", on by
 *     default per project) is measured slowness, and a title the project
 *     named as noise or an issue under its event/user threshold is a thrown
 *     error the project chose not to treat as a bug yet (a below-threshold
 *     one becomes a bug, diagnosed, when it reaches the threshold). See
 *     sentry-noise.ts. Same rules as a guess: listed, not diagnosed, no Fix.
 * What is not, and stays a bug:
 *   - a person's report, even one a prompt opened (Track A's reportFromPerson);
 *   - a thrown error (Sentry, SDK) with no signal_kind, grouped by cause
 *     through report_group_id;
 *   - a Sentry web vital filed before 2026-12-01 or with the project setting
 *     off (no signal_kind), an alarm, a setup task;
 *   - the other checks (site watch, site audit, known vulnerabilities, …).
 *     A vulnerability must never expire out of sight.
 *   - a guess a fix was already taken on (fixing … reopened): it has a PR to
 *     follow, so it stays where the PR is.
 *
 * Postgres computes the same answer as the generated column `reports.lane`
 * (migrations 20261130200000_report_signals.sql,
 * 20261201160000_sentry_tenant_guard_verdicts_noise.sql and 20261230111200_report_lane_praise.sql). reportLane mirrors it for
 * rows read without the column; report-signal.test.ts keeps them in step.
 *
 * Pure: no Deno or database imports.
 */

/** `reports.source` values that are machine guesses. @internal Exported for unit tests. */
export const SIGNAL_SOURCES: readonly string[] = ['code_audit']

/** The Sentry title of a behaviour guess ("Rage click: 3x on button[Play]"). Same as the migration's regex; sentry-noise.ts files by it. */
export const BEHAVIOUR_GUESS_TITLE = /^(rage|dead) (click|tap)([^a-z]|$)/i

/** Praise an app sent as a report ('[feedback-pulse] vote:up · "…"'). No bug, so nobody waits for a fix (BL-429). Same as the migration's regex. */
export const PRAISE_REPORT = /^\[feedback-pulse\] vote: ?up([^a-z]|$)/i

/** Statuses that mean a fix was taken on the report. @internal Exported for unit tests. */
export const FIX_TAKEN_STATUSES: readonly string[] = ['fixing', 'fixed', 'resolved', 'verified', 'reopened']

/** A signal leaves the Signals tab this many days after it arrived. @internal Exported for unit tests. */
export const SIGNAL_TTL_DAYS = 14

export const REPORT_KINDS = ['bugs', 'signals'] as const
type ReportKind = (typeof REPORT_KINDS)[number]

export function isReportKind(v: string): v is ReportKind {
  return (REPORT_KINDS as readonly string[]).includes(v)
}

type ReportLane = 'bug' | 'signal'

/** `reports.lane` for a `kind=` list filter. */
export function laneForKind(kind: ReportKind): ReportLane {
  return kind === 'signals' ? 'signal' : 'bug'
}

interface SignalInput {
  source?: string | null
  description?: string | null
  status?: string | null
  signal_promoted_at?: string | null
  /** Why Sentry intake filed it as a signal (ADR 0076), when it did. */
  signal_kind?: string | null
  /** The stored generated column, when the row was read with it. */
  lane?: string | null
}

/** A finding that goes to Signals: a thumbs-up, a code-audit finding, a Sentry rage/dead click, or a Sentry issue filed with a signal kind. @internal Exported for unit tests. */
export function isMachineGuess(row: Pick<SignalInput, 'source' | 'description' | 'signal_kind'>): boolean {
  const source = row.source ?? null
  if (source && SIGNAL_SOURCES.includes(source)) return true
  if (row.signal_kind) return true
  if (PRAISE_REPORT.test(row.description ?? '')) return true
  return source === 'sentry' && BEHAVIOUR_GUESS_TITLE.test(row.description ?? '')
}

/**
 * Bug or signal, the same answer as the `lane` column. The stored column wins
 * when the row has it.
 */
export function reportLane(row: SignalInput): ReportLane {
  if (row.lane === 'bug' || row.lane === 'signal') return row.lane
  if (row.signal_promoted_at) return 'bug'
  if (row.status && FIX_TAKEN_STATUSES.includes(row.status.toLowerCase())) return 'bug'
  return isMachineGuess(row) ? 'signal' : 'bug'
}

/** When a signal leaves the Signals tab (ISO), or null when the date is unreadable. */
export function signalExpiresAt(createdAt: string | null | undefined): string | null {
  const t = Date.parse(createdAt ?? '')
  if (!Number.isFinite(t)) return null
  return new Date(t + SIGNAL_TTL_DAYS * 86_400_000).toISOString()
}

/** The oldest created_at the Signals tab still lists. */
export function signalWindowStartIso(now: Date = new Date()): string {
  return new Date(now.getTime() - SIGNAL_TTL_DAYS * 86_400_000).toISOString()
}

/**
 * Why a fix may not be sent for this report: an unpromoted guess. Shared by
 * the list row, POST /v1/admin/fixes/dispatch and fix-worker, so nothing
 * sends a guess to a coding agent.
 */
export function signalDispatchBlock(row: SignalInput): string | null {
  return reportLane(row) === 'signal'
    ? PRAISE_REPORT.test(row.description ?? '')
      ? 'This is a thumbs-up, not a bug. Promote it to a bug first, then send a fix.'
      : 'No person reported this. Promote it to a bug first, then send a fix.'
    : null
}

/**
 * Stage 2 (the full diagnosis, the one the plan counts) waits until a person
 * promotes the guess. Stage 1 alone ranks the Signals tab: its summary and
 * severity, plus the duplicate grouping.
 */
export function deferDiagnosisForSignal(row: SignalInput): boolean {
  return reportLane(row) === 'signal'
}
