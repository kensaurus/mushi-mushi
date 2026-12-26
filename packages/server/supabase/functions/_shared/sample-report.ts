/**
 * FILE: packages/server/supabase/functions/_shared/sample-report.ts
 * PURPOSE: The one labelled sample bug every new project starts with
 *          (ADR 0075 §10, Track F), so the bug page shows what a diagnosis
 *          looks like before the first real report arrives.
 *
 * How it stays out of the way:
 *   - it is inserted straight into `reports`, never through ingestReport():
 *     no usage_events row (the quota and billing counters read only those),
 *     no classification, no fix dispatch, no notification;
 *   - `custom_metadata.source = 'mushi_sample'` is in NON_REAL_REPORT_SOURCES
 *     (first-report.ts), so activation, the first-report events, lifecycle
 *     emails and judge sampling skip it; `reports.source = 'api'` is not an
 *     end-user source, so the SQL funnel (is_activation_candidate_report)
 *     skips it too;
 *   - Home, the setup counts and the dashboard charts filter it out
 *     (SAMPLE_REPORT_OR_FILTER and migration 20261130182000);
 *   - the user dismisses it with the bug page's existing Dismiss
 *     (status 'dismissed'); no new state.
 * Forward-only: only projects created after this ships get one.
 *
 * Pure apart from the injected db in seedSampleReport, so vitest imports it.
 */

import { precomputedClassification, type DemoReportFixture } from './demo-report-fixtures.ts'

import { SAMPLE_REPORT_METADATA_SOURCE } from './sample-report-source.ts'
import { UPKEEP_REPORT_SOURCE } from './upkeep-link.ts'

export { SAMPLE_REPORT_METADATA_SOURCE }

/**
 * PostgREST `or` group that keeps every report except the sample and the rows
 * behind upkeep pull requests, which are no bugs of the app either. A plain
 * `neq` would also drop reports with no custom_metadata.source (most of
 * them), because NULL <> 'x' is NULL.
 */
export const SAMPLE_REPORT_OR_FILTER = `custom_metadata->>source.is.null,custom_metadata->>source.not.in.(${SAMPLE_REPORT_METADATA_SOURCE},${UPKEEP_REPORT_SOURCE})`

/**
 * True for the labelled sample bug. Takes the report row (any shape with
 * `custom_metadata`), so a route can ask before it offers a fix, a reply or a
 * count: the sample's files are not in the user's repo, so nothing should
 * act on it.
 */
export function isSampleReport(report: { custom_metadata?: unknown } | null | undefined): boolean {
  const meta = report?.custom_metadata
  return (
    typeof meta === 'object' &&
    meta !== null &&
    (meta as Record<string, unknown>).source === SAMPLE_REPORT_METADATA_SOURCE
  )
}

/**
 * Recent reports per project, with the labelled sample counted apart: the
 * MCP account overview's `recentReportCount` leaves the sample out and says
 * how many it left out (`hidden.sample`), as the report list does.
 */
export function recentReportCounts(
  rows: ReadonlyArray<{ project_id: unknown; metadata_source?: unknown }>,
): { recent: Record<string, number>; sample: Record<string, number> } {
  const recent: Record<string, number> = {}
  const sample: Record<string, number> = {}
  for (const r of rows) {
    if (typeof r.project_id !== 'string' || r.metadata_source === UPKEEP_REPORT_SOURCE) continue
    const into = r.metadata_source === SAMPLE_REPORT_METADATA_SOURCE ? sample : recent
    into[r.project_id] = (into[r.project_id] ?? 0) + 1
  }
  return { recent, sample }
}

const SAMPLE_LABEL = 'Sample'

/** The sample's report and its written diagnosis (not the console test report's iPad bug). */
const SAMPLE_FIXTURE: DemoReportFixture = {
  id: 'sample-save-button',
  label: 'Sample: Save button does nothing after editing the profile',
  category: 'bug',
  description:
    'Sample bug: this is an example, not a report from your app. Dismiss it when you are done looking.\n\n' +
    'I changed my name on the profile page and pressed Save. Nothing happened and my change was gone when I came back.',
  userIntent: 'Save a new display name on the profile page',
  consoleLogs: [
    {
      tsOffsetMs: -4_000,
      level: 'error',
      message: "TypeError: Cannot read properties of undefined (reading 'trim') at handleSubmit (src/components/ProfileForm.tsx:42:31)",
    },
  ],
  networkLogs: [],
  breadcrumbs: [
    { tsOffsetMs: -20_000, category: 'navigation', level: 'info', message: 'Opened /settings/profile' },
    { tsOffsetMs: -9_000, category: 'ui.click', level: 'info', message: 'Typed in "Display name"' },
    { tsOffsetMs: -4_500, category: 'ui.click', level: 'info', message: 'Clicked "Save"' },
  ],
  environment: {
    url: 'https://example.com/settings/profile',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
    platform: 'web',
    language: 'en-US',
    viewport: { width: 1280, height: 800 },
    timezone: 'UTC',
  },
  diagnosis: {
    title: `${SAMPLE_LABEL}: Save on the profile page does nothing`,
    summary: `${SAMPLE_LABEL} bug. Pressing Save on the profile page throws an error, so the new name is never sent.`,
    severity: 'medium',
    component: 'ProfileForm',
    area: 'settings',
    rootCause:
      'In src/components/ProfileForm.tsx at line 42, handleSubmit calls form.bio.trim(). The bio field is optional, so it is undefined for most people and the call throws before the save request is sent.',
    suggestedFix: 'Read the field with a default: (form.bio ?? "").trim(). Then add a test that saves a profile with no bio.',
    reproductionSteps: ['Open the profile page', 'Change the display name and leave the bio empty', 'Press Save'],
    confidence: 0.9,
    bugOntologyTags: ['null-reference', 'form-submit'],
  },
}

/** Every report row a sample needs. reporter_token_hash is NOT NULL; the sample has no reporter. */
export function sampleReportRow(projectId: string, now: Date = new Date()): Record<string, unknown> {
  const at = now.toISOString()
  const nowMs = now.getTime()
  const stamp = <T extends { tsOffsetMs: number }>({ tsOffsetMs, ...rest }: T) => ({ ...rest, timestamp: nowMs + tsOffsetMs })
  const f = SAMPLE_FIXTURE
  return {
    project_id: projectId,
    description: f.description,
    user_category: 'bug',
    user_intent: f.userIntent,
    environment: { ...f.environment, referrer: '', timestamp: at },
    console_logs: (f.consoleLogs ?? []).map(stamp),
    network_logs: (f.networkLogs ?? []).map(stamp),
    breadcrumbs: (f.breadcrumbs ?? []).map(stamp),
    custom_metadata: { source: SAMPLE_REPORT_METADATA_SOURCE, sample: true },
    source: 'api',
    reporter_token_hash: 'mushi-sample',
    synced_at: at,
    created_at: at,
    // The written diagnosis, as the console test report stores it: the
    // classified status and every Stage-1 / Stage-2 column the bug page reads.
    ...precomputedClassification(f),
  }
}

/** The insert surface seedSampleReport needs (a Supabase client satisfies it). */
interface SampleReportDb {
  from(table: 'reports'): { insert(row: Record<string, unknown>): PromiseLike<{ error: { message: string } | null }> }
}

/**
 * Insert the sample for a project that was just created. Never throws: a
 * failed insert must not fail project creation, so it returns the error
 * message for the caller to log.
 */
export async function seedSampleReport(db: SampleReportDb, projectId: string, now: Date = new Date()): Promise<string | null> {
  try {
    const { error } = await db.from('reports').insert(sampleReportRow(projectId, now))
    return error ? error.message : null
  } catch (err) {
    return err instanceof Error ? err.message : String(err)
  }
}
