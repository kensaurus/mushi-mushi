/**
 * FILE: cursor-usage.test.ts
 * PURPOSE: ADR 0109 for the keys in Settings → AI keys: the order a new cloud
 *          agent tries them in, spend-down pacing per account, the meter
 *          refresh, and parity with the local worker's router.
 */
import { describe, expect, it, vi } from 'vitest'
import { createFakeDb } from './__stubs__/fake-query-recorder.ts'
import {
  capsOf,
  creditsEndFor,
  creditsEndShown,
  keyRoom,
  orderCursorKeys,
  parseUsageSettings,
  poolForModel,
  smoothedRate,
  storedUsage,
  type CursorUsage,
  type KeyCandidate,
} from '../../supabase/functions/_shared/cursor-usage.ts'
import { onDemandRose, parseCursorUsage, refreshCursorUsage, SPEND_DOWN_POOL_MODEL, spendDownPace, spendDownPlan } from '../../supabase/functions/_shared/cursor-usage-db.ts'
import { spendDownWindow, type SpendDownKey } from '../../supabase/functions/_shared/spend-down.ts'
import { defaultPolicy, routeAccount, type UsageReading } from '../../../cli/src/worker/cursor-accounts.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const l: Record<string, unknown> = {}
  for (const k of ['debug', 'info', 'warn', 'error']) l[k] = () => {}
  l.child = () => l
  return { log: l }
})

const NOW = new Date('2026-12-04T09:00:00Z')
const DAY = 86_400_000
const at = (ms: number) => new Date(NOW.getTime() + ms).toISOString()
function usage(o: Partial<CursorUsage> = {}): CursorUsage {
  return { at: at(-60_000), first: 50, other: 50, total: null, resetAt: at(10 * DAY), onDemand: { enabled: false, spentCents: 0 }, firstModels: ['composer-2.5', 'grok-4.7-xhigh'], plan: 'Ultra', prev: null, ...o }
}
const cand = (keyId: string, u: CursorUsage | null, place: [number, number] = [0, 1]): KeyCandidate => ({ keyId, place, usage: u })

describe('the meter', () => {
  it('reads a legacy plan, a unified plan, and nothing from junk', () => {
    expect(parseCursorUsage({ planUsage: { autoPercentUsed: 71, apiPercentUsed: 88 }, billingCycleEnd: String(NOW.getTime() + DAY), spendLimitUsage: { individualLimit: 5000, individualUsed: 0 } }, NOW)).toMatchObject({ first: 71, other: 88, resetAt: at(DAY), onDemand: { enabled: true, spentCents: 0 } })
    expect(parseCursorUsage({ planUsage: { totalPercentUsed: 12, autoPercentUsed: 12 } }, NOW)).toMatchObject({ first: 12, other: null, total: 12 })
    expect(parseCursorUsage('<html>', NOW)).toBeNull()
    expect(storedUsage({ at: 'not a date' })).toBeNull()
    expect(storedUsage(usage())).toMatchObject({ first: 50, resetAt: at(10 * DAY) })
  })

  it('room: a full first-party pool spills into Other; on-demand on stops a point early', () => {
    expect(keyRoom(usage({ first: 99, other: 40 }), 'first')).toMatchObject({ state: 'room', billed: 'other' })
    expect(keyRoom(usage({ first: 99, other: 99 }), 'first')).toMatchObject({ state: 'at_cap' })
    expect(keyRoom(usage({ first: 97.5, onDemand: { enabled: true, spentCents: 0 }, other: 99 }), 'first')).toMatchObject({ state: 'at_cap' })
    expect(keyRoom(usage({ first: 97.5, other: 99 }), 'first')).toMatchObject({ state: 'room', billed: 'first' })
    expect(keyRoom(null, 'first')).toEqual({ state: 'unknown' })
    expect(poolForModel('claude-opus-5-5-medium', usage())).toBe('other')
    expect(poolForModel(null, null)).toBe('first')
  })

  // 2026-12-07 (user-walk, #1421): the app's model is "grok-4.7?reasoning_effort=xhigh&context=500k".
  // Its parameters hid it from the account's first-party list, so "% left" (and the pick) read the Other pool.
  it('a model with parameters bills the pool of its name', () => {
    const u = usage({ firstModels: ['grok-4.7', 'grok-4.7-xhigh', 'composer-2'] })
    expect(poolForModel('grok-4.7?reasoning_effort=xhigh&context=500k', u)).toBe('first')
    expect(poolForModel('Composer-2?context=200k', u)).toBe('first')
    expect(poolForModel('claude-opus-5-5?reasoning_effort=high', u)).toBe('other')
    expect(poolForModel('grok-4.7?x=1', null)).toBe('first')
  })

  it('on-demand spend that rises in the same cycle is billing past the plan', () => {
    expect(onDemandRose(usage({ onDemand: { enabled: true, spentCents: 10 } }), usage({ onDemand: { enabled: true, spentCents: 25 } }))).toBe(true)
    expect(onDemandRose(usage({ onDemand: { enabled: true, spentCents: 10 } }), usage({ resetAt: at(40 * DAY), onDemand: { enabled: true, spentCents: 25 } }))).toBe(false)
    expect(onDemandRose(null, usage())).toBe(false)
  })
})

describe('which key a new cloud agent bills (ADR 0109)', () => {
  it('at the same place the account that resets first goes first; the owner order wins over it', () => {
    const soon = usage({ resetAt: at(DAY), first: 80 })
    const late = usage({ resetAt: at(20 * DAY), first: 10 })
    expect(orderCursorKeys([cand('a', late), cand('b', soon)], 'grok-4.7-xhigh', NOW).order).toEqual(['b', 'a'])
    expect(orderCursorKeys([cand('a', late, [0, 1]), cand('b', soon, [0, 2])], 'grok-4.7-xhigh', NOW).order).toEqual(['a', 'b'])
    // The app's own key (tier 0) before an organization key (tier 1), whatever their resets.
    expect(orderCursorKeys([cand('org', soon, [1, 1]), cand('own', late, [0, 5])], null, NOW).order).toEqual(['own', 'org'])
  })

  it('a key with no fresh reading never counts as room: it comes after every key with room', () => {
    const stale = usage({ at: at(-2 * 3_600_000) })
    expect(orderCursorKeys([cand('unread', null, [0, 1]), cand('stale', stale, [0, 2]), cand('read', usage(), [0, 3])], null, NOW).order).toEqual(['read', 'unread', 'stale'])
  })

  it('a key whose account is at its cap is set aside with why', () => {
    const r = orderCursorKeys([cand('full', usage({ first: 99, other: 99 })), cand('ok', usage())], null, NOW)
    expect(r.order).toEqual(['ok'])
    expect(r.setAside.get('full')).toMatch(/used 99% of its plan/)
  })

  it('a key past its Cursor-pool cap pays only after every key with room, whatever the place', () => {
    const past = { ...cand('past', usage({ first: 98.2, other: 51 }), [0, 1]), caps: { first: 97, other: 98 } }
    const ok = { ...cand('ok', usage({ first: 30 }), [1, 1]), caps: { first: 97, other: 98 } }
    expect(orderCursorKeys([past, ok], 'grok-4.7-xhigh', NOW).order).toEqual(['ok', 'past'])
    // Alone it still pays, and a model of the other pool keeps the owner's order.
    expect(orderCursorKeys([past], 'grok-4.7-xhigh', NOW).order).toEqual(['past'])
    expect(orderCursorKeys([past, ok], 'claude-opus-5-5', NOW).order).toEqual(['past', 'ok'])
  })

  it('two healthy accounts at the same place alternate: the one that paid longest ago goes next (#1417)', () => {
    const paid: Record<'a' | 'b', string | null> = { a: null, b: null }
    const runs: string[] = []
    for (let i = 0; i < 4; i++) {
      const cands = (['a', 'b'] as const).map((id) => ({ ...cand(id, usage({ first: id === 'a' ? 60 : 30 })), lastPaidAt: paid[id] }))
      const next = orderCursorKeys(cands, null, NOW).order[0] as 'a' | 'b'
      runs.push(next)
      paid[next] = at(i * 60_000)
    }
    // b has the most credit left, so it goes first; then they take turns.
    expect(runs).toEqual(['b', 'a', 'b', 'a'])
  })

  it('never spreads across tiers or past an order someone set: the app keeps paying before its organization', () => {
    const own = { ...cand('own', usage({ first: 90 })), place: [0, 100] as [number, number], lastPaidAt: at(0) }
    const shared = { ...cand('shared', usage({ first: 5 })), place: [1, 100] as [number, number], lastPaidAt: null }
    expect(orderCursorKeys([shared, own], null, NOW).order).toEqual(['own', 'shared'])
    const first = { ...cand('first', usage({ first: 90 })), place: [1, 10] as [number, number], lastPaidAt: at(0) }
    expect(orderCursorKeys([shared, first], null, NOW).order).toEqual(['first', 'shared'])
  })

  it('accounts with no meter reading take turns too, after every account with room', () => {
    const x = { ...cand('x', null), lastPaidAt: at(0) }
    const y = { ...cand('y', null), lastPaidAt: at(-60_000) }
    const room = { ...cand('room', usage({ first: 50 })), lastPaidAt: at(0) }
    expect(orderCursorKeys([x, y, room], null, NOW).order).toEqual(['room', 'y', 'x'])
  })

  it('picks the same account the local worker would, on the same readings (parity with cursor-accounts.ts)', () => {
    const cases: Array<Record<'a' | 'b', Partial<CursorUsage>>> = [
      { a: { resetAt: at(20 * DAY), first: 10 }, b: { resetAt: at(DAY), first: 80 } },
      { a: { first: 60 }, b: { first: 30 } },
      { a: { first: 99, other: 99 }, b: { first: 20 } },
      { a: { first: 99, other: 30 }, b: { first: 99, other: 99 } },
    ]
    for (const c of cases) {
      const server = orderCursorKeys([cand('a', usage(c.a)), cand('b', usage(c.b))], 'grok-4.7-xhigh', NOW).order[0]
      const toCli = (u: CursorUsage): UsageReading => ({ at: Date.parse(u.at), first: u.first, other: u.other, total: u.total, resetAt: u.resetAt ? Date.parse(u.resetAt) : null, onDemand: u.onDemand, firstModels: u.firstModels, plan: u.plan })
      const accounts = [{ id: 'a', keyEnv: 'CURSOR_API_KEY_A', meter: true }, { id: 'b', keyEnv: 'CURSOR_API_KEY_B', meter: true }]
      const states = new Map(['a', 'b'].map((id) => [id, { reading: toCli(usage(c[id as 'a' | 'b'])), readError: null, readAt: 0, spentUntil: 0, spentPool: null, signedOutUntil: 0, coolUntil: 0, modelBlocked: new Map(), onDemandBase: null, onDemandUntil: 0, running: 0 }]))
      const cli = routeAccount({ accounts, states, policy: defaultPolicy(accounts), keys: new Set(['a', 'b']), model: 'grok-4.7-xhigh' }, NOW.getTime())
      expect(cli.ok ? cli.id : undefined, JSON.stringify(c)).toBe(server)
    }
  })
})

describe('spend-down per account (ADR 0109)', () => {
  const key = (o: Partial<SpendDownKey> = {}): SpendDownKey => ({ id: 'k', provider_slug: 'cursor', project_id: 'p', organization_id: null, status: 'active', credits_expire_at: null, spend_down_enabled: true, spend_down_model: null, spend_down_daily_limit: 10, spend_down_window_days: 14, ...o })

  it('the window still runs to the typed date; a refused key rests until the typed date, else the reset', () => {
    expect(spendDownWindow(key({ usage_reading: usage({ resetAt: at(3 * DAY) }) }), NOW).state).toBe('off')
    expect(creditsEndFor('2027-01-01T00:00:00Z', usage())).toBe('2027-01-01T00:00:00Z')
    expect(creditsEndFor(null, usage({ resetAt: at(3 * DAY) }))).toBe(at(3 * DAY))
  })

  // 2026-12-13: both of the owner's keys still carried last cycle's typed dates (11-19 / 11-21), so
  // spend-down read "expired" with most of the new cycle unspent.
  it('a typed date from a past cycle rolls to the meter\'s next reset; a future typed date stays', () => {
    const past = at(-20 * DAY)
    expect(creditsEndFor(past, usage({ resetAt: at(6 * DAY) }), NOW)).toBe(at(6 * DAY))
    expect(creditsEndFor(at(2 * DAY), usage({ resetAt: at(6 * DAY) }), NOW)).toBe(at(2 * DAY))
    expect(creditsEndFor(past, usage({ resetAt: at(-30 * DAY) }), NOW)).toBe(past)
    expect(creditsEndFor(past, null, NOW)).toBe(past)
    expect(spendDownWindow(key({ credits_expire_at: past, usage_reading: usage({ resetAt: at(6 * DAY) }) }), NOW)).toMatchObject({ state: 'active', expiresAt: at(6 * DAY) })
    expect(spendDownWindow(key({ credits_expire_at: past }), NOW).state).toBe('expired')
  })

  // 2027-01-02: "3 days" for a key that ended in 47 hours. The typed day is kept as its last second; the meter knew the time.
  it('a person sees the meter\'s time when it resets on the typed day; spend-down keeps the typed end', () => {
    const now = new Date('2027-01-02T07:55:00Z')
    const typed = '2027-01-04T23:59:59+00:00'
    const reset = (resetAt: string) => usage({ resetAt })
    expect(creditsEndShown(typed, reset('2027-01-04T07:38:22.000Z'), now)).toBe('2027-01-04T07:38:22.000Z')
    expect(creditsEndFor(typed, reset('2027-01-04T07:38:22.000Z'), now)).toBe(typed)
    // Another day, a reset that has passed, no meter, no date: as creditsEndFor says it.
    expect(creditsEndShown(typed, reset('2027-01-03T07:38:22.000Z'), now)).toBe(typed)
    expect(creditsEndShown(typed, reset('2027-01-04T07:38:22.000Z'), new Date('2027-01-04T08:00:00Z'))).toBe(typed)
    expect(creditsEndShown(typed, null, now)).toBe(typed)
    expect(creditsEndShown(null, null, now)).toBeNull()
  })

  // 2026-12-13: a key's model bills one pool, so the other (5.6% and 0% used) expired unspent.
  it('spends the pool with more room when the account cannot bill past its plan', () => {
    const grok = 'grok-4.7?reasoning_effort=xhigh&context=500k'
    // Other has more room: the tick runs on it, with the Other-pool model.
    expect(spendDownPlan(grok, usage({ first: 58.6, other: 5.6 }), NOW)).toMatchObject({ pace: { state: 'go' }, pool: 'other', model: SPEND_DOWN_POOL_MODEL.other })
    // The key's own pool has more room: its own model.
    expect(spendDownPlan(grok, usage({ first: 10, other: 80 }), NOW)).toMatchObject({ pool: 'first', model: grok })
    // Its own pool is ahead of pace: the other one runs.
    const ahead = usage({ first: 70, other: 90, prev: { at: at(-3_600_000 - 60_000), first: 50, other: 90 } })
    expect(spendDownPlan(grok, ahead, NOW)).toMatchObject({ pool: 'other', model: SPEND_DOWN_POOL_MODEL.other })
    // The other pool's cap (set per key) is respected.
    expect(spendDownPlan(grok, usage({ first: 58.6, other: 5.6 }), NOW, { first: 98, other: 5 })).toMatchObject({ pool: 'first', model: grok })
  })

  it('stays on the key\'s own model when on-demand is on, the reading is stale or missing, or both pools are full', () => {
    const grok = 'grok-4.7-xhigh'
    expect(spendDownPlan(grok, usage({ first: 58.6, other: 5.6, onDemand: { enabled: true, spentCents: 0 } }), NOW)).toMatchObject({ pool: 'first', model: grok })
    expect(spendDownPlan(grok, usage({ first: 58.6, other: 5.6, at: at(-2 * 3_600_000) }), NOW)).toMatchObject({ pool: 'first', model: grok })
    expect(spendDownPlan(grok, null, NOW)).toMatchObject({ pace: { state: 'go' }, pool: 'first', model: grok })
    expect(spendDownPlan(grok, usage({ first: 99, other: 99 }), NOW)).toMatchObject({ pace: { state: 'at_cap' }, model: grok })
  })

  it('stops at the cap, waits when it spends faster than its reset needs, and goes otherwise', () => {
    expect(spendDownPace(usage({ first: 99, other: 99 }), 'first', NOW)).toMatchObject({ state: 'at_cap', why: expect.stringMatching(/used 99%/) })
    // 50 → 70 in one hour with 10 days left: far faster than (98-70)/10 days.
    expect(spendDownPace(usage({ first: 70, prev: { at: at(-3_600_000 - 60_000), first: 50, other: 50 } }), 'first', NOW)).toMatchObject({ state: 'ahead' })
    // 69.9 → 70 in one hour: behind the line, so it spends.
    expect(spendDownPace(usage({ first: 70, prev: { at: at(-3_600_000 - 60_000), first: 69.9, other: 50 } }), 'first', NOW)).toEqual({ state: 'go' })
    expect(spendDownPace(null, 'first', NOW)).toEqual({ state: 'go' })
  })
})

describe('the meter refresh (spend-down cron)', () => {
  it('a Cursor that never answers cannot hold the spend-down tick: each read times out, the rest waits for the next tick', async () => {
    const rows = Array.from({ length: 12 }, (_, i) => ({ id: `k${i}`, vault_secret_id: `v${i}`, usage_reading: null, usage_read_at: null }))
    const { db } = createFakeDb((q) => (q.table === 'byok_keys' && q.op === 'select' ? { data: rows } : q.op === 'rpc' ? { data: 'crsr_secret' } : { data: null }))
    // Hangs until aborted, like a stalled connection.
    const hang = vi.fn((_url: string, init: { signal?: AbortSignal }) => new Promise<Response>((_, reject) => init.signal?.addEventListener('abort', () => reject(new Error('aborted')))))
    const t0 = Date.now()
    // Each read gives up at 50 ms; the first batch of 4 always runs, and past 40 ms no new batch starts: the other 8 wait.
    const r = await refreshCursorUsage(db as never, { fetch: hang as never, now: NOW, timeoutMs: 50, deadlineMs: 40 })
    expect(Date.now() - t0).toBeLessThan(1_000)
    expect(r).toMatchObject({ read: 0, failed: 4, deferred: 8 })
  })

  it('stores each due reading, never the key, and sets aside an account whose on-demand spend rose', async () => {
    const before = usage({ at: at(-20 * 60_000), onDemand: { enabled: true, spentCents: 10 } })
    const { db, queries } = createFakeDb((q) => {
      if (q.table === 'byok_keys' && q.op === 'select') return { data: [{ id: 'k1', vault_secret_id: 'v1', usage_reading: before, usage_read_at: before.at }, { id: 'k2', vault_secret_id: 'v2', usage_reading: null, usage_read_at: at(-60_000) }] }
      if (q.op === 'rpc') return { data: 'crsr_secret' }
      return { data: null }
    })
    const fetch = vi.fn(async (url: string) =>
      url.endsWith('exchange_user_api_key')
        ? new Response(JSON.stringify({ accessToken: 'tok' }), { status: 200 })
        : new Response(JSON.stringify({ planUsage: { autoPercentUsed: 60, apiPercentUsed: 40 }, billingCycleEnd: String(Date.parse(before.resetAt!)), spendLimitUsage: { individualLimit: 5000, individualUsed: 25 } }), { status: 200 }),
    )
    const r = await refreshCursorUsage(db as never, { fetch: fetch as never, now: NOW })
    expect(r).toMatchObject({ read: 1, failed: 0, onDemand: ['k1'] })
    const update = queries.find((q) => q.table === 'byok_keys' && q.op === 'update')!
    const payload = update.payload as Record<string, any>
    expect(payload.usage_reading).toMatchObject({ first: 60, prev: { first: 50 } })
    expect(payload.exhausted_until).toBe(before.resetAt)
    expect(JSON.stringify(queries.map((q) => q.payload))).not.toContain('crsr_secret')
    expect(JSON.stringify(queries.map((q) => q.payload))).not.toContain('tok')
  })
})

describe('per-key settings in Settings > AI keys (ADR 0109)', () => {
  it('turning the meter on needs a reason (off by default); caps are 50..100 or empty for 98', () => {
    expect(parseUsageSettings({ on: true })).toMatchObject({ ok: false, message: expect.stringMatching(/why Mushi Mushi may read the usage/) })
    expect(parseUsageSettings({ on: true, reason: 'route to the account with credit left' })).toEqual({ ok: true, value: { on: true, reason: 'route to the account with credit left' } })
    expect(parseUsageSettings({ on: false })).toEqual({ ok: true, value: { on: false } })
    expect(parseUsageSettings({ capFirst: 90.04, capOther: null })).toEqual({ ok: true, value: { capFirst: 90, capOther: null } })
    expect(parseUsageSettings({ capFirst: 120 }).ok).toBe(false)
    expect(parseUsageSettings({}).ok).toBe(false)
    expect(parseUsageSettings(null).ok).toBe(false)
  })

  it("a key's own caps decide when it is set aside, for new agents and for spend-down", () => {
    const u = usage({ first: 92, other: 92 })
    expect(capsOf({ usage_cap_first: '90', usage_cap_other: 95 })).toEqual({ first: 90, other: 95 })
    expect(capsOf({ usage_cap_first: 20 })).toEqual({ first: 98, other: 98 })
    const r = orderCursorKeys([{ ...cand('strict', u), caps: { first: 90, other: 90 } }, cand('default', u)], null, NOW)
    expect(r.order).toEqual(['default'])
    expect(r.setAside.has('strict')).toBe(true)
    expect(spendDownPace(u, 'first', NOW, { first: 90, other: 90 })).toMatchObject({ state: 'at_cap', why: expect.stringMatching(/this key stops at 90%/) })
    expect(spendDownPace(u, 'first', NOW)).toEqual({ state: 'go' })
  })
})

describe('pacing rate: smoothed, so one billed run does not stall spend-down (2026-12-19)', () => {
  const reset = at(2 * DAY)
  const before = (perDay: number) => usage({ at: at(-21 * 60_000), first: 78.4, resetAt: reset, rate: { first: perDay / DAY, other: 0 } })
  // 0.61 points in 20 minutes: one run finished and billed inside the gap (44 points a day read alone).
  const burst = usage({ at: at(-60_000), first: 79.01, resetAt: reset, prev: { at: at(-21 * 60_000), first: 78.4, other: 50 } })

  it('a burst on a slow account goes; the same burst read alone used to wait', () => {
    expect(spendDownPace(burst, 'first', NOW)).toMatchObject({ state: 'ahead' })
    const paced = { ...burst, rate: smoothedRate(before(5), burst) }
    expect(paced.rate!.first! * DAY).toBeGreaterThan(5)
    expect(paced.rate!.first! * DAY).toBeLessThan(10)
    expect(spendDownPace(paced, 'first', NOW)).toEqual({ state: 'go' })
  })

  it('an account that really spends fast still waits', () => {
    expect(spendDownPace({ ...burst, rate: smoothedRate(before(30), burst) }, 'first', NOW)).toMatchObject({ state: 'ahead' })
  })

  it('starts again in a new cycle, never counts a fall as negative use, and survives storage', () => {
    expect(smoothedRate(usage({ resetAt: at(-DAY) }), burst)).toBeNull()
    expect(smoothedRate(null, burst)).toBeNull()
    const fell = smoothedRate(before(5), { ...burst, first: 70 })
    expect(fell!.first).toBeGreaterThanOrEqual(0)
    expect(storedUsage(JSON.parse(JSON.stringify({ ...burst, rate: { first: 1e-7, other: null } })))!.rate).toEqual({ first: 1e-7, other: null })
  })
})

