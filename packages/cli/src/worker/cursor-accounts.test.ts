import { describe, expect, it } from 'vitest'
import {
  applyReading,
  applyRefusal,
  createAccountRouter,
  defaultPolicy,
  newAccountState,
  parseCursorAccounts,
  parseUsage,
  poolFor,
  readUsage,
  refusalKind,
  routeAccount,
  STALE_MS,
  type AccountState,
  type CursorAccountConfig,
  type RoutingPolicy,
  type UsageReading,
} from './cursor-accounts.js'

const NOW = Date.parse('2026-12-04T09:00:00Z')
const DAY = 86_400_000
const A: CursorAccountConfig = { id: 'main', keyEnv: 'CURSOR_API_KEY_MAIN', email: 'a@example.com', meter: true }
const B: CursorAccountConfig = { id: 'spare', keyEnv: 'CURSOR_API_KEY_SPARE', meter: true }
const BOTH = [A, B]
const KEYS = new Set(['main', 'spare'])

function reading(o: Partial<UsageReading> = {}): UsageReading {
  return { at: NOW - 60_000, first: 50, other: 50, total: 50, resetAt: NOW + 10 * DAY, onDemand: { enabled: false, spentCents: 0 }, firstModels: ['composer-2.5', 'grok-4.7-xhigh', 'grok-4.6'], plan: 'Ultra', ...o }
}
function st(r: UsageReading | null, o: Partial<AccountState> = {}): AccountState {
  return { ...newAccountState(), reading: r, readAt: r?.at ?? null, ...o }
}
function route(states: Record<string, AccountState>, o: { model?: string | null; policy?: RoutingPolicy; accounts?: CursorAccountConfig[]; keys?: Set<string> } = {}) {
  const accounts = o.accounts ?? BOTH
  return routeAccount({ accounts, states: new Map(Object.entries(states)), policy: o.policy ?? defaultPolicy(accounts), keys: o.keys ?? KEYS, model: o.model === undefined ? 'grok-4.7-xhigh' : o.model }, NOW)
}

describe('worker.json cursorAccounts', () => {
  it('takes ids and the variable names that hold the keys', () => {
    // The meter is off unless asked for (ADR 0109): Cursor's usage call is undocumented.
    const r = parseCursorAccounts([{ id: 'main', keyEnv: 'CURSOR_API_KEY_MAIN', email: 'A@Example.com', meter: true }, { id: 'spare', keyEnv: 'CURSOR_API_KEY' }])
    expect(r).toEqual({ ok: true, value: [{ id: 'main', keyEnv: 'CURSOR_API_KEY_MAIN', email: 'a@example.com', meter: true }, { id: 'spare', keyEnv: 'CURSOR_API_KEY', meter: false }] })
  })

  it('refuses a key pasted where the variable name goes, a repeated key, and unknown fields', () => {
    expect(parseCursorAccounts([{ id: 'main', keyEnv: 'key_' + 'x'.repeat(40) }])).toMatchObject({ ok: false, message: expect.stringMatching(/never the key/) })
    expect(parseCursorAccounts([{ id: 'a', keyEnv: 'CURSOR_API_KEY_X' }, { id: 'b', keyEnv: 'CURSOR_API_KEY_X' }])).toMatchObject({ ok: false, message: expect.stringMatching(/listed twice/) })
    expect(parseCursorAccounts([{ id: 'a', keyEnv: 'CURSOR_API_KEY_X', key: 'secret' }])).toMatchObject({ ok: false, message: expect.stringMatching(/unknown field "key"/) })
    expect(parseCursorAccounts(undefined)).toEqual({ ok: true, value: [] })
  })
})

describe('the meter (Cursor GetCurrentPeriodUsage)', () => {
  it('reads both pools, the reset and the on-demand budget of a legacy plan', () => {
    const r = parseUsage(
      {
        billingCycleEnd: String(NOW + DAY),
        planUsage: { autoPercentUsed: 71.2, apiPercentUsed: 88.5, totalPercentUsed: 80 },
        spendLimitUsage: { individualLimit: 10000, individualUsed: 0, totalSpend: 0 },
        autoBucketModels: ['composer-2.5', 'grok-4.7-xhigh'],
      },
      NOW,
    )
    expect(r).toMatchObject({ first: 71.2, other: 88.5, total: 80, resetAt: NOW + DAY, onDemand: { enabled: true, spentCents: 0 }, firstModels: ['composer-2.5', 'grok-4.7-xhigh'] })
  })

  it('a unified plan (no apiPercentUsed) keeps Other unknown, and junk reads as nothing', () => {
    expect(parseUsage({ planUsage: { totalPercentUsed: 12, autoPercentUsed: 12 } }, NOW)).toMatchObject({ first: 12, other: null, total: 12, onDemand: null })
    expect(parseUsage({ planUsage: {} }, NOW)).toBeNull()
    expect(parseUsage('<html>', NOW)).toBeNull()
  })

  it('exchanges the key once, reuses the token, and reports refusals without the key', async () => {
    const seen: Array<{ url: string; auth: string }> = []
    const fetch = async (url: string, init: { headers: Record<string, string> }) => {
      seen.push({ url, auth: init.headers.Authorization ?? '' })
      if (url.endsWith('/auth/exchange_user_api_key')) return { status: 200, json: async () => ({ accessToken: 'tok' }) }
      return { status: 200, json: async () => ({ planUsage: { autoPercentUsed: 10, apiPercentUsed: 20 }, billingCycleEnd: String(NOW + DAY) }) }
    }
    const first = await readUsage('KEY', { fetch, now: () => NOW })
    expect(first.ok).toBe(true)
    const token = first.ok ? first.token : null
    const again = await readUsage('KEY', { fetch, now: () => NOW, token })
    expect(again.ok).toBe(true)
    expect(seen.map((s) => s.url.split('/').pop())).toEqual(['exchange_user_api_key', 'GetCurrentPeriodUsage', 'GetCurrentPeriodUsage'])
    expect(seen[1]!.auth).toBe('Bearer tok')

    const refused = await readUsage('KEY', { fetch: async () => ({ status: 401, json: async () => ({}) }), now: () => NOW })
    expect(refused).toEqual({ ok: false, error: 'refused' })
    expect(JSON.stringify(refused)).not.toContain('KEY')
    expect(await readUsage('KEY', { fetch: async () => ({ status: 429, json: async () => ({}) }), now: () => NOW })).toMatchObject({ ok: false, error: 'rate_limited' })
    expect(await readUsage('KEY', { fetch: async () => { throw new Error('ECONNRESET') }, now: () => NOW })).toEqual({ ok: false, error: 'unavailable' })
  })
})

describe('routing a new Cursor run (ADR 0109)', () => {
  it('R1: skips a stopped account and one with no key on the machine', () => {
    const policy = defaultPolicy(BOTH)
    policy.accounts[0]!.enabled = false
    expect(route({ main: st(reading()), spare: st(reading()) }, { policy })).toMatchObject({ ok: true, id: 'spare' })
    expect(route({ main: st(reading()), spare: st(reading()) }, { keys: new Set(['spare']) })).toMatchObject({ ok: true, id: 'spare' })
  })

  it("R2: the pool comes from the account's own first-party list", () => {
    expect(poolFor('grok-4.7-xhigh', reading())).toBe('first')
    expect(poolFor('claude-opus-5-5-medium', reading())).toBe('other')
    expect(poolFor(null, reading())).toBe('first')
    // grok-4.7 billed first-party on 2026-12-03; a list that says otherwise wins.
    expect(poolFor('grok-4.7-xhigh', reading({ firstModels: ['composer-2.5'] }))).toBe('other')
  })

  it('R3: a full first-party pool spills into Other; both full is no room', () => {
    const spill = route({ main: st(reading({ first: 99, other: 40 })), spare: st(reading({ first: 99, other: 99 })) })
    expect(spill).toMatchObject({ ok: true, id: 'main', pool: 'other' })
    const none = route({ main: st(reading({ first: 99, other: 99 })), spare: st(reading({ first: 99, other: 99 })) })
    expect(none).toMatchObject({ ok: false, why: expect.stringMatching(/main is at its cap; spare is at its cap/) })
  })

  it('R4: on-demand on lowers the cap; a rise in on-demand spend stops the account until its reset', () => {
    const onDemand = reading({ first: 97.5, other: 99, onDemand: { enabled: true, spentCents: 0 } })
    expect(route({ main: st(onDemand) }, { accounts: [A] })).toMatchObject({ ok: false })
    expect(route({ main: st(reading({ first: 97.5, other: 99 })) }, { accounts: [A] })).toMatchObject({ ok: true, id: 'main', pool: 'first' })

    const s = newAccountState()
    applyReading(s, reading({ onDemand: { enabled: true, spentCents: 120 } }), undefined, NOW)
    expect(s.onDemandUntil).toBe(0)
    applyReading(s, reading({ onDemand: { enabled: true, spentCents: 180 } }), undefined, NOW)
    expect(s.onDemandUntil).toBe(NOW + 10 * DAY)
    expect(route({ main: s }, { accounts: [A] })).toMatchObject({ ok: false, why: expect.stringMatching(/started billing on-demand/) })
  })

  it('R5: unknown usage is not headroom: used only when allowed, or as the only account', () => {
    const stale = reading({ at: NOW - STALE_MS - 1 })
    expect(route({ main: st(stale), spare: st(null) })).toMatchObject({ ok: false, why: expect.stringMatching(/usage is unknown.*only if you allow/) })
    const policy = { ...defaultPolicy(BOTH), allowUnmetered: true }
    expect(route({ main: st(stale), spare: st(null) }, { policy })).toMatchObject({ ok: true, id: 'main', metered: false })
    expect(route({ main: st(null) }, { accounts: [A] })).toMatchObject({ ok: true, id: 'main', metered: false })
    // A known account always comes before an unknown one.
    expect(route({ main: st(null), spare: st(reading()) }, { policy })).toMatchObject({ ok: true, id: 'spare', metered: true })
  })

  it('R6: by default the account that resets first, then the most room; an order the owner sets comes first', () => {
    const soon = reading({ resetAt: NOW + DAY, first: 80 })
    const late = reading({ resetAt: NOW + 20 * DAY, first: 10 })
    // Default: expiry first, although main has more room.
    expect(route({ main: st(late), spare: st(soon) })).toMatchObject({ ok: true, id: 'spare', why: expect.stringMatching(/resets 2026-12-05/) })
    expect(route({ main: st(reading({ first: 60 })), spare: st(reading({ first: 30 })) })).toMatchObject({ ok: true, id: 'spare' })
    // The owner's own order wins.
    const manual = { ...defaultPolicy(BOTH), accounts: defaultPolicy(BOTH).accounts.map((a, i) => ({ ...a, priority: i + 1 })) }
    expect(route({ main: st(late), spare: st(soon) }, { policy: manual })).toMatchObject({ ok: true, id: 'main' })
  })

  it('R7: a usage refusal sets the account aside until a reading shows room again', () => {
    const s = st(reading({ first: 70 }))
    applyRefusal(s, 'usage', { pool: 'first', model: 'grok-4.7-xhigh', now: NOW })
    expect(route({ main: s, spare: st(reading()) })).toMatchObject({ ok: true, id: 'spare' })
    // Other Models still has room on the spent account.
    expect(route({ main: s, spare: st(reading({ other: 99 })) }, { model: 'claude-opus-5-5-medium' })).toMatchObject({ ok: true, id: 'main', pool: 'other' })
    applyReading(s, reading({ first: 99.5 }), undefined, NOW)
    expect(s.spentUntil).toBeGreaterThan(NOW)
    applyReading(s, reading({ resetAt: NOW + 30 * DAY, first: 1 }), undefined, NOW)
    expect(s.spentUntil).toBe(0)
  })

  it('R7: sign-in, model and rate refusals each set aside only what they name', () => {
    expect(refusalKind("Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY")).toBe('signin')
    expect(refusalKind('Increase limits to keep using this model')).toBe('usage')
    expect(refusalKind('Cannot use this model: claude-opus-5-5-max')).toBe('model')
    expect(refusalKind('HTTP 429 Too Many Requests')).toBe('rate')
    const s = st(reading())
    applyRefusal(s, 'model', { pool: 'other', model: 'claude-opus-5-5-max', now: NOW })
    expect(route({ main: s }, { accounts: [A], model: 'claude-opus-5-5-max' })).toMatchObject({ ok: false, why: expect.stringMatching(/refused claude-opus-5-5-max/) })
    expect(route({ main: s }, { accounts: [A], model: 'grok-4.7-xhigh' })).toMatchObject({ ok: true })
    const r = st(reading())
    applyRefusal(r, 'rate', { pool: 'first', model: null, now: NOW })
    expect(route({ main: r }, { accounts: [A] })).toMatchObject({ ok: false, retryAt: NOW + 60_000 })
  })

  it('R9: with no account free it says why and when the next one frees up', () => {
    const policy = { ...defaultPolicy(BOTH), paused: true }
    expect(route({ main: st(reading()) }, { policy })).toMatchObject({ ok: false, why: expect.stringMatching(/stopped in the console/) })
    const atCap = route({ main: st(reading({ first: 99, other: 99, resetAt: NOW + 3 * DAY })), spare: st(reading({ first: 99, other: 99, resetAt: NOW + DAY })) })
    expect(atCap).toMatchObject({ ok: false, retryAt: NOW + DAY, why: expect.stringMatching(/Next one frees up 2026-12-05 09:00 UTC/) })
  })
})

describe('the account router', () => {
  it('reads the meters, routes past a spent account, and reports no key or token', async () => {
    let now = NOW
    const usage: Record<string, { first: number; other: number }> = { 'Bearer t-main': { first: 10, other: 10 }, 'Bearer t-spare': { first: 40, other: 40 } }
    const fetch = async (url: string, init: { headers: Record<string, string> }) => {
      if (url.endsWith('exchange_user_api_key')) return { status: 200, json: async () => ({ accessToken: init.headers.Authorization === 'Bearer k-main' ? 't-main' : 't-spare' }) }
      const u = usage[init.headers.Authorization!]!
      return { status: 200, json: async () => ({ planUsage: { autoPercentUsed: u.first, apiPercentUsed: u.other }, billingCycleEnd: String(NOW + 5 * DAY) }) }
    }
    const logs: string[] = []
    const router = createAccountRouter({ accounts: BOTH, env: { CURSOR_API_KEY_MAIN: 'k-main', CURSOR_API_KEY_SPARE: 'k-spare' }, fetch, now: () => now, log: (l) => logs.push(l) })
    await router.poll()
    expect(router.choose('grok-4.7-xhigh')).toMatchObject({ ok: true, id: 'main' })
    expect(router.keyFor('main')).toBe('k-main')
    router.begin('main')
    expect(router.refused('main', 'You are out of usage. Increase limits', { pool: 'first', model: 'grok-4.7-xhigh' })).toBe('usage')
    router.end('main')
    expect(router.choose('grok-4.7-xhigh')).toMatchObject({ ok: true, id: 'spare' })
    expect(logs.join('\n')).toMatch(/main is out of included usage; new runs go to the next account/)
    const report = JSON.stringify(router.report())
    expect(report).not.toMatch(/k-main|k-spare|t-main|t-spare/)
    expect(router.report()[0]).toMatchObject({ id: 'main', email: 'a***@e***.com', state: 'spent', first: 10 })

    // The console stops "spare": nothing can take a Cursor run now.
    router.setPolicy({ allowUnmetered: false, paused: false, accounts: [{ id: 'spare', priority: 1, enabled: false, capFirst: 98, capOther: 98 }] })
    expect(router.choose('grok-4.7-xhigh')).toMatchObject({ ok: false, why: expect.stringMatching(/spare is stopped/) })

    // The cycle resets: main reads empty again and comes back.
    now = NOW + 6 * DAY
    usage['Bearer t-main'] = { first: 0, other: 0 }
    router.readSoon('main')
    await router.poll()
    expect(router.choose('grok-4.7-xhigh')).toMatchObject({ ok: true, id: 'main' })
  })

  it('with the meter off (the default) nothing is read, and the wait reason says how to turn it on', async () => {
    const fetch = async () => {
      throw new Error('must not be called')
    }
    const off = [{ ...A, meter: false }, { ...B, meter: false }]
    const router = createAccountRouter({ accounts: off, env: { CURSOR_API_KEY_MAIN: 'k1', CURSOR_API_KEY_SPARE: 'k2' }, fetch, now: () => NOW, log: () => {} })
    await router.poll()
    expect(router.report().map((a) => [a.id, a.state, a.readError])).toEqual([['main', 'unknown', 'meter_off'], ['spare', 'unknown', 'meter_off']])
    expect(router.choose('grok-4.7-xhigh')).toMatchObject({ ok: false, why: expect.stringMatching(/main's usage meter is off \(set "meter": true in worker.json/) })
  })

  it('an unclassified refusal (words cut off) counts as spent, not as nothing', () => {
    const router = createAccountRouter({ accounts: [A], env: { CURSOR_API_KEY_MAIN: 'k' }, fetch: async () => ({ status: 500, json: async () => ({}) }), now: () => NOW, log: () => {} })
    expect(router.refused('main', 'failed (infra): the Cursor agent could not run (usage or sign-in): …', { pool: 'first', model: null })).toBe('usage')
    expect(router.state('main')!.spentUntil).toBeGreaterThan(NOW)
  })
})
