import { describe, expect, it } from 'vitest'
import type { ApiResult } from '../cli-shared.js'
import { assertWorkerKey, createDaemon, createHostReadings, cursorStateFor, fairOrder, infraBackoffMs, machineFailed, modelFor, noSandboxProblem, workerHostId, type DaemonDeps } from './daemon.js'
import type { WorkerConfig } from './protocol.js'
import type { Sandbox } from './sandbox.js'
import { createAccountRouter } from './cursor-accounts.js'

/** A sandbox the daemon hands to its runs (the runs are fakes here, so it runs nothing). */
const FAKE_SANDBOX = {
  state: 'bwrap',
  summary: 'bubblewrap sandbox (test)',
  repo: () => async () => ({ code: 0, stdout: '', stderr: '', timedOut: false }),
  agent: () => async () => ({ code: 0, stdout: '', stderr: '', timedOut: false }),
  agentTool: () => async () => ({ code: 0, stdout: '', stderr: '', timedOut: false }),
  agentSpawn: (_a: unknown, cmd: string, args: readonly string[]) => ({ file: cmd, args: [...args], env: {} }),
  refused: () => [],
  refusedCount: () => 0,
  close: async () => undefined,
} as unknown as Sandbox
import type { HostIO } from '../runner/host.js'

const P1 = '67a6453c-375d-41d7-833a-b33471159442'
const LANE = '7000000a-0000-4000-8000-000000000000'
const CLAIM = '8000000a-0000-4000-8000-000000000000'
const R1 = '2000000a-0000-4000-8000-000000000000'
const CFG = { paused: false, concurrency: 1, model: 'grok-4.7-xhigh-fast', mode: 'fix', stop_at: null, drain: false, prune_own: false }
const CONFIG: WorkerConfig = { version: 1, lanes: [{ name: 'glot', projectId: P1, repoDir: '/home/u/glot' }] }

type Reply = ApiResult<unknown>
const ok = (data: unknown): Reply => ({ ok: true, data })

function harness(opts: { heartbeat?: Reply | ((n: number) => Reply | undefined); claim?: Reply[]; readings?: Partial<Awaited<ReturnType<DaemonDeps['readings']>>>; lane?: Record<string, unknown>; workOne?: DaemonDeps['workOne']; resolveConflict?: DaemonDeps['resolveConflict']; auditPass?: DaemonDeps['auditPass']; freshEyes?: DaemonDeps['freshEyes']; extra?: Partial<DaemonDeps>; config?: WorkerConfig } = {}) {
  const calls: Array<{ path: string; body: unknown }> = []
  const logs: string[] = []
  const claims = [...(opts.claim ?? [ok({ claim: null, reason: 'Nothing to work on.' })])]
  const runs: Array<Parameters<DaemonDeps['workOne']>> = []
  const deps: DaemonDeps = {
    call: (async (path: string, init?: RequestInit) => {
      calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (path === '/v1/worker/heartbeat') {
        const custom = typeof opts.heartbeat === 'function' ? opts.heartbeat(calls.filter((c) => c.path === path).length) : opts.heartbeat
        return custom ?? ok({ hostId: 'h', guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: { ...CFG, ...opts.lane } }], refused: [], renewed: [], lost: [] })
      }
      if (path.includes('/local-followups')) return ok({ fixes: [] })
      if (path === '/v1/worker/claim') return claims.shift() ?? ok({ claim: null })
      if (path.startsWith('/v1/worker/claims/')) return ok({ requeued: true })
      return { ok: false, error: { code: 'NOT_FOUND', message: path } }
    }) as DaemonDeps['call'],
    workOne:
      opts.workOne ??
      (async (...args) => {
        runs.push(args)
        return { reportId: R1, result: 'failed', failureKind: 'infra', outcome: 'failed (infra): git fetch: Permission denied', fixId: 'f1' }
      }),
    followUpOne: async () => ({ fixId: 'x', outcome: 'no change' }),
    readings: async () => ({ memAvailableGb: 12, ghRemaining: 4000, cursor: 'signed_in', ...opts.readings }),
    now: () => Date.parse('2026-10-27T12:00:00Z'),
    log: (l) => logs.push(l),
    host: { hostId: 'a'.repeat(64), hostname: 'alienware', platform: 'wsl2', version: '0.31.0' },
    repos: new Map([['glot', 'kensaurus/glot.it']]),
    resolveConflict: opts.resolveConflict ?? (async () => { throw new Error('unexpected conflict run') }),
    auditPass: opts.auditPass ?? (async () => { throw new Error('unexpected audit run') }),
    ...(opts.freshEyes ? { freshEyes: opts.freshEyes } : {}),
    sandbox: FAKE_SANDBOX,
    ...opts.extra,
  }
  return { daemon: createDaemon(opts.config ?? CONFIG, deps), calls, runs, logs }
}

const claimReply = ok({
  claim: {
    id: CLAIM,
    laneId: LANE,
    model: 'claude-opus-5-5-medium',
    report: { id: R1, summary: 'Checkout total wrong', fix_attempts: [] },
    earlier: [{ createdAt: '2026-10-20', prUrl: null, verdict: null, summary: null, findings: [], note: 'timed out' }],
  },
})

describe('mushi work --daemon', () => {
  it('registers its lanes with a heartbeat that carries no path and no key', async () => {
    const { daemon, calls } = harness()
    await daemon.tick()
    const hb = calls.find((c) => c.path === '/v1/worker/heartbeat')!.body as Record<string, unknown>
    expect(JSON.stringify(hb)).not.toContain('/home/u/glot')
    expect(JSON.stringify(hb)).not.toMatch(/mushi_[A-Za-z0-9]/)
    expect((hb.lanes as Array<{ name: string; projectId: string }>)[0]).toMatchObject({ name: 'glot', projectId: P1 })
  })

  it('claims nothing while memory is under the floor', async () => {
    const { daemon, calls } = harness({ readings: { memAvailableGb: 2 }, claim: [claimReply] })
    await daemon.tick()
    expect(calls.some((c) => c.path === '/v1/worker/claim')).toBe(false)
    expect(daemon.hostState).toBe('mem-wait')
  })

  it('claims nothing on a paused lane or past its stop date', async () => {
    for (const lane of [{ paused: true }, { stop_at: '2026-10-27T11:00:00Z' }]) {
      const { daemon, calls } = harness({ lane, claim: [claimReply] })
      await daemon.tick()
      expect(calls.some((c) => c.path === '/v1/worker/claim')).toBe(false)
    }
  })

  it('runs a claim in its clone with the server model and earlier attempts, and reports the outcome with infra/code', async () => {
    const { daemon, calls, runs } = harness({ claim: [claimReply] })
    await daemon.tick()
    await daemon.settle()
    expect(runs).toHaveLength(1)
    const [, detail, opts] = runs[0]!
    expect(detail.id).toBe(R1)
    expect(opts).toMatchObject({ repoDir: '/home/u/glot', agent: 'cursor', model: 'claude-opus-5-5-medium' })
    expect(opts.earlier).toHaveLength(1)
    const done = calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!
    expect(done.body).toMatchObject({ outcome: 'failed', failureKind: 'infra', fixId: 'f1' })
  })

  it('renews the leases it holds and stops an agent whose lease was lost', async () => {
    let release: () => void = () => {}
    let aborted = false
    const lost = ok({ hostId: 'h', guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: CFG }], refused: [], renewed: [], lost: [CLAIM] })
    const { daemon, calls } = harness({
      heartbeat: (n) => (n === 3 ? lost : undefined),
      claim: [claimReply],
      workOne: async (_api, _d, o) => {
        o.signal?.addEventListener('abort', () => (aborted = true))
        await new Promise<void>((r) => (release = r))
        return { reportId: R1, result: 'stopped', outcome: 'stopped by lost lease' }
      },
    })
    await daemon.tick()
    await daemon.tick()
    const second = calls.filter((c) => c.path === '/v1/worker/heartbeat')[1]!.body as { claims: string[] }
    expect(second.claims).toEqual([CLAIM])
    expect(aborted).toBe(false)
    await daemon.tick()
    expect(aborted).toBe(true)
    release()
    await daemon.settle()
  })

  it('stops for good when the server refuses its key (revoked in the console)', async () => {
    const { daemon, calls } = harness({ heartbeat: { ok: false, httpStatus: 403, error: { code: 'HOST_REVOKED', message: 'revoked' } }, claim: [claimReply] })
    await daemon.tick()
    expect(daemon.stopped).toMatch(/HOST_REVOKED/)
    expect(calls.some((c) => c.path === '/v1/worker/claim')).toBe(false)
  })

  it('rides out a stray 401 (the server could not check the key) and stops only when it repeats (2026-10-30)', async () => {
    const refused = { ok: false, httpStatus: 401, error: { code: 'INVALID_API_KEY', message: 'Invalid or revoked API key' } } as const
    // Refused once, then fine: keeps working.
    const blip = harness({ heartbeat: (n) => (n === 1 ? refused : undefined) })
    await blip.daemon.tick()
    expect(blip.daemon.stopped).toBeNull()
    expect(blip.daemon.hostState).toBe('backoff')
    await blip.daemon.tick()
    expect(blip.daemon.stopped).toBeNull()

    // Refused on every heartbeat: stops on the third.
    const gone = harness({ heartbeat: refused, claim: [claimReply] })
    await gone.daemon.tick()
    await gone.daemon.tick()
    expect(gone.daemon.stopped).toBeNull()
    await gone.daemon.tick()
    expect(gone.daemon.stopped).toMatch(/INVALID_API_KEY.*3 times in a row/)
    expect(gone.calls.some((c) => c.path === '/v1/worker/claim')).toBe(false)
  })

  it('backs off after a network error instead of stopping', async () => {
    const { daemon } = harness({ heartbeat: { ok: false, error: { code: 'NETWORK_ERROR', message: 'ECONNRESET' } } })
    await daemon.tick()
    expect(daemon.stopped).toBeNull()
    expect(daemon.hostState).toBe('backoff')
  })
})

describe('lane modes (P3)', () => {
  const Q = '9000000a-0000-4000-8000-000000000000'
  const conflictReply = ok({
    claim: { id: CLAIM, kind: 'conflict', laneId: LANE, model: 'grok-4.7-xhigh-fast', conflict: { queueId: Q, repo: 'kensaurus/glot.it', prNumber: 7, headRef: 'cursor/mushi-fix-7', headSha: 'c'.repeat(40), prUrl: null } },
  })

  it("tells the server which repository each lane's clone is, never its path", async () => {
    const { daemon, calls } = harness()
    await daemon.tick()
    const hb = calls.find((c) => c.path === '/v1/worker/heartbeat')!.body as { lanes: Array<{ repo?: string }> }
    expect(hb.lanes[0]!.repo).toBe('kensaurus/glot.it')
  })

  it('a conflicts lane runs the conflict in its clone and reports the pushed merge; it takes no follow-ups', async () => {
    const seen: unknown[] = []
    const { daemon, calls } = harness({
      lane: { mode: 'conflicts' },
      claim: [conflictReply],
      resolveConflict: async (t, o) => (seen.push([t.prNumber, o.repoDir, o.model]), { result: 'pushed', headAfter: 'd'.repeat(40), detail: 'merged main' }),
    })
    await daemon.tick()
    await daemon.settle()
    expect(seen).toEqual([[7, '/home/u/glot', 'grok-4.7-xhigh-fast']])
    expect(calls.some((c) => c.path.includes('/local-followups'))).toBe(false)
    const done = calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!
    expect(done.body).toEqual({ outcome: 'pushed', failureKind: null, detail: 'merged main', headAfter: 'd'.repeat(40), ranAs: { agent: 'cursor', model: 'grok-4.7-xhigh-fast' } })
  })

  // 2026-12-05: k's cap-hhtp lane (Takes "Captures only", mode fix) started a review follow-up.
  it('a "Captures only" lane takes no review follow-ups in any mode; the same lane without it does', async () => {
    const beat = (config: Record<string, unknown>, capturesOnly?: boolean) =>
      ok({ hostId: 'h', guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: { ...CFG, ...config }, ...(capturesOnly === undefined ? {} : { capturesOnly }) }], refused: [], renewed: [], lost: [] })
    const lists = (calls: Array<{ path: string }>) => calls.filter((c) => c.path.includes('/local-followups')).length
    for (const mode of ['fix', 'followups', 'skill']) {
      const capOnly = harness({ heartbeat: beat({ mode }, true) })
      await capOnly.daemon.tick()
      await capOnly.daemon.settle()
      expect(lists(capOnly.calls)).toBe(0)
    }
    const coding = harness({ heartbeat: beat({}, false) })
    await coding.daemon.tick()
    expect(lists(coding.calls)).toBe(1)
    // A server that predates the field sends nothing: unchanged behaviour.
    const older = harness({ heartbeat: beat({}) })
    await older.daemon.tick()
    expect(lists(older.calls)).toBe(1)
  })

  // Release 5: the server judges this machine and lane, not every machine of the key.
  it('lists follow-ups with its host id and lane id', async () => {
    const { daemon, calls } = harness({ lane: { mode: 'followups' } })
    await daemon.tick()
    expect(calls.filter((c) => c.path.includes('/local-followups')).map((c) => c.path)).toEqual([`/v1/admin/projects/${P1}/local-followups?hostId=${'a'.repeat(64)}&laneId=${LANE}`])
  })

  it('an audit lane passes the veto model and reports what it filed', async () => {
    const seen: unknown[] = []
    const { daemon, calls } = harness({
      lane: { mode: 'audit' },
      claim: [ok({ claim: { id: CLAIM, kind: 'audit', laneId: LANE, model: 'grok-4.7-xhigh-fast', audit: { reviewModel: 'claude-opus-5-5-medium', findingsLeft: 12 } } })],
      auditPass: async (_api, id, o) => (seen.push([id, o.laneName, o.reviewModel]), { result: 'filed', detail: 'src/a.tsx: 1 filed' }),
    })
    await daemon.tick()
    await daemon.settle()
    expect(seen).toEqual([[CLAIM, 'glot', 'claude-opus-5-5-medium']])
    expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ outcome: 'filed', failureKind: null })
  })

  it('gives back a claim of the wrong kind, or one it cannot read, and runs nothing', async () => {
    const unreadable = ok({ claim: { id: CLAIM, kind: 'conflict', model: null, conflict: { queueId: Q, repo: 'kensaurus/glot.it', prNumber: 7, headRef: '--upload-pack=sh', headSha: 'c'.repeat(40) } } })
    for (const reply of [conflictReply, unreadable]) {
      const { daemon, calls, runs } = harness({ claim: [reply] })
      await daemon.tick()
      await daemon.settle()
      expect(runs).toHaveLength(0)
      expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ outcome: 'skipped' })
    }
  })

  it('a skill lane runs its claim like a fix', async () => {
    const { daemon, runs } = harness({ lane: { mode: 'skill' }, claim: [claimReply] })
    await daemon.tick()
    await daemon.settle()
    expect(runs).toHaveLength(1)
  })
})

describe('follow-up lists of one app (2026-11-30)', () => {
  const LANE_B = '7000000b-0000-4000-8000-000000000000'
  const twoLanes: WorkerConfig = { version: 1, lanes: [{ name: 'glot', projectId: P1, repoDir: '/home/u/glot' }, { name: 'glot-followups', projectId: P1, repoDir: '/home/u/glot-2' }] }
  const beat = ok({
    hostId: 'h',
    guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 },
    lanes: [
      { id: LANE, name: 'glot', projectId: P1, config: { ...CFG, mode: 'followups' } },
      { id: LANE_B, name: 'glot-followups', projectId: P1, config: { ...CFG, mode: 'followups' } },
    ],
    refused: [],
    renewed: [],
    lost: [],
  })
  it('lists once per idle wait for all lanes of the app when the list is empty', async () => {
    let now = Date.parse('2026-10-27T12:00:00Z')
    const { daemon, calls } = harness({ config: twoLanes, heartbeat: beat, extra: { now: () => now } })
    const lists = () => calls.filter((c) => c.path.startsWith(`/v1/admin/projects/${P1}/local-followups?`)).length
    await daemon.tick()
    expect(lists()).toBe(1)
    now += 5 * 60_000
    await daemon.tick()
    expect(lists()).toBe(1)
    now += 10 * 60_000
    await daemon.tick()
    expect(lists()).toBe(2)
  })
})

describe('lanes take turns for agent spaces (2026-11-16)', () => {
  const lane = (name: string, servedAt: number) => ({ name, servedAt })
  it('asks the lane served longest ago first, so the first lanes in worker.json cannot take every freed space', () => {
    const order = fairOrder([lane('mushi-mushi', 300), lane('solo', 200), lane('glot', 0), lane('tsumagoi', 0), lane('hhtp', 100)])
    expect(order.map((l) => l.name)).toEqual(['glot', 'tsumagoi', 'hhtp', 'solo', 'mushi-mushi'])
  })
  it('keeps worker.json order when no lane has run yet, and never changes the input', () => {
    const lanes = [lane('a', 0), lane('b', 0), lane('c', 0)]
    expect(fairOrder(lanes).map((l) => l.name)).toEqual(['a', 'b', 'c'])
    const mixed = [lane('a', 5), lane('b', 1)]
    fairOrder(mixed)
    expect(mixed.map((l) => l.name)).toEqual(['a', 'b'])
  })
  it('a lane that just ran goes to the back of the line', () => {
    const lanes = [lane('a', 0), lane('b', 0)]
    lanes[0]!.servedAt = 1_000
    expect(fairOrder(lanes).map((l) => l.name)).toEqual(['b', 'a'])
  })
})

describe('backing off after machine-side failures (2026-10-31)', () => {
  it('retries the first failure at once, then waits 1, 2, 4 … minutes, capped at 30', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7, 10].map((n) => infraBackoffMs(n) / 60_000)).toEqual([0, 0, 1, 2, 4, 8, 16, 30, 30])
  })

  it('counts infra failures and a refused agent account, never a code failure or a skip', () => {
    expect(machineFailed('failed', 'infra', 'cursor-agent exited 1: something')).toBe(true)
    expect(machineFailed('no_change', undefined, "no change (no verdict): ActionRequiredError: Increase limits for faster responses You're out of usage")).toBe(true)
    expect(machineFailed('failed', 'infra', 'cursor-agent exited 1: Cannot use this model: grok-4.7-xhigh-fast.')).toBe(true)
    expect(machineFailed('failed', 'code', 'tests failed')).toBe(false)
    expect(machineFailed('skipped', undefined, 'skipped: branch already exists on origin')).toBe(false)
    expect(machineFailed('pr_opened', undefined, 'pr opened')).toBe(false)
  })

  it('counts a spent Claude Code plan as the account failing', () => {
    expect(machineFailed('failed', 'code', "claude exited 1: You've hit your limit · resets 3pm")).toBe(true)
    expect(machineFailed('failed', 'code', 'claude exited 1: Not logged in · Run /login')).toBe(true)
  })

  it('a spent agent account stops every lane claiming for 30 minutes, instead of claiming report after report', async () => {
    const spent = { reportId: R1, result: 'failed' as const, failureKind: 'infra' as const, agentUnavailable: true, outcome: "failed (infra): the Claude Code agent could not run (usage or sign-in): You've hit your limit", fixId: 'f1' }
    let t = Date.parse('2026-10-27T12:00:00Z')
    const { daemon, calls, logs } = harness({ claim: [claimReply, claimReply], workOne: async () => spent, extra: { now: () => t } })
    await daemon.tick()
    await daemon.settle()
    t += 29 * 60_000
    await daemon.tick()
    await daemon.settle()
    expect(calls.filter((c) => c.path === '/v1/worker/claim')).toHaveLength(1)
    expect(logs.join('\n')).toMatch(/could not run \(out of usage or signed out\): no lane claims for 30 min/)
    t += 2 * 60_000
    await daemon.tick()
    await daemon.settle()
    expect(calls.filter((c) => c.path === '/v1/worker/claim')).toHaveLength(2)
  })

  it('a plain infra failure still retries at once (the server requeues it once)', async () => {
    const { daemon, calls } = harness({ claim: [claimReply, claimReply] })
    await daemon.tick()
    await daemon.settle()
    await daemon.tick()
    await daemon.settle()
    expect(calls.filter((c) => c.path === '/v1/worker/claim')).toHaveLength(2)
  })
})

describe('a Claude Code worker (worker.json agent: claude)', () => {
  it('runs claude with Claude models only: a Cursor lane model falls back to Claude Code\'s default', async () => {
    const cursorModelClaim = ok({ claim: { id: CLAIM, laneId: LANE, model: null, report: { id: R1, summary: 'x', fix_attempts: [] }, earlier: [] } })
    const { daemon, runs, logs } = harness({ claim: [cursorModelClaim], extra: { agent: 'claude' } })
    await daemon.tick()
    await daemon.settle()
    expect(runs[0]![2]).toMatchObject({ agent: 'claude', model: undefined })
    expect(logs.join('\n')).toMatch(/grok-4\.7-xhigh-fast is not a Claude Code model/)
  })

  it('drops a Cursor-style Claude id (claude-opus-5-5-medium), which Claude Code refuses', async () => {
    const { daemon, runs } = harness({ claim: [claimReply], extra: { agent: 'claude' } })
    await daemon.tick()
    await daemon.settle()
    expect(runs[0]![2]).toMatchObject({ agent: 'claude', model: undefined })
  })

  it('passes a Claude model through', async () => {
    const opusClaim = ok({ claim: { id: CLAIM, laneId: LANE, model: 'opus', report: { id: R1, summary: 'x', fix_attempts: [] }, earlier: [] } })
    const { daemon, runs } = harness({ claim: [opusClaim], extra: { agent: 'claude' } })
    await daemon.tick()
    await daemon.settle()
    expect(runs[0]![2]).toMatchObject({ agent: 'claude', model: 'opus' })
  })

  it('modelFor leaves Cursor\'s models alone', () => {
    expect(modelFor('cursor', 'grok-4.7-xhigh-fast')).toBe('grok-4.7-xhigh-fast')
    expect(modelFor('claude', 'grok-4.7-xhigh-fast')).toBeUndefined()
    expect(modelFor('claude', 'sonnet')).toBe('sonnet')
    expect(modelFor('claude', null)).toBeUndefined()
  })
})

describe('the worker key and host id', () => {
  it('refuses the CLI key and anything that is not a Mushi key', () => {
    expect(() => assertWorkerKey('mushi_cli1234567890', 'mushi_cli1234567890')).toThrow(/CLI key/)
    expect(() => assertWorkerKey('sk-ant-123', undefined)).toThrow(/Mushi key/)
    expect(assertWorkerKey('mushi_worker123456', 'mushi_cli1234567890')).toBe('mushi_worker123456')
  })

  it('hashes the machine id, and MachineGuid on Windows', () => {
    const io = (platform: NodeJS.Platform, files: Record<string, string>, exec: string | null = null) =>
      ({ platform, readFile: (p: string) => files[p] ?? null, exec: () => exec }) as unknown as HostIO
    const linux = workerHostId(io('linux', { '/etc/machine-id': 'abc123\n' }))
    expect(linux).toMatch(/^[0-9a-f]{64}$/)
    expect(linux).not.toContain('abc123')
    const win = workerHostId(io('win32', {}, '\r\n    MachineGuid    REG_SZ    4c4c4544-0042-3510-8051-b4c04f4d3332\r\n'))
    expect(win).toMatch(/^[0-9a-f]{64}$/)
    expect(workerHostId(io('win32', {}, null))).toBeNull()
  })
})

describe('the Cursor account a worker may spend', () => {
  const out = 'Logged in as worker.account@example.com'
  it('counts a sign-in as another account as signed out, and leaves unclear answers unclear', () => {
    expect(cursorStateFor({ state: 'signed_in', output: out }, 'worker.account@example.com')).toBe('signed_in')
    expect(cursorStateFor({ state: 'signed_in', output: out }, 'someone@else.com')).toBe('signed_out')
    expect(cursorStateFor({ state: 'unknown', output: '' }, 'someone@else.com')).toBe('unknown')
    expect(cursorStateFor({ state: 'signed_in', output: out }, undefined)).toBe('signed_in')
  })
})

describe('a first-time user test the console queued (ADR 0053 amendment)', () => {
  const PASSWORD = 'test-fixture-not-a-real-password'
  const testClaim = ok({
    claim: {
      id: CLAIM,
      kind: 'fresh_eyes',
      laneId: LANE,
      model: null,
      freshEyes: { runId: '20261028-090000-ab12', url: 'https://glot.it/', goal: 'sign up', sessions: 1, successText: null, dryRun: false, accounts: [{ email: 'fresh-eyes-abc@synthetic.kensaur.us', password: PASSWORD, name: 'Fresh Eyes' }] },
    },
  })

  it('says in its heartbeat that it runs these tests only when it can', async () => {
    const without = harness()
    await without.daemon.tick()
    // Every daemon of this version fixes combined claims (ADR 0111) and passes a person's changes to its agent.
    expect((without.calls[0]!.body as { host: { takes: string[] } }).host.takes).toEqual(['fix_together', 'person_answer', 'continue_pr'])
    const able = harness({ freshEyes: async () => ({ result: 'ran', detail: 'ok' }) })
    await able.daemon.tick()
    expect((able.calls[0]!.body as { host: { takes: string[] } }).host.takes).toEqual(['fresh_eyes', 'fresh_eyes_persona', 'fix_together', 'person_answer', 'continue_pr'])
  })

  it('a fix lane runs it before its own work, reports ran, and never logs the test account', async () => {
    const seen: unknown[] = []
    const { daemon, calls, logs, runs } = harness({
      claim: [testClaim],
      freshEyes: async (t, o) => {
        seen.push({ t, projectId: o.projectId })
        return { result: 'ran', detail: '1 of 1 session(s) reached the goal' }
      },
    })
    await daemon.tick()
    await daemon.settle()
    expect(runs).toHaveLength(0)
    expect(seen).toEqual([{ t: expect.objectContaining({ runId: '20261028-090000-ab12', accounts: [expect.objectContaining({ password: PASSWORD })] }), projectId: P1 }])
    expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ outcome: 'ran', failureKind: null })
    expect(logs.join(' / ')).not.toContain(PASSWORD)
    expect(logs.join(' / ')).not.toContain('synthetic.kensaur.us')
    expect(logs.join(' / ')).toContain('first-time user test 20261028-090000-ab12')
  })

  it('gives a test back when this CLI cannot run it', async () => {
    const { daemon, calls } = harness({ claim: [testClaim] })
    await daemon.tick()
    expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ outcome: 'skipped' })
  })

  it('asks for work at once when the heartbeat says a test waits for its lane', async () => {
    const wake = ok({ hostId: 'h', guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: CFG }], refused: [], renewed: [], lost: [], wake: [LANE] })
    const { daemon, calls } = harness({ heartbeat: (n) => (n === 2 ? wake : undefined), freshEyes: async () => ({ result: 'ran', detail: 'ok' }) })
    await daemon.tick()
    expect(calls.filter((c) => c.path === '/v1/worker/claim')).toHaveLength(1)
    // Idle: the lane would wait 15 minutes; the wake makes it ask on the next beat.
    await daemon.tick()
    expect(calls.filter((c) => c.path === '/v1/worker/claim')).toHaveLength(2)
    await daemon.tick()
    expect(calls.filter((c) => c.path === '/v1/worker/claim')).toHaveLength(2)
  })
})

describe('what the console sees of a run (ADR 0048 amendment 2026-10-28)', () => {
  const T0 = Date.parse('2026-10-28T08:00:00Z')

  it('sends the stage, its age, the model, cleaned log lines and which lane holds the agent space', async () => {
    let clock = T0
    let release: () => void = () => {}
    const { daemon, calls } = harness({
      claim: [claimReply],
      extra: { now: () => clock },
      workOne: async (_api, _d, o) => {
        o.log('  agent: cursor-agent in /home/mushi-agent/.cache/mushi/work/glot/2000000a (up to 30 min)')
        o.onStage?.('agent')
        clock += 20 * 60_000
        o.onStage?.('commit')
        o.log('  git push https://x-access-token:ghs_abcdefghijklmnopqrstuvwxyz0123@github.com/kensaurus/glot.it.git as worker.account@example.com')
        o.log('  12 | const secret = process.env.KEY')
        await new Promise<void>((r) => (release = r))
        return { reportId: R1, result: 'failed', failureKind: 'infra', outcome: 'failed (infra): git commit timed out after 25 min' }
      },
    })
    await daemon.tick()
    clock += 4 * 3600_000
    await daemon.tick()
    const hb = calls.filter((c) => c.path === '/v1/worker/heartbeat')[1]!.body as { status: { slots: unknown[] }; lanes: Array<{ status: { inflight: Array<Record<string, unknown>> } }> }
    const [run] = hb.lanes[0]!.status.inflight
    expect(run).toMatchObject({ runId: CLAIM, kind: 'fix', reportId: R1, stage: 'commit', stageSec: 4 * 3600, ageSec: 4 * 3600 + 20 * 60, model: 'claude-opus-5-5-medium' })
    expect(hb.status.slots).toEqual([{ lane: 'glot', runId: CLAIM, kind: 'fix', ageSec: 4 * 3600 + 20 * 60, stage: 'commit', stageSec: 4 * 3600 }])
    const log = (run!.log as string[]).join(' / ')
    expect(log).toContain('…/2000000a')
    expect(log).not.toContain('/home/mushi-agent')
    expect(log).not.toContain('ghs_')
    expect(log).not.toContain('worker.account')
    expect(log).toContain('w***@e***.com')
    expect(log).not.toContain('process.env.KEY')
    release()
    await daemon.settle()
    clock += 60_000
    await daemon.tick()
    const after = calls.filter((c) => c.path === '/v1/worker/heartbeat')[2]!.body as { status: { slots: unknown[] }; lanes: Array<{ status: { inflight: unknown[] } }> }
    expect(after.lanes[0]!.status.inflight).toEqual([])
    expect(after.status.slots).toEqual([])
  })

  it('says how long a lane has waited, and why the machine waits', async () => {
    let clock = T0
    const { daemon, calls } = harness({ extra: { now: () => clock }, readings: { memAvailableGb: 2 } })
    await daemon.tick()
    clock += 30 * 60_000
    await daemon.tick()
    clock += 30 * 60_000
    await daemon.tick()
    const hb = calls.filter((c) => c.path === '/v1/worker/heartbeat')[2]!.body as { status: Record<string, unknown>; lanes: Array<{ status: Record<string, unknown> }> }
    expect(hb.lanes[0]!.status).toMatchObject({ state: 'mem-wait', stateSec: 30 * 60 })
    expect(hb.status).toMatchObject({ state: 'mem-wait', waitWhy: '2 GB free, under the 5 GB floor' })
  })

  it('re-checks the account when the console asks, and keeps a lane whose clone is broken out of work', async () => {
    let rechecks = 0
    const answer = ok({ hostId: 'h', guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: CFG }], refused: [], renewed: [], lost: [], recheckAccount: true })
    const { daemon, calls } = harness({
      heartbeat: answer,
      claim: [claimReply],
      extra: { recheck: () => rechecks++, notReady: new Map([['glot', 'Its folder on /home/u/glot is not a git clone']]), cursorAccount: 'worker.account@example.com' },
      readings: { checks: { cursor: { result: 'timed_out', at: Date.parse('2026-10-27T11:50:00Z'), detail: 'timed out after 90 s' } } },
    })
    await daemon.tick()
    expect(rechecks).toBe(1)
    expect(calls.some((c) => c.path === '/v1/worker/claim')).toBe(false)
    expect(daemon.lanes[0]!.state).toBe('not-ready')
    await daemon.tick()
    const hb = calls.filter((c) => c.path === '/v1/worker/heartbeat')[1]!.body as { status: { checks: Record<string, unknown> } }
    expect(hb.status.checks).toEqual({
      cursor: { result: 'timed_out', ageSec: 600, detail: 'timed out after 90 s', account: 'w***@e***.com' },
      notReady: [{ lane: 'glot', problem: 'Its folder on …/glot is not a git clone' }],
    })
  })
})

describe("the capture browser in the heartbeat (overseas-ci, 2026-12-05)", () => {
  it('says the browser is missing, so the console shows why web and branch captures fail', async () => {
    const answer = ok({ hostId: 'h', guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: CFG }], refused: [], renewed: [], lost: [] })
    const { daemon, calls } = harness({
      heartbeat: answer,
      claim: [claimReply],
      extra: { browserCheck: () => ({ result: 'missing', detail: 'no Chromium in the Playwright browsers folder' }) },
    })
    await daemon.tick()
    const hb = calls.filter((c) => c.path === '/v1/worker/heartbeat')[0]!.body as { status: { checks: Record<string, unknown> } }
    expect(hb.status.checks.browser).toEqual({ result: 'missing', detail: 'no Chromium in the Playwright browsers folder' })
  })

  it('sends nothing when the worker takes no such captures, or the check throws', async () => {
    const answer = ok({ hostId: 'h', guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: CFG }], refused: [], renewed: [], lost: [] })
    for (const extra of [{}, { browserCheck: () => { throw new Error('EACCES') } }]) {
      const { daemon, calls } = harness({ heartbeat: answer, claim: [claimReply], extra })
      await daemon.tick()
      const hb = calls.filter((c) => c.path === '/v1/worker/heartbeat')[0]!.body as { status: { checks: Record<string, unknown> } }
      expect(hb.status.checks).not.toHaveProperty('browser')
    }
  })
})

describe('the machine readings behind the gate', () => {
  const proc = (code: number | null, stdout = '', stderr = '', timedOut = false) => ({ code, stdout, stderr, timedOut })

  it('reports a timed-out account check as timed out, and runs later checks in the background', async () => {
    let clock = 0
    let checks = 0
    let finish: (v: { state: 'unknown'; detail: string; output: string }) => void = () => {}
    const r = createHostReadings({
      cursorAccount: 'worker.account@example.com',
      now: () => clock,
      log: () => {},
      memGb: () => 20,
      load: () => 37.2,
      cpus: () => 16,
      run: async () => proc(0, '4900'),
      checkCursor: async () => {
        checks++
        if (checks === 1) return { state: 'unknown', detail: 'timed out after 90 s', output: '' }
        return new Promise((res) => (finish = res))
      },
    })
    const first = await r.read()
    expect(first.checks?.cursor).toMatchObject({ result: 'timed_out', detail: 'timed out after 90 s' })
    expect(first.checks?.gh).toMatchObject({ result: 'signed_in' })
    expect(first).toMatchObject({ load1: 37.2, cpus: 16, ghRemaining: 4900, cursor: 'unknown' })
    r.recheck()
    clock += 1000
    // The second check hangs; the reading still answers at once.
    const second = await r.read()
    expect(checks).toBe(2)
    expect(second.checks?.cursor?.result).toBe('timed_out')
    finish({ state: 'unknown', detail: 'still nothing', output: '' })
  })

  it('reads a gh call that asks for a login as signed out, which the gate waits on', async () => {
    const r = createHostReadings({
      now: () => 0,
      log: () => {},
      memGb: () => 20,
      run: async () => proc(4, '', 'To get started with GitHub CLI, please run:  gh auth login'),
      checkCursor: async () => ({ state: 'signed_in', detail: 'Logged in', output: 'Logged in as a@b.co' }),
    })
    const got = await r.read()
    expect(got.gh).toBe('signed_out')
    expect(got.checks?.cursor?.result).toBe('expected')
  })
})

describe('each agent reports its sign-in under its own name (2026-12-02)', () => {
  const proc = (code: number | null, stdout = '', stderr = '') => ({ code, stdout, stderr, timedOut: false })
  it('a Claude Code machine files `claude auth status` under checks.claude, never under cursor', async () => {
    const r = createHostReadings({
      agent: 'claude',
      now: () => 0,
      log: () => {},
      memGb: () => 20,
      run: async () => proc(0, '5000', ''),
      checkCursor: async () => ({ state: 'signed_in', detail: 'logged in (claude.ai)', output: 'Logged in via claude.ai' }),
    })
    const got = await r.read()
    expect(got.checks?.claude).toMatchObject({ result: 'expected', detail: 'logged in (claude.ai)' })
    expect(got.checks?.cursor).toBeUndefined()
  })

  it("Cursor's own check rides beside it, with the account the console named", async () => {
    const r = createHostReadings({
      agent: 'claude',
      now: () => 0,
      log: () => {},
      memGb: () => 20,
      run: async () => proc(0, '5000', ''),
      checkCursor: async () => ({ state: 'signed_in', detail: 'logged in (claude.ai)', output: '' }),
      otherCursor: () => ({ result: 'expected', at: 0, detail: 'Logged in as k@example.com', account: 'k@example.com' }),
    })
    const got = await r.read()
    expect(got.checks?.cursor).toMatchObject({ result: 'expected', account: 'k@example.com' })
    expect(got.checks?.claude?.detail).toBe('logged in (claude.ai)')
  })

  it('the heartbeat sends checks.claude, and checks.cursor only from cursor-agent with its masked account', async () => {
    const at = Date.parse('2026-10-27T11:59:00Z')
    const { daemon, calls } = harness({
      extra: { agent: 'claude' },
      readings: { checks: { claude: { result: 'expected', at, detail: 'logged in (claude.ai)' } } },
    })
    await daemon.tick()
    await daemon.tick()
    const hb = calls.filter((c) => c.path === '/v1/worker/heartbeat')[1]!.body as { status: { checks: Record<string, unknown> } }
    expect(hb.status.checks.claude).toMatchObject({ result: 'expected', detail: 'logged in (claude.ai)' })
    expect(hb.status.checks).not.toHaveProperty('cursor')

    const both = harness({
      extra: { agent: 'claude' },
      readings: {
        checks: {
          claude: { result: 'expected', at, detail: 'logged in (claude.ai)' },
          cursor: { result: 'expected', at, detail: 'Logged in', account: 'kenji@example.com' },
        },
      },
    })
    await both.daemon.tick()
    await both.daemon.tick()
    const hb2 = both.calls.filter((c) => c.path === '/v1/worker/heartbeat')[1]!.body as { status: { checks: { cursor: { account: string | null } } } }
    expect(hb2.status.checks.cursor.account).toBe('k***@e***.com')
  })
})

describe('the agent a lane asks for (ADR 0080)', () => {
  const hbWith = (agent: unknown) =>
    ok({ hostId: 'h', guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: CFG, agent }], refused: [], renewed: [], lost: [] })
  const watch = (state: Record<string, 'signed_in' | 'signed_out' | 'missing' | 'unknown'>) => ({
    poll: () => undefined,
    ready: (a: string) => state[a] ?? 'unknown',
    recheck: () => undefined,
    report: () => ({ agentChecks: {}, models: { cursor: ['grok-4.7-xhigh-fast'] } }),
  })

  it('runs Cursor with the lane model on a Claude Code machine when Cursor is signed in', async () => {
    const { daemon, runs, calls } = harness({ heartbeat: hbWith('cursor'), claim: [ok({ claim: { id: CLAIM, laneId: LANE, agent: 'cursor', model: 'grok-4.7-xhigh-fast', report: { id: R1, summary: 'x', fix_attempts: [] }, earlier: [] } })], extra: { agent: 'claude', agentWatch: watch({ cursor: 'signed_in' }) } })
    await daemon.tick()
    await daemon.settle()
    expect(runs[0]![2]).toMatchObject({ agent: 'cursor', model: 'grok-4.7-xhigh-fast' })
    // ADR 0121: the outcome names what actually ran.
    expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ ranAs: { agent: 'cursor', model: 'grok-4.7-xhigh-fast' } })
    const hb = calls.filter((c) => c.path === '/v1/worker/heartbeat')[0]!.body as { host: { can: string[] }; status: { models?: unknown } }
    expect(hb.host.can).toContain('lane_agent')
    expect(hb.status.models).toEqual({ cursor: ['grok-4.7-xhigh-fast'] })
  })

  it('falls back to the machine default, with Claude Code\'s default model, when Cursor is not installed, and says so', async () => {
    const { daemon, runs, calls, logs } = harness({ heartbeat: hbWith('cursor'), claim: [ok({ claim: { id: CLAIM, laneId: LANE, agent: 'cursor', model: 'grok-4.7-xhigh-fast', report: { id: R1, summary: 'x', fix_attempts: [] }, earlier: [] } })], extra: { agent: 'claude', agentWatch: watch({ cursor: 'missing' }) } })
    await daemon.tick()
    await daemon.settle()
    expect(runs[0]![2]).toMatchObject({ agent: 'claude', model: undefined })
    expect(logs.join('\n')).toMatch(/asked for Cursor, but Cursor is not installed on this machine: running Claude Code instead/)
    // ADR 0121: the claim must not keep reading "Cursor · grok": the outcome says Claude Code on its default ran.
    expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ ranAs: { agent: 'claude', model: null } })
    await daemon.tick()
    const lane = (calls.filter((c) => c.path === '/v1/worker/heartbeat')[1]!.body as { lanes: Array<{ status: Record<string, unknown> }> }).lanes[0]!
    expect(lane.status).toMatchObject({ agent: 'claude', agentFallback: 'missing' })
  })

  it('a spent Cursor account sends only its lanes back to the default, never idles the Claude Code lanes', async () => {
    const spent = { reportId: R1, result: 'failed' as const, failureKind: 'infra' as const, agentUnavailable: true, outcome: 'failed (infra): the Cursor agent could not run (usage or sign-in): Increase limits', fixId: 'f1' }
    const claim = ok({ claim: { id: CLAIM, laneId: LANE, agent: 'cursor', model: null, report: { id: R1, summary: 'x', fix_attempts: [] }, earlier: [] } })
    const used: string[] = []
    const { daemon, calls } = harness({
      heartbeat: hbWith('cursor'),
      claim: [claim, claim],
      workOne: async (_api, _d, o) => {
        used.push(o.agent!)
        return o.agent === 'cursor' ? spent : { reportId: R1, result: 'no_change', outcome: 'no change' }
      },
      extra: { agent: 'claude', agentWatch: watch({ cursor: 'signed_in' }) },
    })
    await daemon.tick()
    await daemon.settle()
    await daemon.tick()
    await daemon.settle()
    expect(calls.filter((c) => c.path === '/v1/worker/claim')).toHaveLength(2)
    expect(used).toEqual(['cursor', 'claude'])
  })

  it('a lane with no agent of its own runs the machine default, and an unknown agent word counts as none', async () => {
    const { daemon, runs } = harness({ heartbeat: hbWith('gemini'), claim: [claimReply], extra: { agent: 'claude', agentWatch: watch({ cursor: 'signed_in' }) } })
    await daemon.tick()
    await daemon.settle()
    expect(runs[0]![2]).toMatchObject({ agent: 'claude' })
  })

  it('modelFor drops Claude Code aliases for Cursor', () => {
    expect(modelFor('cursor', 'opus')).toBeUndefined()
    expect(modelFor('cursor', 'claude-4.5-sonnet')).toBe('claude-4.5-sonnet')
  })
})

describe('the sandbox, on the daemon (ADR 0087)', () => {
  it('hands its sandbox to every fix run', async () => {
    const { daemon, runs } = harness({ claim: [claimReply] })
    await daemon.tick()
    await daemon.settle()
    expect(runs).toHaveLength(1)
    expect(runs[0]![2].sandbox).toBe(FAKE_SANDBOX)
  })

  it("without a sandbox no agent starts: the claim fails at once as the machine's", async () => {
    const { daemon, runs, calls } = harness({ claim: [claimReply], extra: { sandbox: undefined } })
    await daemon.tick()
    await daemon.settle()
    expect(runs).toHaveLength(0)
    const done = calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)
    expect(done?.body).toMatchObject({ outcome: 'failed', failureKind: 'infra', detail: expect.stringMatching(/no sandbox on this machine/) })
  })

  it('says in the heartbeat where the agents run', async () => {
    const { daemon, calls } = harness({ extra: { sandboxStatus: { state: 'none', detail: 'bubblewrap (bwrap) is not installed. Install it' } } })
    await daemon.tick()
    expect((calls[0]!.body as { status: { sandbox: unknown } }).status.sandbox).toEqual({ state: 'none', detail: 'bubblewrap (bwrap) is not installed. Install it' })
  })

  it('keeps a lane out with a problem that says why and what to do', () => {
    expect(noSandboxProblem('bubblewrap (bwrap) is not installed', 'Install it (sudo apt install bubblewrap).')).toBe(
      'No sandbox for coding agents on this machine (bubblewrap (bwrap) is not installed), so this lane takes no work. Install it (sudo apt install bubblewrap).',
    )
  })
})

describe('Cursor accounts on one machine (ADR 0109)', () => {
  const T = Date.parse('2026-10-27T12:00:00Z')
  const ACCOUNTS = [
    { id: 'main', keyEnv: 'CURSOR_API_KEY_MAIN', email: 'main@example.com', meter: true },
    { id: 'spare', keyEnv: 'CURSOR_API_KEY_SPARE', meter: true },
  ]
  /** Each account's meter, by its access token. */
  function router(usage: Record<string, { first: number; other: number }>, env: Record<string, string> = { CURSOR_API_KEY_MAIN: 'k-main', CURSOR_API_KEY_SPARE: 'k-spare' }) {
    const fetch = async (url: string, init: { headers: Record<string, string> }) => {
      if (url.endsWith('exchange_user_api_key')) return { status: 200, json: async () => ({ accessToken: `t-${init.headers.Authorization!.slice('Bearer k-'.length)}` }) }
      const u = usage[init.headers.Authorization!.slice('Bearer t-'.length)]!
      return { status: 200, json: async () => ({ planUsage: { autoPercentUsed: u.first, apiPercentUsed: u.other }, billingCycleEnd: String(T + 5 * 86_400_000) }) }
    }
    return createAccountRouter({ accounts: ACCOUNTS, env, fetch, now: () => T, log: () => {} })
  }
  /** The fake sandbox, with a view per key that remembers which key it runs on. */
  const keyed = { ...FAKE_SANDBOX, forCursorKey: (key: string) => ({ ...FAKE_SANDBOX, keyedTo: key }) } as unknown as Sandbox
  const keyOf = (o: { sandbox?: unknown }) => (o.sandbox as { keyedTo?: string }).keyedTo
  const cursorClaim = (id: string) => ok({ claim: { id, laneId: LANE, agent: 'cursor', model: 'grok-4.7-xhigh', report: { id: R1, summary: 'x', fix_attempts: [] }, earlier: [] } })
  const C2 = '8000000b-0000-4000-8000-000000000000'
  const spent = { reportId: R1, result: 'failed' as const, failureKind: 'infra' as const, agentUnavailable: true, outcome: 'failed (infra): the Cursor agent could not run (usage or sign-in): You are out of usage. Increase limits', fixId: 'f1' }

  it("runs a claim on the account with room, on that account's key, and says which account paid", async () => {
    const accounts = router({ main: { first: 99, other: 99 }, spare: { first: 20, other: 20 } })
    const keys: Array<string | undefined> = []
    const { daemon, calls } = harness({
      claim: [cursorClaim(CLAIM)],
      workOne: async (_api, _d, o) => (keys.push(keyOf(o)), { reportId: R1, result: 'no_change', outcome: 'no change' }),
      extra: { accounts, sandbox: keyed },
    })
    await daemon.tick()
    await daemon.settle()
    expect(keys).toEqual(['k-spare'])
    expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ outcome: 'no_change', account: { id: 'spare', spent: false } })
  })

  it('a spent account sends the next claim to the other one; no lane waits and no machine failure is counted', async () => {
    const accounts = router({ main: { first: 20, other: 20 }, spare: { first: 40, other: 40 } })
    const keys: Array<string | undefined> = []
    const { daemon, calls, logs } = harness({
      claim: [cursorClaim(CLAIM), cursorClaim(C2)],
      workOne: async (_api, _d, o) => {
        keys.push(keyOf(o))
        return keyOf(o) === 'k-main' ? spent : { reportId: R1, result: 'no_change', outcome: 'no change' }
      },
      extra: { accounts, sandbox: keyed },
    })
    await daemon.tick()
    await daemon.settle()
    await daemon.tick()
    await daemon.settle()
    expect(keys).toEqual(['k-main', 'k-spare'])
    expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ failureKind: 'infra', account: { id: 'main', spent: true } })
    expect(logs.join('\n')).not.toMatch(/no lane claims for 30 min/)
    expect(daemon.lanes[0]!.infraStreak).toBe(0)
  })

  it('claims nothing while no account can take a run, and says why for the machine', async () => {
    const accounts = router({ main: { first: 99, other: 99 }, spare: { first: 99, other: 99 } })
    const { daemon, calls } = harness({ claim: [cursorClaim(CLAIM)], extra: { accounts, sandbox: keyed } })
    await daemon.tick()
    expect(calls.some((c) => c.path === '/v1/worker/claim')).toBe(false)
    expect(daemon.lanes[0]!.state).toBe('account-wait')
    expect(daemon.hostState).toBe('account-wait')
    await daemon.tick()
    const hb = calls.filter((c) => c.path === '/v1/worker/heartbeat')[1]!.body as { status: { waitWhy?: string; accounts: Array<Record<string, unknown>> } }
    expect(hb.status.waitWhy).toMatch(/No Cursor account can take a run: main is at its cap; spare is at its cap/)
    expect(hb.status.accounts.map((a) => [a.id, a.state, a.first])).toEqual([['main', 'ready', 99], ['spare', 'ready', 99]])
    expect(JSON.stringify(hb)).not.toMatch(/k-main|k-spare|t-main|t-spare|main@example/)
  })

  it("follows the console: a stopped account takes nothing, and the order it sets wins", async () => {
    const accounts = router({ main: { first: 10, other: 10 }, spare: { first: 10, other: 10 } })
    const routing = { paused: false, allowUnmetered: false, accounts: [{ id: 'main', priority: 1, enabled: false, capFirst: 98, capOther: 98 }, { id: 'spare', priority: 2, enabled: true, capFirst: 98, capOther: 98 }] }
    const keys: Array<string | undefined> = []
    const { daemon } = harness({
      heartbeat: ok({ hostId: 'h', guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: CFG }], refused: [], renewed: [], lost: [], accountRouting: routing }),
      claim: [cursorClaim(CLAIM)],
      workOne: async (_api, _d, o) => (keys.push(keyOf(o)), { reportId: R1, result: 'no_change', outcome: 'no change' }),
      extra: { accounts, sandbox: keyed },
    })
    await daemon.tick()
    await daemon.settle()
    expect(keys).toEqual(['k-spare'])
  })

  it('a sandbox that cannot bind a key fails the claim as the machine, never on the wrong account', async () => {
    const accounts = router({ main: { first: 10, other: 10 }, spare: { first: 10, other: 10 } })
    let started = 0
    const { daemon, calls } = harness({ claim: [cursorClaim(CLAIM)], workOne: async () => (started++, { reportId: R1, result: 'no_change', outcome: 'no change' }), extra: { accounts } })
    await daemon.tick()
    await daemon.settle()
    expect(started).toBe(0)
    expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ outcome: 'failed', detail: expect.stringMatching(/cannot run Cursor on a chosen account/) })
  })
})

describe('continuing a pull request with what a person asked for (MB-007)', () => {
  const target = { fixId: 'f1f1f1f1-0000-4000-8000-000000000000', prUrl: 'https://github.com/o/r/pull/7', branch: 'bugfix/x', headSha: 'a'.repeat(40), prompt: 'Keep the old total.' }
  const reply = (t: unknown) => ok({ claim: { id: CLAIM, kind: 'fix', laneId: LANE, model: null, report: { id: R1 }, continue: t } })
  const doneOf = (calls: Array<{ path: string; body: unknown }>) => calls.find((c) => c.path.endsWith('/done'))?.body

  it('runs the server prompt on the pull request branch, never a new fix, and reports the pushed commit', async () => {
    const seen: unknown[] = []
    const { daemon, calls, runs } = harness({ claim: [reply(target)], extra: { followUpOne: (async (...a: unknown[]) => { seen.push(a[1], a[3]); return { fixId: target.fixId, outcome: 'pushed bbbbbbb', headAfter: 'b'.repeat(40) } }) as never } })
    await daemon.tick()
    await daemon.settle()
    expect(runs).toEqual([])
    expect(seen).toEqual([{ fixId: target.fixId, prUrl: target.prUrl }, target])
    expect(doneOf(calls)).toMatchObject({ outcome: 'pushed', headAfter: 'b'.repeat(40) })
  })

  it('reports no change and a failure as they are', async () => {
    for (const [outcome, result] of [['no change: the API has to stay', 'no_change'], ['failed: git fetch', 'failed']] as const) {
      const { daemon, calls } = harness({ claim: [reply(target)], extra: { followUpOne: async () => ({ fixId: 'x', outcome }) } })
      await daemon.tick()
      await daemon.settle()
      expect(doneOf(calls)).toMatchObject({ outcome: result, detail: outcome })
    }
  })

  it('gives a claim back whose target is not a branch and a commit', async () => {
    for (const bad of [{ ...target, branch: '--upload-pack=x' }, { ...target, headSha: 'HEAD' }, { ...target, prompt: '' }]) {
      const { daemon, calls, runs } = harness({ claim: [reply(bad)] })
      await daemon.tick()
      await daemon.settle()
      expect(runs).toEqual([])
      expect(doneOf(calls)).toMatchObject({ outcome: 'skipped' })
    }
  })
})

describe('upkeep jobs (ADR 0161)', () => {
  const upkeep = { id: '9100000a-0000-4000-8000-000000000000', number: 3, holdId: '9200000a-0000-4000-8000-000000000000', heldUntil: '2026-10-27T12:45:00Z', job: { id: 'aaaaaaaa-3', start: 'a'.repeat(40), item: { kind: 'unused', names: ['old'], files: ['src/a.ts'], size: 3 } } }
  const upkeepReply = ok({ claim: { id: CLAIM, kind: 'upkeep', laneId: LANE, projectId: P1, model: 'grok-4.7-xhigh-fast', agent: 'cursor', upkeep } })
  type Run = NonNullable<DaemonDeps['runUpkeepJob']>
  const takes = (calls: Array<{ path: string; body: unknown }>, n = 0) => (calls.filter((c) => c.path === '/v1/worker/heartbeat')[n]!.body as { host: { takes: string[] } }).host.takes
  const doneOf = (calls: Array<{ path: string; body: unknown }>) => calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)?.body

  it('says it takes them only while Cursor is signed in and its runs are in the sandbox', async () => {
    const good = harness()
    await good.daemon.tick()
    await good.daemon.tick()
    // The first heartbeat goes out before the sign-in is known.
    expect([takes(good.calls, 0).includes('upkeep'), takes(good.calls, 1).includes('upkeep')]).toEqual([false, true])
    const others: Array<Parameters<typeof harness>[0]> = [
      { readings: { cursor: 'signed_out' } },
      { readings: { cursor: 'unknown' } },
      { extra: { sandbox: { ...FAKE_SANDBOX, state: 'off' } as Sandbox } },
      { extra: { sandbox: undefined } },
      { extra: { agent: 'claude' } },
    ]
    for (const o of others) {
      const h = harness(o)
      await h.daemon.tick()
      await h.daemon.tick()
      expect(takes(h.calls, 1), JSON.stringify(o)).not.toContain('upkeep')
    }
  })

  it("runs one in the lane's clone with Cursor and reports how it ended", async () => {
    const runs: Array<Parameters<Run>> = []
    const { daemon, calls } = harness({ claim: [upkeepReply], extra: { runUpkeepJob: async (...a) => { runs.push(a); return { result: 'pushed', detail: 'job 3', headAfter: 'b'.repeat(40) } } } })
    await daemon.tick()
    await daemon.settle()
    expect(runs[0]![0]).toMatchObject({ jobId: upkeep.id, holdId: upkeep.holdId, number: 3 })
    expect(runs[0]![1]).toMatchObject({ repoDir: '/home/u/glot', projectId: P1, model: 'grok-4.7-xhigh-fast', sandbox: FAKE_SANDBOX })
    expect(doneOf(calls)).toMatchObject({ outcome: 'pushed', headAfter: 'b'.repeat(40), ranAs: { agent: 'cursor' } })
  })

  it('gives one back untouched where Cursor cannot run it: never on another agent, never outside the sandbox', async () => {
    const never: Run = async () => { throw new Error('unexpected upkeep run') }
    const cases: Array<Parameters<typeof harness>[0]> = [
      // A Claude Code machine whose Cursor is signed out would fall back to Claude Code.
      { extra: { agent: 'claude', agentWatch: { ready: () => 'signed_out', poll: () => undefined, recheck: () => undefined, report: () => ({ agentChecks: {}, models: {} }) } as never } },
      { extra: { sandbox: { ...FAKE_SANDBOX, state: 'off' } as Sandbox } },
      { lane: { mode: 'skill' } },
    ]
    for (const o of cases) {
      const { daemon, calls } = harness({ ...o, claim: [upkeepReply], extra: { ...o!.extra, runUpkeepJob: never } })
      await daemon.tick()
      await daemon.settle()
      expect(doneOf(calls)).toMatchObject({ outcome: 'skipped', failureKind: null })
    }
  })
})
