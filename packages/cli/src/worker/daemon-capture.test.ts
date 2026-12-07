import { describe, expect, it } from 'vitest'
import type { ApiResult } from '../cli-shared.js'
import { createDaemon, type DaemonDeps } from './daemon.js'
import type { WorkerConfig } from './protocol.js'

// ADR 0079: the daemon takes a Screens capture only when it can drive an emulator.

const P1 = '67a6453c-375d-41d7-833a-b33471159442'
const LANE = '7000000a-0000-4000-8000-000000000000'
const CLAIM = '8000000a-0000-4000-8000-000000000000'
const CFG = { paused: false, concurrency: 1, model: null, mode: 'fix', stop_at: null, drain: false, prune_own: false }
const CONFIG: WorkerConfig = { version: 1, lanes: [{ name: 'glot', projectId: P1, repoDir: '/home/u/glot' }] }
const APK = 'https://pipelines.example.com/artifact.zip?sig=secret-sig'
const ok = (data: unknown): ApiResult<unknown> => ({ ok: true, data })

const captureClaim = ok({
  claim: {
    id: CLAIM,
    kind: 'capture',
    laneId: LANE,
    model: null,
    capture: { runId: '20261201-100000-ab12', platform: 'android', appId: 'com.example.app', apkUrl: APK, pages: [{ key: '/', path: null, label: 'Launch screen' }] },
  },
})

function harness(capture?: DaemonDeps['capture']) {
  const calls: Array<{ path: string; body: unknown }> = []
  const logs: string[] = []
  const claims = [captureClaim]
  const deps: DaemonDeps = {
    call: (async (path: string, init?: RequestInit) => {
      calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (path === '/v1/worker/heartbeat') return ok({ hostId: 'h', guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: CFG }], refused: [], renewed: [], lost: [] })
      if (path.includes('/local-followups')) return ok({ fixes: [] })
      if (path === '/v1/worker/claim') return claims.shift() ?? ok({ claim: null })
      if (path.startsWith('/v1/worker/claims/')) return ok({ requeued: false })
      return { ok: false, error: { code: 'NOT_FOUND', message: path } }
    }) as DaemonDeps['call'],
    workOne: async () => {
      throw new Error('unexpected fix run')
    },
    followUpOne: async () => ({ fixId: 'x', outcome: 'no change' }),
    readings: async () => ({ memAvailableGb: 12, ghRemaining: 4000, cursor: 'signed_in' }),
    now: () => Date.parse('2026-12-01T10:00:00Z'),
    log: (l) => logs.push(l),
    host: { hostId: 'a'.repeat(64), hostname: 'k', platform: 'windows', version: '0.44.0' },
    ...(capture ? { capture } : {}),
  }
  return { daemon: createDaemon(CONFIG, deps), calls, logs }
}

describe('Screens captures on the daemon', () => {
  it('says it takes captures only when it can drive an emulator', async () => {
    const without = harness()
    await without.daemon.tick()
    // fix_together (ADR 0111) and person_answer (Ask for changes) are in every heartbeat of this version.
    expect((without.calls[0]!.body as { host: { takes: string[] } }).host.takes).toEqual(['fix_together', 'person_answer', 'continue_pr'])
    const able = harness(async () => ({ result: 'ran', detail: 'ok' }))
    await able.daemon.tick()
    expect((able.calls[0]!.body as { host: { takes: string[] } }).host.takes).toEqual(['screens_capture', 'fix_together', 'person_answer', 'continue_pr'])
  })

  it("takes the capture in any lane of the app, with the lane's clone, and never logs the build address", async () => {
    const seen: Array<{ runId: string; claimId: string; repoDir: string }> = []
    const { daemon, calls, logs } = harness(async (t, o) => {
      seen.push({ runId: t.runId, claimId: o.claimId, repoDir: o.repoDir })
      o.log('  device emulator-5554')
      return { result: 'ran', detail: '1 screen(s) taken and sent to Mushi.' }
    })
    await daemon.tick()
    await daemon.settle()
    expect(seen).toEqual([{ runId: '20261201-100000-ab12', claimId: CLAIM, repoDir: '/home/u/glot' }])
    expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ outcome: 'ran', failureKind: null })
    expect(logs.join(' / ')).toContain('Screens capture 20261201-100000-ab12: 1 screen(s) of com.example.app')
    expect(logs.join(' / ')).not.toContain('secret-sig')
  })

  it('gives a capture back when this machine cannot take one', async () => {
    const { daemon, calls } = harness()
    await daemon.tick()
    expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ outcome: 'skipped' })
  })

  it('reports a machine failure as infra so it never counts against the app', async () => {
    const { daemon, calls } = harness(async () => ({ result: 'failed', failureKind: 'infra', detail: 'The capture failed while starting the emulator.' }))
    await daemon.tick()
    await daemon.settle()
    expect(calls.find((c) => c.path === `/v1/worker/claims/${CLAIM}/done`)!.body).toMatchObject({ outcome: 'failed', failureKind: 'infra' })
  })
})
