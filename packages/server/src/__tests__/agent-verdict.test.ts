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
// An operators' feature (operator-flags.ts): the app in these tests is an operator's own (rollout-owner-only.test.ts has the rest).
vi.mock('../../supabase/functions/_shared/operator-gate.ts', async (original) => ({ ...(await original<Record<string, unknown>>()), isOperatorProject: async () => true }))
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
const { applyNoPrVerdict, hasEvidence } = await import('../../supabase/functions/_shared/no-pr-verdict.ts')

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
  /** Only these claims (sentry_verdict_notes.verdict) are already held. */
  noteTakenFor?: string[]
  owners?: string[]
  /** The database refuses to save a link. */
  linkSaveError?: string
}) {
  return createFakeDb((q: FakeQuery) => {
    if (q.table === 'report_external_issues' && q.op === 'update' && opts.linkSaveError) return { error: { message: opts.linkSaveError } }
    if (q.table === 'report_external_issues' && q.op === 'select') return { data: opts.links ?? [] }
    if (q.table === 'project_settings' && q.op === 'select') {
      return { data: { sentry_project_slug: 'glot-it', sentry_extra_project_slugs: [], ...(opts.settings ?? {}) } }
    }
    if (q.table === 'sentry_verdict_notes' && q.op === 'insert') {
      const verdict = (q.payload as { verdict?: string }).verdict ?? ''
      if (opts.noteTaken || opts.noteTakenFor?.includes(verdict)) return { error: { code: '23505', message: 'duplicate' } }
    }
    if (q.op === 'rpc' && q.table === 'sentry_project_owners') return { data: (opts.owners ?? []).map((project_id) => ({ project_id })) }
    return { data: null }
  })
}

const LINK = { id: 'l-1', external_id: '4501', archived_at: null, sentry_project_slug: 'glot-it' }

/** A report filed 2026-12-01 09:00 that names src/cart/total.ts (ADR 0082 fixtures). */
const REPORT_ROW = {
  id: 'r-1',
  source: 'sdk',
  created_at: '2026-12-01T09:00:00Z',
  summary: 'Cart total is NaN',
  description: 'TypeError at src/cart/total.ts:42',
  component: null,
  stage2_analysis: null,
}
const COMMIT = { sha: '4f1e2d3c9a8b7c6d5e4f3a2b1c0d9e8f7a6b5c4d', committedAt: '2026-12-01T12:00:00Z', files: ['src/cart/total.ts'], onDefaultBranch: true }
const FIXING_COMMIT = async () => COMMIT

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

  it('still comments when Sentry has already resolved the issue and lets nobody archive it', async () => {
    const { db, queries } = world({ links: [LINK] })
    const s = sentry()
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const res = await s.fetchImpl(url, init)
      if (init?.method !== 'PUT') return res
      return new Response(JSON.stringify({ detail: 'Cannot manually change the status of one or more resolved issues.', code: 'issue_resolved_status_locked' }), { status: 400 })
    }
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'not_actionable', reason: 'x' }, { credentials: creds, fetchImpl, reportUrl })
    expect(r).toMatchObject({ done: [{ issueId: '4501', actions: ['commented'] }], failed: [] })
    const comment = s.calls.find((c) => c.method === 'POST')!
    expect((comment.body as { text: string }).text).not.toContain('Archived until it escalates')
    expect(Object.keys(findQueries(queries, 'report_external_issues', 'update')[0].payload as object)).toEqual(['resolved_at'])
    expect(findQueries(queries, 'sentry_verdict_notes', 'delete')).toHaveLength(0)
  })

  it('fails, with no comment, when Sentry has already resolved the issue but the link cannot be saved', async () => {
    const { db, queries } = world({ links: [LINK], linkSaveError: 'connection lost' })
    const s = sentry()
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const res = await s.fetchImpl(url, init)
      return init?.method === 'PUT' ? new Response(JSON.stringify({ code: 'issue_resolved_status_locked' }), { status: 400 }) : res
    }
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'not_actionable', reason: 'x' }, { credentials: creds, fetchImpl, reportUrl })
    expect(r.done).toEqual([])
    expect(r.failed).toEqual([{ issueId: '4501', error: expect.stringContaining('the link was not saved: connection lost') }])
    expect(s.calls.filter((c) => c.method === 'POST')).toEqual([])
    // Released, so the next verdict tries again; and the event does not blame the token.
    expect(findQueries(queries, 'sentry_verdict_notes', 'delete')).toHaveLength(1)
    expect((findQueries(queries, 'fix_events', 'insert')[0].payload as { detail: string }).detail).not.toContain('token')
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

  it("the Sentry comment marks the agent's quoted words as AI-generated, and only when it quotes them (EU AI Act Art. 50(2))", () => {
    const quoted = v.verdictCommentText('needs_human', 'The fix needs a product call.', 'https://console.test/r/1', false)
    expect(quoted.split('\n')).toContain("AI-generated: Mushi Mushi's AI wrote the reason quoted here.")
    expect(v.verdictCommentText('needs_human', '', 'https://console.test/r/1', false)).not.toContain('AI-generated:')
  })
})

describe('deferred already_fixed', () => {
  function attempts(opts: { verdict: Record<string, unknown> | null; closedCreatedAt: string; applied?: boolean }) {
    return createFakeDb((q: FakeQuery) => {
      if (q.table === 'reports' && q.op === 'select') return { data: REPORT_ROW }
      if (q.table === 'fix_attempts' && q.op === 'select' && q.modifiers.includes('maybeSingle')) return { data: { created_at: opts.closedCreatedAt } }
      if (q.table === 'fix_attempts' && q.op === 'select' && q.filters.some((f) => f.method === 'in')) return { data: opts.verdict ? [opts.verdict] : [] }
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
      if (q.table === 'fix_events' && q.op === 'select') return { data: opts.applied ? [{ id: 'e' }] : [] }
      if (q.table === 'reports' && q.op === 'update') return { data: [{ id: 'r-1' }] }
      if (q.table === 'report_external_issues') return { data: [] }
      return { data: null }
    })
  }
  const VERDICT = {
    id: 'fa-1',
    agent: 'cursor_cloud',
    failure_category: 'already_fixed',
    completed_at: '2026-12-01T10:00:00Z',
    error: 'Agent found nothing to change: fixed by 4f1e2d3c in src/cart/total.ts',
  }

  // ADR 0082: the agent's word is not enough; the named commit is the proof here.
  it('resolves the report when the PR it waited for closes unmerged and the named commit proves it', async () => {
    const { db, queries } = attempts({ verdict: VERDICT, closedCreatedAt: '2026-12-01T09:00:00Z' })
    expect(await v.applyDeferredAlreadyFixed(db, { reportId: 'r-1', projectId: GLOT, closedAttemptId: 'fa-0' }, { credentials: creds, readCommit: FIXING_COMMIT })).toBe('resolved')
    expect(findQueries(queries, 'reports', 'update')[0].payload).toMatchObject({ status: 'resolved' })
  })

  it('parks it instead when nothing proves the verdict (ADR 0082)', async () => {
    const { db, queries } = attempts({ verdict: { ...VERDICT, error: 'Agent found nothing to change: works for me' }, closedCreatedAt: '2026-12-01T09:00:00Z' })
    expect(await v.applyDeferredAlreadyFixed(db, { reportId: 'r-1', projectId: GLOT, closedAttemptId: 'fa-0' }, { credentials: creds })).toBe('parked')
    expect(findQueries(queries, 'reports', 'update')).toHaveLength(0)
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

describe('fail closed and failures recorded (ADR 0076)', () => {
  it('a link whose Sentry project cannot be confirmed gets no comment, no assignment, and a failed event', async () => {
    const { db, queries } = world({ links: [{ id: 'l-3', external_id: '9001', archived_at: null, sentry_project_slug: null }], settings: { sentry_assignee: 'team:7' } })
    const s = sentry({ fail: /^GET / })
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'needs_human', reason: 'x' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(r.failed).toEqual([{ issueId: '9001', error: 'project_unconfirmed' }])
    expect(s.calls.filter((c) => c.method !== 'GET')).toEqual([])
    expect(findQueries(queries, 'sentry_verdict_notes', 'insert')).toHaveLength(0)
    expect(findQueries(queries, 'fix_events', 'insert')[0].payload).toMatchObject({ status: 'fail', dedupe_key: 'sentry_verdict_unconfirmed:needs_human:9001' })
  })

  it('a refused assignment keeps the comment, records a failed event and releases only its own claim', async () => {
    const { db, queries } = world({ links: [LINK], settings: { sentry_assignee: 'team:7' } })
    const s = sentry({ fail: /^PUT / })
    const r = await v.applyVerdictToSentry(db, TARGET, { category: 'needs_human', reason: 'x' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(r.done[0].actions).toEqual(['commented'])
    const ev = findQueries(queries, 'fix_events', 'insert').map((q) => q.payload as { status: string; dedupe_key: string })
    expect(ev).toContainEqual(expect.objectContaining({ status: 'fail', dedupe_key: 'sentry_verdict_assign_fail:4501' }))
    expect(findQueries(queries, 'sentry_verdict_notes', 'insert').map((q) => (q.payload as { verdict: string }).verdict)).toEqual(['needs_human', 'assign'])
    const released = findQueries(queries, 'sentry_verdict_notes', 'delete').map((q) => eqValue(q, 'verdict'))
    expect(released).toEqual(['assign'])
  })

  it('the next verdict retries only the assignment: the comment is not repeated', async () => {
    // The comment's claim is held from the first verdict; the assignment's was released.
    const { db } = world({ links: [LINK], settings: { sentry_assignee: 'team:7' }, noteTakenFor: ['needs_human'] })
    const s = sentry()
    const r = await v.applyVerdictToSentry(db, { ...TARGET, attemptId: 'fa-2' }, { category: 'needs_human', reason: 'x' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    expect(r.done).toEqual([{ issueId: '4501', actions: ['assigned'] }])
    expect(s.calls.filter((c) => c.method === 'POST')).toHaveLength(0)
    expect(s.calls.filter((c) => c.method === 'PUT').map((c) => c.body)).toEqual([{ assignedTo: 'team:7' }])
  })

  it('the reason posted to Sentry is scrubbed of personal data', () => {
    expect(v.verdictReasonText('Reported by jane.doe@example.com from 10.0.0.1')).not.toContain('jane.doe@example.com')
  })
})

describe('wiring', () => {
  // Cloud agents: agent-adapters.test.ts; mushi work / MCP PATCH:
  // fix-review-merge-gate.test.ts; finalizeFixClosedUnmerged:
  // fix-pr-closed-unmerged.test.ts. The merge queue's own close is read as
  // text: auto-decide runs inside the merge-queue function's tick.
  it('the merge queue’s own close finishes a deferred already_fixed too', () => {
    const auto = readFileSync(resolve(__dirname, '../../supabase/functions/merge-queue/auto-decide.ts'), 'utf8')
    expect(auto.match(/await resolveDeferredVerdict\(db, a\)/g)).toHaveLength(2)
  })
})
describe('already_fixed needs proof before it closes anything (ADR 0082)', () => {
  function proofWorld(opts: { report?: Record<string, unknown>; pages?: Array<{ resolved_at: string | null }>; links?: unknown[] } = {}) {
    return createFakeDb((q: FakeQuery) => {
      if (q.table === 'reports' && q.op === 'select') return { data: { ...REPORT_ROW, ...(opts.report ?? {}) } }
      if (q.table === 'reports' && q.op === 'update') return { data: [{ id: 'r-1' }] }
      if (q.table === 'site_watch_pages' && q.op === 'select') return { data: opts.pages ?? [] }
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
      if (q.table === 'report_external_issues' && q.op === 'select') return { data: opts.links ?? [] }
      if (q.table === 'project_settings' && q.op === 'select') return { data: { sentry_project_slug: 'glot-it', sentry_extra_project_slugs: [] } }
      return { data: null }
    })
  }
  const labels = (queries: FakeQuery[]) => findQueries(queries, 'fix_events', 'insert').map((q) => (q.payload as { label: string }).label)
  const resolvedWrites = (queries: FakeQuery[]) => findQueries(queries, 'reports', 'update').filter((q) => (q.payload as { status?: string }).status === 'resolved')

  it('the agent naming no commit parks the report: no status change, a "waiting to confirm" event', async () => {
    const { db, queries } = proofWorld()
    expect(await v.resolveAlreadyFixed(db, TARGET, '2026-12-02T00:00:00Z', { credentials: creds }, { reason: 'It works on main now.' })).toBe('parked')
    expect(resolvedWrites(queries)).toHaveLength(0)
    expect(labels(queries)).toContain('Says already fixed, waiting to confirm')
    const ev = findQueries(queries, 'fix_events', 'insert')[0].payload as { detail: string }
    expect(ev.detail).toContain('the agent named no commit')
  })

  it('a named commit that is older than the report, not on the default branch, or touches other files does not prove it', async () => {
    for (const [commit, why] of [
      [{ ...COMMIT, committedAt: '2026-11-30T12:00:00Z' }, 'older than the report'],
      [{ ...COMMIT, onDefaultBranch: false }, 'not on the default branch'],
      [{ ...COMMIT, files: ['README.md'] }, 'changes none of the files'],
    ] as const) {
      const { db, queries } = proofWorld()
      expect(await v.resolveAlreadyFixed(db, TARGET, 'now', { credentials: creds, readCommit: async () => commit }, { reason: 'fixed in 4f1e2d3c' })).toBe('parked')
      expect(resolvedWrites(queries)).toHaveLength(0)
      expect((findQueries(queries, 'fix_events', 'insert')[0].payload as { detail: string }).detail).toContain(why)
    }
  })

  it('a named commit on the default branch, newer than the report, that changes a file it names resolves it', async () => {
    const { db, queries } = proofWorld()
    expect(await v.resolveAlreadyFixed(db, TARGET, 'now', { credentials: creds, readCommit: FIXING_COMMIT }, { reason: 'Fixed by 4f1e2d3c.' })).toBe('resolved')
    expect(resolvedWrites(queries)).toHaveLength(1)
    expect(labels(queries)).toContain('Resolved: already fixed, and confirmed')
  })

  it('a site-watch report closes when its page loaded cleanly after it was filed (ADR 0076 reason kept)', async () => {
    const clean = proofWorld({ report: { source: 'site_watch' }, pages: [{ resolved_at: '2026-12-01T10:00:00Z' }] })
    expect(await v.resolveAlreadyFixed(clean.db, TARGET, 'now', { credentials: creds }, { reason: 'The page loads now.' })).toBe('resolved')
    const stillBroken = proofWorld({ report: { source: 'site_watch' }, pages: [{ resolved_at: null }] })
    expect(await v.resolveAlreadyFixed(stillBroken.db, TARGET, 'now', { credentials: creds }, { reason: 'The page loads now.' })).toBe('parked')
    expect(resolvedWrites(stillBroken.queries)).toHaveLength(0)
  })

  it('a security finding is never closed by a named commit, only by its own re-test (ADR 0095)', async () => {
    const { db, queries } = proofWorld({ report: { source: 'security_check' } })
    expect(await v.resolveAlreadyFixed(db, TARGET, 'now', { credentials: creds, readCommit: FIXING_COMMIT }, { reason: 'Fixed by 4f1e2d3c.' })).toBe('parked')
    expect(resolvedWrites(queries)).toHaveLength(0)
    expect((findQueries(queries, 'fix_events', 'insert')[0].payload as { detail: string }).detail).toContain('security check re-tests it')
  })

  it('an AI and agents finding is never closed by a named commit, only by a full re-scan (ADR 0101)', async () => {
    const { db, queries } = proofWorld({ report: { source: 'ai_scan' } })
    expect(await v.resolveAlreadyFixed(db, TARGET, 'now', { credentials: creds, readCommit: FIXING_COMMIT }, { reason: 'Fixed by 4f1e2d3c.' })).toBe('parked')
    expect(resolvedWrites(queries)).toHaveLength(0)
    expect((findQueries(queries, 'fix_events', 'insert')[0].payload as { detail: string }).detail).toContain('full re-scan')
  })

  it('a parked verdict comments on the Sentry issue once and never resolves it', async () => {
    const { db, queries } = proofWorld({ links: [LINK] })
    const s = sentry()
    await applyNoPrVerdict(db, TARGET, { category: 'already_fixed', reason: 'works now' }, { credentials: creds, fetchImpl: s.fetchImpl, reportUrl })
    const writes = s.calls.filter((c) => c.method !== 'GET')
    expect(writes).toHaveLength(1)
    expect(writes[0].url).toMatch(/\/comments\/$/)
    expect(JSON.stringify(writes[0].body)).toContain('nothing has confirmed it yet')
    expect(s.calls.some((c) => c.method === 'PUT' && JSON.stringify(c.body).includes('resolved'))).toBe(false)
    expect(findQueries(queries, 'sentry_verdict_notes', 'insert')[0].payload).toMatchObject({ verdict: 'already_fixed' })
  })

  it('the site watch seeing the page clean again confirms a parked verdict', async () => {
    const parked = { id: 'fa-1', agent: 'mcp', failure_category: 'already_fixed', completed_at: '2026-12-01T10:00:00Z', error: 'Agent found nothing to change: page loads' }
    const { db, queries } = createFakeDb((q: FakeQuery) => {
      if (q.table === 'fix_attempts' && q.op === 'select' && q.filters.some((f) => f.method === 'in')) return { data: [parked] }
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: 0 } as never
      if (q.table === 'fix_events' && q.op === 'select') return { data: [] }
      if (q.table === 'reports' && q.op === 'select') return { data: { id: 'r-1', source: 'site_watch', created_at: '2026-12-01T09:00:00Z' } }
      if (q.table === 'site_watch_pages' && q.op === 'select') return { data: pages }
      if (q.table === 'reports' && q.op === 'update') return { data: [{ id: 'r-1' }] }
      if (q.table === 'report_external_issues') return { data: [] }
      return { data: null }
    })
    let pages = [{ resolved_at: '2026-12-02T00:00:00Z' }, { resolved_at: null as string | null }]
    // One of its pages is still broken: nothing is written.
    expect(await v.confirmAlreadyFixedBySiteCheck(db, { reportId: 'r-1', projectId: GLOT }, { credentials: creds })).toBe('parked')
    expect(findQueries(queries, 'fix_events', 'insert')).toHaveLength(0)
    pages = [{ resolved_at: '2026-12-02T00:00:00Z' }, { resolved_at: '2026-12-02T00:00:00Z' }]
    expect(await v.confirmAlreadyFixedBySiteCheck(db, { reportId: 'r-1', projectId: GLOT }, { credentials: creds })).toBe('resolved')
    expect(resolvedWrites(queries)).toHaveLength(1)
    const other = createFakeDb((q: FakeQuery) => (q.table === 'fix_attempts' ? { data: [{ ...parked, failure_category: 'needs_human' }] } : { data: null }))
    expect(await v.confirmAlreadyFixedBySiteCheck(other.db, { reportId: 'r-1', projectId: GLOT })).toBe('no_verdict')
  })
})

// Signal audit #9 (r7.2, 2026-12-06): eight not_actionable / wrong_repo rows waited in Needs you with nothing to decide.
describe("a machine-closeable verdict with evidence closes the bug, on the operators' apps (verdict_auto_close)", () => {
  function closeWorld(opts: { ring?: 0 | 1 | null; openAttempts?: number } = {}) {
    return createFakeDb((q: FakeQuery) => {
      if (q.table === 'project_settings' && q.op === 'select') {
        return { data: { sentry_project_slug: 'glot-it', sentry_extra_project_slugs: [], release_ring: opts.ring ?? null } }
      }
      if (q.table === 'release_flags' && q.op === 'select') return { data: [] }
      if (q.table === 'fix_attempts' && q.op === 'select') return { data: null, count: opts.openAttempts ?? 0 } as never
      if (q.table === 'reports' && q.op === 'update') return { data: [{ id: 'r-1' }] }
      if (q.table === 'report_external_issues' && q.op === 'select') return { data: [] }
      return { data: null }
    })
  }
  const closes = (queries: FakeQuery[]) => findQueries(queries, 'reports', 'update').filter((q) => (q.payload as { status?: string }).status === 'dismissed')

  it('not_actionable closes with the notes kept, stamped as the agent, and tells no reporter', async () => {
    const { db, queries } = closeWorld({ ring: 0 })
    await applyNoPrVerdict(db, TARGET, { category: 'not_actionable', reason: 'The page renders the value the API returns; nothing in the code to change.' }, { credentials: async () => null })
    expect(closes(queries)).toHaveLength(1)
    expect(closes(queries)[0].payload).toMatchObject({ status: 'dismissed', closed_reason: 'not_reproducible', closed_via: 'agent' })
    const ev = findQueries(queries, 'fix_events', 'insert').map((q) => q.payload as { dedupe_key: string; detail: string })
    const close = ev.find((e) => e.dedupe_key === 'verdict-auto-close:fa-1')!
    expect(close.detail).toContain('nothing in the code to change')
  })

  // 2026-12-24: an answer that only says "I changed nothing" had closed bugs that were still there.
  it('without evidence nothing is closed, and the bug keeps that note', async () => {
    for (const reason of [null, '', 'I changed nothing.', 'No code changes were needed.', 'I reviewed the code and found nothing to change. Everything looks good.', 'Nothing to do']) {
      const { db, queries } = closeWorld({ ring: 0 })
      await applyNoPrVerdict(db, TARGET, { category: 'not_actionable', reason }, { credentials: async () => null })
      expect(closes(queries), String(reason)).toHaveLength(0)
      const ev = findQueries(queries, 'fix_events', 'insert').map((q) => q.payload as { label: string; detail: string })
      expect(ev).toContainEqual(expect.objectContaining({ label: 'Left open: no evidence with the answer' }))
      if (reason) expect(ev.at(-1)!.detail).toContain(reason)
    }
    for (const reason of ['No stack in the event.', 'src/cart.ts already guards the empty cart; nothing to change.', 'The API answers 200 and nothing needs to change', 'The element the click lands on is a decorative image.']) {
      expect(hasEvidence(reason), reason).toBe(true)
    }
  })

  // 2026-12-22: the contract lets a not_actionable answer ask for something; closing dropped the question.
  it('not_actionable that asks a person for something stays open; one that asks for nothing closes', async () => {
    for (const [verdict, n] of [
      [{ reason: 'Needs from you: Send the server log. Notes: No stack in the event.' }, 0],
      [{ reason: 'No stack in the event.', request: 'Send the server log for this request.' }, 0],
      [{ reason: 'Needs from you: nothing Notes: No stack in the event.' }, 1],
      [{ reason: 'No stack in the event.', request: null }, 1],
    ] as const) {
      const { db, queries } = closeWorld({ ring: 0 })
      await applyNoPrVerdict(db, TARGET, { category: 'not_actionable', ...verdict }, { credentials: async () => null })
      expect(closes(queries), JSON.stringify(verdict)).toHaveLength(n)
    }
  })

  // 2026-12-16: it closed five verified bugs whose fixes had gone to the app's other repository.
  it('wrong_repo never closes: it says nothing about the finding (wrong-repo-route.test.ts)', async () => {
    const { db, queries } = closeWorld({ ring: 0 })
    await applyNoPrVerdict(db, TARGET, { category: 'wrong_repo', reason: 'The code is in the other repository.' }, { credentials: async () => null })
    expect(closes(queries)).toHaveLength(0)
  })

  it('outside ring 0, for needs_human, or with another attempt still open, the bug stays open', async () => {
    for (const [opts, category] of [
      [{ ring: 1 }, 'not_actionable'],
      [{ ring: null }, 'wrong_repo'],
      [{ ring: 0 }, 'needs_human'],
      [{ ring: 0, openAttempts: 1 }, 'not_actionable'],
    ] as const) {
      const { db, queries } = closeWorld(opts)
      await applyNoPrVerdict(db, TARGET, { category, reason: 'x' }, { credentials: async () => null })
      expect(closes(queries)).toHaveLength(0)
    }
  })
})
