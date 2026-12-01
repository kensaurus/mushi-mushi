/**
 * FILE: sentry-verdict-backfill.test.ts
 * PURPOSE: The one-off backfill of verdicts recorded before ADR 0076: only open
 *          reports, only when their latest attempt is the verdict, a dry run
 *          that writes nothing, and the guarded unlink of another app's links.
 */

import { describe, it, expect, vi } from 'vitest'
import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

const b = await import('../../supabase/functions/_shared/sentry-verdict-backfill.ts')

const P = '11111111-1111-4111-8111-111111111111'
const creds = async () => ({ token: 't', orgSlug: 'kensaurus' })

const LINKS = [
  { id: 'l1', report_id: 'r1', project_id: P, external_id: '4501', sentry_project_slug: 'glot-it', reports: { status: 'classified' } },
  { id: 'l2', report_id: 'r2', project_id: P, external_id: '4502', sentry_project_slug: 'glot-it', reports: { status: 'classified' } },
  { id: 'l4', report_id: 'r2b', project_id: P, external_id: '4504', sentry_project_slug: 'glot-it', reports: { status: 'classified' } },
  { id: 'l3', report_id: 'r3', project_id: P, external_id: '7874817615', sentry_project_slug: 'the-wanting-mind', reports: { status: 'dismissed' } },
]
const ATTEMPTS = [
  // r1: the latest attempt is the verdict.
  { id: 'fa-1', report_id: 'r1', agent: 'mcp', status: 'failed', failure_category: 'needs_human', error: 'Agent says this needs a person: Needs the owner.', pr_url: null, created_at: '2026-11-30T00:00:00Z' },
  // r2: a PR came after the verdict: the PR is the newer answer.
  { id: 'fa-3', report_id: 'r2', agent: 'cursor_cloud', status: 'completed', failure_category: null, error: null, pr_url: 'https://github.com/o/r/pull/9', created_at: '2026-11-30T02:00:00Z' },
  { id: 'fa-2', report_id: 'r2', agent: 'cursor_cloud', status: 'failed', failure_category: 'not_actionable', error: 'x', pr_url: null, created_at: '2026-11-30T01:00:00Z' },
  // r2b: a spend-down retry that failed another way came after the verdict: the verdict still stands.
  { id: 'fa-5', report_id: 'r2b', agent: 'cursor_cloud', status: 'failed', failure_category: 'cursor_api_error', error: 'boom', pr_url: null, created_at: '2026-11-30T05:00:00Z' },
  { id: 'fa-4', report_id: 'r2b', agent: 'cursor_cloud', status: 'failed', failure_category: 'needs_human', error: 'Agent says this needs a person: Pricing call.', pr_url: null, created_at: '2026-11-30T04:00:00Z' },
]

function world() {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'report_external_issues' && q.op === 'select' && q.columns?.includes('reports!inner')) return { data: LINKS }
    if (q.table === 'report_external_issues' && q.op === 'select') return { data: [{ id: 'l1', external_id: '4501', archived_at: null, sentry_project_slug: 'glot-it' }] }
    if (q.table === 'fix_attempts' && q.op === 'select') return { data: ATTEMPTS }
    if (q.table === 'project_settings' && q.op === 'select') return { data: { sentry_project_slug: 'glot-it', sentry_extra_project_slugs: [] } }
    return { data: null }
  })
}

describe('backfillSentryVerdicts', () => {
  it('a dry run lists what it would do and writes nothing', async () => {
    const { db, queries } = world()
    const r = await b.backfillSentryVerdicts(db, { dryRun: true, unlinkForeign: true }, { credentials: creds, fetchImpl: async () => new Response('{}') })
    expect(r.items).toEqual([
      expect.objectContaining({ reportId: 'r1', verdict: 'needs_human', outcome: 'would_apply' }),
      expect.objectContaining({ reportId: 'r2', verdict: 'not_actionable', outcome: 'superseded_by_pr' }),
      expect.objectContaining({ reportId: 'r2b', attemptId: 'fa-4', verdict: 'needs_human', outcome: 'would_apply' }),
    ])
    expect(r.skippedClosed).toBe(1)
    expect(r.foreign).toEqual([{ linkId: 'l3', reportId: 'r3', issueId: '7874817615', slug: 'the-wanting-mind', outcome: 'would_unlink' }])
    expect(queries.filter((q) => q.op !== 'select' && q.op !== 'rpc')).toEqual([])
  })

  it('applies the verdict of an open report once, and unlinks only a closed report’s foreign link', async () => {
    const { db, queries } = world()
    const calls: string[] = []
    const fetchImpl = async (url: string, init?: RequestInit) => (calls.push(`${init?.method ?? 'GET'} ${url}`), new Response('{}'))
    const r = await b.backfillSentryVerdicts(db, { dryRun: false, unlinkForeign: true }, { credentials: creds, fetchImpl, reportUrl: (id) => `https://c/reports/${id}` })
    expect(r.items[0]).toMatchObject({ reportId: 'r1', outcome: 'applied', detail: { done: [{ issueId: '4501', actions: ['commented'] }] } })
    // One comment per applied report (r1, r2b); none for r2 (a PR came later) or r3 (closed).
    expect(r.items.filter((i) => i.outcome === 'applied').map((i) => i.reportId)).toEqual(['r1', 'r2b'])
    expect(calls.filter((c) => c.startsWith('POST'))).toHaveLength(2)
    expect(calls.some((c) => c.includes('7874817615'))).toBe(false)
    const del = findQueries(queries, 'report_external_issues', 'delete')
    expect(del).toHaveLength(1)
    expect(del[0].filters).toContainEqual({ method: 'eq', args: ['id', 'l3'] })
    expect(r.foreign[0].outcome).toBe('unlinked')
  })

  it('skips closed reports entirely: their verdicts are never applied', async () => {
    const { db } = world()
    const r = await b.backfillSentryVerdicts(db, { dryRun: true }, { credentials: creds })
    expect(r.items.map((i) => i.reportId)).not.toContain('r3')
  })
})
