/**
 * FILE: reporter-inbox-fix-url.test.ts
 * PURPOSE: Plan A2, §I.5. A fixed report in the widget's My reports carries
 *          `fix_url`, the link to the change that fixed it: the fix's own PR
 *          when it merged, else the batch or release PR it shipped through.
 *          Off unless the project turned on reporter_fix_link (default off).
 *          The rest of the privacy rules hold: no PR number, branch, commit or
 *          fix id, and nothing for a report that is not fixed.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const P = '1000000c-0000-4000-8000-000000000000'
const TOKEN = 'rk1_' + 'b'.repeat(64)
const BATCH = 'https://github.com/acme/app/pull/1392'

let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    c.set('projectId', P)
    await next()
  }
  return { apiKeyAuth: pass }
})
vi.mock('../../supabase/functions/_shared/storage.ts', () => ({ getStorageAdapter: async () => ({ signedUrl: async () => null }) }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let app: Hono
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerReporterInboxRoutes } = await import('../../supabase/functions/api/routes/reporter-inbox.ts')
  app = new Hono()
  registerReporterInboxRoutes(app as never, async () => ({ ok: true, tokenHash: TOKEN }))
})

const report = (id: string, status: string, extra: Row = {}): Row => ({
  id,
  project_id: P,
  status,
  reporter_token_hash: TOKEN,
  title: `Report ${id}`,
  created_at: '2026-12-01T00:00:00Z',
  ...extra,
})

const attempt = (id: string, reportId: string, extra: Row = {}): Row => ({
  id,
  project_id: P,
  report_id: reportId,
  pr_number: 1391,
  pr_url: 'https://github.com/acme/app/pull/1391',
  branch: 'mushi/fix-1',
  commit_sha: 'c'.repeat(40),
  shipped_at: new Date(Date.now() - 3_600_000).toISOString(),
  live_at: null,
  ...extra,
})

/** `fixLink`: the project's reporter_fix_link, or 'no-row' for a project with no settings row. */
function seed(fixLink: boolean | 'no-row' = true) {
  db = makeFakeDb({
    reports: [
      report('2b000000-0000-4000-8000-000000000001', 'fixed'),
      report('r-own', 'fixed'),
      report('r-open', 'classified'),
      report('r-bad', 'resolved'),
      report('r-elsewhere', 'fixed'),
    ],
    fix_attempts: [
      // Closed unmerged: the change shipped through the batch PR (§I.5).
      attempt('f1', '2b000000-0000-4000-8000-000000000001', { pr_state: 'closed', merged_at: null, merged_via_pr_number: 1392, merged_via_pr_url: BATCH }),
      attempt('f2', 'r-own', { pr_state: 'merged', merged_at: '2026-12-05T00:00:00Z', merged_via_pr_url: null }),
      // Not fixed yet: never linked, even with a merged PR.
      attempt('f3', 'r-open', { pr_state: 'merged', merged_at: '2026-12-05T00:00:00Z' }),
      // Not a GitHub PR page: dropped.
      attempt('f4', 'r-bad', { pr_url: 'https://evil.example/pull/1', pr_state: 'merged', merged_at: '2026-12-05T00:00:00Z' }),
      // A GitHub PR, but not in a repo this project connected: dropped.
      attempt('f5', 'r-elsewhere', { pr_url: 'https://github.com/someone/else/pull/7', pr_state: 'merged', merged_at: '2026-12-05T00:00:00Z' }),
    ],
    project_repos: [{ id: 'pr1', project_id: P, repo_url: 'https://github.com/Acme/App' }],
    project_settings: fixLink === 'no-row' ? [] : [{ project_id: P, github_repo_url: null, reporter_fix_link: fixLink }],
    reporter_report_follows: [],
    reporter_notifications: [],
  })
}

async function get(path: string) {
  const res = await app.request(path)
  return { status: res.status, json: (await res.json()) as Record<string, any> }
}

describe('GET /v1/reporter/reports: fix_url (plan A2, §I.5)', () => {
  it('links a report closed through another PR to that PR, and a merged fix to its own PR', async () => {
    seed()
    const res = await get('/v1/reporter/reports')
    expect(res.status).toBe(200)
    const byId = new Map((res.json.data.reports as Array<Record<string, unknown>>).map((r) => [r.id, r]))
    expect(byId.get('2b000000-0000-4000-8000-000000000001')!.fix_url).toBe(BATCH)
    expect(byId.get('r-own')!.fix_url).toBe('https://github.com/acme/app/pull/1391')
    expect(byId.get('r-open')!.fix_url).toBeNull()
    expect(byId.get('r-bad')!.fix_url).toBeNull()
    expect(byId.get('r-elsewhere')!.fix_url).toBeNull()
  })

  it('a report a person marked fixed is in the app, not "coming in the next update" (53a50bb4)', async () => {
    const id = '2c000000-0000-4000-8000-000000000001'
    db = makeFakeDb({
      reports: [report(id, 'fixed')], fix_attempts: [], project_repos: [], project_settings: [], reporter_report_follows: [],
      reporter_notifications: [{ id: 'n1', project_id: P, report_id: id, reporter_token_hash: TOKEN, notification_type: 'fixed', status: 'sent', payload: { message: 'm' }, read_at: null, created_at: '2026-12-30T00:59:17Z' }],
    })
    const res = await get('/v1/reporter/reports')
    expect(res.json.data.reports).toMatchObject([{ id, status: 'fixed', fix_rollout: 'live' }])
  })

  it('returns no PR number, branch, commit or fix id', async () => {
    seed()
    const res = await get('/v1/reporter/reports')
    for (const row of res.json.data.reports as Array<Record<string, unknown>>) {
      for (const key of ['pr_number', 'pr_url', 'pr_state', 'branch', 'commit_sha', 'merged_via_pr_number', 'merged_via_pr_url', 'fix_attempt_id', 'severity', 'category']) {
        expect(row).not.toHaveProperty(key)
      }
      expect(JSON.stringify(row)).not.toContain('mushi/fix-1')
    }
  })

  it('no link anywhere while the project has not turned it on (reporter_fix_link, default off)', async () => {
    seed(false)
    const list = await get('/v1/reporter/reports')
    expect(list.status).toBe(200)
    const rows = list.json.data.reports as Array<Record<string, unknown>>
    expect(rows.length).toBe(5)
    for (const row of rows) expect(row.fix_url).toBeNull()
    // The rest of the fix state is unchanged.
    expect(rows.find((r) => r.id === '2b000000-0000-4000-8000-000000000001')!.fix_rollout).toBe('checking')
    const one = await get('/v1/reporter/reports/2b000000-0000-4000-8000-000000000001')
    expect(one.json.data.report.fix_url).toBeNull()
  })

  it('"a few others" means other people, not the same person twice or a machine (2026-12-24)', async () => {
    seed()
    const bucket = async () => ((await get('/v1/reporter/reports')).json.data.reports as Array<Record<string, unknown>>).find((r) => r.id === 'r-open')!.group_bucket
    db.table('report_groups').push({ id: 'g', project_id: P, report_count: 6 })
    for (const r of db.table('reports')) if (r.id === 'r-open' || r.id === 'r-own') r.report_group_id = 'g'
    db.table('reports').push(report('m', 'classified', { report_group_id: 'g', reporter_token_hash: 'code-audit' }))
    expect(await bucket()).toBe('none')
    // The same signed-in person, once on a phone and once on a laptop.
    for (const r of db.table('reports')) if (r.id === 'r-open') r.end_user_id = 'user-1'
    db.table('reports').push(report('laptop', 'classified', { report_group_id: 'g', reporter_token_hash: 'rk1_' + 'e'.repeat(64), end_user_id: 'user-1' }))
    expect(await bucket()).toBe('none')
    db.table('reports').push(report('o', 'classified', { report_group_id: 'g', reporter_token_hash: 'rk1_' + 'd'.repeat(64) }))
    expect(await bucket()).toBe('few')
  })

  it('no link when the project has no settings row', async () => {
    seed('no-row')
    const list = await get('/v1/reporter/reports')
    for (const row of list.json.data.reports as Array<Record<string, unknown>>) expect(row.fix_url).toBeNull()
  })

  it('the single-report read carries the same link', async () => {
    seed()
    const res = await get('/v1/reporter/reports/2b000000-0000-4000-8000-000000000001')
    expect(res.status).toBe(200)
    expect(res.json.data.report.fix_url).toBe(BATCH)
  })
})

// ADR 0139: fix-verifier moves a report an acceptance check or a quiet signal proved to `verified`.
// The reporter confirmed nothing: they still see it fixed with Yes / Not yet, never "You confirmed".
describe('GET /v1/reporter/reports: a report Mushi Mushi confirmed, not the reporter', () => {
  const live = new Date(Date.now() - 48 * 3_600_000).toISOString()
  const auto = { resolution: { kind: 'acceptance', at: live, by: 'fix-verifier' } }
  function seedAuto() {
    db = makeFakeDb({
      reports: [
        report('2a000000-0000-4000-8000-000000000001', 'verified', { custom_metadata: auto, verified_at: null }),
        report('2c000000-0000-4000-8000-000000000001', 'verified', { custom_metadata: auto, verified_at: new Date().toISOString() }),
        report('r-person', 'verified', { custom_metadata: {}, verified_at: new Date().toISOString() }),
      ],
      fix_attempts: ['2a000000-0000-4000-8000-000000000001', '2c000000-0000-4000-8000-000000000001', 'r-person'].map((id, i) => attempt(`fa${i}`, id, { pr_state: 'merged', merged_at: live, live_at: live })),
      project_repos: [],
      project_settings: [],
      reporter_report_follows: [],
      reporter_notifications: [],
    })
  }

  it('reads fixed and live, and can still be confirmed, until the reporter says it works', async () => {
    seedAuto()
    const list = await get('/v1/reporter/reports')
    const byId = new Map((list.json.data.reports as Array<Record<string, unknown>>).map((r) => [r.id, r]))
    expect(byId.get('2a000000-0000-4000-8000-000000000001')).toMatchObject({ status: 'fixed', fix_rollout: 'live' })
    expect(byId.get('2c000000-0000-4000-8000-000000000001')!.status).toBe('verified')
    expect(byId.get('r-person')!.status).toBe('verified')
    for (const row of byId.values()) expect(row).not.toHaveProperty('custom_metadata')
    const one = await get('/v1/reporter/reports/2a000000-0000-4000-8000-000000000001')
    expect(one.json.data.report.status).toBe('fixed')
    expect(one.json.data.can_verify).toBe(true)
    expect((await get('/v1/reporter/reports/2c000000-0000-4000-8000-000000000001')).json.data.can_verify).toBe(false)
  })
})

