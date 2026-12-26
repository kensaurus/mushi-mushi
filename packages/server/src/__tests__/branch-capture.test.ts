/**
 * FILE: packages/server/src/__tests__/branch-capture.test.ts
 * PURPOSE: A fix's branch capture (ADR 0112): which pages a diff touches, the
 *          queued plan (one per fix and head; none without a serve command),
 *          and the claim (only a daemon that takes screens_branch; a test
 *          account only under a grant; a capture no worker took ends).
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/llm-reservations.ts', () => ({
  reserveRunBudget: async () => ({ ok: true }),
  releaseRunBudget: async () => null,
  scorecardReserveUsd: (n: number) => n * 0.02,
}))
vi.mock('../../supabase/functions/_shared/screens-capture-plan.ts', () => ({
  pageVisits: async () => [{ route: '/pricing', visits: 40 }, { route: '/settings', visits: 30 }, { route: '/team', visits: 10 }],
}))

import { phoneAppAddresses, phoneAppFolders } from '../../supabase/functions/_shared/code-routes.ts'
import { pagesForDiff, planPages, readBranchCaptureProgress, routeOfFile, newBranchCaptureProgress, branchCaptureClaimTarget } from '../../supabase/functions/_shared/branch-capture.ts'
import { queueBranchCapture, queuePrBranchCapture, repoOfPrUrl, standingSignInGrant } from '../../supabase/functions/_shared/branch-capture-queue.ts'
import { claimCapture } from '../../supabase/functions/api/routes/work-capture.ts'

const P = '1000000b-0000-4000-8000-000000000001'
const HEAD = 'c'.repeat(40)
const NOW = new Date('2026-12-04T12:00:00Z')
const attempt = { id: 'fix-1', branch: 'mushi/fix-1', pr_url: 'https://github.com/acme/app/pull/7' }

describe('pages a diff touches', () => {
  it('reads Next.js app and pages routes, skips dynamic and private ones', () => {
    expect(routeOfFile('apps/web/app/settings/page.tsx')).toBe('/settings')
    expect(routeOfFile('app/(marketing)/pricing/page.tsx')).toBe('/pricing')
    expect(routeOfFile('app/page.tsx')).toBe('/')
    expect(routeOfFile('src/pages/team/index.tsx')).toBe('/team')
    expect(routeOfFile('app/posts/[id]/page.tsx')).toBeNull()
    expect(routeOfFile('pages/_app.tsx')).toBeNull()
    expect(routeOfFile('pages/api/hello.ts')).toBeNull()
    expect(routeOfFile('src/components/Button.tsx')).toBeNull()
  })

  it('starts with /, then the routes and named pages the diff touches, then the most visited, at most the cap', () => {
    expect(pagesForDiff(['src/components/SettingsPage.tsx', 'app/billing/page.tsx'], ['/pricing', '/settings', '/team'])).toEqual(['/', '/billing', '/settings', '/pricing', '/team'])
    expect(pagesForDiff([], ['/a', '/b', '/c'], 3)).toEqual(['/', '/a', '/b'])
  })
})

const REPO = [
  'apps/web/app/layout.tsx', 'apps/web/app/page.tsx', 'apps/web/app/(site)/pricing/page.tsx', 'apps/web/app/auth/page.tsx', 'apps/web/app/posts/[id]/page.tsx',
  'apps/mobile/app/_layout.tsx', 'apps/mobile/app/(tabs)/_layout.tsx', 'apps/mobile/app/(tabs)/index.tsx', 'apps/mobile/app/(tabs)/budgets.tsx', 'apps/mobile/app/auth/index.tsx',
  'apps/mobile/app/settings/data.tsx', 'apps/mobile/app/bill/[id].tsx', 'apps/mobile/app/+not-found.tsx',
]

const SERVE = 'corepack pnpm --filter @acme/web exec next dev -p {port}'

// 2026-12-24: the visits of a repository's web app and phone app are counted together.
describe('addresses of a phone app in the same repository', () => {
  it('are told by where the route file lives; an address both apps have stays', () => {
    expect(phoneAppFolders(REPO)).toEqual(['apps/mobile'])
    const found = phoneAppAddresses(['/', '/index', '/budgets', '/settings/data', '/bill/7', '/auth', '/pricing', '/posts/3', '/unknown'], REPO, SERVE)
    expect([...found]).toEqual([['/index', 'apps/mobile'], ['/budgets', 'apps/mobile'], ['/settings/data', 'apps/mobile'], ['/bill/7', 'apps/mobile']])
  })
  it('are not guessed: none without a known web page, and none without a phone app', () => {
    expect(phoneAppAddresses(['/budgets'], REPO.filter((f) => f.startsWith('apps/mobile')), SERVE)).toEqual(new Map())
    expect(phoneAppAddresses(['/budgets'], REPO.filter((f) => f.startsWith('apps/web')), SERVE)).toEqual(new Map())
  })
  it('are not told where another web app is served, or may be: a Vite app beside an Expo app and a small Next.js docs site', () => {
    const docs = ['docs/app/layout.tsx', 'docs/app/page.tsx', 'docs/app/guide/page.tsx', 'docs/next.config.mjs']
    const phone = REPO.filter((f) => f.startsWith('apps/mobile'))
    const none = (files: string[], serve: string) => expect(phoneAppAddresses(['/budgets', '/settings/data'], files, serve), serve).toEqual(new Map())
    const vite = [...phone, ...docs, 'apps/shop/vite.config.ts', 'apps/shop/src/main.tsx']
    for (const serve of ['pnpm --filter @acme/shop dev --port {port}', 'npm run dev -- --port {port}', 'pnpm --filter docs dev']) none(vite, serve)
    none([...phone, ...docs, 'web/src/app/app.config.ts'], 'pnpm --filter docs dev')
    // No config file says so (it is not indexed): the serve command names another folder, another tool, or none.
    for (const serve of ['pnpm --filter shop dev', 'cd apps/shop && npm run dev', 'npx vite --port {port}', 'npx ng serve', 'npm run dev', 'npx expo start --web']) none([...phone, ...docs], serve)
    // Two Next.js apps: only the served one's pages count.
    expect([...phoneAppAddresses(['/guide', '/budgets', '/pricing'], [...REPO, ...docs, 'apps/mobile/app/guide.tsx'], SERVE).keys()]).toEqual(['/guide', '/budgets'])
  })
  it('are told for a web app at the root, and a tool\'s own config is no other web app', () => {
    const root = [...REPO.map((f) => f.replace('apps/web/', '')), '.ladle/vite.config.mjs', 'next.config.ts', 'vitest.config.ts', 'apps/mobile/app.config.ts']
    expect([...phoneAppAddresses(['/budgets', '/pricing'], root, 'npm run dev:screens -- --port {port}')]).toEqual([['/budgets', 'apps/mobile']])
    expect(phoneAppAddresses(['/budgets'], root, 'npm run dev --prefix tools')).toEqual(new Map())
  })
  it('leave their places to pages of the web app, and are counted only when they would have been opened', () => {
    const phone = new Map([['/budgets', 'apps/mobile'], ['/index', 'apps/mobile'], ['/late', 'apps/mobile']])
    expect(planPages(['apps/web/lib/a.ts'], ['/budgets', '/index', '/pricing', '/auth', '/late'], phone, 4)).toEqual({
      paths: ['/', '/pricing', '/auth'],
      leftOut: { app: 'apps/mobile', paths: ['/budgets', '/index'], changed: false },
    })
    expect(planPages(['apps/mobile/app/(tabs)/budgets.tsx'], ['/budgets'], phone).leftOut).toMatchObject({ changed: true })
    expect(planPages([], ['/pricing'], phone)).toEqual({ paths: ['/', '/pricing'], leftOut: null })
  })
  it('a page that the change adds to the web app is taken, although only the phone app had that address', () => {
    const plan = planPages(['apps/web/app/budgets/page.tsx'], ['/budgets', '/pricing'], new Map([['/budgets', 'apps/mobile']]))
    expect(plan).toEqual({ paths: ['/', '/budgets', '/pricing'], leftOut: null })
  })
})

describe('the queued plan', () => {
  it('reads a well-formed plan and refuses a malformed one (never claimed)', () => {
    const p = newBranchCaptureProgress({ subject: { fixAttemptId: 'fix-1' }, headSha: HEAD, baseRef: null, repo: 'acme/app', branch: 'b', paths: ['/', '/settings'], serveCommand: 'npm run dev -- --port {port}', signIn: null })
    expect(readBranchCaptureProgress(p)).toMatchObject({ head_sha: HEAD, pages: [{ path: '/' }, { path: '/settings' }] })
    expect(readBranchCaptureProgress({ ...p, head_sha: 'nope' })).toBeNull()
    expect(readBranchCaptureProgress({ ...p, repo: 'acme/app; rm -rf' })).toBeNull()
    expect(readBranchCaptureProgress({ ...p, serve_command: '' })).toBeNull()
    expect(readBranchCaptureProgress({ ...p, kind: 'worker_capture' })).toBeNull()
    expect(branchCaptureClaimTarget({ local_run_id: 'r1' }, p, null)).toMatchObject({ runId: 'r1', platform: 'branch', repo: 'acme/app', headSha: HEAD, serveCommand: 'npm run dev -- --port {port}', account: null })
  })

  it("a pull request's Mushi check is a subject too (ADR 0116): exactly one subject, never both or none", () => {
    const pr = newBranchCaptureProgress({ subject: { prCheckId: 'chk-1' }, headSha: HEAD, baseRef: 'main', repo: 'acme/app', branch: 'feature', paths: ['/'], serveCommand: 'npm run dev', signIn: null })
    expect(pr).toMatchObject({ fix_attempt_id: null, pr_check_id: 'chk-1' })
    expect(readBranchCaptureProgress(pr)).toMatchObject({ fix_attempt_id: null, pr_check_id: 'chk-1', head_sha: HEAD })
    expect(readBranchCaptureProgress({ ...pr, fix_attempt_id: 'fix-1' })).toBeNull()
    expect(readBranchCaptureProgress({ ...pr, pr_check_id: null })).toBeNull()
    // A plan written before ADR 0116 has no pr_check_id: still a fix's capture.
    const { pr_check_id: _drop, ...old } = newBranchCaptureProgress({ subject: { fixAttemptId: 'fix-1' }, headSha: HEAD, baseRef: null, repo: 'acme/app', branch: 'b', paths: ['/'], serveCommand: 'npm run dev', signIn: null })
    expect(readBranchCaptureProgress(old)).toMatchObject({ fix_attempt_id: 'fix-1', pr_check_id: null })
  })

  it('a standing grant counts only while it lasts; a PR address names the repo', () => {
    expect(standingSignInGrant({ screens_signin_grant_until: '2026-12-10T00:00:00Z', screens_signin_grant_by: 'u1' }, NOW)).toEqual({ by: 'u1', until: '2026-12-10T00:00:00Z' })
    expect(standingSignInGrant({ screens_signin_grant_until: '2026-12-01T00:00:00Z', screens_signin_grant_by: 'u1' }, NOW)).toBeNull()
    expect(repoOfPrUrl('https://github.com/acme/app/pull/7')).toBe('acme/app')
    expect(repoOfPrUrl('https://gitlab.com/acme/app/pull/7')).toBeNull()
  })
})

describe('queueBranchCapture', () => {
  let db: FakeDb
  beforeEach(() => {
    db = makeFakeDb({ project_settings: [{ project_id: P, screens_serve_command: 'npm run dev -- --port {port}', screens_signin_grant_until: null, screens_signin_grant_by: null, ux_scorecard_viewport: null }], ux_runs: [] }, { autoId: true })
  })
  const queue = (over: Record<string, unknown> = {}) =>
    queueBranchCapture(db as never, { projectId: P, attempt, headSha: HEAD, baseRef: null, files: ['app/settings/page.tsx'], requestedBy: null, now: NOW, ...over })

  it('queues one capture per fix and head, signed out without a grant', async () => {
    const r = await queue()
    expect(r).toMatchObject({ ok: true, created: true })
    const row = db.table('ux_runs')[0]!
    expect(row).toMatchObject({ kind: 'scorecard', status: 'queued', commit_sha: HEAD, branch: 'mushi/fix-1', account_granted_by: null })
    expect(row.current_progress).toMatchObject({ kind: 'branch_capture', fix_attempt_id: 'fix-1', head_sha: HEAD, repo: 'acme/app', sign_in: null })
    expect((row.current_progress as { pages: Array<{ path: string }> }).pages.map((p) => p.path)).toEqual(['/', '/settings', '/pricing', '/team'])
    expect(await queue()).toMatchObject({ ok: true, created: false })
    expect(db.table('ux_runs')).toHaveLength(1)
  })

  it("leaves out the phone app's screens, and keeps which ones for the check", async () => {
    db = makeFakeDb({
      project_settings: db.table('project_settings'),
      ux_runs: [],
      project_codebase_files: ['web/app/page.tsx', 'web/app/pricing/page.tsx', 'web/app/settings/page.tsx', 'phone/app/_layout.tsx', 'phone/app/team.tsx', 'phone/app/settings.tsx'].map((file_path) => ({ project_id: P, file_path, tombstoned_at: null })),
    }, { autoId: true })
    db.table('project_settings')[0]!.screens_serve_command = 'npm --prefix web run dev -- --port {port}'
    await queue({ files: ['web/lib/a.ts'] })
    const plan = () => db.table('ux_runs').at(-1)!.current_progress as { pages: Array<{ path: string }>; left_out?: unknown }
    expect(plan().pages.map((p) => p.path)).toEqual(['/', '/pricing', '/settings'])
    expect(plan().left_out).toEqual({ app: 'phone', paths: ['/team'], changed: false })
    // Another web app is in the repository, and its routes are not in its file paths.
    db.table('project_codebase_files').push({ project_id: P, file_path: 'shop/vite.config.ts', tombstoned_at: null })
    await queue({ files: ['web/lib/a.ts'], again: true })
    expect(plan().pages.map((p) => p.path)).toContain('/team')
    expect(plan().left_out).toBeUndefined()
    db.table('project_codebase_files').pop()
    // The phone app itself is what is served.
    db.table('project_settings')[0]!.screens_serve_command = 'npx expo start --web --port {port}'
    await queue({ files: ['web/lib/a.ts'], again: true })
    expect(plan().pages.map((p) => p.path)).toContain('/team')
    expect(plan().left_out).toBeUndefined()
  })

  it('no serve command: no run, and the reason names the setting', async () => {
    db.table('project_settings')[0]!.screens_serve_command = null
    const r = await queue()
    expect(r).toMatchObject({ ok: false, code: 'NO_SERVE_COMMAND' })
    expect((r as { message: string }).message).toContain('Fixes → Quality gate')
    expect(db.table('ux_runs')).toHaveLength(0)
  })

  it('signs in under the standing grant or a pressed Score; a fix with no PR has nothing to score', async () => {
    db.table('project_settings')[0]!.screens_signin_grant_until = '2026-12-20T00:00:00Z'
    db.table('project_settings')[0]!.screens_signin_grant_by = 'owner-1'
    await queue()
    expect(db.table('ux_runs')[0]!.current_progress).toMatchObject({ sign_in: 'standing' })
    await queue({ again: true, pressedBy: 'person-1' })
    expect(db.table('ux_runs')[1]).toMatchObject({ account_granted_by: 'person-1', current_progress: { sign_in: 'pressed' } })
    expect(await queue({ attempt: { ...attempt, pr_url: null } })).toMatchObject({ ok: false, code: 'NO_REPO' })
  })
})

describe('queuePrBranchCapture (ADR 0116)', () => {
  let db: FakeDb
  beforeEach(() => {
    db = makeFakeDb({ project_settings: [{ project_id: P, screens_serve_command: 'npm run dev -- --port {port}', screens_signin_grant_until: null, screens_signin_grant_by: null, ux_scorecard_viewport: null }], ux_runs: [] }, { autoId: true })
  })
  const queue = (over: Record<string, unknown> = {}) =>
    queuePrBranchCapture(db as never, { projectId: P, prCheckId: 'chk-1', repo: 'acme/app', branch: 'feature', headSha: HEAD, baseRef: 'main', files: ['app/settings/page.tsx'], requestedBy: null, now: NOW, ...over })

  it("queues a pull request's capture by its check, and reuses it for the same head", async () => {
    expect(await queue()).toMatchObject({ ok: true, created: true })
    const row = db.table('ux_runs')[0]!
    expect(row).toMatchObject({ device: 'Pull request (base and head)', branch: 'feature' })
    expect(row.current_progress).toMatchObject({ kind: 'branch_capture', fix_attempt_id: null, pr_check_id: 'chk-1', head_sha: HEAD, base_ref: 'main' })
    expect(await queue()).toMatchObject({ ok: true, created: false, uxRunId: row.id })
  })

  it('Check again (retryFailed) never reuses a capture that failed; the webhook path does', async () => {
    await queue()
    db.table('ux_runs')[0]!.status = 'failed'
    expect(await queue()).toMatchObject({ ok: true, created: false })
    expect(await queue({ retryFailed: true })).toMatchObject({ ok: true, created: true })
    expect(db.table('ux_runs')).toHaveLength(2)
  })

  it("a capture that failed on the worker's computer runs again by itself after half an hour, three times at most", async () => {
    db = makeFakeDb({ project_settings: db.table('project_settings'), ux_runs: [], work_claims: [] }, { autoId: true })
    const fail = (kind: string, at: string) => {
      const row = db.table('ux_runs').at(-1)!
      Object.assign(row, { status: 'failed', finished_at: at, started_at: at })
      db.table('work_claims').push({ id: `c-${at}`, ux_run_id: row.id, failure_kind: kind, claimed_at: at })
    }
    const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString()
    await queue()
    fail('code', ago(90))
    expect(await queue()).toMatchObject({ created: false })
    db.table('work_claims')[0]!.failure_kind = 'infra'
    expect(await queue()).toMatchObject({ created: true })
    fail('infra', ago(10))
    expect(await queue()).toMatchObject({ created: false })
    db.table('ux_runs').at(-1)!.finished_at = ago(31)
    expect(await queue()).toMatchObject({ created: true })
    fail('infra', ago(5))
    db.table('ux_runs').at(-1)!.finished_at = ago(31)
    expect(await queue()).toMatchObject({ created: false })
    expect(db.table('ux_runs')).toHaveLength(3)
  })
})

describe('claiming a branch capture', () => {
  let db: FakeDb
  const queued = (over: Record<string, unknown> = {}) => ({
    id: 'run-1',
    project_id: P,
    local_run_id: '20261204-120000-aaaa',
    kind: 'scorecard',
    status: 'queued',
    started_at: '2026-12-04T11:30:00Z',
    error: null,
    claim_id: null,
    account_granted_by: null,
    account_grant_until: null,
    current_progress: newBranchCaptureProgress({ subject: { fixAttemptId: 'fix-1' }, headSha: HEAD, baseRef: 'main', repo: 'acme/app', branch: 'b', paths: ['/'], serveCommand: 'npm run dev', signIn: 'standing' }),
    ...over,
  })
  const lane = { id: 'lane-1', project_id: P }
  const host = (takes: string[] | null) => ({ id: 'host-1', hostname: 'box', owner_user_id: 'owner-1', takes })
  const account = vi.fn(async () => ({ account: { email: 't@x.dev', password: 'pw', name: 'Test' }, refs: ['ref-1'], note: null }))
  beforeEach(() => {
    account.mockClear()
    db = makeFakeDb({
      ux_runs: [queued()],
      work_claims: [],
      project_settings: [{ project_id: P, screens_signin_grant_by: 'owner-1', screens_signin_grant_until: '2026-12-20T00:00:00Z' }],
    }, { autoId: true })
  })
  const claim = (takes: string[] | null) => claimCapture(db as never, lane, host(takes), NOW, '2026-12-04T12:30:00Z', { apkUrl: async () => null, account })

  it('is offered only to a daemon that takes screens_branch', async () => {
    expect(await claim(['screens_web'])).toBeNull()
    expect(await claim(null)).toBeNull()
    expect(db.table('ux_runs')[0]).toMatchObject({ status: 'queued' })
  })

  it('a daemon that serves branches gets the target, signed in under the standing grant on the owner\'s computer', async () => {
    const r = await claim(['screens_branch'])
    expect(r?.target).toMatchObject({ platform: 'branch', repo: 'acme/app', headSha: HEAD, baseRef: 'main', serveCommand: 'npm run dev', account: { email: 't@x.dev' } })
    expect(account).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ account_granted_by: 'owner-1' }), { owner_user_id: 'owner-1' }, NOW)
    expect(db.table('ux_runs')[0]).toMatchObject({ status: 'running' })
  })

  it('a revoked grant signs out, and a capture no worker took in 3 hours ends', async () => {
    db.table('project_settings')[0]!.screens_signin_grant_until = '2026-12-01T00:00:00Z'
    const r = await claim(['screens_branch'])
    expect(r?.target).toMatchObject({ account: null })
    expect(account).not.toHaveBeenCalled()
    db = makeFakeDb({ ux_runs: [queued({ started_at: '2026-12-04T08:00:00Z' })], work_claims: [], project_settings: [] }, { autoId: true })
    expect(await claim(['screens_branch'])).toBeNull()
    expect(db.table('ux_runs')[0]).toMatchObject({ status: 'failed' })
  })
})
