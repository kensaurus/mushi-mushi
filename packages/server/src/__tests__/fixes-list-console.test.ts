/**
 * FILE: fixes-list-console.test.ts
 * PURPOSE: GET /v1/admin/fixes, console QA group C.
 *   #89  The list never returned cursor_agent_id, cursor_artifacts,
 *        claude_workflow_run_url or check_run_updated_at, so the agent
 *        badges, links, artifacts gallery and "CI synced" never rendered.
 *   #91  The list stopped at 50 with no way to reach older attempts. It now
 *        takes an offset and returns the exact total.
 *   IA   A fix of a report imported from Sentry links back to the Sentry
 *        issue (report_sentry_url), console IA pass 2026-10-14.
 *   UX   Each row carries its latest completed Opus verdict (review_verdict),
 *        so /fixes can list the open PRs waiting on a merge (2026-10-23).
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000b-0000-4000-8000-000000000000'
const Q = '3000000b-0000-4000-8000-000000000000'
// The projects the caller may open; a test widens it to two apps.
let callerIds = [P]
const USER = '2000000b-0000-4000-8000-000000000000'

let db: FakeDb
let lastColumns = ''
let reportRows = new Map<string, Row>()

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({
  getServiceClient: () => ({
    ...db,
    from: (table: string) => {
      const q = db.from(table)
      if (table !== 'fix_attempts') return q
      const select = q.select.bind(q)
      ;(q as unknown as { select: typeof select }).select = (cols?: string, opts?: { count?: string; head?: boolean }) => {
        lastColumns = cols ?? ''
        return select(cols, opts)
      }
      return q
    },
  }),
}))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, requireFeature: () => async (_c: unknown, next: () => Promise<void>) => next() }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/fix-report-truth-load.ts', () => ({
  loadReportFixTruths: async () => ({ truths: new Map(), reports: reportRows }),
  loadRecentFixTruths: async () => ({ truths: new Map() }),
  reportTitle: () => null,
}))
vi.mock('../../supabase/functions/api/shared.ts', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  return { ...actual, callerProjectIds: async () => callerIds }
})

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerQueryFixesRepoRoutes } = await import('../../supabase/functions/api/routes/query-fixes-repo.ts')
  app = new Hono()
  registerQueryFixesRepoRoutes(app as never)
})

function attempt(i: number, extra: Row = {}): Row {
  return {
    id: `f${i}`,
    project_id: P,
    report_id: `r${i}`,
    agent: 'cursor_cloud',
    status: 'completed',
    started_at: new Date(Date.UTC(2026, 9, 1) + i * 60_000).toISOString(),
    ...extra,
  }
}

async function get(path: string) {
  const res = await app.request(path)
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}

describe('GET /v1/admin/fixes', () => {
  it('lists one app when asked, and nothing for an app the caller cannot open (journey walk 2026-11-28)', async () => {
    callerIds = [P, Q]
    db = makeFakeDb({ fix_attempts: [attempt(1), attempt(2, { project_id: Q }), attempt(3)] })
    const all = await get('/v1/admin/fixes')
    expect(all.json.data.total).toBe(3)
    const one = await get(`/v1/admin/fixes?project_id=${Q}`)
    expect(one.json.data.fixes.map((f: Row) => f.id)).toEqual(['f2'])
    expect(one.json.data.total).toBe(1)
    const notMine = await get('/v1/admin/fixes?project_id=4000000b-0000-4000-8000-000000000000')
    expect(notMine.json.data).toEqual({ fixes: [], total: 0 })
    expect((await get('/v1/admin/fixes?project_id=nope')).status).toBe(400)
    callerIds = [P]
  })

  it('F1 returns the merged PR a closed fix shipped in, so its row says "Shipped in PR #N"', async () => {
    db = makeFakeDb({
      fix_attempts: [
        attempt(1, { pr_state: 'merged', merged_at: '2026-12-03T05:40:09Z', merged_via_pr_number: 1339, merged_via_pr_url: 'https://github.com/o/r/pull/1339' }),
      ],
    })
    const res = await get('/v1/admin/fixes')
    expect(lastColumns).toContain('merged_via_pr_number')
    expect(lastColumns).toContain('merged_via_pr_url')
    expect(res.json.data.fixes[0]).toMatchObject({ merged_via_pr_number: 1339, merged_via_pr_url: 'https://github.com/o/r/pull/1339' })
  })

  it('#89 returns the agent and CI-sync fields the rows render', async () => {
    db = makeFakeDb({
      fix_attempts: [
        attempt(1, {
          cursor_agent_id: 'bc-1',
          cursor_artifacts: [{ kind: 'screenshot', path: 'a.png', mime: 'image/png' }],
          claude_workflow_run_url: 'https://github.com/o/r/actions/runs/1',
          check_run_updated_at: '2026-10-02T00:00:00Z',
        }),
      ],
    })
    const res = await get('/v1/admin/fixes')
    for (const col of ['cursor_agent_id', 'cursor_artifacts', 'claude_workflow_run_url', 'check_run_updated_at']) {
      expect(lastColumns).toContain(col)
    }
    expect(res.json.data.fixes[0]).toMatchObject({
      cursor_agent_id: 'bc-1',
      claude_workflow_run_url: 'https://github.com/o/r/actions/runs/1',
      check_run_updated_at: '2026-10-02T00:00:00Z',
    })
  })

  it('#91 pages with an offset and returns the exact total', async () => {
    db = makeFakeDb({ fix_attempts: Array.from({ length: 75 }, (_, i) => attempt(i)) })
    const first = await get('/v1/admin/fixes?limit=50')
    const second = await get('/v1/admin/fixes?limit=50&offset=50')
    expect(first.json.data.total).toBe(75)
    expect(first.json.data.fixes).toHaveLength(50)
    expect(second.json.data.fixes).toHaveLength(25)
    const ids = new Set([...first.json.data.fixes, ...second.json.data.fixes].map((f: Row) => f.id))
    expect(ids.size).toBe(75)
  })

  it('returns a failure without the colour codes an older worker stored with it', async () => {
    db = makeFakeDb({
      fix_attempts: [attempt(1, { status: 'failed', error: 'mushi work: git push failed: Secret scan... \u001b[32;1mOK\u001b[0m' })],
    })
    const res = await get('/v1/admin/fixes')
    expect(res.json.data.fixes[0].error).toBe('mushi work: git push failed: Secret scan... OK')
  })

  it('links a fix to the Sentry issue its report came from', async () => {
    db = makeFakeDb({ fix_attempts: [attempt(1), attempt(2)] })
    reportRows = new Map([['r1', { id: 'r1', sentry_issue_url: 'https://acme.sentry.io/issues/4501/' }]])
    const res = await get('/v1/admin/fixes')
    const byId = new Map(res.json.data.fixes.map((f: Row) => [f.id, f]))
    expect(byId.get('f1')).toMatchObject({ report_sentry_url: 'https://acme.sentry.io/issues/4501/' })
    expect(byId.get('f2')).toMatchObject({ report_sentry_url: null })
    reportRows = new Map()
  })

  it('carries the latest completed Opus verdict per attempt, ignoring running reviews', async () => {
    db = makeFakeDb({
      fix_attempts: [attempt(1), attempt(2), attempt(3)],
      fix_reviews: [
        { id: 'v1', fix_attempt_id: 'f1', status: 'completed', verdict: 'fix_first', created_at: '2026-10-20T00:00:00Z' },
        { id: 'v2', fix_attempt_id: 'f1', status: 'completed', verdict: 'merge', head_sha: 'abc1234', created_at: '2026-10-21T00:00:00Z' },
        { id: 'v3', fix_attempt_id: 'f1', status: 'running', verdict: null, created_at: '2026-10-22T00:00:00Z' },
        { id: 'v4', fix_attempt_id: 'f2', status: 'completed', verdict: 'hold', created_at: '2026-10-21T00:00:00Z' },
      ],
    })
    const res = await get('/v1/admin/fixes')
    const byId = new Map(res.json.data.fixes.map((f: Row) => [f.id, f]))
    // The commit the verdict is about rides along, so the console can tell a stale "merge".
    expect(byId.get('f1')).toMatchObject({ review_verdict: 'merge', review_head_sha: 'abc1234' })
    expect(byId.get('f2')).toMatchObject({ review_verdict: 'hold', review_head_sha: null })
    expect(byId.get('f3')).toMatchObject({ review_verdict: null, review_head_sha: null })
  })
  // ADR 0112: the row's screens line comes from the newest quality verdict, never an older head's.
  it('carries the newest quality verdict and its screens line; a change off the screens has none', async () => {
    const screens = (label: string, status: string) => [{ id: 'model', status: 'pass', label: 'Model', detail: '' }, { id: 'screens', status, label, detail: '' }]
    db = makeFakeDb({
      fix_attempts: [attempt(1), attempt(2), attempt(3)],
      fix_quality_checks: [
        { fix_attempt_id: 'f1', head_sha: 'old', verdict: 'ship', checks: screens('Screens: 4 pages, none worse', 'pass'), evaluated_at: '2026-12-04T01:00:00Z' },
        { fix_attempt_id: 'f1', head_sha: 'new', verdict: 'hold', checks: screens('Screens: 7 → 5 on /settings (held)', 'fail'), evaluated_at: '2026-12-04T02:00:00Z' },
        { fix_attempt_id: 'f2', head_sha: 'h', verdict: 'ship', checks: screens('Screens: no screen change', 'not_needed'), evaluated_at: '2026-12-04T02:00:00Z' },
      ],
    })
    const res = await get('/v1/admin/fixes')
    const byId = new Map(res.json.data.fixes.map((f: Row) => [f.id, f]))
    expect(byId.get('f1')).toMatchObject({ screens_line: 'Screens: 7 → 5 on /settings (held)', screens_status: 'fail', quality_verdict: 'hold' })
    expect(byId.get('f2')).toMatchObject({ screens_line: null, screens_status: null })
    expect(byId.get('f3')).toMatchObject({ screens_line: null, quality_verdict: null })
  })
})

// MB-007: the newest ask on an open pull request, without its words; a merged fix no longer needs anyone.
it('says what became of "Ask for changes" on an open pull request only', async () => {
  const pr = (n: number, extra: Row) => attempt(n, { pr_url: `https://github.com/o/r/pull/${n}`, merged_at: null, ...extra })
  const ask = (id: string, fix: string, status: string, created_at: string) => ({ id, fix_attempt_id: fix, status, created_at, runner: 'cursor_cloud', model: 'grok-4.7', reason: null, body: 'private words' })
  db = makeFakeDb({
    fix_attempts: [pr(1, { pr_state: 'draft' }), pr(2, { pr_state: 'merged', merged_at: '2026-12-07T00:00:00Z' }), pr(3, { pr_state: 'open' })],
    fix_change_requests: [
      ask('a1', 'f1', 'needs_person', '2026-12-06T00:00:00Z'),
      ask('a2', 'f1', 'completed', '2026-12-07T00:00:00Z'),
      ask('a3', 'f2', 'needs_person', '2026-12-06T00:00:00Z'),
    ],
  })
  const res = await get('/v1/admin/fixes')
  const changes = Object.fromEntries(res.json.data.fixes.map((f: Row) => [f.id, f.changes]))
  expect(changes).toEqual({ f1: { state: 'made', line: 'Cursor (grok-4.7) made the changes a person asked for.' }, f2: null, f3: null })
  expect(JSON.stringify(res.json)).not.toContain('private words')
})
