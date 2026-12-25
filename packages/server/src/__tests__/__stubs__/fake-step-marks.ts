/**
 * The marks of the ci-sync steps in memory, for tests on createFakeDb: the same rules as migration
 * 20261224210000 (ci-step-marks.runtime.test.ts proves those on Postgres). `cut()` lets a lease run
 * out, as when the platform ends a worker in the middle.
 */
import type { FakeQuery, FakeResult } from './fake-query-recorder.ts'

interface Mark { key: string; pr_check_id: string | null; run: string | null; lease_until: string | null; step: boolean; cuts: number; again: boolean; payload: unknown }

export function fakeStepMarks() {
  const marks = new Map<string, Mark>()
  const later = () => new Date(Date.now() + 480_000).toISOString()
  const held = (m: Mark) => m.lease_until !== null && Date.parse(m.lease_until) > Date.now()

  /** The answer to a query on the marks, or null for every other query. */
  function answer(q: FakeQuery): FakeResult | null {
    if (q.table === 'ci_step_marks') return { data: [...marks.values()].filter((m) => m.pr_check_id !== null).map((m) => ({ ...m, failed_at: (m.payload as { failing?: { at?: string } } | null)?.failing?.at ?? null })) }
    const p = (q.payload ?? {}) as Record<string, unknown>
    if (q.table === 'claim_ci_step') {
      const key = String(p.p_key)
      const m = marks.get(key) ?? { key, pr_check_id: (p.p_pr_check_id as string | null) ?? null, run: null, lease_until: null, step: false, cuts: 0, again: false, payload: null }
      marks.set(key, m)
      if (held(m)) {
        if (p.p_force) m.again = true
        return { data: [{ claimed: false, cuts: m.cuts, taken_over: false, again: false, payload: null }] }
      }
      const over = m.lease_until !== null
      const again = m.again
      Object.assign(m, { cuts: p.p_force ? 0 : m.cuts + (over && m.step ? 1 : 0), payload: p.p_force || again ? null : m.payload, run: p.p_run, lease_until: later(), step: p.p_step, again: false })
      return { data: [{ claimed: true, cuts: m.cuts, taken_over: over, again, payload: structuredClone(m.payload) }] }
    }
    if (q.table === 'end_ci_step') {
      const m = marks.get(String(p.p_key))
      if (!m || m.run !== p.p_run) return { data: 'lost' }
      if (m.pr_check_id !== null && p.p_payload === null && !m.again) {
        marks.delete(m.key)
        return { data: 'ended' }
      }
      Object.assign(m, { run: null, lease_until: null, cuts: 0, payload: m.again ? null : structuredClone(p.p_payload) })
      return { data: m.again ? 'again' : 'ended' }
    }
    if (q.table === 'cut_ci_step') {
      const hit = [...marks.values()].filter((m) => m.run === p.p_run && held(m))
      for (const m of hit) m.lease_until = new Date(Date.now() - 1000).toISOString()
      return { data: hit.length }
    }
    return null
  }

  return {
    answer,
    all: () => [...marks.values()],
    get: (key: string) => marks.get(key),
    /** The worker holding this key (or any) is gone and wrote nothing. */
    cut: (key?: string) => {
      for (const m of marks.values()) if (m.lease_until !== null && (key === undefined || m.key === key)) m.lease_until = new Date(Date.now() - 1000).toISOString()
    },
    /** Another worker holds this key. */
    hold: (key: string, prCheckId: string | null = null, step = false) => marks.set(key, { key, pr_check_id: prCheckId, run: 'other', lease_until: later(), step, cuts: 0, again: false, payload: null }),
  }
}
