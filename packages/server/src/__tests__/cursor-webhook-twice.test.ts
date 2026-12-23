/**
 * Cursor sends one finish twice at the same moment. The delivery's id is kept only at the end, so
 * both get past that check; what lets one of them through is the claim on the attempt. The real
 * receiver and the real outcome run here against one database, and both deliveries have read the
 * attempt before either writes to it.
 */
import { createHmac } from 'node:crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const mocks = vi.hoisted(() => ({
  notice: vi.fn(async (..._args: unknown[]) => undefined),
  plugin: vi.fn(async (..._args: unknown[]) => undefined),
  files: vi.fn(async (..._args: unknown[]): Promise<unknown> => null),
}))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('inject deps.db') } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ withSentry: (_name: string, handler: unknown) => handler, reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: mocks.notice }))
vi.mock('../../supabase/functions/_shared/plugins.ts', () => ({ dispatchPluginEventDetached: mocks.plugin }))
vi.mock('../../supabase/functions/_shared/github.ts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../supabase/functions/_shared/github.ts')>()),
  resolveProjectGithubToken: async () => 'fake-token',
  fetchPullRequestFiles: mocks.files,
  fetchPullRequestCommits: async () => null,
}))
;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined }, serve: () => {} }

const { handleCursorWebhook } = await import('../../supabase/functions/cursor-webhook/index.ts')

const PROJECT = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
const REPORT = '0f7f2b1a-1111-4222-8333-444455556666'
const AGENT = 'bc-11111111-2222-5333-8444-555555555555'
const PR = 'https://github.com/acme/shop/pull/12'
const SECRET = 'f'.repeat(64)

let db: FakeDb
const attempt = (over: Row = {}): Row => ({
  id: 'fa-1', project_id: PROJECT, report_id: REPORT, agent: 'cursor_cloud', status: 'running', pr_url: null, pr_state: null, branch_name: 'bugfix/x',
  cursor_agent_id: AGENT, cursor_run_id: null, external_agent_ref: {}, started_at: '2026-12-23T00:00:00Z', created_at: '2026-12-23T00:00:00Z', combined_into: null, ...over,
})

function deliver(payload: Row) {
  const body = JSON.stringify({ id: AGENT, timestamp: new Date().toISOString(), ...payload })
  const signature = `sha256=${createHmac('sha256', SECRET).update(body).digest('hex')}`
  const req = new Request(`https://x.test/cursor-webhook?project=${PROJECT}`, { method: 'POST', headers: { 'X-Webhook-Signature': signature, 'X-Webhook-ID': 'wh-1', 'X-Webhook-Event': 'statusChange' }, body })
  return handleCursorWebhook(req, { db: db as never, secretFor: async () => SECRET }).then(async (r) => ({ status: r.status, ...((await r.json()) as { applied?: boolean; duplicate?: boolean; reason?: string }) }))
}

/** Both deliveries wait at the pull request's files, the last read before the claim. */
function meetAtTheFiles() {
  let arrived = 0
  let open!: () => void
  const both = new Promise<void>((r) => (open = r))
  mocks.files.mockImplementation(async () => {
    if (++arrived === 2) open()
    await both
    return { files: [{ filename: 'src/cart.ts', status: 'modified', additions: 3, deletions: 1, patch: '@@ -1 +1 @@\n-const a = 1\n+const a = 2' }], complete: true }
  })
}

beforeEach(() => {
  mocks.notice.mockClear()
  mocks.plugin.mockClear()
  mocks.files.mockReset()
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})))
  // No unique keys: what the database would refuse a second time shows here as a second row.
  db = makeFakeDb({
    fix_attempts: [attempt()],
    fix_dispatch_jobs: [{ id: 'job-1', fix_attempt_id: 'fa-1', status: 'running' }],
    reports: [{ id: REPORT, project_id: PROJECT, status: 'classified' }],
    fix_events: [], fix_reviews: [], fix_merge_queue: [], model_router_decisions: [], project_repos: [], project_settings: [],
  })
})

describe('the same finish, twice at the same moment', () => {
  const finished = { status: 'FINISHED', target: { prUrl: PR, branchName: 'bugfix/x' }, summary: 'Fixed the cart.' }

  it.each<[string, () => void]>([
    ['the pull request is new', () => {}],
    ['it was attached while the agent worked', () => { Object.assign(db.tables.fix_attempts![0]!, { pr_url: PR, pr_state: 'open' }) }],
    ['an earlier attempt of the bug holds it', () => { db.tables.fix_attempts!.push(attempt({ id: 'fa-0', status: 'completed', pr_url: PR, pr_state: 'open', cursor_agent_id: 'bc-old', created_at: '2026-12-22T00:00:00Z' })) }],
  ])('%s: one record, one notice, one plugin event', async (_case, setUp) => {
    setUp()
    meetAtTheFiles()
    const answers = await Promise.all([deliver(finished), deliver(finished)])
    expect(answers.map((a) => a.status)).toEqual([200, 200])
    expect(answers.map((a) => a.applied).sort()).toEqual([false, true])
    expect(answers.find((a) => !a.applied)!.reason).toBe('already_has_pr')

    expect(db.table('fix_attempts').filter((a) => a.pr_url === PR)).toEqual([expect.objectContaining({ id: 'fa-1', status: 'completed', pr_state: 'open' })])
    expect(db.table('fix_events').map((e) => e.kind)).toEqual(['pr_opened'])
    expect(db.table('fix_reviews')).toHaveLength(1)
    expect(mocks.notice.mock.calls.map((c) => c[3])).toEqual(['fix_pr_opened'])
    expect(mocks.plugin.mock.calls.map((c) => c[2])).toEqual(['fix.proposed'])
    expect(db.table('reports')[0]).toMatchObject({ status: 'fixing', fix_pr_url: PR })

    expect(await deliver(finished)).toMatchObject({ status: 200, duplicate: true })
  })

  it.each<[string, Row]>([
    ['without a pull request', { status: 'FINISHED', summary: 'I looked at the cart.' }],
    ['with an error', { status: 'ERROR', summary: 'The run stopped.' }],
  ])('%s: one record, one notice, one plugin event', async (_case, payload) => {
    // Both read the attempt before either has written to it.
    db.options.readDelayMs = (table) => (table === 'fix_attempts' ? 20 : 0)
    const answers = await Promise.all([deliver(payload), deliver(payload)])
    expect(answers.map((a) => a.applied).sort()).toEqual([false, true])
    expect(answers.find((a) => !a.applied)!.reason).toBe('not_open')
    expect(db.table('fix_attempts')[0]).toMatchObject({ status: 'failed' })
    expect(db.table('fix_events').map((e) => e.kind)).toEqual(['failed'])
    expect(mocks.notice.mock.calls.map((c) => c[3])).toEqual(['fix_failed'])
    expect(mocks.plugin.mock.calls.map((c) => c[2])).toEqual(['fix.failed'])
  })
})
