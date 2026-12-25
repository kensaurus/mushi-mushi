/**
 * FILE: packages/server/src/__tests__/activation-steps-load.test.ts
 * PURPOSE: A1 by the free check of your own site (ADR 0075 section 10, amended
 *          2026-12-08) is read from Mushi's own project only, for this
 *          account's apps only; a failed read never breaks Home, it just
 *          leaves A1 to the reports.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { loadActivationSteps } from '../../supabase/functions/_shared/activation-steps-load.ts'
import { loadSignupToA1Summary } from '../../supabase/functions/_shared/signup-to-a1-load.ts'

type Call = { table: string; ops: unknown[][] }
type TableResult = { data: unknown[]; error?: { message: string } | null }

/** A chainable PostgREST stand-in: records every filter and resolves to the table's rows. */
function makeDb(tables: Record<string, TableResult>) {
  const calls: Call[] = []
  const db = {
    from(table: string) {
      const rec: Call = { table, ops: [] }
      calls.push(rec)
      const builder: unknown = new Proxy(
        {},
        {
          get(_t, prop) {
            if (prop === 'then') {
              const r = tables[table] ?? { data: [] }
              return (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) =>
                Promise.resolve({ data: r.data, error: r.error ?? null }).then(ok, bad)
            }
            return (...args: unknown[]) => {
              rec.ops.push([String(prop), ...args])
              return builder
            }
          },
        },
      )
      return builder
    },
  }
  return { db: db as never, calls }
}

const SELF = '11111111-1111-4111-8111-111111111111'
const VIEWED_AT = '2026-12-08T09:03:00.000Z'
const base: Record<string, TableResult> = {
  projects: { data: [{ id: 'p1' }] },
  organization_members: { data: [{ user_id: 'u1' }] },
  reports: { data: [] },
  fix_attempts: { data: [] },
}

const g = globalThis as { Deno?: { env: { get(k: string): string | undefined } } }
let saved: typeof g.Deno

beforeEach(() => {
  saved = g.Deno
})
afterEach(() => {
  g.Deno = saved
})

describe('loadActivationSteps — A1 by your own free check', () => {
  it('reads own_check_viewed from Mushi\'s own project, for this account\'s apps, and reaches A1 at that time', async () => {
    g.Deno = { env: { get: (k) => (k === 'MUSHI_SELF_PROJECT_ID' ? SELF : undefined) } }
    const { db, calls } = makeDb({ ...base, product_events: { data: [{ ts: VIEWED_AT }] } })
    const steps = await loadActivationSteps(db, 'org-1')
    expect(steps.a1).toEqual({ done: true, at: VIEWED_AT })
    const ev = calls.find((c) => c.table === 'product_events')
    expect(ev?.ops).toEqual(
      expect.arrayContaining([
        ['eq', 'project_id', SELF],
        ['eq', 'event_name', 'own_check_viewed'],
        ['in', 'properties->>project_id', ['p1']],
      ]),
    )
  })

  it('counts one app when asked for that app alone', async () => {
    g.Deno = { env: { get: () => undefined } }
    const { db, calls } = makeDb({ ...base, projects: { data: [{ id: 'p2' }] } })
    await loadActivationSteps(db, 'org-1', 'p2')
    expect(calls.find((c) => c.table === 'projects')?.ops).toContainEqual(['eq', 'id', 'p2'])
    const asked = calls.flatMap((c) => c.ops).filter((op) => op[0] === 'in' && op[1] === 'project_id')
    expect(asked.length).toBeGreaterThan(0)
    for (const op of asked) expect(op[2]).toEqual(['p2'])
  })

  it('never reads product events when this install has no self project', async () => {
    g.Deno = { env: { get: () => undefined } }
    const { db, calls } = makeDb({ ...base, product_events: { data: [{ ts: VIEWED_AT }] } })
    const steps = await loadActivationSteps(db, 'org-1')
    expect(steps.a1.done).toBe(false)
    expect(calls.some((c) => c.table === 'product_events')).toBe(false)
  })

  it('a failed event read leaves A1 open instead of failing Home', async () => {
    g.Deno = { env: { get: (k) => (k === 'MUSHI_SELF_PROJECT_ID' ? SELF : undefined) } }
    const { db } = makeDb({ ...base, product_events: { data: [], error: { message: 'boom' } } })
    await expect(loadActivationSteps(db, 'org-1')).resolves.toMatchObject({ a1: { done: false, at: null } })
  })
})

// ADR 0128 decision 8: the operator's sign-up -> A1 median gains a breakdown by the owner's starting
// point, read from user metadata through parseGoal; the headline fields stay as they were.
describe('loadSignupToA1Summary — by starting point', () => {
  it("reads each owner's mushi_goal, validated; unset or unknown counts as none", async () => {
    g.Deno = { env: { get: () => undefined } }
    const { db } = makeDb({
      ...base,
      organizations: { data: [{ id: 'o1', owner_id: 'u1', created_at: '2026-12-01T00:00:00Z' }, { id: 'o2', owner_id: 'u2', created_at: '2026-12-02T00:00:00Z' }, { id: 'o3', owner_id: null, created_at: '2026-12-03T00:00:00Z' }] },
      operator_users: { data: [] },
    })
    const meta: Record<string, unknown> = { u1: { mushi_goal: { id: 'agent', at: 'x', from: 'first_run', v: 1 } }, u2: { mushi_goal: { id: 'admin' } } }
    ;(db as unknown as { auth: unknown }).auth = {
      admin: { getUserById: async (id: string) => ({ data: { user: { created_at: '2026-12-01T00:00:00Z', user_metadata: meta[id] ?? {} } }, error: null }) },
    }
    const s = await loadSignupToA1Summary(db, new Date('2026-12-07T00:00:00Z'))
    expect(s).toMatchObject({ accounts: 3, reachedA1: 0, medianMinutes: null, windowDays: 30 })
    expect(s.byGoal).toEqual([
      { goal: 'agent', accounts: 1, reachedA1: 0, medianMinutes: null },
      { goal: 'none', accounts: 2, reachedA1: 0, medianMinutes: null },
    ])
  })
})
