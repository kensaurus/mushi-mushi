/**
 * FILE: packages/server/src/__tests__/report-sentry-links-contract.test.ts
 * PURPOSE: Source-level guard for the report page's Sentry state (console IA
 *          pass, 2026-10-14). GET /v1/admin/reports/:id returns the Sentry
 *          issues a report came from, read from report_external_issues and
 *          scoped to this report, its project and system 'sentry', with
 *          resolved_at, so the page can say "resolves when the fix merges" or
 *          "resolved in Sentry" from what Sentry answered, not from the
 *          report's own status. A failed read is null, never [].
 *          The read itself lives in _shared/live-proof.ts (readSentryLinks) since
 *          2026-12-09, shared with fix-verifier's E4 sweep (ADR 0139).
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const REPORTS = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/reports.ts'), 'utf8')
const LIVE_PROOF = readFileSync(resolve(__dirname, '../../supabase/functions/_shared/live-proof.ts'), 'utf8')

/** The shared reader's body (readSentryLinks in live-proof.ts). */
function sharedRead(): string {
  const start = LIVE_PROOF.indexOf('export async function readSentryLinks(')
  expect(start).toBeGreaterThan(0)
  const end = LIVE_PROOF.indexOf('\nexport ', start + 10)
  return LIVE_PROOF.slice(start, end > start ? end : undefined)
}

function detailRoute(): string {
  const start = REPORTS.indexOf("app.get('/v1/admin/reports/:id', adminOrApiKey()")
  expect(start).toBeGreaterThan(0)
  const end = REPORTS.indexOf('app.', start + 10)
  return REPORTS.slice(start, end > start ? end : undefined)
}

describe('report detail: sentry_links', () => {
  it('reads the report’s own Sentry links with their resolve state', () => {
    // archived_at (2026-10-30): an issue archived from Mushi reads "Archived in Sentry", not open.
    // last_seen_at (2026-11-22): Sentry's own last seen, for "Last seen in Sentry" (the shared read adds it).
    expect(detailRoute()).toContain("readSentryLinks(db as never, data.project_id as string, reportId, 'external_id, external_url, resolved_at, archived_at')")
    const query = sharedRead()
    expect(query).toContain(".from('report_external_issues')")
    expect(query).toContain("read(`${columns}, last_seen_at`)")
    expect(query).toContain(".eq('report_id', reportId)")
    expect(query).toContain(".eq('project_id', projectId)")
    expect(query).toContain(".eq('system', 'sentry')")
  })

  it('reads without last_seen_at while its migration is pending (42703), never dropping the links', () => {
    expect(sharedRead()).toContain("res.error?.code === '42703' ? await read(columns) : res")
  })

  it('the bug page says "quiet in Sentry" from the same rule as the Fixes list, and from no failed or cut read', () => {
    expect(detailRoute()).toContain('bug_state: withSentryQuiet(bug_state, sentryLinksRes.error || links.length >= SENTRY_LINKS_MAX ? [] : links)')
  })

  it('answers null on a failed read', () => {
    expect(detailRoute()).toContain('sentry_links: sentryLinksRes.error ? null : (sentryLinksRes.data ?? [])')
  })
})
