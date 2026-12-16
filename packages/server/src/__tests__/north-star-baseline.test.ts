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
        repair: [row('a'), row('b'), row('c'), row('d', 'none'), row('e')],
        repairWindowDays: 30,
        // a: verified after shipping (confirmed); b: verified before it shipped (not); c: never;
        // e: verified by the team or a re-check, which write no time (confirmed: live 2026-12-16).
        verifiedAt: new Map([['a', after], ['b', before], ['d', after], ['e', '']]),
      } as never,
      now,
      'users',
    )
    const m = out.promises.find((p) => p.promise === 'N4')!.metrics.find((x) => x.id === 'confirmed_after_ship')!
    expect(m).toMatchObject({ computed: true, value: 0.5, of: 4, detail: { confirmed: 2, shipped: 4 } })
  })

  it('says it was not read when the verified reads failed: never a 0', () => {
    const out = health.buildPromiseHealth({ repair: [], repairWindowDays: 30, verifiedAt: null } as never, new Date(NOW), 'users')
    const m = out.promises.find((p) => p.promise === 'N4')!.metrics.find((x) => x.id === 'confirmed_after_ship')!
    expect(m.value).toBeNull()
  })
})

describe('the confirmed read (live 2026-12-16: verified_at was never written)', () => {
  it('counts a report the team or a re-check set to verified, with no verified_at', async () => {
    const db = await import('../../supabase/functions/_shared/promise-health-db.ts')
    const P = '20000000-0000-4000-8000-000000000001'
    const shipped = new Date(Date.now() - 3 * 86_400_000).toISOString()
    const fake = makeFakeDb({
      report_repair: [
        { project_id: P, report_id: 'r1', initiator: 'user', path: 'agent_fix', visibility: 'notified', repaired_at: shipped, shipped_at: shipped, live_at: shipped, told_fixed_at: null },
        { project_id: P, report_id: 'r2', initiator: 'user', path: 'agent_fix', visibility: 'notified', repaired_at: shipped, shipped_at: shipped, live_at: shipped, told_fixed_at: null },
      ],
      reports: [
        { id: 'r1', project_id: P, status: 'verified', verified_at: null },
        { id: 'r2', project_id: P, status: 'fixed', verified_at: null },
      ],
    })
    const inputs = await db.loadPromiseHealthInputs(fake as never, P, new Date())
    expect([...(inputs.verifiedAt ?? new Map()).entries()]).toEqual([['r1', '']])
  })
})

describe('N2 reads the page load and layout shift the SDK sends with each report', () => {
  it('LCP and CLS at the 75th percentile, beside INP, from the reports that carried them', () => {
    const at = new Date(NOW - 86_400_000).toISOString()
    const r = (lcp: number | string | null, cls: number | string | null) => ({ eb_primary: null, eb_source: null, intent: null, inp: null, lcp, cls, reporter_kind: 'end_user', created_at: at })
    const out = health.buildPromiseHealth({ reports: [r(1000, 0.01), r(2000, '0.05'), r(3000, 0.2), r(4000, 0.3), r(null, null)], reportsWindowDays: 7 } as never, new Date(NOW), 'everyone')
    const n2 = out.promises.find((p) => p.promise === 'N2')!.metrics
    const lcp = n2.find((m) => m.id === 'lcp_p75')!
    const cls = n2.find((m) => m.id === 'cls_p75')!
    expect(lcp).toMatchObject({ computed: true, unit: 'ms', of: 4 })
    expect(lcp.value).toBeGreaterThanOrEqual(3000)
    expect(cls).toMatchObject({ computed: true, unit: 'score', of: 4 })
    expect(cls.value).toBeGreaterThanOrEqual(0.2)
  })
})

describe('the fixes nobody confirmed, in two (owner recheck 2026-12-16: "5 of 74" read as 69 failures)', () => {
  const P = '20000000-0000-4000-8000-000000000001'
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()
  const LIVE = day(5)
  const repair = (report_id: string, over: Record<string, unknown> = {}) => ({ project_id: P, report_id, initiator: 'user', path: 'agent_fix', visibility: 'notified', repaired_at: LIVE, shipped_at: LIVE, live_at: LIVE, told_fixed_at: null, ...over })
  const report = (id: string, over: Record<string, unknown> = {}) => ({ id, project_id: P, status: 'fixed', verified_at: null, reopened_at: null, regression_count: 0, ...over })
  const seed = () => ({
    report_repair: [repair('ok'), repair('back'), repair('old-reopen'), repair('said-no'), repair('ran'), repair('ran-before'), repair('seen'), repair('quiet'), repair('asked', { told_fixed_at: day(4) }), repair('not-live', { live_at: null })],
    reports: [
      report('ok', { status: 'verified' }), report('back', { reopened_at: day(2) }), report('old-reopen', { reopened_at: day(9) }), report('said-no', { regression_count: 1 }),
      ...['ran', 'ran-before', 'seen', 'quiet', 'asked', 'not-live'].map((id) => report(id)),
    ],
    qa_stories: [{ id: 's1', project_id: P, origin_report_id: 'ran' }, { id: 's2', project_id: P, origin_report_id: 'ran-before' }],
    qa_story_runs: [{ story_id: 's1', status: 'failed', finished_at: day(3) }, { story_id: 's2', status: 'passed', finished_at: day(8) }],
    report_external_issues: [
      { report_id: 'seen', project_id: P, system: 'sentry', last_seen_at: day(1) },
      { report_id: 'quiet', project_id: P, system: 'sentry', last_seen_at: day(7) },
    ],
  })
  const confirmedMetric = (inputs: never) => health.buildPromiseHealth(inputs, new Date(), 'users').promises.find((p) => p.promise === 'N4')!.metrics.find((x) => x.id === 'confirmed_after_ship')!

  it('counts a fix as looked at only when something looked after it went live', async () => {
    const db = await import('../../supabase/functions/_shared/promise-health-db.ts')
    const inputs = await db.loadPromiseHealthInputs(makeFakeDb(seed()) as never, P, new Date())
    expect(Object.fromEntries(inputs.lookedAgain!)).toEqual({ back: 'came_back', 'said-no': 'came_back', ran: 'check_ran', seen: 'still_seen' })
    // Looked at: 4. No chance: a reopen, a run or an error from before it was live, an unanswered question, a fix not live.
    expect(confirmedMetric(inputs as never).detail).toEqual({ confirmed: 1, shipped: 10, looked: 4, no_chance: 5, asked: 1 })
  })

  it('says nothing about the split when the second look was not read', async () => {
    const db = await import('../../supabase/functions/_shared/promise-health-db.ts')
    const inputs = await db.loadPromiseHealthInputs(makeFakeDb(seed(), { failRead: (t) => (t === 'qa_stories' ? 'boom' : null) }) as never, P, new Date())
    expect(inputs.lookedAgain).toBeNull()
    expect(confirmedMetric(inputs as never).detail).toEqual({ confirmed: 1, shipped: 10 })
  })
})
