import { describe, expect, it } from 'vitest'
import type { ApiResult } from '../cli-shared.js'
import { createDaemon, type DaemonDeps } from './daemon.js'
import type { WorkerConfig } from './protocol.js'

// Local models P0: a daemon with a local model server answers the app's shadow runs.

const P1 = '67a6453c-375d-41d7-833a-b33471159442'
const LANE = '7000000a-0000-4000-8000-000000000000'
const JOB = '9000000a-0000-4000-8000-000000000000'
const CFG = { paused: false, concurrency: 1, model: null, mode: 'fix', stop_at: null, drain: false, prune_own: false }
const CONFIG: WorkerConfig = { version: 1, lanes: [{ name: 'glot', projectId: P1, repoDir: '/home/u/glot' }] }
const ok = (data: unknown): ApiResult<unknown> => ({ ok: true, data })
const INFER = { task: 'fast-filter:stage1', model: 'qwen3:8b', system: 'secret system prompt', user: 'the reporter text', schema: { type: 'object' }, maxTokens: 800 }

function harness(infer?: DaemonDeps['infer']) {
  const calls: Array<{ path: string; body: unknown }> = []
  const logs: string[] = []
  const claims = [ok({ claim: { id: JOB, kind: 'infer', laneId: LANE, projectId: P1, model: null, infer: INFER } })]
  const deps: DaemonDeps = {
    call: (async (path: string, init?: RequestInit) => {
      calls.push({ path, body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (path === '/v1/worker/heartbeat') return ok({ hostId: 'h', guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, lanes: [{ id: LANE, name: 'glot', projectId: P1, config: CFG }], refused: [], renewed: [], lost: [] })
      if (path.includes('/local-followups')) return ok({ fixes: [] })
      if (path === '/v1/worker/claim') return claims.shift() ?? ok({ claim: null })
      if (path.startsWith('/v1/worker/infer/')) return ok({ valid: true, agrees: true })
      if (path.startsWith('/v1/worker/claims/')) return ok({ requeued: false })
      return { ok: false, error: { code: 'NOT_FOUND', message: path } }
    }) as DaemonDeps['call'],
    workOne: async () => {
      throw new Error('unexpected fix run')
    },
    followUpOne: async () => ({ fixId: 'x', outcome: 'no change' }),
    readings: async () => ({ memAvailableGb: 12, ghRemaining: 4000, cursor: 'signed_in' }),
    now: () => Date.parse('2026-12-06T10:00:00Z'),
    log: (l) => logs.push(l),
    host: { hostId: 'a'.repeat(64), hostname: 'k', platform: 'linux', version: '0.45.0' },
    ...(infer ? { infer } : {}),
  }
  return { daemon: createDaemon(CONFIG, deps), calls, logs }
}

describe('shadow runs on the daemon', () => {
  it('says it takes them only with a local model server', async () => {
    const without = harness()
    await without.daemon.tick()
    expect((without.calls[0]!.body as { host: { takes: string[] } }).host.takes).not.toContain('local_infer')
    const able = harness(async () => ({ model: 'qwen3:8b', output: {}, error: null, latencyMs: 5, inputTokens: null, outputTokens: null, digest: null }))
    await able.daemon.tick()
    expect((able.calls[0]!.body as { host: { takes: string[] } }).host.takes).toContain('local_infer')
  })

  it('posts the local answer to the job, never ends a claim, and never logs the prompt', async () => {
    const answer = { model: 'qwen3:8b', output: { category: 'bug', severity: 'low' }, error: null, latencyMs: 900, inputTokens: 100, outputTokens: 20, digest: 'sha256:abc' }
    const asked: unknown[] = []
    const { daemon, calls, logs } = harness(async (t) => {
      asked.push(t)
      return answer
    })
    await daemon.tick()
    await daemon.settle()
    expect(asked).toEqual([INFER])
    expect(calls.find((c) => c.path === `/v1/worker/infer/${JOB}/result`)!.body).toEqual(answer)
    expect(calls.some((c) => c.path.startsWith(`/v1/worker/claims/${JOB}`))).toBe(false)
    const text = logs.join(' / ')
    expect(text).toContain('local model shadow run: fast-filter:stage1 on qwen3:8b')
    expect(text).not.toContain('the reporter text')
    expect(text).not.toContain('secret system prompt')
  })

  it('gives an infer claim back when this machine has no local model server', async () => {
    const { daemon, calls } = harness()
    await daemon.tick()
    expect(calls.find((c) => c.path === `/v1/worker/claims/${JOB}/done`)!.body).toMatchObject({ outcome: 'skipped' })
  })
})
