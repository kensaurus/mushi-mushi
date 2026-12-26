/**
 * The ci-sync pass (ADR 0157): one pass at a time, a cut step is called again with less to do, an
 * error or a late answer never stops the other steps, and what the pass did not reach comes first in
 * the next one. The marks behave as on Postgres (ci-step-marks.runtime.test.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createFakeDb } from './__stubs__/fake-query-recorder.ts'
import { fakeStepMarks } from './__stubs__/fake-step-marks.ts'
import { CI_STEPS, readStepAnswer, runCiPass, type CallStep, type CiStep, type StepAnswer } from '../../supabase/functions/_shared/ci-pass.ts'

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules() })

function setup() {
  const marks = fakeStepMarks()
  const { db } = createFakeDb((q) => marks.answer(q) ?? { data: null })
  return { db, marks }
}
const done = (more = false): StepAnswer => ({ is: 'done', more, data: { more } })
/** Answers per step, in turn; the last one repeats. */
function steps(script: Partial<Record<CiStep, StepAnswer[]>> = {}, onCall: (step: CiStep, run: string) => void = () => {}) {
  const calls: CiStep[] = []
  const call: CallStep = async (step, run) => {
    calls.push(step)
    onCall(step, run)
    const list = script[step] ?? [done()]
    return list.length > 1 ? list.shift()! : list[0]!
  }
  return { call, calls }
}

describe('runCiPass', () => {
  it('calls every step once when nothing is left over, each with an id of its own', async () => {
    const { db, marks } = setup()
    const runs = new Set<string>()
    const s = steps({}, (_s, run) => runs.add(run))
    const r = await runCiPass(db, s.call)
    expect(s.calls).toEqual([...CI_STEPS])
    expect(runs.size).toBe(CI_STEPS.length)
    expect(r).toMatchObject({ held: false, ran: 7, failed: [], next: null })
    expect(marks.get('pass')).toMatchObject({ run: null, payload: null })
  })

  it('a second pass while the first still hands out steps does nothing', async () => {
    const { db } = setup()
    let second: Awaited<ReturnType<typeof runCiPass>> | null = null
    const inner = steps()
    const s = steps()
    const r = await runCiPass(db, async (step, run, wait) => {
      if (step === 'ships') second = await runCiPass(db, inner.call)
      return s.call(step, run, wait)
    })
    expect(second).toMatchObject({ held: true, ran: 0 })
    expect(inner.calls).toEqual([])
    expect(r).toMatchObject({ held: false, ran: 7 })
  })

  it('goes on with a step that has more, up to its share, and reads the batch the operator set', async () => {
    const { db } = setup()
    const s = steps({ attempts: [done(true)], ships: [done(true), done(true), done()] })
    await runCiPass(db, s.call, { batch: 35 })
    expect(s.calls.filter((c) => c === 'attempts')).toHaveLength(4)
    expect(s.calls.filter((c) => c === 'ships')).toHaveLength(3)
  })

  it('an error, a late answer or another holder ends only that step, with its name and time', async () => {
    const { db } = setup()
    const s = steps({ attempts: [{ is: 'failed', why: '500 attempts unreadable' }], ships: [{ is: 'late' }], reverts: [{ is: 'held' }] })
    const r = await runCiPass(db, s.call)
    expect(s.calls).toEqual([...CI_STEPS])
    expect(r.failed).toEqual([{ step: 'attempts', why: '500 attempts unreadable' }])
    expect(r.steps.find((x) => x.step === 'ships')).toMatchObject({ is: 'late', ms: expect.any(Number) })
    const thrown = await runCiPass(db, async (step) => { if (step === 'checks') throw new Error('network'); return done() })
    expect(thrown).toMatchObject({ ran: 6, failed: [{ step: 'checks', why: 'Error: network' }] })
  })

  it('a cut step is free at once and called again; its next claim knows about the cut', async () => {
    const { db, marks } = setup()
    const claim = (step: string, run: string) => (marks.answer({ table: 'claim_ci_step', op: 'rpc', filters: [], modifiers: [], payload: { p_key: step, p_run: run, p_step: true } })!.data as Array<{ claimed: boolean; cuts: number }>)[0]!
    const cuts: number[] = []
    const s = steps({ ships: [{ is: 'cut' }, { is: 'cut' }, done()] }, (step, run) => {
      if (step === 'ships') cuts.push(claim(step, run).cuts)
    })
    const r = await runCiPass(db, s.call)
    expect(cuts).toEqual([0, 1, 2])
    expect(s.calls.slice(-4)).toEqual(['ships', 'reverts', 'pairwise', 'expectations'])
    expect(r.steps.filter((x) => x.step === 'ships').map((x) => x.is)).toEqual(['cut', 'cut', 'done'])
  })

  it('a cut nobody noted is not tried again with the same size', async () => {
    const { db } = setup()
    const s = steps({ fixing: [{ is: 'cut' }] })
    await runCiPass(db, s.call)
    expect(s.calls.filter((c) => c === 'fixing')).toHaveLength(1)
  })

  it('stops before the answer would come too late, and notes where the next pass starts', async () => {
    const { db } = setup()
    let now = 0
    const slow = steps({ attempts: [done(true)] })
    const r = await runCiPass(db, async (step, run, wait) => { now += 45_000; return slow.call(step, run, wait) }, { clock: () => now })
    expect(slow.calls).toEqual(['checks', 'attempts'])
    // attempts had its turn in this pass.
    expect(r.next).toBe('fixing')
  })

  it('has room for the release search of 300 closed fixes at 10 s a step, after the checks', async () => {
    const { db } = setup()
    let now = 0
    const s = steps({ ships: [done(true)] })
    const r = await runCiPass(db, async (step, run, wait) => { now += step === 'ships' ? 10_000 : 3_000; return s.call(step, run, wait) }, { clock: () => now })
    expect(s.calls.filter((c) => c === 'ships')).toHaveLength(8)
    expect(s.calls.indexOf('checks')).toBeLessThan(s.calls.indexOf('ships'))
    // What no longer fits comes first next time.
    expect(r.next).toBe('pairwise')
  })

  it('stops when the platform takes no more calls, and starts there next time, after the checks', async () => {
    const { db } = setup()
    const s = steps({ ships: [{ is: 'limited', why: 'RateLimitError' }] })
    expect((await runCiPass(db, s.call)).next).toBe('ships')
    const next = steps()
    await runCiPass(db, next.call)
    expect(next.calls).toEqual(['checks', 'ships', 'reverts', 'pairwise', 'expectations', 'attempts', 'fixing'])
  })

  it('a stop in the middle of the checks keeps the turn of the step that waited', async () => {
    const { db } = setup()
    await runCiPass(db, steps({ ships: [{ is: 'limited', why: '429' }] }).call)
    const s = steps({ checks: [done(true), { is: 'limited', why: '429' }] })
    const r = await runCiPass(db, s.call)
    expect(s.calls).toEqual(['checks', 'checks'])
    expect(r.next).toBe('ships')
  })

  // 2026-12-25: a check with its pictures ready waited two passes behind the release search (BL-421).
  describe('a release search that always has more', () => {
    /** 15 s a visit, as on that day: the pass ends inside the search. */
    async function passes(n: number) {
      const { db } = setup()
      const all: CiStep[][] = []
      for (let i = 0; i < n; i++) {
        let now = 0
        const s = steps({ ships: [done(true)] })
        await runCiPass(db, async (step, run, wait) => { now += step === 'ships' ? 15_000 : 1_000; return s.call(step, run, wait) }, { clock: () => now })
        all.push(s.calls)
      }
      return all
    }
    it('the next pass calls the checks first', async () => {
      for (const calls of await passes(4)) expect(calls[0]).toBe('checks')
    })
    it('every other step gets its turn within two passes', async () => {
      const all = await passes(4)
      for (let i = 1; i < all.length; i++) {
        const two = new Set([...all[i - 1]!, ...all[i]!])
        for (const step of CI_STEPS) expect([...two], `passes ${i} and ${i + 1}`).toContain(step)
      }
    })
  })

  it('never makes more calls than the platform allows in a minute', async () => {
    const { db } = setup()
    const all = Object.fromEntries(CI_STEPS.map((k) => [k, [done(true)]])) as Record<CiStep, StepAnswer[]>
    const s = steps(all)
    const r = await runCiPass(db, s.call, { batch: 200 })
    expect(s.calls.length).toBeLessThanOrEqual(24)
    expect(r.next).not.toBeNull()
  })

  it('the checks alone do not wait for the whole pass, nor hold it up', async () => {
    const { db, marks } = setup()
    marks.hold('pass')
    const s = steps({ checks: [done(true), done()] })
    expect(await runCiPass(db, s.call, { only: 'checks' })).toMatchObject({ held: false, ran: 2 })
    expect(s.calls).toEqual(['checks', 'checks'])
  })
})

describe('readStepAnswer', () => {
  const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })
  it.each([
    [546, { code: 'WORKER_LIMIT' }, { is: 'cut' }],
    // A self-hosted server (deploy/edge/main) has no 546: its 500 names the worker, a step's own error does not.
    [500, { ok: false, error: { code: 'WORKER_FAILED', message: 'The ci-step function failed to start.' } }, { is: 'cut' }],
    [500, { ok: false, error: { code: 'STEP_FAILED', message: 'attempts unreadable' } }, { is: 'failed', why: '500 attempts unreadable' }],
    [504, {}, { is: 'late' }],
    [429, {}, { is: 'limited', why: '429' }],
    [503, { code: 'BOOT_ERROR' }, { is: 'failed', why: '503' }],
    [404, {}, { is: 'failed', why: '404' }],
    [500, { ok: false, error: { message: 'attempts unreadable' } }, { is: 'failed', why: '500 attempts unreadable' }],
    [200, { ok: true, data: { more: true, processed: 3 } }, { is: 'done', more: true, data: { more: true, processed: 3 } }],
    [200, { ok: true, data: { held: true, more: false } }, { is: 'held' }],
  ])('%i %j', async (status, body, want) => {
    expect(await readStepAnswer(res(status, body))).toEqual(want)
  })
})
