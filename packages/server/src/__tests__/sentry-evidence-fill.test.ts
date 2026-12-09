/**
 * FILE: packages/server/src/__tests__/sentry-evidence-fill.test.ts
 * PURPOSE: Sentry's issue webhook carries no event. From 2026-11-30 it filed most Sentry reports
 *          first, with no stack, no `extra` and no location tags, and the poll then only said
 *          "linked". These pin the fix: a new issue-only report is filled from the issue's latest
 *          event before it is classified, and a linked report without an event is filled by the
 *          next delivery that has one (poll, import, alert).
 *
 * Fixtures are shaped like the real REST events of MUSHI-MUSHI-SERVER-4P (a `log.error` message:
 * no stack, the error in `extra`, a `scope` tag) and MUSHI-MUSHI-SERVER-4M (an exception with
 * edge-runtime frames and a `path` tag), trimmed. No secrets, no user data.
 */

import { describe, expect, it, vi } from 'vitest'
import { createFakeDb, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

const ingest = await import('../../supabase/functions/_shared/sentry-ingest.ts')
const enrich = await import('../../supabase/functions/_shared/sentry-event-enrich.ts')
const api = await import('../../supabase/functions/_shared/sentry-api.ts')
const frames = await import('../../supabase/functions/_shared/sentry-frames.ts')

/** REST `events/latest/` of a `log.error` message event (MUSHI-MUSHI-SERVER-4P, trimmed). */
const REST_MESSAGE_EVENT = {
  id: '8c06efe144b94ef08b624c6e9346b66c',
  eventID: '8c06efe144b94ef08b624c6e9346b66c',
  title: 'Failed to store embedding',
  culprit: '',
  platform: 'javascript',
  entries: [{ type: 'message', data: { formatted: 'Failed to store embedding' } }],
  tags: [
    { key: 'environment', value: 'production' },
    { key: 'level', value: 'error' },
    { key: 'runtime.name', value: 'deno' },
    { key: 'scope', value: 'mushi:embeddings' },
  ],
  context: {
    error: 'insert or update on table "report_embeddings" violates foreign key constraint "report_embeddings_report_id_fkey"',
    reportId: '[redacted]',
  },
}

/** REST event of an exception with edge-runtime frames (MUSHI-MUSHI-SERVER-4M, trimmed). */
const REST_EXCEPTION_EVENT = {
  id: 'e138d1f4f8b24c1d96b6669a269b2a19',
  eventID: 'e138d1f4f8b24c1d96b6669a269b2a19',
  title: 'BadResource: Bad resource ID',
  culprit: 'readBodyCapped(/var/tmp/sb-compile-edge-runtime/functions/_shared/read-body-capped.ts)',
  platform: 'javascript',
  entries: [
    {
      type: 'exception',
      data: {
        values: [
          {
            type: 'BadResource',
            value: 'Bad resource ID',
            stacktrace: {
              frames: [
                { filename: 'ext:core/01_core.js', function: 'eventLoopTick', lineNo: 175, colNo: 7 },
                { filename: '/var/tmp/sb-compile-edge-runtime/functions/api/routes/events.ts', lineNo: 256, colNo: 28, inApp: true },
                { filename: '/var/tmp/sb-compile-edge-runtime/functions/_shared/read-body-capped.ts', function: 'readBodyCapped', lineNo: 7, colNo: 42, inApp: true },
                { filename: 'ext:deno_web/06_streams.js', function: 'ReadableStreamDefaultReader.read', lineNo: 5451, colNo: 5 },
              ],
            },
          },
        ],
      },
    },
  ],
  tags: [
    { key: 'environment', value: 'production' },
    { key: 'level', value: 'error' },
    { key: 'method', value: 'POST' },
    { key: 'path', value: '/api/v1/sdk/events' },
  ],
  context: { message: 'Bad resource ID', requestId: '965db787-f4b' },
}

/** The `data.issue` of Sentry's issue webhook: a summary, no event. */
const ISSUE_4P = {
  id: '7886860593',
  shortId: 'MUSHI-MUSHI-SERVER-4P',
  title: 'Failed to store embedding',
  culprit: '',
  level: 'error',
  platform: 'javascript',
  permalink: 'https://example.sentry.io/issues/7886860593/',
  project: { slug: 'mushi-mushi-server' },
}

const issueOnlyDescription = 'Failed to store embedding (captured by Sentry — no user description)'

/** One report row in memory; every query recorded. */
function reportsDb(row: Record<string, unknown> | null) {
  let report = row
  const fake = createFakeDb((q: FakeQuery) => {
    if (q.table !== 'reports') return { data: null }
    if (q.op === 'select') return { data: report }
    if (q.op === 'update') {
      // The guard: only while sentry_event_id is still null.
      const guarded = q.filters.some((f) => f.method === 'is' && f.args[0] === 'sentry_event_id')
      if (!report || (guarded && report.sentry_event_id)) return { data: null }
      report = { ...report, ...(q.payload as Record<string, unknown>) }
      return { data: { id: report.id } }
    }
    return { data: null }
  })
  return { ...fake, report: () => report }
}

describe('frame paths from the Supabase edge runtime', () => {
  it('strip the compile directory and drop runtime internals, so they match the repo', () => {
    expect(frames.normalizeFramePath('/var/tmp/sb-compile-edge-runtime/functions/_shared/read-body-capped.ts')).toBe('functions/_shared/read-body-capped.ts')
    expect(frames.normalizeFramePath('ext:core/01_core.js')).toBeNull()
    expect(frames.normalizeFramePath('node:internal/process/task_queues')).toBeNull()
    expect(frames.normalizeFramePath('file:///var/tmp/sb-compile-edge-runtime/functions/api/index.ts')).toBe('functions/api/index.ts')
    expect(frames.normalizeFramePath('/var/tmp/sb-compile-edge-runtime/node_modules/localhost/hono/4.13.23/dist/compose.js')).toBeNull()
    expect(frames.matchFramePathsToTree(['functions/_shared/read-body-capped.ts'], ['packages/server/supabase/functions/_shared/read-body-capped.ts'])).toEqual([
      'packages/server/supabase/functions/_shared/read-body-capped.ts',
    ])
  })
})

describe('fillSentryEvidence', () => {
  const event = api.restEventToWebhookEvent(ISSUE_4P, REST_MESSAGE_EVENT)

  it('fills the issue-only report: where, the error from extra, the event id', async () => {
    const d = reportsDb({ id: 'r1', description: issueOnlyDescription, console_logs: null, custom_metadata: { source: 'sentry_webhook', intake: 'webhook', sentryFrames: [] }, sentry_event_id: null })
    expect(await ingest.fillSentryEvidence(d.db as never, { projectId: 'p1', reportId: 'r1', event, issue: ISSUE_4P })).toBe('filled')
    const r = d.report()!
    expect(r.sentry_event_id).toBe('8c06efe144b94ef08b624c6e9346b66c')
    expect(r.description).toContain('Where: scope=mushi:embeddings')
    expect(r.description).toContain('report_embeddings_report_id_fkey')
    expect((r.console_logs as Array<{ message: string }>)[0]!.message).toContain('report_embeddings_report_id_fkey')
    expect(r.custom_metadata).toMatchObject({ intake: 'webhook', sentryLocation: { scope: 'mushi:embeddings' }, evidenceFrom: 'latest_event' })
    expect(r.sentry_environment).toBe('production')
  })

  it('gives the same evidence as a delivery that carried the event', () => {
    const direct = ingest.buildSentryEvidence(event, ISSUE_4P, 'Failed to store embedding')
    expect(direct.description).toContain('Event extra:')
    expect(ingest.buildSentryEvidence(null, ISSUE_4P, 'Failed to store embedding').description).toBe(issueOnlyDescription)
  })

  it('an exception event fills the stack and repo frame paths', async () => {
    const ex = api.restEventToWebhookEvent({ ...ISSUE_4P, id: '7884054326', title: 'BadResource: Bad resource ID' }, REST_EXCEPTION_EVENT)
    const d = reportsDb({ id: 'r2', description: 'BadResource: Bad resource ID in readBodyCapped(/var/tmp/sb-compile-edge-runtime/functions/_shared/read-body-capped.ts) (captured by Sentry — no user description)', console_logs: null, custom_metadata: {}, sentry_event_id: null })
    expect(await ingest.fillSentryEvidence(d.db as never, { projectId: 'p1', reportId: 'r2', event: ex, issue: { ...ISSUE_4P, title: 'BadResource: Bad resource ID', culprit: REST_EXCEPTION_EVENT.culprit } })).toBe('filled')
    const r = d.report()!
    expect((r.custom_metadata as { sentryFrames: string[] }).sentryFrames).toEqual(['functions/_shared/read-body-capped.ts', 'functions/api/routes/events.ts'])
    expect((r.console_logs as Array<{ stack: string }>)[0]!.stack).toContain('readBodyCapped')
    expect(r.description).toContain('path=/api/v1/sdk/events')
  })

  it('replaces an issue-only description even when the event title differs from the issue title', async () => {
    const d = reportsDb({ id: 'r4', description: 'Failed to store embedding in generateAndStoreEmbedding (captured by Sentry — no user description)', console_logs: null, custom_metadata: {}, sentry_event_id: null })
    const renamed = { ...event, title: 'Failed to store embedding for report' }
    expect(await ingest.fillSentryEvidence(d.db as never, { projectId: 'p1', reportId: 'r4', event: renamed, issue: ISSUE_4P })).toBe('filled')
    expect(d.report()!.description).toContain('Where: scope=mushi:embeddings')
  })

  it('runs once, and never replaces a description a person edited', async () => {
    const done = reportsDb({ id: 'r1', description: 'x', console_logs: null, custom_metadata: {}, sentry_event_id: 'already' })
    expect(await ingest.fillSentryEvidence(done.db as never, { projectId: 'p1', reportId: 'r1', event, issue: ISSUE_4P })).toBe('unchanged')
    expect(findQueries(done.queries, 'reports', 'update')).toHaveLength(0)

    const edited = reportsDb({ id: 'r3', description: 'The embeddings worker fails after a report is deleted.', console_logs: null, custom_metadata: {}, sentry_event_id: null })
    expect(await ingest.fillSentryEvidence(edited.db as never, { projectId: 'p1', reportId: 'r3', event, issue: ISSUE_4P })).toBe('filled')
    expect(edited.report()!.description).toBe('The embeddings worker fails after a report is deleted.')
  })
})

describe('enrichFromLatestEvent and classifyAfterEnrich', () => {
  const deps = (over: Partial<Parameters<typeof enrich.enrichFromLatestEvent>[2]> = {}) => ({
    loadCredentials: async () => ({ token: 't', orgSlug: 'example' }),
    loadAllowedSlugs: async () => ['mushi-mushi-server'],
    latestEvent: vi.fn(async () => REST_MESSAGE_EVENT as never),
    ...over,
  })

  it('reads the latest event and fills the report', async () => {
    const d = reportsDb({ id: 'r1', description: issueOnlyDescription, console_logs: null, custom_metadata: {}, sentry_event_id: null })
    const dep = deps()
    expect(await enrich.enrichFromLatestEvent(d.db as never, { projectId: 'p1', reportId: 'r1', issue: ISSUE_4P }, dep)).toBe('filled')
    expect(dep.latestEvent).toHaveBeenCalledWith('t', 'example', '7886860593', undefined)
    expect(d.report()!.description).toContain('Where: scope=mushi:embeddings')
  })

  it('an issue from another Sentry project, or no token, reads nothing (ADR 0076)', async () => {
    const d = reportsDb({ id: 'r1', description: issueOnlyDescription, console_logs: null, custom_metadata: {}, sentry_event_id: null })
    const other = deps({ loadAllowedSlugs: async () => ['glot-it'] })
    expect(await enrich.enrichFromLatestEvent(d.db as never, { projectId: 'p1', reportId: 'r1', issue: ISSUE_4P }, other)).toBe('other_project')
    expect(other.latestEvent).not.toHaveBeenCalled()
    expect(await enrich.enrichFromLatestEvent(d.db as never, { projectId: 'p1', reportId: 'r1', issue: { ...ISSUE_4P, project: null } }, deps())).toBe('other_project')
    expect(await enrich.enrichFromLatestEvent(d.db as never, { projectId: 'p1', reportId: 'r1', issue: ISSUE_4P }, deps({ loadCredentials: async () => null }))).toBe('no_credentials')
    expect(findQueries(d.queries, 'reports', 'update')).toHaveLength(0)
  })

  it('classifies after the fill, and still classifies when Sentry fails', async () => {
    const order: string[] = []
    const d = reportsDb({ id: 'r1', description: issueOnlyDescription, console_logs: null, custom_metadata: {}, sentry_event_id: null })
    const ok = deps({ latestEvent: vi.fn(async () => { order.push('read'); return REST_MESSAGE_EVENT as never }) })
    await new Promise<void>((done) => {
      enrich.classifyAfterEnrich(d.db as never, ISSUE_4P, (id) => { order.push(`classify ${id}`); done() }, ok)('r1', 'p1')
    })
    expect(order).toEqual(['read', 'classify r1'])

    const failing = deps({ latestEvent: vi.fn(async () => { throw new api.SentryApiError(503, 'upstream') }) })
    const classified = await new Promise<string>((done) => enrich.classifyAfterEnrich(d.db as never, ISSUE_4P, (id) => done(id), failing)('r9', 'p1'))
    expect(classified).toBe('r9')
  })

  it('a Sentry read that never answers still lets the report be classified', async () => {
    const d = reportsDb({ id: 'r1', description: issueOnlyDescription, console_logs: null, custom_metadata: {}, sentry_event_id: null })
    const hung = deps({ latestEvent: vi.fn(() => new Promise<never>(() => {})), timeoutMs: 20 })
    expect(await enrich.enrichFromLatestEvent(d.db as never, { projectId: 'p1', reportId: 'r1', issue: ISSUE_4P }, hung)).toBe('error')
    const classified = await new Promise<string>((done) => enrich.classifyAfterEnrich(d.db as never, ISSUE_4P, (id) => done(id), hung)('r7', 'p1'))
    expect(classified).toBe('r7')
    expect(findQueries(d.queries, 'reports', 'update')).toHaveLength(0)
  })

  it('only an issue with no event is an issue-only delivery', () => {
    expect(enrich.isIssueOnlyDelivery(null, ISSUE_4P)).toBe(true)
    expect(enrich.isIssueOnlyDelivery({ event_id: 'x' }, ISSUE_4P)).toBe(false)
    expect(enrich.isIssueOnlyDelivery(null, null)).toBe(false)
  })
})

describe('a linked report is filled by the next delivery with an event', () => {
  it('an import of an already linked issue fills it (the backfill route) and still answers linked', async () => {
    let report: Record<string, unknown> = { id: 'r1', status: 'fixed', regression_count: 0, created_at: '2026-12-07T13:51:22Z', source: 'sentry', description: issueOnlyDescription, signal_kind: null, signal_promoted_at: null, sentry_event_id: null, console_logs: null, custom_metadata: {} }
    const { db, queries } = createFakeDb((q: FakeQuery) => {
      if (q.table === 'report_external_issues' && q.op === 'select') return { data: { report_id: 'r1' } }
      if (q.table === 'reports' && q.op === 'select') return { data: report }
      if (q.table === 'reports' && q.op === 'update') {
        report = { ...report, ...(q.payload as Record<string, unknown>) }
        return { data: { id: 'r1' } }
      }
      return { data: null }
    })
    const event = api.restEventToWebhookEvent(ISSUE_4P, REST_MESSAGE_EVENT)
    const result = await ingest.ingestSentryError(db as never, { projectId: 'p1', event, issue: ISSUE_4P, triggerClassification: () => {}, intake: 'import' })
    expect(result).toEqual({ outcome: 'linked', reportId: 'r1' })
    expect(report.sentry_event_id).toBe('8c06efe144b94ef08b624c6e9346b66c')
    expect(report.description).toContain('report_embeddings_report_id_fkey')
    expect(findQueries(queries, 'reports', 'update').length).toBe(1)
  })
})
