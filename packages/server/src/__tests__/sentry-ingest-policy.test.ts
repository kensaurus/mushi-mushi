/**
 * FILE: sentry-ingest-policy.test.ts
 * PURPOSE: The Sentry intake rules of ADR 0076, on the real ingest path with a
 *          query recorder that keeps every filter:
 *            - noise: web vitals and rage clicks file as signals, the
 *              project's level / environment filters leave issues out, and
 *              each is counted; a hand import is filed as asked;
 *            - the link records which Sentry project the issue lives in;
 *            - a signal under the event minimum becomes a bug when Sentry
 *              shows it reached it;
 *            - dedup and reopen read only this project's links.
 */

import { describe, it, expect } from 'vitest'
import { createFakeDb, eqValue, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

const mod = await import('../../supabase/functions/_shared/sentry-ingest.ts')

const PROJECT = '11111111-1111-4111-8111-111111111111'

function world(opts: { settings?: Record<string, unknown> | null; link?: { report_id: string } | null; report?: Record<string, unknown> | null } = {}) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'project_settings' && q.op === 'select') return { data: opts.settings ?? null }
    if (q.table === 'report_external_issues' && q.op === 'select') return { data: opts.link ?? null }
    if (q.table === 'reports' && q.op === 'select') return { data: opts.report ?? null }
    return { data: null }
  })
}

const issue = (title: string, extra: Record<string, unknown> = {}) => ({ id: '9001', title, level: 'error', permalink: 'https://x.sentry.io/issues/9001/', ...extra })

describe('noise policy on ingest', () => {
  it('a Sentry web vital is filed as a signal and counted; Stage 1 still runs', async () => {
    const { db, queries } = world()
    const classified: string[] = []
    const r = await mod.ingestSentryError(db, {
      projectId: PROJECT,
      issue: issue('Poor INP: 624.0 on /literacy/u1'),
      triggerClassification: (id) => classified.push(id),
      intake: 'poll',
    })
    expect(r).toMatchObject({ outcome: 'created', signalKind: 'web_vital' })
    const report = findQueries(queries, 'reports', 'insert')[0].payload as Record<string, unknown>
    expect(report.signal_kind).toBe('web_vital')
    expect(findQueries(queries, 'bump_sentry_intake_count', 'rpc')[0].payload).toEqual({ p_project_id: PROJECT, p_reason: 'signal_web_vital' })
    expect(classified).toEqual([r.reportId])
  })

  it('a rage click is a signal of kind behaviour', async () => {
    const { db, queries } = world()
    await mod.ingestSentryError(db, { projectId: PROJECT, issue: issue('Rage click: 3x on button[Play]'), triggerClassification: () => {} })
    expect((findQueries(queries, 'reports', 'insert')[0].payload as Record<string, unknown>).signal_kind).toBe('behaviour')
  })

  it('a thrown error is a bug, with no signal kind and no count (existing projects unchanged)', async () => {
    const { db, queries } = world()
    const r = await mod.ingestSentryError(db, { projectId: PROJECT, issue: issue('TypeError: x is undefined'), triggerClassification: () => {} })
    expect(r.outcome).toBe('created')
    expect(r.signalKind).toBeUndefined()
    expect('signal_kind' in (findQueries(queries, 'reports', 'insert')[0].payload as Record<string, unknown>)).toBe(false)
    expect(findQueries(queries, 'bump_sentry_intake_count', 'rpc')).toHaveLength(0)
  })

  it('a hand import is filed as asked, web vital or not', async () => {
    const { db, queries } = world()
    const r = await mod.ingestSentryError(db, { projectId: PROJECT, issue: issue('Poor LCP on /'), triggerClassification: () => {}, intake: 'import' })
    expect(r.signalKind).toBeUndefined()
    expect('signal_kind' in (findQueries(queries, 'reports', 'insert')[0].payload as Record<string, unknown>)).toBe(false)
  })

  it('below the project’s lowest level: not filed, answered ignored, counted', async () => {
    const { db, queries } = world({ settings: { sentry_min_level: 'error' } })
    const r = await mod.ingestSentryError(db, { projectId: PROJECT, issue: issue('Deprecated API', { level: 'warning' }), triggerClassification: () => {}, intake: 'poll' })
    expect(r).toEqual({ outcome: 'ignored', reason: 'below_min_level' })
    expect(findQueries(queries, 'reports', 'insert')).toHaveLength(0)
    expect(findQueries(queries, 'bump_sentry_intake_count', 'rpc')[0].payload).toEqual({ p_project_id: PROJECT, p_reason: 'below_min_level' })
  })

  it('a platform outage is counted too', async () => {
    const { db, queries } = world()
    const r = await mod.ingestSentryError(db, { projectId: PROJECT, issue: issue('PGRST002: could not query the database for the schema cache'), triggerClassification: () => {}, intake: 'poll' })
    expect(r.reason).toBe('platform_outage')
    expect(findQueries(queries, 'bump_sentry_intake_count', 'rpc')[0].payload).toMatchObject({ p_reason: 'platform_outage' })
  })
})

describe('the link knows its Sentry project', () => {
  it('stores the issue’s Sentry project slug on the new link', async () => {
    const { db, queries } = world()
    await mod.ingestSentryError(db, {
      projectId: PROJECT,
      issue: issue('TypeError: a', { project: { slug: 'Glot-It' } }),
      triggerClassification: () => {},
    })
    expect(findQueries(queries, 'report_external_issues', 'insert')[0].payload).toMatchObject({ sentry_project_slug: 'glot-it', project_id: PROJECT })
  })

  it('the caller’s slug (from the webhook payload) wins', async () => {
    const { db, queries } = world()
    await mod.ingestSentryError(db, { projectId: PROJECT, issue: issue('TypeError: a'), triggerClassification: () => {}, sentryProjectSlug: 'help-her-take-photo' })
    expect(findQueries(queries, 'report_external_issues', 'insert')[0].payload).toMatchObject({ sentry_project_slug: 'help-her-take-photo' })
  })
})

describe('dedup stays inside the project', () => {
  it('both reads behind dedup and reopen filter on this project', async () => {
    const { db, queries } = world({
      link: { report_id: 'r-1' },
      report: { id: 'r-1', status: 'classified', regression_count: 0, created_at: '2026-12-01T00:00:00Z', source: 'sentry', description: 'x' },
    })
    const r = await mod.ingestSentryError(db, { projectId: PROJECT, issue: issue('TypeError: a'), triggerClassification: () => {} })
    expect(r).toEqual({ outcome: 'deduped', reportId: 'r-1' })
    const link = findQueries(queries, 'report_external_issues', 'select')[0]
    expect(eqValue(link, 'project_id')).toBe(PROJECT)
    expect(eqValue(link, 'external_id')).toBe('9001')
    const report = findQueries(queries, 'reports', 'select')[0]
    expect(eqValue(report, 'project_id')).toBe(PROJECT)
  })
})

describe('a signal under the minimum becomes a bug when it reaches it', () => {
  const linked = (extra: Record<string, unknown> = {}) =>
    world({
      settings: { sentry_min_events: 5 },
      link: { report_id: 'r-9' },
      report: { id: 'r-9', status: 'classified', regression_count: 0, created_at: '2026-12-01T00:00:00Z', source: 'sentry', description: 'x', signal_kind: 'below_threshold', signal_promoted_at: null, ...extra },
    })

  it('promotes it once Sentry’s count reaches the minimum, and counts it', async () => {
    const { db, queries } = linked()
    const promoted: string[] = []
    const r = await mod.ingestSentryError(db, {
      projectId: PROJECT,
      issue: issue('TypeError: a', { count: '7' }),
      triggerClassification: () => {},
      intake: 'poll',
      promote: async (_db, input) => (promoted.push(input.reportId), 'promoted'),
    })
    expect(r).toEqual({ outcome: 'promoted', reportId: 'r-9' })
    expect(promoted).toEqual(['r-9'])
    expect(findQueries(queries, 'bump_sentry_intake_count', 'rpc')[0].payload).toMatchObject({ p_reason: 'promoted_threshold' })
  })

  it('leaves it a signal while under the minimum, or when the delivery carries no counts', async () => {
    for (const extra of [{ count: '2' }, {}]) {
      const { db } = linked()
      const promoted: string[] = []
      const r = await mod.ingestSentryError(db, {
        projectId: PROJECT,
        issue: issue('TypeError: a', extra),
        triggerClassification: () => {},
        intake: 'poll',
        promote: async (_db, input) => (promoted.push(input.reportId), 'promoted'),
      })
      expect(r.outcome).toBe('linked')
      expect(promoted).toEqual([])
    }
  })

  it('never promotes a dismissed one or one a person already promoted', async () => {
    for (const extra of [{ status: 'dismissed' }, { signal_promoted_at: '2026-12-01T01:00:00Z' }]) {
      const { db } = linked(extra)
      const promoted: string[] = []
      await mod.ingestSentryError(db, {
        projectId: PROJECT,
        issue: issue('TypeError: a', { count: '50' }),
        triggerClassification: () => {},
        intake: 'poll',
        promote: async (_db, input) => (promoted.push(input.reportId), 'promoted'),
      })
      expect(promoted).toEqual([])
    }
  })
})

describe('promoteSignalReport (the shared promotion, no person)', () => {
  const sp = () => import('../../supabase/functions/_shared/signal-promote.ts')

  it('claims once, resets the stage-1 job on the status it read, and fires fast-filter once', async () => {
    const { promoteSignalReport } = await sp()
    const { db, queries } = createFakeDb((q: FakeQuery) => {
      if (q.table === 'reports' && q.op === 'update') return { data: [{ id: 'r-9' }] }
      if (q.table === 'processing_queue' && q.op === 'select') return { data: [{ id: 'job-1', status: 'completed' }] }
      if (q.table === 'processing_queue' && q.op === 'update') return { data: [{ id: 'job-1' }] }
      return { data: null }
    })
    const fired: string[] = []
    expect(await promoteSignalReport(db, { reportId: 'r-9', projectId: PROJECT, trigger: (id) => fired.push(id) })).toBe('promoted')
    const claim = findQueries(queries, 'reports', 'update')[0]
    expect(claim.payload).toMatchObject({ status: 'new', processing_error: null })
    expect(claim.filters.some((f) => f.method === 'is' && f.args[0] === 'signal_promoted_at')).toBe(true)
    const reset = findQueries(queries, 'processing_queue', 'update')[0]
    expect(eqValue(reset, 'status')).toBe('completed')
    expect(fired).toEqual(['r-9'])
  })

  it('a second delivery finds it already promoted and fires nothing; no job yet means one is created', async () => {
    const { promoteSignalReport } = await sp()
    const already = createFakeDb(() => ({ data: [] }))
    const fired: string[] = []
    expect(await promoteSignalReport(already.db, { reportId: 'r-9', projectId: PROJECT, trigger: (id) => fired.push(id) })).toBe('already')
    expect(fired).toEqual([])
    const fresh = createFakeDb((q: FakeQuery) => (q.table === 'reports' && q.op === 'update' ? { data: [{ id: 'r-9' }] } : { data: [] }))
    expect(await promoteSignalReport(fresh.db, { reportId: 'r-9', projectId: PROJECT, trigger: (id) => fired.push(id) })).toBe('promoted')
    expect(findQueries(fresh.queries, 'processing_queue', 'insert')[0].payload).toMatchObject({ report_id: 'r-9', stage: 'stage1', status: 'pending' })
    expect(fired).toEqual(['r-9'])
  })

  // The same promotion as a person's "Promote to bug" (report-pipeline.ts).
  it('stamps the person who promoted it, and keeps a diagnosis it already has as Classified', async () => {
    const { promoteSignalReport } = await sp()
    const { db, queries } = createFakeDb((q: FakeQuery) => (q.table === 'reports' && q.op === 'update' ? { data: [{ id: 'r-9' }] } : { data: [] }))
    const fired: string[] = []
    expect(
      await promoteSignalReport(db, { reportId: 'r-9', projectId: PROJECT, trigger: (id) => fired.push(id), promotedBy: 'user-1', diagnosed: true }),
    ).toBe('kept')
    expect(findQueries(queries, 'reports', 'update')[0].payload).toMatchObject({ status: 'classified', signal_promoted_by: 'user-1' })
    expect(findQueries(queries, 'processing_queue', 'select')).toHaveLength(0)
    expect(fired).toEqual([])
    // Intake promotes with no person: signal_promoted_by is not written.
    const intake = createFakeDb((q: FakeQuery) => (q.table === 'reports' && q.op === 'update' ? { data: [{ id: 'r-9' }] } : { data: [] }))
    await promoteSignalReport(intake.db, { reportId: 'r-9', projectId: PROJECT, trigger: () => {} })
    expect(findQueries(intake.queries, 'reports', 'update')[0].payload).not.toHaveProperty('signal_promoted_by')
  })
})