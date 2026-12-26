/**
 * FILE: ux-capture-workflow.test.ts
 * PURPOSE: Screens' "Set up automatic captures": the workflow the pull
 *          request adds keeps the owner's CI cost rules (the rules of
 *          scripts/check-workflow-cost.mjs in his repos, applied here to the
 *          generated YAML), reaches the workflow only through checked values,
 *          and the routes refuse without a repo, GitHub access or the merged
 *          workflow. Since ADR 0079 the Android job only builds: Capture now
 *          queues the capture for a computer of the person's that drives an
 *          emulator, and an old emulator workflow is updated, never run.
 */

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parse } from 'yaml'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'
import { githubRefusalOf } from '../../supabase/functions/_shared/github-refusal.ts'
import { ARCHIVED, refusedCall, SECONDARY_LIMIT_WAIT, WORKFLOW_REFUSED_BY_NAME } from './__stubs__/github-answers.ts'
import {
  CAPTURE_DISPATCH_EVENT,
  CAPTURE_WORKFLOW_MARKER,
  captureWorkflowVersion,
  CAPTURE_IOS_SCRIPT_PATH,
  CAPTURE_WORKFLOW_PATH,
  captureSetupFiles,
  captureSetupPrBody,
  captureWorkflowYaml,
  CaptureSetupInput,
  appIdCandidatePaths,
  appIdsFromFile,
  mergeAppIds,
  prNumberFromUrl,
} from '../../supabase/functions/_shared/ux-capture-workflow.ts'

const P = '1a000000-0000-4000-8000-000000000000'

type Job = { 'runs-on'?: string; 'timeout-minutes'?: number; if?: string; steps?: Array<{ uses?: string; with?: Record<string, unknown> }> }

/** The check-workflow-cost.mjs rules (concurrency, timeout, retention, macos, hosted), as that script states them. */
function costFindings(yamlText: string): string[] {
  const wf = parse(yamlText) as { on: Record<string, unknown>; concurrency?: unknown; jobs: Record<string, Job> }
  const out: string[] = []
  const events = Object.keys(wf.on ?? {})
  const codeTriggered = events.some((e) => /^(push|pull_request|pull_request_target)$/.test(e))
  if (codeTriggered && !wf.concurrency) out.push('concurrency')
  for (const [id, job] of Object.entries(wf.jobs)) {
    if (job['timeout-minutes'] == null) out.push(`timeout:${id}`)
    const runsOn = String(job['runs-on'] ?? '').toLowerCase()
    if (runsOn.includes('macos') && !job.if) out.push(`macos:${id}`)
    if (!runsOn.includes('macos') && /ubuntu|windows/.test(runsOn) && !/vars\.(linux_runner|deploy_runner)/.test(runsOn)) out.push(`hosted:${id}`)
    for (const s of job.steps ?? []) {
      if (s.uses?.startsWith('actions/upload-artifact@')) {
        const days = Number(s.with?.['retention-days'])
        if (!Number.isFinite(days) || days > 14) out.push(`retention:${id}`)
      }
    }
  }
  return out
}

describe('the capture workflow', () => {
  it('passes semgrep in repos that run it: every action pinned to a commit, the key only in the steps that send', () => {
    for (const ios of [false, true]) {
      const y = captureWorkflowYaml(CaptureSetupInput.parse({ appId: 'com.example.app', ios }))
      const wf = parse(y) as { env: Record<string, string>; jobs: Record<string, { steps: { uses?: string; env?: Record<string, string> }[] }> }
      // gha-workflow-env-secret: no secret in the workflow-level env.
      expect(Object.values(wf.env).some((v) => String(v).includes('secrets.'))).toBe(false)
      for (const job of Object.values(wf.jobs)) {
        for (const step of job.steps) {
          // github-actions-mutable-action-tag: a 40-character commit, never a tag.
          if (step.uses) expect(step.uses).toMatch(/^[\w.-]+\/[\w.-]+@[0-9a-f]{40}$/)
        }
        const senders = job.steps.filter((st) => st.env && Object.values(st.env).some((v) => String(v).includes('secrets.MUSHI_API_KEY')))
        expect(senders.length).toBe(1)
      }
    }
  })

  it('keeps every cost rule, Android only and with iOS', () => {
    for (const ios of [false, true]) {
      const y = captureWorkflowYaml(CaptureSetupInput.parse({ appId: 'com.example.app', ios }))
      expect(costFindings(y)).toEqual([])
      const wf = parse(y) as { concurrency: unknown; on: { repository_dispatch: { types: string[] } }; jobs: Record<string, Job> }
      expect(wf.concurrency).toBeTruthy()
      expect(wf.on.repository_dispatch.types).toEqual([CAPTURE_DISPATCH_EVENT])
      // The app repos' workflows say this (2026-12-05): a regenerated file must not drop the Dependabot guard.
      expect(wf.jobs.android!['runs-on']).toBe("${{ (github.actor != 'dependabot[bot]' && vars.LINUX_RUNNER) || 'ubuntu-latest' }}")
      expect(Object.keys(wf.jobs)).toEqual(ios ? ['android', 'ios'] : ['android'])
    }
  })

  it('builds a Capacitor app whose android/ folder is generated, and installs the SDK on self-hosted runners', () => {
    type Step = { name?: string; uses?: string; if?: string; run?: string; with?: Record<string, unknown> }
    const wf = parse(captureWorkflowYaml(CaptureSetupInput.parse({ appId: 'com.example.app' }))) as { jobs: Record<string, { steps: Step[] }> }
    const steps = wf.jobs.android!.steps
    expect(steps.find((s) => s.uses?.startsWith('actions/setup-java@'))!.with!['java-version']).toBe('21')
    expect(steps.find((s) => s.uses?.startsWith('android-actions/setup-android@'))!.if).toBe("runner.environment != 'github-hosted'")
    const build = steps.find((s) => s.name?.startsWith('Build the debug app'))!.run!
    expect(build).toContain('capacitor.config.*')
    expect(build).toContain('npx cap add android')
    expect(build.indexOf('npx cap sync android')).toBeLessThan(build.indexOf('./gradlew assembleDebug'))
    // A Capacitor app installs, builds and syncs even when android/ is committed (lets-talk, 2026-12-04).
    const capacitor = build.split('\n').map((l) => l.trim())
    const gate = capacitor.indexOf('if ls capacitor.config.* >/dev/null 2>&1; then')
    expect(gate).toBeGreaterThanOrEqual(0)
    expect(capacitor.slice(gate + 1, gate + 3)).toEqual(['npm ci', 'npm run build'])
    expect(build).not.toContain('! -f android/gradlew ] && ls capacitor')
    // A gradlew without its executable bit (committed from Windows) still runs (lets-talk, 2026-12-04).
    expect(build).toContain('sh ./gradlew assembleDebug')
    expect(build).not.toMatch(/&& \.\/gradlew/)
  })

  // ADR 0079: the owner's runners have no KVM. The job builds and hands the APK over; it never starts an emulator.
  it('builds only: uploads the APK, tells Mushi through env, and never starts an emulator', () => {
    type Step = { name?: string; uses?: string; shell?: string; run?: string; env?: Record<string, string>; with?: Record<string, unknown> }
    const y = captureWorkflowYaml(CaptureSetupInput.parse({ appId: 'com.example.app' }))
    expect(y.split('\n')[0]).toBe(CAPTURE_WORKFLOW_MARKER)
    expect(captureWorkflowVersion(y)).toBe(2)
    expect(y).not.toMatch(/android-emulator-runner|\/dev\/kvm|udevadm/)
    const wf = parse(y) as { env: Record<string, string>; jobs: Record<string, { steps: Step[] }> }
    const steps = wf.jobs.android!.steps
    const upload = steps.find((s) => s.uses?.startsWith('actions/upload-artifact@'))!
    expect(upload.with).toMatchObject({ name: 'mushi-debug-apk', 'if-no-files-found': 'error' })
    expect(Number(upload.with!['retention-days'])).toBeLessThanOrEqual(7)
    const ready = steps.find((s) => s.name === 'Tell Mushi the build is ready')!
    // The run id reaches the script through env only, and is checked there.
    expect(ready.env!.MUSHI_RUN_ID).toBe("${{ github.event.client_payload.mushi_run || '' }}")
    expect(ready.run).not.toContain('${{')
    expect(ready.run).toContain('=~ ^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$')
    expect(ready.shell).toBe('bash')
    expect(ready.run).toContain('"$MUSHI_API_ENDPOINT/v1/ux/captures/build-ready"')
    expect(wf.env.MUSHI_API_ENDPOINT).toBe("${{ vars.MUSHI_API_ENDPOINT || 'https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api' }}")
  })

  it("writes this deployment's own API address, and only a plain https one", () => {
    const own = parse(captureWorkflowYaml(CaptureSetupInput.parse({ appId: 'com.example.app' }), { apiEndpoint: 'https://mushi.example.com/functions/v1/api/' })) as { env: Record<string, string> }
    expect(own.env.MUSHI_API_ENDPOINT).toContain("'https://mushi.example.com/functions/v1/api'")
    const bad = parse(captureWorkflowYaml(CaptureSetupInput.parse({ appId: 'com.example.app' }), { apiEndpoint: "https://x.example.com/'; rm -rf /" })) as { env: Record<string, string> }
    expect(bad.env.MUSHI_API_ENDPOINT).toContain('dxptnwrhwsqckaftyymj')
    expect(captureWorkflowVersion('name: Mushi screens\n')).toBe(1)
    expect(captureWorkflowVersion(null)).toBe(1)
  })

  it('runs the macOS job only when iOS is asked for', () => {
    const wf = parse(captureWorkflowYaml(CaptureSetupInput.parse({ appId: 'com.example.app', ios: true }))) as { jobs: Record<string, Job> }
    expect(wf.jobs.ios!['runs-on']).toBe('macos-latest')
    expect(wf.jobs.ios!.if).toContain("== 'ios'")
  })

  it('accepts only a reverse-DNS app id, so nothing else reaches the workflow', () => {
    expect(CaptureSetupInput.safeParse({ appId: 'com.example.app' }).success).toBe(true)
    expect(CaptureSetupInput.safeParse({ appId: 'x; curl evil' }).success).toBe(false)
    expect(CaptureSetupInput.safeParse({ appId: 'com.example.app', iosScheme: 'App"; rm' }).success).toBe(false)
    expect(CaptureSetupInput.safeParse({ appId: 'com.example.app', extra: 1 }).success).toBe(false)
  })

  it('adds the scripts beside the workflow and tells the person what to do before merging', () => {
    const files = captureSetupFiles(CaptureSetupInput.parse({ appId: 'com.example.app', ios: true }))
    expect(files.map((f) => f.path)).toEqual([CAPTURE_WORKFLOW_PATH, CAPTURE_IOS_SCRIPT_PATH])
    const ios = files[1]!.contents
    expect(ios).toContain('build.json')
    expect(ios).toContain('--score')
    expect(captureSetupFiles(CaptureSetupInput.parse({ appId: 'com.example.app' })).map((f) => f.path)).toEqual([CAPTURE_WORKFLOW_PATH])
    const body = captureSetupPrBody(CaptureSetupInput.parse({ appId: 'com.example.app' }), P)
    expect(body).toContain('Your own computer')
    expect(body).toContain('No emulator runs on GitHub')
    expect(body).toContain('MUSHI_API_KEY')
    expect(body).toContain(P)
    expect(body).toContain('merged into the default branch')
  })
})

// Live walk 2026-12-01: the form asked for an app id the repo already names.
describe('the app id, read from the repo', () => {
  it('picks the files that name it, shallowest first, never dependencies or the root Gradle file', () => {
    const paths = [
      'node_modules/x/capacitor.config.json',
      'android/build.gradle',
      'android/app/build.gradle',
      'android/app/src/main/AndroidManifest.xml',
      'capacitor.config.ts',
      'ios/App/App.xcodeproj/project.pbxproj',
      'ios/Pods/Pods.xcodeproj/project.pbxproj',
      'src/index.ts',
    ]
    expect(appIdCandidatePaths(paths)).toEqual(['capacitor.config.ts', 'android/app/build.gradle', 'ios/App/App.xcodeproj/project.pbxproj', 'android/app/src/main/AndroidManifest.xml'])
  })

  it('reads Capacitor, Expo, Gradle (with the debug suffix), the manifest and Xcode', () => {
    expect(appIdsFromFile('capacitor.config.ts', "const config = { appId: 'com.example.shop', appName: 'Shop' }")).toEqual([{ id: 'com.example.shop', platform: 'both', from: 'capacitor.config.ts' }])
    expect(appIdsFromFile('capacitor.config.json', '{"appId":"com.example.shop"}')[0]?.id).toBe('com.example.shop')
    expect(appIdsFromFile('app.json', '{"expo":{"android":{"package":"com.example.a"},"ios":{"bundleIdentifier":"com.example.i"}}}').map((f) => `${f.platform}:${f.id}`)).toEqual(['android:com.example.a', 'ios:com.example.i'])
    const groovy = 'android {\n namespace "com.example.ns"\n defaultConfig { applicationId "com.example.shop" }\n buildTypes { debug { applicationIdSuffix ".debug" } }\n}'
    // The workflow installs the debug build, so its package is the id with the suffix; namespace is not the id.
    expect(appIdsFromFile('android/app/build.gradle', groovy).map((f) => f.id)).toEqual(['com.example.shop.debug'])
    const kts = 'android {\n defaultConfig { applicationId = "com.example.shop" }\n}'
    expect(appIdsFromFile('android/app/build.gradle.kts', kts).map((f) => f.id)).toEqual(['com.example.shop'])
    expect(appIdsFromFile('app/src/main/AndroidManifest.xml', '<manifest xmlns:android="x" package="com.example.old">').map((f) => f.id)).toEqual(['com.example.old'])
    const pbx = 'PRODUCT_BUNDLE_IDENTIFIER = com.example.shop;\nPRODUCT_BUNDLE_IDENTIFIER = "com.example.shopTests";\nPRODUCT_BUNDLE_IDENTIFIER = "$(PRODUCT_BUNDLE_IDENTIFIER).widget";'
    expect(appIdsFromFile('ios/App/App.xcodeproj/project.pbxproj', pbx).map((f) => `${f.platform}:${f.id}`)).toEqual(['ios:com.example.shop'])
    // Nothing that is not an app id reaches the form.
    expect(appIdsFromFile('capacitor.config.ts', "appId: 'not an id'")).toEqual([])
  })

  it('offers each id once, the build files first, so a debug suffix is not lost to an app-wide id', () => {
    const merged = mergeAppIds([
      { id: 'com.example.old', platform: 'android', from: 'android/app/src/main/AndroidManifest.xml' },
      { id: 'com.example.shop', platform: 'both', from: 'capacitor.config.ts' },
      { id: 'com.example.shop.debug', platform: 'android', from: 'android/app/build.gradle' },
      { id: 'com.example.shop.debug', platform: 'android', from: 'android/app/build.gradle.kts' },
      { id: 'com.example.i', platform: 'ios', from: 'ios/App/App.xcodeproj/project.pbxproj' },
    ])
    expect(merged.map((f) => `${f.platform}:${f.id}`)).toEqual(['android:com.example.shop.debug', 'ios:com.example.i', 'both:com.example.shop', 'android:com.example.old'])
    expect(prNumberFromUrl('https://github.com/acme/shop/pull/483')).toBe(483)
    expect(prNumberFromUrl(null)).toBeNull()
  })
})

// ── The routes ──────────────────────────────────────────────────────────────

const state = vi.hoisted(() => ({
  db: null as unknown,
  role: 'admin' as string,
  token: 'tok' as string | null,
  pr: null as null | (() => Promise<unknown>),
  installed: 404,
  /** GitHub answers by path for the batch 4 lookups; null falls through to the defaults. */
  gh: null as null | ((url: string) => Response | null),
  appPermissions: null as Record<string, string> | null,
  checkRuns: [] as unknown[],
  secrets: new Map<string, { present: true; updatedAt: string }>(),
  secretValues: new Map<string, string>(),
  variables: new Map<string, string>(),
  variableWrites: [] as string[],
  secretStatus: 201,
  secretWhy: null as unknown,
  prs: 0,
  budgetOk: true,
  released: 0,
}))

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({ jwtAuth: async (_c: unknown, next: () => Promise<void>) => next() }))
vi.mock('../../supabase/functions/_shared/audit.ts', () => ({ logAudit: async () => undefined }))
vi.mock('../../supabase/functions/_shared/tenant-observability.ts', () => ({ claimTenantRateLimit: async () => ({ allowed: true }) }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => l }
  return { log: l }
})
vi.mock('../../supabase/functions/_shared/github.ts', () => ({
  parseGithubRepoUrl: (u: string | null) => (u ? { owner: 'acme', repo: 'shop' } : null),
  resolveProjectGithubToken: async () => state.token,
  // The App installation answers first; without a token it fails and the stored token is tried.
  mintInstallationAccess: async () => {
    if (!state.token) throw new Error('mint failed')
    return { token: state.token, permissions: state.appPermissions }
  },
}))
vi.mock('../../supabase/functions/_shared/github-pr-checks.ts', () => ({ requiredChecks: async () => [], checkRuns: async () => state.checkRuns }))
// The sealed box loads libsodium from esm.sh at run time: never in Node. The writes are recorded instead.
vi.mock('../../supabase/functions/_shared/github-actions-secrets.ts', () => ({
  readActionsSecret: async (_o: string, _r: string, name: string) => state.secrets.get(name) ?? { present: false },
  readActionsVariable: async (_o: string, _r: string, name: string) => {
    const v = state.variables.get(name)
    return v === undefined ? { present: false } : { present: true, value: v }
  },
  writeActionsSecret: async (_o: string, _r: string, name: string, value: string) => {
    if (state.secretStatus !== 201) return { ok: false, status: state.secretStatus, why: state.secretWhy }
    state.secrets.set(name, { present: true, updatedAt: new Date().toISOString() })
    state.secretValues.set(name, value)
    return { ok: true }
  },
  writeActionsVariable: async (_o: string, _r: string, name: string, value: string) => {
    state.variableWrites.push(name)
    state.variables.set(name, value)
    return { ok: true }
  },
}))
vi.mock('../../supabase/functions/_shared/github-pr.ts', () => ({
  createPrFromFiles: async () => {
    state.prs += 1
    return state.pr ? state.pr() : { url: 'https://github.com/acme/shop/pull/7', number: 7, branch: 'mushi/x', commitSha: 'a' }
  },
}))
// The AI budget is reserved through an rpc that reads the month's spend: a fixed answer here.
vi.mock('../../supabase/functions/_shared/llm-reservations.ts', () => ({
  reserveRunBudget: async () => (state.budgetOk ? { ok: true, reservationId: 'res1', reservedUsd: 0.5 } : { ok: false, code: 'LLM_BUDGET_EXCEEDED', message: 'This app has spent its monthly AI budget.', status: 402 }),
  releaseRunBudget: async () => {
    state.released += 1
    return 0
  },
  scorecardReserveUsd: (n: number) => n * 0.1 + 0.1,
}))
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  jsonError: (c: { json: (b: unknown, s: number) => unknown }, code: string, message: string, status = 400) => c.json({ ok: false, error: { code, message } }, status),
  callerCanAccessProject: async () => ({ allowed: true, role: state.role }),
}))

let routes: typeof import('../../supabase/functions/api/routes/ux-capture-setup.ts')
beforeAll(async () => {
  routes = await import('../../supabase/functions/api/routes/ux-capture-setup.ts')
})

type Res = { status: number; body: { ok: boolean; data?: Record<string, unknown>; error?: { code: string; message: string } } }
type Handler = (c: unknown) => Promise<unknown>

function setup(opts: { repo?: boolean; audit?: Array<Record<string, unknown>>; keys?: Array<Record<string, unknown>>; worker?: { takes: string[]; version?: string; online?: boolean } | null; runs?: Array<Record<string, unknown>>; visits?: string[] } = {}) {
  const seen = new Date(Date.now() - (opts.worker?.online === false ? 3_600_000 : 30_000)).toISOString()
  state.db = makeFakeDb({
    project_repos: opts.repo === false ? [] : [{ project_id: P, repo_url: 'https://github.com/acme/shop', role: 'mobile', is_primary: true, default_branch: 'main', github_app_installation_id: 1 }],
    project_settings: [{ project_id: P, github_repo_url: null }],
    audit_logs: opts.audit ?? [],
    project_api_keys: opts.keys ?? [],
    ux_runs: opts.runs ?? [],
    work_lanes: opts.worker ? [{ id: 'l1', host_id: 'h1', project_id: P, mode: 'fix', paused: false, drain: false, stop_at: null, concurrency: 1 }] : [],
    work_hosts: opts.worker ? [{ id: 'h1', hostname: 'k', last_heartbeat_at: seen, revoked_at: null, takes: opts.worker.takes, mushi_version: opts.worker.version ?? '0.44.0' }] : [],
    work_claims: [],
    session_page_views: (opts.visits ?? []).map((route, i) => ({ id: `v${i}`, project_id: P, route, ts: new Date().toISOString() })),
  }, { autoId: true })
  const handlers = new Map<string, Handler>()
  const reg = (m: string) => (p: string, ...h: Handler[]) => handlers.set(`${m} ${p}`, h[h.length - 1]!)
  routes.registerUxCaptureSetupRoutes({ get: reg('GET'), post: reg('POST') } as never)
  return async (key: string, b: unknown = {}) => {
    const c = { req: { json: async () => b, param: (k: string) => ({ pid: P })[k as 'pid'] }, get: (k: string) => ({ userId: 'u1' })[k as 'userId'], json: (x: unknown, status = 200) => ({ body: x, status }) }
    return (await handlers.get(key)!(c)) as Res
  }
}

const dispatched: string[] = []
beforeEach(() => {
  state.role = 'admin'
  state.token = 'tok'
  state.pr = null
  state.installed = 404
  state.gh = null
  state.appPermissions = null
  state.checkRuns = []
  state.secrets = new Map()
  state.secretValues = new Map()
  state.variables = new Map()
  state.variableWrites = []
  state.secretStatus = 201
  state.secretWhy = null
  state.prs = 0
  state.budgetOk = true
  state.released = 0
  dispatched.length = 0
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    const custom = state.gh?.(String(url))
    if (custom) return custom
    if (String(url).includes('/contents/')) return new Response('{}', { status: state.installed })
    if (String(url).endsWith('/dispatches')) {
      dispatched.push(String(init?.body))
      return new Response(null, { status: 204 })
    }
    return new Response('{}', { status: 200 })
  }) as typeof fetch
})

describe('the automatic-capture routes', () => {
  it('says how to connect when the repo is missing or Mushi cannot write to it', async () => {
    expect((await setup({ repo: false })('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data).toMatchObject({ repo: null, connected: false })
    state.token = null
    expect((await setup()('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data).toMatchObject({ repo: 'acme/shop', connected: false })
    expect((await setup()('POST /v1/admin/projects/:pid/ux-captures/automation/pr', { appId: 'com.example.app' })).body.error?.code).toBe('GITHUB_NOT_CONNECTED')
  })

  it('opens the pull request, refuses viewers and a bad app id, and explains a missing workflows permission', async () => {
    const call = setup()
    expect((await call('POST /v1/admin/projects/:pid/ux-captures/automation/pr', { appId: 'com.example.app' })).body.data).toMatchObject({ prUrl: 'https://github.com/acme/shop/pull/7' })
    expect((await call('POST /v1/admin/projects/:pid/ux-captures/automation/pr', { appId: 'not an id' })).status).toBe(400)
    state.pr = async () => {
      throw refusedCall(WORKFLOW_REFUSED_BY_NAME)
    }
    expect((await call('POST /v1/admin/projects/:pid/ux-captures/automation/pr', { appId: 'com.example.app' })).body.error?.code).toBe('GITHUB_WORKFLOWS_WRITE_MISSING')
    state.pr = async () => {
      throw refusedCall(ARCHIVED, 'git/refs', 'POST')
    }
    const archived = await call('POST /v1/admin/projects/:pid/ux-captures/automation/pr', { appId: 'com.example.app' })
    expect(archived.status).toBe(409)
    expect(archived.body.error?.code).toBe('GITHUB_REPO_ARCHIVED')
    state.role = 'viewer'
    expect((await call('POST /v1/admin/projects/:pid/ux-captures/automation/pr', { appId: 'com.example.app' })).status).toBe(403)
  })

  it('Capture now: waits for the merge, then fires the dispatch with the platform only', async () => {
    const call = setup()
    expect((await call('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'android' })).body.error?.code).toBe('WORKFLOW_MISSING')
    expect(dispatched).toHaveLength(0)
    state.installed = 200
    const r = await call('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'ios' })
    expect(r.status).toBe(202)
    expect(JSON.parse(dispatched[0]!)).toEqual({ event_type: CAPTURE_DISPATCH_EVENT, client_payload: { platform: 'ios' } })
  })

  // Live walk 2026-12-01: the console forgot the pull request on reload, and a second press opened another.
  const auditPr = (url: string, extra: Record<string, unknown> = {}) => ({
    project_id: P,
    action: 'settings.updated',
    resource_type: 'project_repo',
    created_at: '2026-12-01T09:00:00Z',
    metadata: { screensCapturePr: url, ...extra },
  })

  it('remembers the setup pull request, asks GitHub where it stands, and says whether the key is set', async () => {
    state.gh = (u) => {
      if (u.endsWith('/pulls/483')) return new Response(JSON.stringify({ state: 'closed', merged_at: '2026-12-01T10:00:00Z' }), { status: 200 })
      return null
    }
    state.secrets.set('MUSHI_API_KEY', { present: true, updatedAt: '2026-12-01T09:00:00Z' })
    const call = setup({
      audit: [auditPr('https://github.com/acme/shop/pull/12', { prNumber: 12 }), { ...auditPr('https://github.com/acme/shop/pull/483', { appId: 'com.example.shop' }), created_at: '2026-12-01T09:30:00Z' }],
    })
    const data = (await call('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data!
    expect(data.pr).toEqual({ url: 'https://github.com/acme/shop/pull/483', number: 483, appId: 'com.example.shop', state: 'merged' })
    expect(data).toMatchObject({ keyPresent: true, variablePresent: false, projectId: P, secretsUrl: 'https://github.com/acme/shop/settings/secrets/actions' })
  })

  it('ignores a pull request on another repo, and refuses a second one while the first is open', async () => {
    expect((await setup({ audit: [auditPr('https://github.com/other/app/pull/9')] })('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data!.pr).toBeNull()
    state.gh = (u) => (u.endsWith('/pulls/483') ? new Response(JSON.stringify({ state: 'open', merged_at: null }), { status: 200 }) : null)
    const call = setup({ audit: [auditPr('https://github.com/acme/shop/pull/483')] })
    expect((await call('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data!.pr).toMatchObject({ number: 483, state: 'open' })
    const r = await call('POST /v1/admin/projects/:pid/ux-captures/automation/pr', { appId: 'com.example.app' })
    expect(r.status).toBe(409)
    expect(r.body.error?.code).toBe('PR_OPEN')
    expect(r.body.error?.message).toContain('#483')
  })

  it('reads the app id from the repo while the workflow is not installed', async () => {
    state.gh = (u) => {
      if (u.includes('/git/trees/main')) return new Response(JSON.stringify({ tree: [{ path: 'capacitor.config.ts', type: 'blob' }, { path: 'android/app/build.gradle', type: 'blob' }, { path: 'src', type: 'tree' }] }), { status: 200 })
      if (u.includes('/contents/capacitor.config.ts')) return new Response("export default { appId: 'com.example.shop' }", { status: 200 })
      if (u.includes('/contents/android/app/build.gradle')) return new Response('defaultConfig { applicationId "com.example.shop" }', { status: 200 })
      return null
    }
    const data = (await setup()('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data!
    expect(data.appIds).toEqual([
      { id: 'com.example.shop', platform: 'android', from: 'android/app/build.gradle' },
      { id: 'com.example.shop', platform: 'both', from: 'capacitor.config.ts' },
    ])
  })

  // The test case (the-wanting-mind): the workflow is merged and MUSHI_PROJECT_ID is set, but there is no key.
  it('shows exactly that state, and one press saves the key without a second pull request', async () => {
    state.installed = 200
    // The build-only workflow (ADR 0079) is merged; the older emulator one gets an update (below).
    state.gh = (u) => (u.includes('/contents/') ? new Response(`${CAPTURE_WORKFLOW_MARKER}\n`, { status: 200 }) : null)
    state.variables.set('MUSHI_PROJECT_ID', P)
    const call = setup({ audit: [auditPr('https://github.com/acme/shop/pull/483', { prNumber: 483 })] })
    const before = (await call('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data!
    expect(before).toMatchObject({ installed: true, keyState: 'missing', variableState: 'set', canManage: true })

    const r = await call('POST /v1/admin/projects/:pid/ux-captures/automation/setup', {})
    expect(r.body.data).toMatchObject({ done: true, prUrl: null })
    expect((r.body.data!.steps as Array<{ step: string; ok: boolean }>).map((x) => [x.step, x.ok])).toEqual([['variable', true], ['key', true], ['workflow', true]])
    expect(state.variableWrites).toEqual([]) // already right: left alone
    expect(state.prs).toBe(0)
    // The saved key is a real mcp:write key with the flow's label; its value is never in the answer.
    const keys = (state.db as { tables: Record<string, Array<Record<string, unknown>>> }).tables['project_api_keys']!
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatchObject({ label: 'Screens capture (GitHub Actions)', scopes: ['mcp:write'], is_active: true })
    expect(JSON.stringify(r.body)).not.toContain(state.secretValues.get('MUSHI_API_KEY')!)

    const after = (await call('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data!
    expect(after).toMatchObject({ keyState: 'set', variableState: 'set' })
  })

  it('a second press rotates the key instead of adding one, and a refused save revokes the new key', async () => {
    state.installed = 200
    state.gh = (u) => (u.includes('/contents/') ? new Response(`${CAPTURE_WORKFLOW_MARKER}\n`, { status: 200 }) : null)
    const call = setup()
    await call('POST /v1/admin/projects/:pid/ux-captures/automation/setup', {})
    await call('POST /v1/admin/projects/:pid/ux-captures/automation/setup', {})
    const keys = () => (state.db as { tables: Record<string, Array<Record<string, unknown>>> }).tables['project_api_keys']!
    expect(keys().filter((k) => k.is_active)).toHaveLength(1)
    expect(keys()).toHaveLength(2)

    state.secretStatus = 403
    const r = await call('POST /v1/admin/projects/:pid/ux-captures/automation/setup', {})
    const key = (r.body.data!.steps as Array<{ step: string; ok: boolean; permission?: string; fixUrl?: string }>).find((x) => x.step === 'key')!
    expect(key).toMatchObject({ ok: false, permission: 'Secrets: Read and write', fixUrl: 'https://github.com/settings/installations/1' })
    // The key GitHub refused is revoked; the one GitHub holds stays live.
    expect(keys().filter((k) => k.is_active)).toHaveLength(1)
    expect(keys()).toHaveLength(3)
    expect(keys()[2]!.is_active).toBe(false)
  })

  it('only a missing permission links to the permissions; a limit or an archived repo says so', async () => {
    const press = async () => {
      const r = await setup()('POST /v1/admin/projects/:pid/ux-captures/automation/setup', { appId: 'com.example.shop' })
      const steps = r.body.data!.steps as Array<{ step: string; ok: boolean; message: string; permission?: string | null }>
      return (step: string) => steps.find((x) => x.step === step)!
    }
    state.pr = async () => {
      throw refusedCall(WORKFLOW_REFUSED_BY_NAME)
    }
    expect((await press())('workflow')).toMatchObject({ ok: false, permission: 'Workflows: Read and write' })

    state.secretStatus = 403
    state.secretWhy = githubRefusalOf(refusedCall(SECONDARY_LIMIT_WAIT))
    state.pr = async () => {
      throw refusedCall(ARCHIVED, 'git/refs', 'POST')
    }
    const step = await press()
    expect(step('workflow').message).toMatch(/archived on GitHub/)
    expect(step('workflow').permission ?? null).toBeNull()
    expect(step('key').message).toMatch(/Try again after/)
    expect(step('key').permission ?? null).toBeNull()
  })

  it('refuses members and viewers, and asks for the app id only when the repo names several', async () => {
    state.role = 'member'
    expect((await setup()('POST /v1/admin/projects/:pid/ux-captures/automation/setup', {})).status).toBe(403)
    state.role = 'admin'
    state.gh = (u) => {
      if (u.includes('/git/trees/main')) return new Response(JSON.stringify({ tree: [{ path: 'capacitor.config.ts', type: 'blob' }, { path: 'android/app/build.gradle', type: 'blob' }] }), { status: 200 })
      if (u.includes('/contents/capacitor.config.ts')) return new Response("export default { appId: 'com.example.one' }", { status: 200 })
      if (u.includes('/contents/android/app/build.gradle')) return new Response('defaultConfig { applicationId "com.example.two" }', { status: 200 })
      return null
    }
    const r = await setup()('POST /v1/admin/projects/:pid/ux-captures/automation/setup', {})
    expect(r.body.data).toMatchObject({ done: false })
    expect((r.body.data!.needsAppId as unknown[]).length).toBe(2)
    expect(state.prs).toBe(0)
    // Picking one opens the pull request.
    const picked = await setup()('POST /v1/admin/projects/:pid/ux-captures/automation/setup', { appId: 'com.example.two' })
    expect(picked.body.data).toMatchObject({ done: true, prUrl: 'https://github.com/acme/shop/pull/7' })
    expect(state.prs).toBe(1)
  })
})

// ADR 0079: Capture now on a computer of the person's, not a GitHub emulator.
describe('Capture now on your computer', () => {
  const v2 = (u: string) => (u.includes('/contents/') ? new Response(`${CAPTURE_WORKFLOW_MARKER}\nname: Mushi screens\n`, { status: 200 }) : null)
  const rows = (call: unknown) => (state.db as { tables: Record<string, Array<Record<string, unknown>>> }).tables[call as string] ?? []

  it('queues one capture for the computer, reserves its budget, and names it in the dispatch', async () => {
    state.gh = v2
    const call = setup({ worker: { takes: ['fresh_eyes', 'screens_capture'] }, visits: ['/learn', '/learn', '/settings', '/item/:id'] })
    const r = await call('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'android' })
    expect(r.status).toBe(202)
    expect(r.body.data).toMatchObject({ capturedOn: 'k' })
    const runId = r.body.data!.runId as string
    expect(runId).toMatch(/^\d{8}-\d{6}-[a-z0-9]{4}$/)
    expect(JSON.parse(dispatched[0]!)).toEqual({ event_type: CAPTURE_DISPATCH_EVENT, client_payload: { platform: 'android', mushi_run: runId } })
    const run = rows('ux_runs')[0]!
    expect(run).toMatchObject({ status: 'queued', kind: 'scorecard', platform: 'android', capture_source: 'adb', local_run_id: runId })
    // The launch screen first, then the most visited routes; a template route is never planned.
    expect((run.current_progress as { pages: Array<{ key: string }> }).pages.map((p) => p.key)).toEqual(['/', '/learn', '/settings'])

    // A second press answers the open capture: no second build.
    const again = await call('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'android' })
    expect(again.body.data).toMatchObject({ runId, already: true })
    expect(dispatched).toHaveLength(1)

    const data = (await call('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data!
    expect(data).toMatchObject({ workflowVersion: 2, worker: { state: 'ready', hostname: 'k', line: 'Captures run on your computer k.' }, workerRun: { runId, step: 'building', pages: 3 } })
  })

  // Live re-capture 2026-12-04 (lets-talk): the build failed, and "Capture again" answered the dead capture; nothing ran.
  it('a press after the open capture\'s build failed on GitHub ends it with the step, and starts a new one', async () => {
    let failed = false
    const runs = (u: string) =>
      failed && u.includes('/actions/workflows/mushi-screens.yml/runs')
        ? new Response(JSON.stringify({ workflow_runs: [{ id: 77, event: 'repository_dispatch', status: 'completed', conclusion: 'failure', html_url: 'https://github.com/acme/shop/actions/runs/77', created_at: new Date(Date.now() + 1000).toISOString() }] }), { status: 200 })
        : u.includes('/actions/runs/77/jobs')
          ? new Response(JSON.stringify({ jobs: [{ steps: [{ name: 'Set up job', conclusion: 'success' }, { name: 'Build the debug app (edit to match your build)', conclusion: 'failure' }] }] }), { status: 200 })
          : null
    state.gh = (u) => v2(u) ?? runs(u)
    const call = setup({ worker: { takes: ['screens_capture'] } })
    const first = (await call('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'android' })).body.data!.runId as string
    // Still building: a second press answers the open capture.
    expect((await call('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'android' })).body.data).toMatchObject({ runId: first, already: true })
    failed = true
    const again = await call('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'android' })
    expect(again.status).toBe(202)
    expect(again.body.data).not.toHaveProperty('already')
    expect(again.body.data!.runId).not.toBe(first)
    expect(dispatched).toHaveLength(2)
    const old = rows('ux_runs').find((r) => r.local_run_id === first)!
    expect(old).toMatchObject({ status: 'failed' })
    expect(String(old.error)).toContain('The build of your app failed on GitHub at "Build the debug app (edit to match your build)"')
    expect(rows('ux_runs').find((r) => r.local_run_id === again.body.data!.runId)).toMatchObject({ status: 'queued' })
  })

  it('gives the budget back and says why when GitHub refuses the dispatch', async () => {
    state.gh = (u) => v2(u) ?? (u.endsWith('/dispatches') ? new Response('{}', { status: 422 }) : null)
    const call = setup({ worker: { takes: ['screens_capture'] } })
    const r = await call('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'android' })
    expect(r.body.error?.code).toBe('GH_DISPATCH_FORBIDDEN')
    expect(rows('ux_runs')[0]).toMatchObject({ status: 'failed' })
    expect(String(rows('ux_runs')[0]!.error)).toContain('GitHub did not start the capture')
    expect(state.released).toBe(1)
  })

  it('refuses with a plain reason when the AI budget is spent, before anything runs', async () => {
    state.gh = v2
    state.budgetOk = false
    const call = setup({ worker: { takes: ['screens_capture'] } })
    const r = await call('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'android' })
    expect(r.status).toBe(402)
    expect(dispatched).toHaveLength(0)
    expect(rows('ux_runs')).toHaveLength(0)
  })

  it('never runs the old emulator workflow for a computer: it asks for the update', async () => {
    state.installed = 200
    const call = setup({ worker: { takes: ['screens_capture'] } })
    const r = await call('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'android' })
    expect(r.status).toBe(409)
    expect(r.body.error?.code).toBe('WORKFLOW_OUTDATED')
    expect(dispatched).toHaveLength(0)
  })

  it('Set it up for me updates the old workflow with the app id the first pull request used', async () => {
    state.installed = 200
    state.variables.set('MUSHI_PROJECT_ID', P)
    state.gh = (u) => (u.endsWith('/pulls/483') ? new Response(JSON.stringify({ state: 'closed', merged_at: '2026-12-01T10:00:00Z' }), { status: 200 }) : null)
    const call = setup({ audit: [{ project_id: P, action: 'settings.updated', resource_type: 'project_repo', created_at: '2026-12-01T09:00:00Z', metadata: { screensCapturePr: 'https://github.com/acme/shop/pull/483', prNumber: 483, appId: 'com.example.shop' } }] })
    expect((await call('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data).toMatchObject({ installed: true, workflowVersion: 1 })
    const r = await call('POST /v1/admin/projects/:pid/ux-captures/automation/setup', {})
    expect(state.prs).toBe(1)
    const wf = (r.body.data!.steps as Array<{ step: string; ok: boolean; message: string }>).find((x) => x.step === 'workflow')!
    expect(wf).toMatchObject({ ok: true })
    expect(wf.message).toContain('updates the workflow')
  })

  it('without a computer that can capture, fires the workflow as before and says what is missing', async () => {
    state.gh = v2
    const old = await setup({ worker: { takes: ['fresh_eyes'], version: '0.43.1' } })('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'android' })
    expect(old.status).toBe(202)
    expect(old.body.data!.reason).toBe('The Mushi Mushi CLI on k is too old to take captures. Update it there.')
    expect(JSON.parse(dispatched[0]!)).toEqual({ event_type: CAPTURE_DISPATCH_EVENT, client_payload: { platform: 'android' } })
    const noEmu = await setup({ worker: { takes: ['fresh_eyes'], version: '0.44.0' } })('POST /v1/admin/projects/:pid/ux-captures/automation/run', { platform: 'android' })
    expect(noEmu.body.data!.reason).toBe("Your worker k needs Android Studio's emulator. Install it, then restart the worker.")
    const none = await setup()('GET /v1/admin/projects/:pid/ux-captures/automation')
    expect((none.body.data!.worker as { line: string }).line).toContain('No worker for this app')
  })

  // hhtp 2026-12-05: "Last capture" read the newest capture of any state: a build still running
  // showed as today's capture, and one that failed as a capture.
  it('Last capture is the newest capture whose screens landed, never a queued or failed one', async () => {
    const row = (id: string, status: string, startedAt: string, source = 'adb') => ({ id, project_id: P, kind: 'scorecard', platform: 'android', capture_source: source, status, started_at: startedAt })
    const call = setup({
      runs: [
        row('r1', 'done', '2026-12-01T10:00:00Z'),
        row('r2', 'failed', '2026-12-04T10:56:00Z'),
        row('r3', 'stopped', '2026-12-04T11:30:00Z'),
        row('r4', 'queued', '2026-12-05T00:39:00Z'),
        row('r5', 'done', '2026-12-05T01:00:00Z', 'upload'),
      ],
    })
    const data = (await call('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data!
    expect(data.lastCapture).toMatchObject({ at: '2026-12-01T10:00:00Z', status: 'done' })
    const none = setup({ runs: [row('r2', 'failed', '2026-12-04T10:56:00Z')] })
    expect((await none('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data!.lastCapture).toBeNull()
  })

  it('a capture whose build never arrived stops with a reason and gives its budget back', async () => {
    state.gh = v2
    const started = new Date(Date.now() - 2 * 3_600_000).toISOString()
    const call = setup({
      worker: { takes: ['screens_capture'] },
      runs: [{ id: 'run1', project_id: P, local_run_id: '20261201-080000-ab12', kind: 'scorecard', platform: 'android', status: 'queued', started_at: started, error: null, claim_id: null, current_progress: { kind: 'worker_capture', pages: [{ key: '/', path: null, label: 'Launch screen' }], appId: null, repo: 'acme/shop', hostname: 'k', githubRunId: null, artifactId: null, buildReadyAt: null } }],
    })
    const data = (await call('GET /v1/admin/projects/:pid/ux-captures/automation')).body.data!
    expect(data.workerRun).toMatchObject({ step: 'failed' })
    expect((data.workerRun as { why: string }).why).toContain('not built within 90 minutes')
    expect(state.released).toBe(1)
  })
})
