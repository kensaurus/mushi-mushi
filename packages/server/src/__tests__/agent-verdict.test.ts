/**
 * FILE: agent-verdict.test.ts
 * PURPOSE: A fix agent's no-PR verdict reaches Sentry (ADR 0076). On
 *          2026-12-01, 26 needs_human, 4 not_actionable and 2 wrong_repo
 *          verdicts sat on Sentry issues nobody in Sentry could see, and an
 *          already_fixed verdict that waited for an open PR was never applied.
 *          These pin: archive + comment for not_actionable, one comment per
 *          issue and verdict whichever attempt reaches it, the assignee, no
 *          write on another app's issue, wrong_repo routing a misfiled issue
 *          to its own project, failures recorded and retried, and the
 *          deferred already_fixed resolve.
 */

import { describe, it, expect, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createFakeDb, eqValue, findQueries, type FakeQuery } from './__stubs__/fake-query-recorder.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
;(globalThis as typeof globalThis & { Deno?: { env: { get: (k: string) => string | undefined } } }).Deno ??= {
  env: { get: (key: string) => process.env[key] },
}

const v = await import('../../supabase/functions/_shared/agent-verdict.ts')

const GLOT = '11111111-1111-4111-8111-111111111111'
const TWM = '22222222-2222-4222-8222-222222222222'
const TARGET = { attemptId: 'fa-1', reportId: 'r-1', projectId: GLOT, agent: 'mcp' }
const creds = async () => ({ token: 't', orgSlug: 'kensaurus' })
const reportUrl = (id: string) => `https://console.example/reports/${id}`

interface Call {
  method: string
  url: string
  body: unknown
}

function sentry(opts: { fail?: RegExp; issueProject?: string } = {}) {
  const calls: Call[] = []
  const fetchImpl = async (url: string, init?: RequestInit) => {
    const call = { method: init?.method ?? 'GET', url, body: init?.body ? JSON.parse(String(init.body)) : null }
    calls.push(call)
    if (opts.fail && opts.fail.test(`${call.method} ${url}`)) return new Response('{"detail":"nope"}', { status: 403 })
    if (call.method === 'GET' && /\/events\/latest\/$/.test(url)) return new Response('{"detail":"not found"}', { status: 404 })
    if (call.method === 'GET') {
      return new Response(JSON.stringify({ id: '7874817615', title: 'RevenueCat error', level: 'error', project: { slug: opts.issueProject ?? 'glot-it' } }), { status: 200 })
    }
    return new Response('{}', { status: 200 })
  }
  return { calls, fetchImpl }
}

function world(opts: {
  links?: Array<{ id: string; external_id: string; archived_at?: string | null; sentry_project_slug?: string | null }>
  settings?: Record<string, unknown>
  noteTaken?: boolean
  owners?: string[]
}) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'report_external_issues' && q.op === 'select') return { data: opts.links ?? [] }
    if (q.table === 'project_settings' && q.op === 'select') {
      return { data: { sentry_project_slug: 'glot-it', sentry_extra_project_slugs: [], ...(opts.settings ?? {}) } }
    }
    if (q.table === 'sentry_verdict_notes' && q.op === 'insert' && opts.noteTaken) return { error: { code: '23505', message: 'duplicate' } }
    if (q.op === 'rpc' && q.table === 'sentry_project_owners') return { data: (opts.owners ?? []).map((project_id) => ({ project_id })) }
    return { data: null }
  })
}

const LINK = { id: 'l-1', external_id: '4501', archived_at: null, sentry_project_slug: 'glot-it' }

describe('not_actionable', () => {
  it('archives the issue until it escalates, comments with the report link and the reason, records it once', async () => {
    const { db, queries } = world({ links: [LINK] })
    const s = sentry()
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'not_actionable', reason: 'The event has no stack @here.' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(r.done).toEqual([{ issueId: '4501', actions: ['archived', 'commented'] }])
    const archive = s.calls.find((c) => c.method === 'PUT')!
    expect(archive.body).toEqual({ status: 'ignored', substatus: 'archived_until_escalating' })
    const comment = s.calls.find((c) => c.method === 'POST')!
    const text = (comment.body as { text: string }).text
    expect(text).toContain('https://console.example/reports/r-1')
    expect(text).toContain('The event has no stack (at)here.')
    expect(text).toContain('Archived until it escalates')
    expect(findQueries(queries, 'sentry_verdict_notes', 'insert')[0].payload).toMatchObject({ project_id: GLOT, external_id: '4501', verdict: 'not_actionable' })
    expect(findQueries(queries, 'report_external_issues', 'update')[0].payload).toHaveProperty('archived_at')
    expect(findQueries(queries, 'fix_events', 'insert').map((q) => (q.payload as { dedupe_key: string }).dedupe_key)).toContain('sentry_verdict:not_actionable:4501')
  })

  it('only comments when the project turned archiving off', async () => {
    const { db } = world({ links: [LINK], settings: { sentry_archive_not_actionable: false } })
    const s = sentry()
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'not_actionable', reason: 'x' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(r.done[0].actions).toEqual(['commented'])
    expect(s.calls.filter((c) => c.method === 'PUT')).toHaveLength(0)
  })
})

describe('needs_human', () => {
  it('comments once per issue: a second attempt with the same verdict writes nothing', async () => {
    const { db } = world({ links: [LINK], noteTaken: true })
    const s = sentry()
    const r = await v.applyVerdictToSentry(db, { ...TARGET, attemptId: 'fa-2' }, { category: 'needs_human', reason: 'Needs a product decision.' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(r.done).toEqual([])
    expect(s.calls).toHaveLength(0)
  })

  it('never archives, and assigns to the project’s Sentry assignee when one is set', async () => {
    const { db } = world({ links: [LINK], settings: { sentry_assignee: 'team:7' } })
    const s = sentry()
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'needs_human', reason: 'Needs the owner.' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(r.done[0].actions).toEqual(['commented', 'assigned'])
    const puts = s.calls.filter((c) => c.method === 'PUT')
    expect(puts.map((c) => c.body)).toEqual([{ assignedTo: 'team:7' }])
  })

  it('a refused comment releases the claim (tried again next time), records a failed event and reports it', async () => {
    const { db, queries } = world({ links: [LINK] })
    const s = sentry({ fail: /POST .*comments/ })
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'needs_human', reason: 'x' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(r.failed[0].issueId).toBe('4501')
    const release = findQueries(queries, 'sentry_verdict_notes', 'delete')[0]
    expect(eqValue(release, 'external_id')).toBe('4501')
    expect(eqValue(release, 'verdict')).toBe('needs_human')
    const ev = findQueries(queries, 'fix_events', 'insert').map((q) => q.payload as { status: string; dedupe_key: string })
    expect(ev).toContainEqual(expect.objectContaining({ status: 'fail', dedupe_key: 'sentry_verdict_fail:needs_human:4501' }))
  })

  it('without a Sentry token: nothing is sent, the attempt says why', async () => {
    const { db, queries } = world({ links: [LINK] })
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'needs_human', reason: 'x' }, { credentials: async () => null, reportUrl })
    expect(r.skipped).toBe('no_credentials')
    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({ status: 'fail', label: 'Verdict not sent to Sentry' })
  })

  it('nothing at all when every setting is off', async () => {
    const { db } = world({ links: [LINK], settings: { sentry_verdict_comments: false } })
    const s = sentry()
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'needs_human', reason: 'x' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(r.skipped).toBe('off')
    expect(s.calls).toHaveLength(0)
  })
})

describe('another app’s issue', () => {
  const FOREIGN = { id: 'l-2', external_id: '7874817615', archived_at: null, sentry_project_slug: 'the-wanting-mind' }

  it('is never archived or commented on from this project', async () => {
    const { db } = world({ links: [FOREIGN] })
    const s = sentry()
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'not_actionable', reason: 'x' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(r.done).toEqual([])
    expect(s.calls).toHaveLength(0)
  })

  it('a legacy link with no stored project is looked up first, and refused when it is another app’s', async () => {
    const { db, queries } = world({ links: [{ ...FOREIGN, sentry_project_slug: null }] })
    const s = sentry({ issueProject: 'the-wanting-mind' })
    await v.applyVerdictToSentry(db, TARGET, { category: 'needs_human', reason: 'x' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(s.calls.map((c) => c.method)).toEqual(['GET'])
    expect(findQueries(queries, 'report_external_issues', 'update')[0].payload).toEqual({ sentry_project_slug: 'the-wanting-mind' })
  })

  it('wrong_repo files a misfiled issue under the Mushi project that owns its Sentry project', async () => {
    const { db, queries } = world({ links: [FOREIGN], owners: [TWM] })
    const s = sentry({ issueProject: 'the-wanting-mind' })
    const kicked: string[] = []
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'wrong_repo', reason: 'Lives in the app repo.' }, {
      credentials: creds,
      fetchImpl: s.fetchImpl,
      reportUrl,
      kick: (_id, projectId) => kicked.push(projectId),
    })
    expect(r.routed).toEqual([expect.objectContaining({ issueId: '7874817615', projectId: TWM })])
    const filed = findQueries(queries, 'reports', 'insert')[0].payload as Record<string, unknown>
    expect(filed.project_id).toBe(TWM)
    expect(findQueries(queries, 'report_external_issues', 'insert')[0].payload).toMatchObject({ project_id: TWM, sentry_project_slug: 'the-wanting-mind' })
    expect(kicked).toEqual([TWM])
    // Nothing written in Sentry from glot.it.
    expect(s.calls.every((c) => c.method === 'GET')).toBe(true)
  })

  it('wrong_repo on the project’s own issue (the code is in its other repo) only comments', async () => {
    const { db } = world({ links: [LINK] })
    const s = sentry()
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'wrong_repo', reason: 'The API is in the backend repo.' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(r.done[0].actions).toEqual(['commented'])
    expect(r.routed).toEqual([])
  })
})

describe('verdictReasonText', () => {
  it('one bounded line, no mentions', () => {
    expect(v.verdictReasonText('a\nb\t @team')).toBe('a b (at)team')
    expect(v.verdictReasonText('x'.repeat(400)).length).toBe(300)
    expect(v.verdictReasonText(null)).toBe('')
  })
})

describe('deferred already_fixed', () => {
  function attempts(opts: { verdict: Record<string, unknown> | null; closedCreatedAt: string; applied?: boolean }) {
    return createFakeDb((q: FakeQuery) => {
      if (q.table === 'fix_attempts' && q.op === 'select' && q.modifiers.includes('maybeSingle')) return { data: { created_at: opts.closedCreatedAt } }
      if (q.table === 'fix_attempts' && q.op === 'select' && q.filters.some((f) => f.method === 'in')) return { data: opts.verdict ? [opts.verdict] : [] }
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
      if (q.table === 'fix_events' && q.op === 'select') return { data: opts.applied ? [{ id: 'e' }] : [] }
      if (q.table === 'reports' && q.op === 'update') return { data: [{ id: 'r-1' }] }
      if (q.table === 'report_external_issues') return { data: [] }
      return { data: null }
    })
  }
  const VERDICT = { id: 'fa-1', agent: 'cursor_cloud', failure_category: 'already_fixed', completed_at: '2026-12-01T10:00:00Z' }

  it('resolves the report when the PR it waited for closes unmerged', async () => {
    const { db, queries } = attempts({ verdict: VERDICT, closedCreatedAt: '2026-12-01T09:00:00Z' })
    expect(await v.applyDeferredAlreadyFixed(db, { reportId: 'r-1', projectId: GLOT, closedAttemptId: 'fa-0' }, { credentials: creds })).toBe('resolved')
    expect(findQueries(queries, 'reports', 'update')[0].payload).toMatchObject({ status: 'resolved' })
  })

  it('leaves history alone: a verdict older than the closed attempt, one already applied, or a later different verdict', async () => {
    for (const [verdict, closed, applied] of [
      [VERDICT, '2026-12-01T11:00:00Z', false],
      [VERDICT, '2026-12-01T09:00:00Z', true],
      [{ ...VERDICT, failure_category: 'needs_human' }, '2026-12-01T09:00:00Z', false],
    ] as const) {
      const { db, queries } = attempts({ verdict, closedCreatedAt: closed, applied })
      expect(await v.applyDeferredAlreadyFixed(db, { reportId: 'r-1', projectId: GLOT, closedAttemptId: 'fa-0' })).toBe('no_verdict')
      expect(findQueries(queries, 'reports', 'update')).toHaveLength(0)
    }
  })
})

describe('wiring (source shape)', () => {
  const read = (p: string) => readFileSync(resolve(__dirname, '../../supabase/functions', p), 'utf8')

  it('cloud agents hand every no-PR verdict to applyNoPrVerdict', () => {
    expect(read('_shared/agent-adapters.ts')).toMatch(/if \(noPr\?\.category\) \{\s*await applyNoPrVerdict\(db, target, \{ category: noPr\.category/)
  })

  it('mushi work / MCP (PATCH /v1/admin/fixes/:id) reach the same handling', () => {
    const src = read('api/routes/query-fixes-repo.ts')
    const patch = src.slice(src.indexOf("app.patch('/v1/admin/fixes/:id'"))
    expect(patch).toMatch(/updates\.failure_category[\s\S]{0,400}applyNoPrVerdict\(/)
  })

  it('both ways a fix PR closes unmerged finish a deferred already_fixed', () => {
    expect(read('_shared/fix-merge.ts')).toMatch(/closeUnmergedBookkeeping\(db, attempt, meta\);[\s\S]{0,400}applyDeferredAlreadyFixed\(/)
    const auto = read('merge-queue/auto-decide.ts')
    expect(auto.match(/await resolveDeferredVerdict\(db, a\)/g)).toHaveLength(2)
  })
})
