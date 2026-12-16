/**
 * Whose voice the north-star numbers test (owner's console audit, 2026-12-16): the baseline app is
 * the owner's choice, else their app with the most reports from its users in 30 days. And N4's
 * "confirmed after shipping" (ADR 0139): of the fixes shipped, those a person or a re-check verified
 * after shipping.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

type Mod = typeof import('../../supabase/functions/_shared/north-star-baseline.ts')
type Health = typeof import('../../supabase/functions/_shared/promise-health.ts')
let mod: Mod
let health: Health
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }
  mod = await import('../../supabase/functions/_shared/north-star-baseline.ts')
  health = await import('../../supabase/functions/_shared/promise-health.ts')
})

const OWNER = '00000000-0000-4000-8000-0000000000aa'
const SELF = '10000000-0000-4000-8000-000000000001'
const GLOT = '10000000-0000-4000-8000-000000000002'
const NOW = Date.parse('2026-12-16T12:00:00Z')
const recent = new Date(NOW - 3 * 86_400_000).toISOString()
const old = new Date(NOW - 40 * 86_400_000).toISOString()

function seed(chosen: string | null = null) {
  const report = (i: number, project_id: string, reporter_kind: string, created_at = recent) => ({ id: `r-${project_id.slice(-1)}-${i}`, project_id, reporter_kind, created_at })
  return makeFakeDb({
    projects: [{ id: SELF, owner_id: OWNER, name: 'mushi-mushi' }, { id: GLOT, owner_id: OWNER, name: 'glot.it' }],
    reports: [
      // Mushi Mushi's own app: its builders report, so few reports from its users.
      ...Array.from({ length: 30 }, (_, i) => report(i, SELF, 'operator')),
      report(99, SELF, 'end_user'),
      ...Array.from({ length: 5 }, (_, i) => report(i, GLOT, 'end_user')),
      // Older than 30 days: not counted.
      ...Array.from({ length: 9 }, (_, i) => report(100 + i, SELF, 'end_user', old)),
    ],
    owner_console_settings: chosen ? [{ user_id: OWNER, baseline_project_id: chosen }] : [],
  })
}

describe('northStarBaseline', () => {
  it("defaults to the app with the most reports from its users in 30 days, and says so", async () => {
    const a = await mod.northStarBaseline(seed() as never, OWNER, SELF, NOW)
    expect(a?.baseline).toEqual({ projectId: GLOT, name: 'glot.it', userReports: 5, why: 'most_user_reports' })
    expect(a?.isThis).toBe(false)
    expect(a?.canSet).toBe(true)
    expect(a?.apps.map((x) => [x.name, x.userReports])).toEqual([['glot.it', 5], ['mushi-mushi', 1]])
  })

  it("the owner's choice wins; another member sees it but cannot set it", async () => {
    const a = await mod.northStarBaseline(seed(SELF) as never, '00000000-0000-4000-8000-0000000000bb', SELF, NOW)
    expect(a?.baseline).toMatchObject({ projectId: SELF, why: 'owner_chose' })
    expect(a?.isThis).toBe(true)
    expect(a?.canSet).toBe(false)
  })

  it('no app with user reports: no baseline, never a made-up one', () => {
    expect(mod.pickBaseline([{ projectId: SELF, name: 'a', userReports: 0 }], null)).toBeNull()
  })

  it('only one of the owner\'s own apps can be chosen', async () => {
    const db = seed()
    expect(await mod.writeBaseline(db as never, OWNER, '10000000-0000-4000-8000-000000000009')).toBe('not_theirs')
    expect(await mod.writeBaseline(db as never, OWNER, GLOT)).toBe('saved')
    expect(db.table('owner_console_settings')).toMatchObject([{ user_id: OWNER, baseline_project_id: GLOT }])
  })
})

describe('confirmed after shipping (N4, ADR 0139)', () => {
  it('counts the shipped fixes a person or a re-check verified after they shipped', () => {
    const now = new Date(NOW)
    const shipped = new Date(NOW - 5 * 86_400_000).toISOString()
    const after = new Date(NOW - 2 * 86_400_000).toISOString()
    const before = new Date(NOW - 9 * 86_400_000).toISOString()
    const row = (id: string, path = 'agent_fix') => ({ report_id: id, initiator: 'user', path, visibility: 'notified', repaired_at: shipped, shipped_at: shipped, live_at: shipped, told_fixed_at: null })
    const out = health.buildPromiseHealth(
      {
        repair: [row('a'), row('b'), row('c'), row('d', 'none')],
        repairWindowDays: 30,
        // a: verified after shipping (confirmed); b: verified before it shipped (not); c: never.
        verifiedAt: new Map([['a', after], ['b', before], ['d', after]]),
      } as never,
      now,
      'users',
    )
    const m = out.promises.find((p) => p.promise === 'N4')!.metrics.find((x) => x.id === 'confirmed_after_ship')!
    expect(m).toMatchObject({ computed: true, value: 0.333, of: 3, detail: { confirmed: 1, shipped: 3 } })
  })

  it('says it was not read when the verified reads failed: never a 0', () => {
    const out = health.buildPromiseHealth({ repair: [], repairWindowDays: 30, verifiedAt: null } as never, new Date(NOW), 'users')
    const m = out.promises.find((p) => p.promise === 'N4')!.metrics.find((x) => x.id === 'confirmed_after_ship')!
    expect(m.value).toBeNull()
  })
})
