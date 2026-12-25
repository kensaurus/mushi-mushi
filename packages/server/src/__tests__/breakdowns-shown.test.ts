/**
 * FILE: breakdowns-shown.test.ts
 * PURPOSE: Whether the Bugs list has a "How it broke" column and filter: the release flag, or a
 *          breakdown stored before it went off. A read that fails hides nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})

import { breakdownsShown } from '../../supabase/functions/_shared/breakdowns-shown.ts'
import { resetRolloutCache } from '../../supabase/functions/_shared/rollout.ts'

const A = 'app-a'
const B = 'app-b'
/** ebt_v1 stays with the operators: on means an operator's app in ring 0. */
const OWNER = '3000000e-0000-4000-8000-000000000001'
const bug = (id: string, eb_primary: string | null, over: Record<string, unknown> = {}) => ({ id, project_id: A, lane: 'bug', eb_primary, ...over })
const db = (reports: Array<Record<string, unknown>>, owner_id = 'somebody') =>
  makeFakeDb({ release_flags: [], project_settings: [{ project_id: A, release_ring: 0 }], projects: [{ id: A, owner_id }], reports }) as never
const failing = (error: { code?: string; message: string }) => {
  const q: Record<string, unknown> = { then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: null, error }).then(ok) }
  for (const m of ['select', 'in', 'eq', 'not', 'neq', 'limit']) q[m] = () => q
  const ok = db([]) as unknown as { from: (t: string) => unknown }
  return { from: (t: string) => (t === 'reports' ? q : ok.from(t)) } as never
}

beforeEach(() => {
  resetRolloutCache()
  vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'MUSHI_OPERATOR_USER_IDS' ? OWNER : undefined) } })
})
afterEach(() => vi.unstubAllGlobals())

describe('breakdownsShown', () => {
  it('on: yes, also before the first bug has one', async () => {
    expect(await breakdownsShown(db([bug('1', null)], OWNER), [A], 'bug')).toBe(true)
  })

  it('off and none stored in this list: no; another app\'s, another lane\'s and a rule\'s "none" do not count', async () => {
    const rows = [bug('1', null), bug('2', 'none'), bug('3', 'wait', { project_id: B }), bug('4', 'wait', { lane: 'signal' })]
    expect(await breakdownsShown(db(rows), [A], 'bug')).toBe(false)
  })

  it('off, but an older bug still has one: yes, so nothing stored disappears', async () => {
    expect(await breakdownsShown(db([bug('1', null), bug('2', 'wait')]), [A], 'bug')).toBe(true)
  })

  it('All apps: yes as soon as one of them has one', async () => {
    const rows = [bug('1', null), bug('2', 'wait', { project_id: B })]
    expect(await breakdownsShown(db(rows), [A, B], 'bug')).toBe(true)
    expect(await breakdownsShown(db([bug('1', null)]), [A, B], 'bug')).toBe(false)
  })

  it('a failed read hides nothing; a database without the columns has none', async () => {
    expect(await breakdownsShown(failing({ message: 'timeout' }), [A], 'bug')).toBe(true)
    expect(await breakdownsShown(failing({ code: '42703', message: 'column eb_primary does not exist' }), [A], 'bug')).toBe(false)
  })
})
