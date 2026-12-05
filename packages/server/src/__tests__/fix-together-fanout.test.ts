/**
 * A combined fix (ADR 0111) moves every report it fixes from the same choke
 * points a single fix uses: finalizeFixMerge and finalizeFixClosedUnmerged
 * run once for the lead attempt and once per child, each on its own. The
 * database already copied the lead's PR state onto the children, so a child
 * takes "just merged / just closed" from its lead.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeDb, eqValue, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

const mocks = vi.hoisted(() => ({
  plugin: vi.fn(async () => undefined),
  notifyReporter: vi.fn(async () => undefined),
  team: vi.fn(async () => undefined),
  logError: vi.fn(),
}))

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: (...a: unknown[]) => mocks.logError(...a), debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/github.ts', () => ({ fetchPullRequest: vi.fn(), markPullRequestReady: vi.fn(), parseGithubRepoUrl: vi.fn() }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: (...a: unknown[]) => mocks.plugin(...(a as [])) }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: (...a: unknown[]) => mocks.team(...(a as [])) }))
vi.mock('../../supabase/functions/_shared/report-status-notify.ts', () => ({ notifyReportStatusTransition: (...a: unknown[]) => mocks.notifyReporter(...(a as [])) }))
vi.mock('../../supabase/functions/_shared/integrations.ts', () => ({ resolveExternalIssue: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/product-events.ts', () => ({ emitProductEvent: vi.fn() }))
vi.mock('../../supabase/functions/_shared/sentry-resolve-back.ts', () => ({ resolveLinkedSentryIssues: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/background.ts', () => ({ keepAlive: () => undefined }))
vi.mock('../../supabase/functions/_shared/report-pipelines-close.ts', () => ({ closeReportPipelines: vi.fn(async () => undefined) }))
vi.mock('../../supabase/functions/_shared/agent-verdict.ts', () => ({ applyDeferredAlreadyFixed: vi.fn(async () => 'none') }))
vi.mock('../../supabase/functions/_shared/funnel-steps.ts', () => ({
  decideFirstStep: vi.fn(() => 'not_first'),
  emitFunnelStep: vi.fn(),
  funnelStepMemo: { claim: () => false, release: () => undefined },
}))

import { finalizeFixClosedUnmerged, finalizeFixMerge } from '../../supabase/functions/_shared/fix-merge.ts'

const PR = 'https://github.com/o/r/pull/77'
const LEAD = { id: 'fa-lead', project_id: 'p1', report_id: 'r-lead', agent: 'mcp', branch: 'mushi/fix-3', commit_sha: 'abc', pr_url: PR, pr_number: 77, merged_at: null }
const child = (n: number) => ({ ...LEAD, id: `fa-c${n}`, report_id: `r-c${n}`, status: 'completed', merged_at: '2026-12-04T10:00:00Z' })

/** A database with one lead and two children; `failReport` makes one report's read throw. */
function combinedDb(opts: { reportStatus?: Record<string, string>; failReport?: string; children?: ReturnType<typeof child>[] } = {}) {
  const children = opts.children ?? [child(1), child(2)]
  const status = { 'r-lead': 'fixing', 'r-c1': 'fixing', 'r-c2': 'fixing', ...opts.reportStatus }
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'fix_attempts' && q.op === 'select' && eqValue(q, 'combined_into') === LEAD.id) return { data: children }
    if (q.table === 'fix_attempts' && q.op === 'select' && eqValue(q, 'combined_into')) return { data: [] }
    if (q.table === 'fix_attempts' && q.op === 'update') {
      // The trigger already merged / closed the children: only the lead's guarded update matches.
      return { data: eqValue(q, 'id') === LEAD.id ? { id: LEAD.id } : null }
    }
    if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
    if (q.table === 'reports' && q.op === 'select') {
      const id = eqValue(q, 'id') as string
      if (id === opts.failReport) throw new Error('report read blew up')
      return { data: { id, status: status[id as keyof typeof status], reporter_token_hash: `tok-${id}`, source: 'sdk', category: 'bug', severity: 'high', custom_metadata: {}, fix_pr_url: PR } }
    }
    if (q.table === 'reports' && q.op === 'update') return { data: { id: eqValue(q, 'id') } }
    return { data: null }
  })
}

const reportsMovedTo = (queries: FakeQuery[], status: string) =>
  findQueries(queries, 'reports', 'update')
    .filter((q) => (q.payload as { status?: string }).status === status)
    .map((q) => eqValue(q, 'id'))

describe('finalizeFixMerge on a combined fix', () => {
  beforeEach(() => {
    mocks.plugin.mockClear()
    mocks.notifyReporter.mockClear()
    mocks.team.mockClear()
    mocks.logError.mockClear()
  })

  it('moves every report to fixed and tells each reporter', async () => {
    const { db, queries } = combinedDb()
    const res = await finalizeFixMerge(db as never, LEAD, { prUrl: PR, prNumber: 77, source: 'github_webhook' })
    expect(res.justMerged).toBe(true)
    expect(reportsMovedTo(queries, 'fixed')).toEqual(['r-lead', 'r-c1', 'r-c2'])
    expect(mocks.notifyReporter.mock.calls.map((c) => (c[1] as { reportId: string }).reportId)).toEqual(['r-lead', 'r-c1', 'r-c2'])
    // Each report counts one merged fix, metered on its own attempt.
    const usage = findQueries(queries, 'usage_events', 'insert').map((q) => (q.payload as { metadata: { fix_attempt_id: string } }).metadata.fix_attempt_id)
    expect(usage).toEqual(['fa-lead', 'fa-c1', 'fa-c2'])
  })

  it('reads the children once, from the lead only', async () => {
    const { db, queries } = combinedDb()
    await finalizeFixMerge(db as never, LEAD, { prUrl: PR, source: 'ci_sync' })
    const childReads = findQueries(queries, 'fix_attempts', 'select').filter((q) => eqValue(q, 'combined_into'))
    expect(childReads.map((q) => eqValue(q, 'combined_into'))).toEqual([LEAD.id])
  })

  it('still moves the other reports when one fails, and logs the one that failed', async () => {
    const { db, queries } = combinedDb({ failReport: 'r-c1' })
    await finalizeFixMerge(db as never, LEAD, { prUrl: PR, source: 'ci_sync' })
    expect(reportsMovedTo(queries, 'fixed')).toEqual(['r-lead', 'r-c2'])
    expect(mocks.logError).toHaveBeenCalledWith(expect.stringMatching(/merge failed for one report/), expect.objectContaining({ reportId: 'r-c1' }))
  })

  it('leaves a dismissed report dismissed', async () => {
    const { db, queries } = combinedDb({ reportStatus: { 'r-c2': 'dismissed' } })
    await finalizeFixMerge(db as never, LEAD, { prUrl: PR, source: 'ci_sync' })
    expect(reportsMovedTo(queries, 'fixed')).toEqual(['r-lead', 'r-c1'])
  })
})

describe('finalizeFixClosedUnmerged on a combined fix', () => {
  beforeEach(() => mocks.plugin.mockClear())

  it('sends every report back out of Fixing with one closed event each', async () => {
    const { db, queries } = combinedDb({ children: [{ ...child(1), merged_at: null }, { ...child(2), merged_at: null }] })
    const res = await finalizeFixClosedUnmerged(db as never, LEAD, { prNumber: 77, closedAt: '2026-12-04T11:00:00Z', source: 'webhook' })
    expect(res.justClosed).toBe(true)
    expect(reportsMovedTo(queries, 'classified')).toEqual(['r-lead', 'r-c1', 'r-c2'])
    const events = findQueries(queries, 'fix_events', 'insert').map((q) => (q.payload as { fix_attempt_id: string }).fix_attempt_id)
    expect(events).toEqual(['fa-lead', 'fa-c1', 'fa-c2'])
  })

  it('asks GitHub about a fold once, and holds every report behind the batch', async () => {
    const { db, queries } = combinedDb({ children: [{ ...child(1), merged_at: null }] })
    const findFold = vi.fn(async () => ({ number: 90, url: 'https://github.com/o/r/pull/90' }))
    const res = await finalizeFixClosedUnmerged(db as never, LEAD, { prNumber: 77, source: 'ci_sync', findFold })
    expect(res.foldedInto?.number).toBe(90)
    expect(findFold).toHaveBeenCalledTimes(1)
    const held = findQueries(queries, 'reports', 'update').filter((q) => (q.payload as { custom_metadata?: { folded_into?: unknown } }).custom_metadata?.folded_into)
    expect(held.map((q) => eqValue(q, 'id'))).toEqual(['r-lead', 'r-c1'])
  })
})
