/**
 * FILE: apps/admin/src/lib/reportSourceKind.ts
 * PURPOSE: Where a bug came from, as one tag with a shape: a user, Sentry,
 *          an alarm, a setup task, a test, or one of Mushi Mushi's own
 *          checks. The Bugs list and the bug page show it, and the list
 *          filters by it (`?source=`, server `_shared/report-source-kind.ts`;
 *          keep the two lists in step).
 *
 *          Owner's walkthrough, 2026-11-17: CloudWatch alarms and "Add the
 *          Mushi SDK to kensaur.us" read as user bugs with High/Medium/Low
 *          beside them, and the bug page said "Reporter: A user".
 */

export type ReportSourceKind = 'user' | 'sentry' | 'alarm' | 'task' | 'test' | 'check' | 'backlog'

const SOURCE_TO_KIND: Readonly<Record<string, Exclude<ReportSourceKind, 'user' | 'test' | 'backlog'>>> = {
  sentry: 'sentry',
  cloudwatch: 'alarm',
  sdk_health: 'task',
  site_watch: 'check',
  site_audit: 'check',
  code_audit: 'check',
  security_advisory: 'check',
  security_scan: 'check',
  library_modernizer: 'check',
  skill_run: 'check',
  fresh_eyes: 'check',
  ux_loop: 'check',
  ux_scorecard: 'check',
  native_config: 'check',
  security_check: 'check',
  ai_scan: 'check',
}

const TEST_SOURCES: ReadonlySet<string> = new Set(['admin_test_report', 'mushi_sample', 'mushi-marketing-seed'])

/** custom_metadata.source prefixes of a check filed under another source (server CHECK_METADATA_PREFIXES). */
const CHECK_METADATA_PREFIXES: readonly string[] = ['audit-loop']

/** environment.platform of a code-audit finding (server CHECK_PLATFORMS). */
const CHECK_PLATFORMS: readonly string[] = ['audit', 'code_audit']

/**
 * environment.platform of an item a backlog importer filed from the repo
 * (server BACKLOG_PLATFORM). Re-check 2026-12-01 night: 10 of glot.it's 15
 * open bugs were BACKLOG.md rows that read "User report · 1 person".
 */
const BACKLOG_PLATFORM = 'repo'

/** What reportSourceKind reads: the list row's fields, or the whole detail row. */
export interface ReportSourceInput {
  source?: string | null
  metadata_source?: string | null
  /** The detail row's custom_metadata (its `source`). */
  custom_metadata?: unknown
  /** The row's environment (its `platform`). */
  environment?: unknown
  /** environment.platform as the list route selects it (`env_platform`), when environment is not read. */
  env_platform?: string | null
}

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null
}

/**
 * A test sample wins; then a known `source`; then a check's metadata source
 * or platform. Live walk 2026-12-01: an older audit loop filed its findings
 * through the widget (`source` 'widget', metadata 'audit-loop-…', platform
 * 'audit'), and 49 of them read "User report".
 */
export function reportSourceKind(r: ReportSourceInput): ReportSourceKind {
  const meta = r.metadata_source ?? str((r.custom_metadata as { source?: unknown } | null | undefined)?.source)
  // The console test report, the new-project sample and the demo seed (server NON_REAL_REPORT_SOURCES).
  if (meta && TEST_SOURCES.has(meta)) return 'test'
  const bySource = r.source ? SOURCE_TO_KIND[r.source] : undefined
  if (bySource) return bySource
  if (meta && (SOURCE_TO_KIND[meta] === 'check' || CHECK_METADATA_PREFIXES.some((p) => meta.startsWith(p)))) return 'check'
  const platform = str((r.environment as { platform?: unknown } | null | undefined)?.platform) ?? r.env_platform ?? null
  if (platform && CHECK_PLATFORMS.includes(platform)) return 'check'
  return platform === BACKLOG_PLATFORM ? 'backlog' : 'user'
}

/** A code-audit finding: by `source`, the metadata source or the platform. */
export function isCodeAudit(r: ReportSourceInput): boolean {
  const meta = r.metadata_source ?? str((r.custom_metadata as { source?: unknown } | null | undefined)?.source)
  const platform = str((r.environment as { platform?: unknown } | null | undefined)?.platform) ?? r.env_platform ?? null
  return (
    r.source === 'code_audit' ||
    meta === 'code_audit' ||
    Boolean(meta && CHECK_METADATA_PREFIXES.some((p) => meta.startsWith(p))) ||
    Boolean(platform && CHECK_PLATFORMS.includes(platform))
  )
}

/** Reports that ask for a newer library, counted beside the bugs (server _shared/open-bugs.ts LIBRARY_UPDATE_SOURCES). */
const LIBRARY_UPDATE_SOURCES: readonly string[] = ['security_advisory', 'library_modernizer']

/** The tag's words for one row: "Library update", "Code audit" for a code-audit finding, else the kind's label. */
export function reportSourceLabel(r: ReportSourceInput): string {
  const kind = reportSourceKind(r)
  if (kind === 'check' && LIBRARY_UPDATE_SOURCES.includes(r.source ?? '')) return 'Library update'
  return kind === 'check' && isCodeAudit(r) ? 'Code audit' : REPORT_SOURCE_META[kind].label
}

/** Section title on the bug page for what the report says ("User report", "Code audit finding", …). */
export function reportSectionTitle(kind: ReportSourceKind): string {
  switch (kind) {
    case 'user':
      return 'User report'
    case 'sentry':
      return 'Sentry error'
    case 'alarm':
      return 'Alarm'
    case 'task':
      return 'Setup task'
    case 'test':
      return 'Test report'
    case 'check':
      return 'What the check found'
    case 'backlog':
      return 'Backlog item'
  }
}

/**
 * Label, glyph and what it means. The glyph is the shape the status needs
 * (never colour alone): ● a person, ◆ Sentry, ▲ an alarm, ☐ a task, ◇ a
 * test, ◎ a check.
 */
export const REPORT_SOURCE_META: Readonly<Record<ReportSourceKind, { label: string; glyph: string; hint: string; tone: string }>> = {
  user: { label: 'User report', glyph: '●', hint: 'Someone using the app sent this from the bug widget or the SDK.', tone: 'text-fg-secondary' },
  sentry: { label: 'Sentry', glyph: '◆', hint: 'Imported from Sentry: a production error, not a person.', tone: 'text-fg-secondary' },
  alarm: { label: 'Alarm', glyph: '▲', hint: 'An infrastructure alarm (AWS CloudWatch) filed this. No user reported it.', tone: 'text-warn-foreground' },
  task: { label: 'Setup task', glyph: '☐', hint: 'A setup step Mushi Mushi filed for you, not a bug in the app.', tone: 'text-info-foreground' },
  test: { label: 'Test', glyph: '◇', hint: 'A test or sample report, not from someone using the app. Nothing is broken.', tone: 'text-fg-muted' },
  check: { label: 'Mushi Mushi check', glyph: '◎', hint: "One of Mushi Mushi's own checks found this (code audit, site watch, first-user test). No user reported it.", tone: 'text-fg-secondary' },
  backlog: { label: 'Backlog', glyph: '▤', hint: "Imported from your repo's backlog (a BACKLOG.md row or a repo ticket). Planned work, not something a person ran into.", tone: 'text-fg-secondary' },
}

/** The list filter's options, in the order a person scans them. Library updates stand apart from the checks' bugs: Open leaves them out. */
export const REPORT_SOURCE_FILTER_OPTIONS: ReadonlyArray<{ value: ReportSourceKind | 'update'; label: string }> = (
  ['user', 'sentry', 'alarm', 'task', 'check', 'update', 'backlog', 'test'] as const
).map((value) => ({ value, label: value === 'update' ? 'Library updates' : REPORT_SOURCE_META[value].label }))

/**
 * A setup task or a test sample is not a bug, so it gets no bug severity
 * (High/Medium/Low read as "something is broken"). Alarms and checks keep
 * theirs: they rank real problems.
 */
export function showsSeverity(kind: ReportSourceKind): boolean {
  return kind !== 'task' && kind !== 'test'
}
