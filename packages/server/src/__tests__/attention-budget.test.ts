/**
 * Supervision debt and the attention budget (owner's console audit, 2026-12-16; attention-budget.ts,
 * attention-budget-db.ts, release flag attention_budget). The throttle, end to end through
 * dispatchFixForReport and a lane's claim, on a fake database:
 *   - an unset budget throttles nothing;
 *   - within the budget a likely fix starts; over it, it waits and Home's wait row is written;
 *   - an app whose fixes rarely need a person never waits, and a person's own dispatch never does;
 *   - with the flag off nothing changes;
 *   - a debt that cannot be read waits, and says why (never "0 to read").
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import {
  attentionVerdict,
  FIX_READ_FLOOR_MINUTES,
  likelyNeedsPerson,
  minutesWords,
  parseBudgetMinutes,
} from '../../supabase/functions/_shared/attention-budget.ts'

const fakeLog = vi.hoisted(() => {
  const logger: Record<string, unknown> = {}
  for (const level of ['debug', 'info', 'warn', 'error', 'fatal', 'audit']) logger[level] = () => {}
  logger.child = () => logger
  return logger
})
const state = vi.hoisted(() => ({ db: null as unknown }))

vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/team-notify.ts', () => ({ notifyTeamFixEvent: async () => {} }))
vi.mock('../../supabase/functions/_shared/funnel-steps.ts', () => ({ emitFirstFixDispatched: () => {} }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: () => {} }))

type Dispatch = typeof import('../../supabase/functions/_shared/dispatch.ts')
type AttnDb = typeof import('../../supabase/functions/_shared/attention-budget-db.ts')
type Gate = typeof import('../../supabase/functions/_shared/attention-gate.ts')
type AskDb = typeof import('../../supabase/functions/_shared/ask-cap-db.ts')
type Rollout = typeof import('../../supabase/functions/_shared/rollout.ts')
type Safety = typeof import('../../supabase/functions/_shared/safety-stops.ts')
let dispatch: Dispatch
let attn: AttnDb
let gate: Gate
let askDb: AskDb
let rollout: Rollout
let safety: Safety

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  dispatch = await import('../../supabase/functions/_shared/dispatch.ts')
  attn = await import('../../supabase/functions/_shared/attention-budget-db.ts')
  gate = await import('../../supabase/functions/_shared/attention-gate.ts')
  // api-repo answers the gate in production; here the same computation runs in-process.
  gate.setAttentionAsk((b) => attn.gateAnswer(state.db as never, b))
  askDb = await import('../../supabase/functions/_shared/ask-cap-db.ts')
  rollout = await import('../../supabase/functions/_shared/rollout.ts')
  safety = await import('../../supabase/functions/_shared/safety-stops.ts')
})

beforeEach(() => {
  attn?.resetAttentionCache()
  askDb?.resetAskCountCache()
  rollout?.resetRolloutCache()
  safety?.resetLlmSwitchCache()
})

describe('the rule (pure)', () => {
  const likely = { likely: true, basis: '3 of the last 4 reviewed fixes needed a person', needed: 3, of: 4 }

  it('an unset budget throttles nothing; an unlikely fix never waits', () => {
    expect(attentionVerdict({ budget: null, debt: 10_000, likely })).toEqual({ allowed: true, why: 'no_budget' })
    expect(attentionVerdict({ budget: 30, debt: 10_000, likely: { ...likely, likely: false } })).toEqual({ allowed: true, why: 'unlikely' })
  })

  it('a likely fix starts while debt plus its reading time fits, and waits once it does not', () => {
    expect(attentionVerdict({ budget: 120, debt: 120 - FIX_READ_FLOOR_MINUTES, likely })).toEqual({ allowed: true, why: 'within' })
    const v = attentionVerdict({ budget: 120, debt: 120 - FIX_READ_FLOOR_MINUTES + 1, likely })
    expect(v.allowed).toBe(false)
    expect(v.allowed === false && v.reason).toBe(
      'Waiting for your time: at least 1½ hours of fixes already wait for you to read, against your 2 hours a week, and this one is likely to need you too (3 of the last 4 reviewed fixes needed a person). It starts once you read some.',
    )
  })

  it('a debt it could not read waits, with why: never a made-up 0', () => {
    const v = attentionVerdict({ budget: 120, debt: null, likely })
    expect(v).toMatchObject({ allowed: false, brake: 'attention_budget' })
    expect(v.allowed === false && v.reason).toMatch(/could not add up what waits for you/)
  })

  it("the app's record: at or over half needing a person is likely; no record is likely (unknown is never low)", () => {
    expect(likelyNeedsPerson([{ held: true, riskyForPerson: false }, { held: false, riskyForPerson: false }]).likely).toBe(true)
    expect(likelyNeedsPerson([{ held: false, riskyForPerson: true }, { held: false, riskyForPerson: false }, { held: false, riskyForPerson: false }]).likely).toBe(false)
    expect(likelyNeedsPerson([])).toMatchObject({ likely: true, of: 0 })
  })

  it('the owner sets whole minutes from 15 to a week, or clears it; nothing else is saved', () => {
    expect(parseBudgetMinutes(120)).toEqual({ ok: true, minutes: 120 })
    expect(parseBudgetMinutes(null)).toEqual({ ok: true, minutes: null })
    for (const bad of [14, 10_081, 30.5, '120', undefined, 'missing']) expect(parseBudgetMinutes(bad).ok).toBe(false)
    expect(minutesWords(510)).toBe('8½ hours')
    expect(minutesWords(45)).toBe('45 minutes')
  })
})

const OWNER = '00000000-0000-4000-8000-0000000000aa'
const P = '10000000-0000-4000-8000-000000000001'
const NEW = '20000000-0000-4000-8000-000000000001'
const NOW_ISO = new Date().toISOString()

/** An open fix PR the AI review held, "more than 30 minutes" to read: 30 minutes of debt. */
const openHeld = (i: number) => ({
  id: `fa-held-${i}`,
  project_id: P,
  report_id: `r-held-${i}`,
  pr_url: `https://github.com/acme/app/pull/${200 + i}`,
  pr_state: 'open',
  merged_at: null,
  status: 'completed',
  commit_sha: `head-${i}`,
  files_changed: ['supabase/functions/api/index.ts'],
  expectation: { version: 1, bucket: 'gt30' },
  lines_changed: 40,
  created_at: NOW_ISO,
})

function db(opts: { budget?: number | null; held?: number; record?: 'held' | 'clean'; flag?: 'ring0' | 'off'; failReviews?: boolean } = {}): FakeDb {
  const held = Array.from({ length: opts.held ?? 0 }, (_, i) => openHeld(i))
  // The app's record: four past reviewed fixes, held (likely to need a person) or clean merges of small files.
  const past = Array.from({ length: 4 }, (_, i) => ({ id: `fa-past-${i}`, project_id: P, report_id: `r-past-${i}`, files_changed: ['src/components/Button.tsx'], created_at: NOW_ISO }))
  const reviews = [
    ...held.map((a) => ({ id: `rv-${a.id}`, fix_attempt_id: a.id, project_id: P, status: 'completed', verdict: 'hold', completed_at: NOW_ISO })),
    ...past.map((a) => ({ id: `rv-${a.id}`, fix_attempt_id: a.id, project_id: P, status: 'completed', verdict: (opts.record ?? 'held') === 'held' ? 'hold' : 'merge', completed_at: NOW_ISO })),
  ]
  const d = makeFakeDb(
    {
      projects: [{ id: P, owner_id: OWNER }],
      project_settings: [{ project_id: P, autofix_enabled: true, release_ring: 0 }],
      release_flags: [
        { name: 'attention_budget', stage: opts.flag ?? 'ring0' },
        // The ask cap is not under test here.
        { name: 'ask_cap_and_source_floor', stage: 'off' },
      ],
      owner_attention_budgets: opts.budget === undefined ? [] : [{ user_id: OWNER, weekly_minutes: opts.budget }],
      reports: [
        { id: NEW, project_id: P, status: 'classified', category: 'bug', lane: 'bug', source: 'ux_scorecard' },
        ...held.map((a) => ({ id: a.report_id, project_id: P, status: 'fixing', source: 'ux_scorecard' })),
      ],
      fix_attempts: [...held, ...past],
      fix_reviews: reviews,
      fix_hold_decisions: [],
      fix_regressions: [],
      attention_waits: [],
    },
    { autoId: true, ...(opts.failReviews ? { failRead: (t: string) => (t === 'fix_reviews' ? 'timeout' : null) } : {}) },
  )
  state.db = d
  return d
}
const run = (trigger: 'manual' | 'automatic') => dispatch.dispatchFixForReport({ projectId: P, reportId: NEW, skipMembershipCheck: true, trigger })

describe('dispatchFixForReport with attention_budget on (ring 0)', () => {
  it('no budget set: nothing waits, however much is unread', async () => {
    db({ held: 5 })
    expect(await run('automatic')).toMatchObject({ ok: true })
  })

  it('within the budget a likely fix starts; over it, it waits, writes no job and records the wait for Home', async () => {
    // One open held PR: 30 minutes. 30 + 10 fits in 60.
    db({ budget: 60, held: 1 })
    expect(await run('automatic')).toMatchObject({ ok: true })
    attn.resetAttentionCache()
    // Two: 60 + 10 does not fit in 60.
    const d = db({ budget: 60, held: 2 })
    const r = await run('automatic')
    expect(r).toMatchObject({ ok: false, code: 'WAITING_FOR_TIME', brake: 'attention_budget' })
    expect(r.message).toMatch(/^Waiting for your time: at least 1 hour of fixes already wait for you to read, against your 1 hour a week/)
    expect(d.table('fix_dispatch_jobs')).toEqual([])
    expect(d.table('attention_waits').map((w) => w.report_id)).toEqual([NEW])
  })

  it('a started fix clears its wait', async () => {
    const d = db({ budget: 600, held: 1 })
    d.table('attention_waits').push({ project_id: P, report_id: NEW, first_at: NOW_ISO, last_at: NOW_ISO })
    expect(await run('automatic')).toMatchObject({ ok: true })
    await new Promise((r) => setTimeout(r, 0))
    expect(d.table('attention_waits')).toEqual([])
  })

  it("an app whose fixes rarely need a person never waits; a person's own dispatch never does", async () => {
    db({ budget: 30, held: 3, record: 'clean' })
    expect(await run('automatic')).toMatchObject({ ok: true })
    attn.resetAttentionCache()
    db({ budget: 30, held: 3 })
    expect(await run('manual')).toMatchObject({ ok: true })
  })

  it('with the flag off nothing changes', async () => {
    db({ budget: 30, held: 3, flag: 'off' })
    expect(await run('automatic')).toMatchObject({ ok: true })
  })

  it('a debt it could not read waits for a likely fix, and says why', async () => {
    db({ budget: 600, held: 1, failReviews: true })
    const r = await run('automatic')
    expect(r).toMatchObject({ ok: false, code: 'WAITING_FOR_TIME' })
    expect(r.message).toMatch(/could not/)
  })

  it('a fix let through reserves its reading time: a burst inside the minute does not overshoot', async () => {
    // 30 + 10 fits in 45; the next one (30 + 10 reserved + 10 = 50) does not.
    db({ budget: 45, held: 1 })
    expect(await gate.attentionWait(state.db as never, P, 'r-a')).toBeNull()
    expect(await gate.attentionWait(state.db as never, P, 'r-b')).toMatch(/^Waiting for your time/)
  })
})

describe('fixes already started count until their review lands (in flight)', () => {
  it('a second automatic fix after the cache is gone still sees the first one started', async () => {
    // One open held PR: 30 minutes. 30 + 10 fits in 45; with the first fix queued, 30 + 10 + 10 does not.
    const d = db({ budget: 45, held: 1 })
    expect(await run('automatic')).toMatchObject({ ok: true })
    expect(d.table('fix_dispatch_jobs')).toHaveLength(1)
    attn.resetAttentionCache()
    d.table('reports').push({ id: '20000000-0000-4000-8000-000000000002', project_id: P, status: 'classified', category: 'bug', lane: 'bug', source: 'ux_scorecard' })
    const r = await dispatch.dispatchFixForReport({ projectId: P, reportId: '20000000-0000-4000-8000-000000000002', skipMembershipCheck: true, trigger: 'automatic' })
    expect(r).toMatchObject({ ok: false, code: 'WAITING_FOR_TIME' })
    expect(r.message).toContain('1 more already started will need you too')
  })

  it('an open fix PR no review has finished counts as started', async () => {
    const d = db({ budget: 45, held: 1 })
    d.table('fix_attempts').push({ ...openHeld(9), id: 'fa-new', report_id: 'r-new', commit_sha: 'head-new' })
    expect(await run('automatic')).toMatchObject({ ok: false, code: 'WAITING_FOR_TIME' })
  })
})

describe("attentionForLane: a lane's own picks", () => {
  it('over the budget every own pick waits with the reason; within it none does', async () => {
    db({ budget: 30, held: 1 })
    const d = state.db as FakeDb
    const held = await gate.attentionForLane(state.db as never, P, ['30000000-0000-4000-8000-00000000000a', '30000000-0000-4000-8000-00000000000b'])
    expect(held.reason).toMatch(/^Waiting for your time/)
    // Home counts the one pick the lane would have claimed, not every candidate of every poll.
    expect(d.table('attention_waits').map((w) => w.report_id)).toEqual(['30000000-0000-4000-8000-00000000000a'])
    attn.resetAttentionCache()
    db({ budget: 600, held: 1 })
    expect((await gate.attentionForLane(state.db as never, P, ['a'])).reason).toBeNull()
  })
})

describe('attentionSummary: what Home and Promises show', () => {
  it("the app owner's debt, budget, waits and record; only the owner may set it", async () => {
    const d = db({ budget: 60, held: 2 })
    d.table('attention_waits').push({ project_id: P, report_id: NEW, first_at: NOW_ISO, last_at: NOW_ISO })
    const s = await attn.attentionSummary(state.db as never, OWNER, P)
    expect(s).toMatchObject({ gateOn: true, budgetMinutes: 60, waiting: 1, canSet: true })
    expect(s?.debt).toMatchObject({ minutes: 60, openHeld: 2, openHeldMinutes: 60, heldShippedMinutes: 0, apps: 1 })
    expect(s?.record).toMatchObject({ likely: true })
    expect((await attn.attentionSummary(state.db as never, '00000000-0000-4000-8000-0000000000bb', P))?.canSet).toBe(false)
  })
})

describe('the light gate (dispatch.ts in api, api-ext and api-loop)', () => {
  it('with the flag off it asks api-repo nothing', async () => {
    db({ budget: 30, held: 5, flag: 'off' })
    let asked = 0
    gate.setAttentionAsk(async () => (asked++, 'no'))
    try {
      expect(await gate.attentionWait(state.db as never, P, NEW)).toBeNull()
      expect(asked).toBe(0)
    } finally {
      gate.setAttentionAsk((b) => attn.gateAnswer(state.db as never, b))
    }
  })

  it('a call api-repo could not answer makes the fix wait, with the reason', async () => {
    db({ budget: 600, held: 1 })
    gate.setAttentionAsk(null)
    try {
      // No SUPABASE_URL in tests: the call cannot be made, so it fails closed.
      expect(await gate.attentionWait(state.db as never, P, NEW)).toMatch(/could not add up what waits for you/)
    } finally {
      gate.setAttentionAsk((b) => attn.gateAnswer(state.db as never, b))
    }
  })
})
