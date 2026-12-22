/**
 * FILE: screens-capture.test.ts
 * PURPOSE: Screens captures a computer of the person's takes (ADR 0079): the
 *          plan of pages, the build-ready body, when a queued capture gives
 *          up, what the run says when the claim ends, the card's one line,
 *          and POST /v1/ux/captures/build-ready, which trusts only what
 *          Mushi's own GitHub access says about the build.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import {
  CAPTURE_MAX_PAGES,
  captureBudgetPages,
  captureClaimTarget,
  capturePagePlan,
  captureScreensKnown,
  captureRunnerLine, captureRunnerUpdate,
  captureBuildFailure,
  captureBuildReady,
  captureTakeFor,
  cliCanCapture,
  newWebCaptureProgress,
  newWorkerCaptureProgress,
  parseBuildReady,
  queuedCaptureExpiry,
  readWorkerCaptureProgress,
  uxRunAfterCaptureClaim,
  webCaptureClaimTarget,
  webCaptureRunnerLine,
  webCaptureUrl,
  workerCaptureView,
} from '../../supabase/functions/_shared/screens-capture-queue.ts'

const P = '1a000000-0000-4000-8000-000000000000'
const RUN = '20261201-100000-ab12'
const NOW = new Date('2026-12-01T10:00:00Z')

// g17 (hhtp 2026-12-05): no visits, so the budget held for 1 screen; the link walk took 25.
describe("a capture's budget", () => {
  it('holds for the screens the last capture took when that is more than the plan, at most the cap', () => {
    expect(captureBudgetPages(1, 25)).toBe(25)
    expect(captureBudgetPages(8, 3)).toBe(8)
    expect(captureBudgetPages(1, null)).toBe(1)
    expect(captureBudgetPages(1, 400)).toBe(CAPTURE_MAX_PAGES)
    expect(captureBudgetPages(0, Number.NaN)).toBe(1)
  })
})

describe('the plan of pages', () => {
  it('takes the launch screen, then the most visited routes once each, never a template route', () => {
    const plan = capturePagePlan([
      { route: '/learn', visits: 5 },
      { route: '/learn/', visits: 2 },
      { route: '/settings?tab=2', visits: 3 },
      { route: '/item/:id', visits: 50 },
      { route: '/post/[slug]', visits: 50 },
      { route: '/', visits: 40 },
      { route: 'https://evil.example/x', visits: 9 },
      { route: '/zero', visits: 0 },
    ])
    expect(plan.map((p) => [p.key, p.path])).toEqual([['/', null], ['/learn', '/learn'], ['/settings', '/settings']])
    expect(plan[2]!.label).toBe('Settings')
  })

  it("drops the web build's base path the app's WebView does not use, and stops at the cap", () => {
    expect(capturePagePlan([{ route: '/glot-it/learn/thai-tones', visits: 2 }, { route: '/glot-it', visits: 9 }], { webBasePath: '/glot-it/' }).map((p) => p.key)).toEqual(['/', '/learn/thai-tones'])
    const many = Array.from({ length: 40 }, (_, i) => ({ route: `/p${i}`, visits: 100 - i }))
    expect(capturePagePlan(many)).toHaveLength(CAPTURE_MAX_PAGES)
    expect(capturePagePlan([])).toEqual([{ key: '/', path: null, label: 'Launch screen' }])
  })

  it('knows every screen it could have taken, past the cap: the "M" of "N of M screens" (R4)', () => {
    const many = Array.from({ length: 40 }, (_, i) => ({ route: `/p${i}`, visits: 100 - i }))
    expect(captureScreensKnown(many)).toBe(41)
    expect(captureScreensKnown([])).toBe(1)
    expect(captureScreensKnown([{ route: '/glot-it/learn', visits: 2 }, { route: '/learn', visits: 1 }], { webBasePath: '/glot-it' })).toBe(2)
    expect(readWorkerCaptureProgress(newWorkerCaptureProgress({ pages: capturePagePlan(many), repo: 'acme/shop', hostname: 'k', known: 41 }))!.known).toBe(41)
  })
})

describe('build ready', () => {
  it('takes the run id, the workflow run and the app id, and refuses anything else', () => {
    expect(parseBuildReady({ runId: RUN, githubRunId: '12345', artifact: 'mushi-debug-apk', appId: 'com.example.app' })).toEqual({ ok: true, value: { runId: RUN, githubRunId: 12345, appId: 'com.example.app' } })
    expect(parseBuildReady({ runId: '', githubRunId: 7, appId: 'com.example.app' })).toMatchObject({ ok: true, value: { runId: null } })
    expect(parseBuildReady({ runId: 'x; rm', githubRunId: 7, appId: 'com.example.app' }).ok).toBe(false)
    expect(parseBuildReady({ githubRunId: 7, artifact: 'other', appId: 'com.example.app' }).ok).toBe(false)
    expect(parseBuildReady({ githubRunId: 7, appId: 'not an id' }).ok).toBe(false)
    expect(parseBuildReady({ githubRunId: -1, appId: 'com.example.app' }).ok).toBe(false)
    expect(parseBuildReady({ githubRunId: 7, appId: 'com.example.app', apkUrl: 'https://x' }).ok).toBe(false)
  })
})

describe('a queued capture', () => {
  const p = newWorkerCaptureProgress({ pages: capturePagePlan([]), repo: 'acme/shop', hostname: 'k' })
  const ready = { ...p, appId: 'com.example.app', githubRunId: 9, artifactId: 77, buildReadyAt: '2026-12-01T09:30:00Z' }

  it('gives the build 90 minutes and a ready build 3 hours, each with its own reason', () => {
    expect(queuedCaptureExpiry(p, '2026-12-01T09:00:00Z', NOW)).toBeNull()
    expect(queuedCaptureExpiry(p, '2026-12-01T08:00:00Z', NOW)).toContain('not built within 90 minutes')
    expect(queuedCaptureExpiry(ready, '2026-12-01T05:00:00Z', NOW)).toBeNull()
    expect(queuedCaptureExpiry({ ...ready, buildReadyAt: '2026-12-01T06:00:00Z' }, '2026-12-01T05:00:00Z', NOW)).toContain('Your computer k did not take the capture')
  })

  it('reads back only a worker capture, and carries the app id, the address and the pages in its claim', () => {
    expect(readWorkerCaptureProgress({ kind: 'site_check', pages: [] })).toBeNull()
    expect(readWorkerCaptureProgress({ ...ready, repo: 'not a repo' })).toBeNull()
    expect(readWorkerCaptureProgress(ready)).toEqual(ready)
    expect(captureClaimTarget({ local_run_id: RUN }, ready, 'https://blob.example/apk.zip')).toEqual({ runId: RUN, platform: 'android', appId: 'com.example.app', apkUrl: 'https://blob.example/apk.zip', pages: p.pages })
  })

  it('says how the run ended when the claim ends, and leaves a closed run alone', () => {
    expect(uxRunAfterCaptureClaim('ran', null, 'done')).toBeNull()
    expect(uxRunAfterCaptureClaim('failed', 'adb: device offline', 'running')).toEqual({ status: 'failed', error: 'adb: device offline' })
    expect(uxRunAfterCaptureClaim('lease_expired', null, 'running')).toMatchObject({ status: 'failed', error: expect.stringContaining('stopped answering') })
    expect(uxRunAfterCaptureClaim('skipped', 'The emulator is busy.', 'running')).toEqual({ status: 'stopped', error: 'The emulator is busy.' })
    expect(uxRunAfterCaptureClaim('ran', null, 'running')).toMatchObject({ status: 'failed' })
  })

  it('shows the card where the capture is', () => {
    const row = (status: string, prog: unknown, error: string | null = null) => ({ local_run_id: RUN, status, started_at: '2026-12-01T09:00:00Z', error, current_progress: prog })
    expect(workerCaptureView(row('queued', p))?.step).toBe('building')
    expect(workerCaptureView(row('queued', ready))?.step).toBe('waiting')
    expect(workerCaptureView(row('running', ready))?.step).toBe('capturing')
    expect(workerCaptureView(row('failed', ready, 'adb died'))).toMatchObject({ step: 'failed', why: 'adb died' })
    expect(workerCaptureView(row('done', { kind: 'site_check' }))).toBeNull()
  })
})

describe("the card's line about the computer", () => {
  const r = (state: 'ready' | 'busy' | 'none' | 'offline' | 'paused' | 'outdated') => ({ state, hostname: state === 'none' ? null : 'k', lastSeenAt: null })
  it('says where captures run, or the one thing missing', () => {
    expect(captureRunnerLine(r('ready'), '0.44.0')).toBe('Captures run on your computer k.')
    expect(captureRunnerLine(r('outdated'), '0.44.0')).toBe("Your worker k needs Android Studio's emulator. Install it, then restart the worker.")
    expect(captureRunnerLine(r('outdated'), '0.43.1')).toBe('The Mushi Mushi CLI on k is too old to take captures. Update it there.')
    // The console draws the update command under that line, for the machine's platform (worker-update.ts).
    expect(captureRunnerUpdate({ ...r('outdated'), platform: 'wsl2' }, '0.43.1')).toEqual({ platform: 'wsl2' })
    expect(captureRunnerUpdate(r('outdated'), '0.43.1')).toEqual({ platform: null })
    expect(captureRunnerUpdate(r('outdated'), '0.44.0')).toBeNull()
    expect(captureRunnerUpdate(r('ready'), '0.43.1')).toBeNull()
    expect(captureRunnerLine(r('none'), null)).toContain('No worker for this app')
    expect(captureRunnerLine(r('offline'), null)).toContain('is not online')
    expect(cliCanCapture('0.44.0')).toBe(true)
    expect(cliCanCapture('1.0.0')).toBe(true)
    expect(cliCanCapture('0.43.9')).toBe(false)
    expect(cliCanCapture(null)).toBe(false)
  })
})

// ── POST /v1/ux/captures/build-ready ────────────────────────────────────────

const state = vi.hoisted(() => ({ db: null as unknown, token: 'tok' as string | null, run: { path: '.github/workflows/mushi-screens.yml', repo: 'acme/shop' }, artifacts: [{ id: 77, name: 'mushi-debug-apk', expired: false }] as unknown[] }))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => undefined }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  parseGithubRepoUrl: (u: string | null) => (u ? { owner: 'acme', repo: 'shop' } : null),
  resolveProjectGithubToken: async () => state.token,
  mintInstallationAccess: async () => {
    if (!state.token) throw new Error('mint failed')
    return { token: state.token, permissions: {} }
  },
}))
vi.mock('../../supabase/functions/_shared/llm-reservations.ts', () => ({
  reserveRunBudget: async () => ({ ok: true, reservationId: 'res1', reservedUsd: 0.5 }),
  releaseRunBudget: async () => 0,
  scorecardReserveUsd: () => 0.5,
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  dbError: (c: { json: (b: unknown, s: number) => unknown }, err: { message?: string } | null) => c.json({ ok: false, error: { code: 'DB_ERROR', message: err?.message ?? 'db' } }, 500),
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) => c.json({ ok: false, error: { code, message } }, status),
  callerCanAccessProject: async () => ({ allowed: true, role: 'admin' }),
}))

let routes: typeof import('../../supabase/functions/api/routes/ux-capture-build.ts')
beforeAll(async () => {
  routes = await import('../../supabase/functions/api/routes/ux-capture-build.ts')
})

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } }

function setup(seed: Record<string, Array<Record<string, unknown>>> = {}, worker = true): { db: FakeDb; call: (b: unknown) => Promise<Res> } {
  const seen = new Date(Date.now() - 30_000).toISOString()
  const db = makeFakeDb(
    {
      project_repos: [{ project_id: P, repo_url: 'https://github.com/acme/shop', role: 'mobile', is_primary: true, default_branch: 'main', github_app_installation_id: 1 }],
      project_settings: [{ project_id: P, github_repo_url: null }],
      ux_runs: [],
      work_lanes: worker ? [{ id: 'l1', host_id: 'h1', project_id: P, mode: 'fix', paused: false, drain: false, stop_at: null, concurrency: 1 }] : [],
      work_hosts: worker ? [{ id: 'h1', hostname: 'k', last_heartbeat_at: seen, revoked_at: null, takes: ['screens_capture'], mushi_version: '0.44.0' }] : [],
      work_claims: [],
      ...seed,
    },
    { autoId: true },
  )
  state.db = db
  let handler: ((c: unknown) => Promise<unknown>) | null = null
  routes.registerUxCaptureBuildRoutes({ post: (_p: string, ...h: Array<(c: unknown) => Promise<unknown>>) => (handler = h[h.length - 1]!) } as never)
  const call = async (b: unknown) => {
    const vars: Record<string, unknown> = { userId: 'u1', authMethod: 'apiKey', projectId: P }
    const c = { req: { json: async () => b, header: () => undefined }, get: (k: string) => vars[k], json: (x: unknown, status = 200) => ({ body: x, status }) }
    return (await handler!(c)) as Res
  }
  return { db, call }
}

const queuedRow = (over: Record<string, unknown> = {}) => ({
  id: 'run1',
  project_id: P,
  local_run_id: RUN,
  kind: 'scorecard',
  platform: 'android',
  status: 'queued',
  started_at: new Date(Date.now() - 600_000).toISOString(),
  error: null,
  claim_id: null,
  current_progress: newWorkerCaptureProgress({ pages: capturePagePlan([]), repo: 'acme/shop', hostname: 'k' }),
  ...over,
})

beforeEach(() => {
  state.token = 'tok'
  state.run = { path: '.github/workflows/mushi-screens.yml', repo: 'acme/shop' }
  state.artifacts = [{ id: 77, name: 'mushi-debug-apk', expired: false }]
  globalThis.fetch = (async (url: string) => {
    const u = String(url)
    if (/\/actions\/runs\/\d+$/.test(u)) return new Response(JSON.stringify({ path: state.run.path, repository: { full_name: state.run.repo } }), { status: 200 })
    if (/\/actions\/runs\/\d+\/artifacts/.test(u)) return new Response(JSON.stringify({ artifacts: state.artifacts }), { status: 200 })
    return new Response('{}', { status: 404 })
  }) as typeof fetch
})

describe("a website's signed-in pages (ADR 0110)", () => {
  const pages = [{ key: '/', path: null, label: 'Start page' }, { key: '/settings', path: '/settings', label: 'Settings' }]
  const web = () => newWebCaptureProgress({ pages, url: 'https://app.example.com/', viewport: { width: 1440, height: 900 }, hostname: 'k', known: 9 })

  it('reads back as a web capture, ready when queued, for a daemon that takes screens_web', () => {
    const p = readWorkerCaptureProgress(JSON.parse(JSON.stringify(web())))!
    expect(p).toMatchObject({ platform: 'web', url: 'https://app.example.com/', viewport: { width: 1440, height: 900 }, repo: null, appId: null, known: 9 })
    expect(captureBuildReady(p)).toBe(true)
    expect(captureTakeFor(p)).toBe('screens_web')
  })

  it('a phone capture queued before ADR 0110 names no platform and is still a phone capture', () => {
    const old = { ...newWorkerCaptureProgress({ pages, repo: 'acme/shop', hostname: 'k' }) } as Record<string, unknown>
    delete old.platform
    delete old.url
    delete old.viewport
    const p = readWorkerCaptureProgress(old)!
    expect(p.platform).toBe('android')
    expect(captureTakeFor(p)).toBe('screens_capture')
    expect(captureBuildReady(p)).toBe(false)
  })

  it('refuses a web capture without a usable address or size, and an unknown platform', () => {
    expect(readWorkerCaptureProgress({ ...web(), url: 'http://app.example.com/' })).toBeNull()
    expect(readWorkerCaptureProgress({ ...web(), viewport: { width: 10, height: 900 } })).toBeNull()
    expect(readWorkerCaptureProgress({ ...web(), platform: 'ios' })).toBeNull()
  })

  it('opens https addresses, or http on this computer, never one with sign-in details in it', () => {
    expect(webCaptureUrl('https://app.example.com/admin?x=1#y')).toBe('https://app.example.com/admin')
    expect(webCaptureUrl('http://localhost:5173')).toBe('http://localhost:5173/')
    expect(webCaptureUrl('http://app.example.com')).toBeNull()
    expect(webCaptureUrl('https://me:secret@app.example.com')).toBeNull()
    expect(webCaptureUrl('ftp://app.example.com')).toBeNull()
  })

  it('the claim gives every page an address to open, and the account it was given', () => {
    const t = webCaptureClaimTarget({ local_run_id: '20261204-080000-ab12' }, web(), null)
    expect(t).toEqual({ runId: '20261204-080000-ab12', platform: 'web', url: 'https://app.example.com/', viewport: { width: 1440, height: 900 }, pages: [{ key: '/', path: '/', label: 'Start page' }, { key: '/settings', path: '/settings', label: 'Settings' }], account: null })
  })

  it('a check no computer took in 3 hours says to press Check signed-in pages again', () => {
    const p = web()
    expect(queuedCaptureExpiry(p, '2026-12-04T05:00:00Z', new Date('2026-12-04T07:00:00Z'))).toBeNull()
    expect(queuedCaptureExpiry(p, '2026-12-04T03:00:00Z', new Date('2026-12-04T07:00:00Z'))).toContain('Check signed-in pages again')
  })

  it("the card's line never mentions Android Studio", () => {
    for (const state of ['ready', 'busy', 'none', 'offline', 'paused', 'outdated'] as const) {
      expect(webCaptureRunnerLine({ state, hostname: 'k', lastSeenAt: null })).not.toMatch(/Android|emulator/)
    }
    expect(webCaptureRunnerLine({ state: 'outdated', hostname: 'k', lastSeenAt: null })).toBe('The Mushi Mushi CLI on k is too old to open the pages. Update it there.')
    expect(captureRunnerUpdate({ state: 'outdated', hostname: 'k', lastSeenAt: null, platform: 'linux' }, null, true)).toEqual({ platform: 'linux' })
  })
})

describe('a build that failed on GitHub ends its capture at once (re-capture 2026-12-04)', () => {
  const building = newWorkerCaptureProgress({ pages: capturePagePlan([]), repo: 'acme/shop', hostname: 'k' })
  const capture = { status: 'queued', started_at: '2026-12-04T10:56:03Z' }
  const failed = { event: 'repository_dispatch', status: 'completed', conclusion: 'failure', createdAt: '2026-12-04T10:56:06Z' }

  it('names the failed step, instead of waiting 90 minutes', () => {
    const why = captureBuildFailure(building, capture, failed, 'Build the debug app')
    expect(why).toBe('The build of your app failed on GitHub at "Build the debug app", so nothing was captured. Open the run on GitHub to see why, fix it in your app, then press Capture now again.')
    expect(captureBuildFailure(building, capture, { ...failed, conclusion: 'cancelled' }, null)).toContain('cancelled on GitHub')
  })

  it('leaves alone a run still going, a success, an older run, another trigger, a ready build or a capture already taken', () => {
    expect(captureBuildFailure(building, capture, { ...failed, status: 'in_progress', conclusion: null }, null)).toBeNull()
    expect(captureBuildFailure(building, capture, { ...failed, conclusion: 'success' }, null)).toBeNull()
    expect(captureBuildFailure(building, capture, { ...failed, createdAt: '2026-12-04T10:30:00Z' }, null)).toBeNull()
    expect(captureBuildFailure(building, capture, { ...failed, event: 'push' }, null)).toBeNull()
    expect(captureBuildFailure({ ...building, appId: 'com.x.y', artifactId: 7 }, capture, failed, null)).toBeNull()
    expect(captureBuildFailure(building, { ...capture, status: 'running' }, failed, null)).toBeNull()
    expect(captureBuildFailure(null, capture, failed, null)).toBeNull()
  })
})

describe('POST /v1/ux/captures/build-ready', () => {
  it('records the checked artifact on the queued capture, so the computer claims it', async () => {
    const { db, call } = setup({ ux_runs: [queuedRow()] })
    const r = await call({ runId: RUN, githubRunId: '555', artifact: 'mushi-debug-apk', appId: 'com.example.app' })
    expect(r.status).toBe(200)
    expect(r.body.data).toMatchObject({ runId: RUN, capturedOn: 'k' })
    expect(db.tables.ux_runs![0]!.current_progress).toMatchObject({ appId: 'com.example.app', githubRunId: 555, artifactId: 77 })
    expect(db.tables.ux_runs![0]!.status).toBe('queued')
  })

  it("trusts only Mushi's own look at the run: another repo, another workflow or no APK is refused", async () => {
    state.run = { path: '.github/workflows/mushi-screens.yml', repo: 'evil/other' }
    expect((await setup({ ux_runs: [queuedRow()] }).call({ runId: RUN, githubRunId: 5, appId: 'com.example.app' })).body.error?.code).toBe('BUILD_NOT_FOUND')
    state.run = { path: '.github/workflows/ci.yml', repo: 'acme/shop' }
    expect((await setup({ ux_runs: [queuedRow()] }).call({ runId: RUN, githubRunId: 5, appId: 'com.example.app' })).body.error?.code).toBe('BUILD_NOT_FOUND')
    state.run = { path: '.github/workflows/mushi-screens.yml', repo: 'acme/shop' }
    state.artifacts = [{ id: 1, name: 'mushi-debug-apk', expired: true }]
    expect((await setup({ ux_runs: [queuedRow()] }).call({ runId: RUN, githubRunId: 5, appId: 'com.example.app' })).body.error?.code).toBe('BUILD_NOT_FOUND')
  })

  it('refuses a capture that already ended, and a workflow started by hand when no computer can capture', async () => {
    expect((await setup({ ux_runs: [queuedRow({ status: 'failed', error: 'x' })] }).call({ runId: RUN, githubRunId: 5, appId: 'com.example.app' })).body.error?.code).toBe('RUN_ENDED')
    const none = await setup({}, false).call({ githubRunId: 5, appId: 'com.example.app' })
    expect(none.status).toBe(409)
    expect(none.body.error?.code).toBe('NO_COMPUTER')
    expect(none.body.error?.message).toContain('No worker for this app')
  })

  it('queues a capture for a workflow started by hand when a computer can take it', async () => {
    const { db, call } = setup()
    const r = await call({ githubRunId: 5, appId: 'com.example.app' })
    expect(r.status).toBe(200)
    expect(db.tables.ux_runs).toHaveLength(1)
    expect(db.tables.ux_runs![0]).toMatchObject({ status: 'queued', current_progress: { artifactId: 77, appId: 'com.example.app' } })
  })
})
