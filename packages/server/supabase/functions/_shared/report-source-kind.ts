/**
 * FILE: packages/server/supabase/functions/_shared/report-source-kind.ts
 * PURPOSE: Where a report came from, in five words a person reads at a
 *          glance: a user, Sentry, an alarm, a setup task, a test, or one of
 *          Mushi Mushi's own checks. GET /v1/admin/reports filters by it
 *          (`?source=`), and the console tags each bug with it.
 *
 *          Owner's walkthrough, 2026-11-17: CloudWatch alarms and a setup
 *          task ("Add the Mushi SDK to kensaur.us") read as user bugs with
 *          High/Medium/Low beside them, so triage could not tell them apart.
 *
 * Live walk, 2026-12-01: 49 rows under "User report" were code-audit
 * findings an older audit loop filed through the widget: `source = 'widget'`,
 * `custom_metadata.source = 'audit-loop-…'`, `environment.platform = 'audit'`.
 * They topped "Fix first" as "High · 4 people". The metadata source and the
 * platform now mark a check too, here and in every filter.
 *
 * Re-check, 2026-12-01 night: 10 of glot.it's 15 open bugs were repo backlog
 * items ("Backlog item BL-164 …") a backlog importer filed through the widget
 * (`source = 'widget'`, `environment.platform = 'repo'`, user agent
 * mushi-backlog-import or mushi-opus-tickets). Each import made its own
 * anonymous reporter, so they read "User report · 1 person". They are their
 * own kind now, `backlog`: no person, no head count, no reporter.
 *
 * Pure: no Deno or database imports. Mirrored by the console's
 * `apps/admin/src/lib/reportSourceKind.ts`; keep the two lists in step.
 */

export const REPORT_SOURCE_KINDS = ['user', 'sentry', 'alarm', 'task', 'test', 'check', 'backlog'] as const
type ReportSourceKind = (typeof REPORT_SOURCE_KINDS)[number]

/** `reports.source` values for each kind except `user` and `test`. */
export const SOURCE_VALUES_BY_KIND: Readonly<Record<'sentry' | 'alarm' | 'task' | 'check', readonly string[]>> = {
  sentry: ['sentry'],
  alarm: ['cloudwatch'],
  task: ['sdk_health'],
  check: ['site_watch', 'site_audit', 'code_audit', 'security_advisory', 'security_scan', 'library_modernizer', 'skill_run', 'fresh_eyes', 'ux_loop', 'ux_scorecard', 'native_config', 'security_check', 'ai_scan'],
}

/** custom_metadata.source of a "Send a test report" sample. */
const TEST_REPORT_METADATA_SOURCE = 'admin_test_report'

/**
 * custom_metadata.source prefixes of a check's own finding filed under
 * another source (the older audit loop filed through the widget).
 */
const CHECK_METADATA_PREFIXES: readonly string[] = ['audit-loop']

/** environment.platform of a code-audit finding. */
const CHECK_PLATFORMS: readonly string[] = ['audit', 'code_audit']

/** environment.platform of an item a backlog importer filed from the repo (BACKLOG.md rows, repo tickets). */
const BACKLOG_PLATFORM = 'repo'

const NOT_USER = [...SOURCE_VALUES_BY_KIND.sentry, ...SOURCE_VALUES_BY_KIND.alarm, ...SOURCE_VALUES_BY_KIND.task, ...SOURCE_VALUES_BY_KIND.check]

/** Groups a row must pass to be no check by its metadata source or platform (ANDed). */
const NOT_CHECK_BY_METADATA: readonly string[] = [
  `custom_metadata->>source.is.null,and(custom_metadata->>source.not.in.(${[TEST_REPORT_METADATA_SOURCE, ...SOURCE_VALUES_BY_KIND.check].join(',')}),${CHECK_METADATA_PREFIXES.map((p) => `custom_metadata->>source.not.like.${p}*`).join(',')})`,
  `environment->>platform.is.null,environment->>platform.not.in.(${[...CHECK_PLATFORMS, BACKLOG_PLATFORM].join(',')})`,
]

/**
 * The PostgREST filter for one kind: `in` on `source`, or `or` groups to AND
 * into the list's other `or` filters (combineOrGroups).
 */
export function reportSourceKindFilter(
  kind: ReportSourceKind,
): { kind: 'in'; values: readonly string[] } | { kind: 'eq_meta'; value: string } | { kind: 'or'; groups: string[] } {
  if (kind === 'test') return { kind: 'eq_meta', value: TEST_REPORT_METADATA_SOURCE }
  if (kind === 'backlog') {
    // reportSourceKindOf's order: no known source and no check metadata, then the repo platform.
    return {
      kind: 'or',
      groups: [`source.is.null,source.not.in.(${NOT_USER.join(',')})`, NOT_CHECK_BY_METADATA[0], `environment->>platform.eq.${BACKLOG_PLATFORM}`],
    }
  }
  if (kind === 'user') {
    return {
      kind: 'or',
      groups: [`source.is.null,source.not.in.(${NOT_USER.join(',')})`, ...NOT_CHECK_BY_METADATA],
    }
  }
  if (kind === 'check') {
    // reportSourceKindOf's order: a known source kind wins over the metadata.
    const values = SOURCE_VALUES_BY_KIND.check.join(',')
    const otherKinds = [...SOURCE_VALUES_BY_KIND.sentry, ...SOURCE_VALUES_BY_KIND.alarm, ...SOURCE_VALUES_BY_KIND.task].join(',')
    return {
      kind: 'or',
      groups: [
        [
          `source.in.(${values})`,
          `and(or(source.is.null,source.not.in.(${otherKinds})),or(${[
            `custom_metadata->>source.in.(${values})`,
            ...CHECK_METADATA_PREFIXES.map((p) => `custom_metadata->>source.like.${p}*`),
            `environment->>platform.in.(${CHECK_PLATFORMS.join(',')})`,
          ].join(',')}))`,
        ].join(','),
        `custom_metadata->>source.is.null,custom_metadata->>source.neq.${TEST_REPORT_METADATA_SOURCE}`,
      ],
    }
  }
  return { kind: 'in', values: SOURCE_VALUES_BY_KIND[kind] }
}

const KIND_OF_SOURCE: ReadonlyMap<string, ReportSourceKind> = new Map(
  (Object.entries(SOURCE_VALUES_BY_KIND) as Array<[ReportSourceKind, readonly string[]]>).flatMap(([kind, values]) =>
    values.map((v) => [v, kind] as const),
  ),
)

/** A check's finding by its metadata source or platform, whatever `source` says. */
function checkByMetadata(row: { metadata_source?: string | null; platform?: string | null }): boolean {
  const meta = row.metadata_source ?? ''
  if (meta && (KIND_OF_SOURCE.get(meta) === 'check' || CHECK_METADATA_PREFIXES.some((p) => meta.startsWith(p)))) return true
  return Boolean(row.platform && CHECK_PLATFORMS.includes(row.platform))
}

/**
 * One row's kind, the same answer as the console's `reportSourceKind`. A test
 * sample wins; then a known `source`; then a check's metadata source or
 * platform; then a backlog item by its repo platform; anything else is a
 * user's report.
 */
export function reportSourceKindOf(row: {
  source?: string | null
  metadata_source?: string | null
  /** environment.platform ('audit' on an older code-audit finding). */
  platform?: string | null
}): ReportSourceKind {
  if (row.metadata_source === TEST_REPORT_METADATA_SOURCE) return 'test'
  const bySource = row.source ? KIND_OF_SOURCE.get(row.source) : undefined
  if (bySource) return bySource
  if (checkByMetadata(row)) return 'check'
  return row.platform === BACKLOG_PLATFORM ? 'backlog' : 'user'
}

export function isReportSourceKind(v: string): v is ReportSourceKind {
  return (REPORT_SOURCE_KINDS as readonly string[]).includes(v)
}
