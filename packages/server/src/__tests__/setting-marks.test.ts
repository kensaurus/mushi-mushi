/**
 * Settings that bind agents (ADR 0144): which way loosens each, and the check on the server. A loosening
 * change is refused without a fresh authenticator check claimed for exactly that change; tightening is
 * free; an agent's account is refused; the stored mark says who, when and whether it was verified.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'
import type { SettingChange, SettingKey, SettingValue } from '../../supabase/functions/_shared/setting-guard.ts'
import { changeItem, HOLDING_FLAGS, loosens, parseChanges } from '../../supabase/functions/_shared/setting-marks.ts'
import { KNOWN_FLAGS } from '../../supabase/functions/_shared/rollout.ts'

const state = vi.hoisted(() => ({ agents: new Set<string>() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop: Record<string, unknown> = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop, createLogger: () => noop }
})
vi.mock('../../supabase/functions/_shared/fix-decisions.ts', () => ({ isAgentAccount: (id: string) => state.agents.has(id) }))

let marks: typeof import('../../supabase/functions/_shared/setting-marks-db.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }
  marks = await import('../../supabase/functions/_shared/setting-marks-db.ts')
})

describe('which way loosens', () => {
  const cases: Array<[SettingKey, SettingValue, SettingValue, boolean, string?]> = [
    ['attention_budget', 60, 120, true],
    ['attention_budget', 60, null, true], // no weekly time: nothing waits
    ['attention_budget', 60, 30, false],
    ['attention_budget', null, 60, false],
    ['backlog_share', 0.5, 0.2, true],
    ['backlog_share', 0.5, 0.8, false],
    ['promise_target_high', 1, 0.9, true],
    ['promise_target_high', null, 1, true], // no target never reads OK
    ['promise_target_high', 0.9, 1, false],
    ['promise_target_other', 0.8, null, false],
    ['decide_for_me', false, true, true],
    ['decide_for_me', true, false, false],
    ['merge_without_ci', false, true, true],
    ['merge_without_ci', true, false, false],
    ['ready_local_drafts', false, true, true],
    ['owner_merges_only', true, false, true],
    ['owner_merges_only', false, true, false],
    ['north_star_baseline', null, 'app-a', true],
    ['north_star_baseline', 'app-a', null, false],
    ['release_ring', 1, 0, true],
    ['release_ring', 0, 1, true], // leaving early access also turns off what holds fixes back
    ['ai_budget', 50, 100, true],
    ['ai_budget', 50, null, true],
    ['ai_budget', 50, 20, false],
    ['ai_budget', null, 20, false],
    ['release_flag', 'ring0', 'everyone', true, 'low_risk_holds_to_agent'],
    ['release_flag', 'everyone', 'off', false, 'low_risk_holds_to_agent'],
    ['release_flag', 'ring0', 'off', true, 'attention_budget'],
    ['release_flag', 'off', 'ring0', false, 'attention_budget'],
    ['upkeep_worker', 'off own_agent 3', 'off lane 3', true],
    ['upkeep_worker', 'on own_agent 9', 'on lane 3', true],
    ['upkeep_worker', 'off lane 3', 'on lane 3', true],
    ['upkeep_worker', 'on lane 3', 'on lane 4', true],
    ['upkeep_worker', 'on lane 3', 'on lane NaN', true], // a number that cannot be compared
    ['upkeep_worker', 'on lane 3', 'on lane 2', false],
    ['upkeep_worker', 'on lane 3', 'off lane 9', false],
    ['upkeep_worker', 'on lane 3', 'on own_agent 50', false],
    ['upkeep_worker', 'off own_agent 3', 'on own_agent 50', false],
  ]
  it.each(cases)('%s %s → %s: %s', (key, from, to, want, part) => {
    expect(loosens({ key, part, from, to })).toBe(want)
    expect(loosens({ key, part, from, to: from })).toBe(false)
  })

  it('every flag listed as holding fixes back is a real flag', () => {
    const names = new Set(KNOWN_FLAGS.map((f) => f.name))
    expect([...HOLDING_FLAGS].filter((f) => !names.has(f))).toEqual([])
  })
})

describe('changes sent by another function', () => {
  it('are taken whole or not at all', () => {
    const good = { key: 'ai_budget', part: 'monthly_llm_budget_usd', from: null, to: 20 }
    expect(parseChanges([good])).toEqual([good])
    for (const bad of [null, [], [good, null], [{ ...good, key: 'role' }], [{ ...good, to: {} }], [{ ...good, from: undefined }], [{ ...good, part: 'a b' }]]) expect(parseChanges(bad)).toBeNull()
  })
})

describe('askSettingGuard (api, api-ext and api-loop)', () => {
  const change: SettingChange = { key: 'decide_for_me', from: false, to: true }
  const ctx = { req: { header: () => 'Bearer person' }, json: (b: unknown, status: number) => new Response(JSON.stringify(b), { status }) } as never
  const ask = async (answer: () => Promise<Response>, changes = [change]) => {
    const fetched = vi.spyOn(globalThis, 'fetch').mockImplementation(answer)
    const out = await (await import('../../supabase/functions/_shared/setting-guard.ts')).askSettingGuard(ctx, P, changes)
    const calls = fetched.mock.calls.map((x) => x[1]?.headers as Record<string, string>)
    fetched.mockRestore()
    return { out, calls }
  }

  it("asks as the person, passes a refusal on as it is, and takes no answer as a refusal", async () => {
    const ok = await ask(async () => Response.json({ ok: true, data: { proofId: 'p1' } }))
    expect(ok.out).toEqual({ proofId: 'p1' })
    expect(ok.calls[0]!.Authorization).toBe('Bearer person')
    const refused = (await ask(async () => Response.json({ ok: false, error: { code: 'PERSON_PROOF_REQUIRED', changes: [change] } }, { status: 403 }))).out as Response
    expect([refused.status, await refused.json()]).toEqual([403, { ok: false, error: { code: 'PERSON_PROOF_REQUIRED', changes: [change] } }])
    for (const broken of [async () => { throw new Error('timeout') }, async () => new Response('<html>', { status: 200 }), async () => Response.json({ ok: true }), async () => Response.json({ ok: false }, { status: 401 })]) {
      expect(((await ask(broken)).out as Response).status).toBe(503)
    }
  })

  it('asks nothing when nothing changes', async () => {
    expect(await ask(async () => Response.json({}), [{ ...change, to: false }])).toEqual({ out: { proofId: null }, calls: [] })
  })
})

const P = '10000000-0000-4000-8000-000000000001'
const OWNER = '20000000-0000-4000-8000-000000000001'
let db: FakeDb
let factors: unknown[] | null
let claimed: Array<Record<string, unknown>>
let amr: Array<{ method: string; timestamp: number }>
const c = (authMethod = 'jwt') => ({
  get: (k: string) => ({ authMethod, userId: OWNER, authSessionId: 's1', authAmr: amr })[k],
  json: (body: unknown, status: number) => new Response(JSON.stringify(body), { status }),
}) as never
const up: SettingChange = { key: 'attention_budget', from: 60, to: 120 }
const guard = (changes: SettingChange[], authMethod?: string) => marks.guardSettings(c(authMethod), db as never, { projectId: P, userId: OWNER }, changes)

beforeEach(() => {
  state.agents.clear()
  claimed = []
  factors = [{ id: 'f1', type: 'totp', created_at: '2026-12-10T00:00:00Z', counts: true }]
  amr = [{ method: 'totp', timestamp: Math.floor(Date.now() / 1000) - 5 }]
  db = makeFakeDb({ setting_marks: [] }, {
    autoId: true,
    rpc: (fn, args) => {
      if (fn === 'person_factors') return factors
      if (fn !== 'claim_person_proof') return null
      if (claimed.some((x) => x.p_amr_at === args.p_amr_at)) return { ok: false, code: 'proof_used' }
      claimed.push(args)
      return { ok: true, proof_id: 'proof-1' }
    },
  })
})

describe('guardSettings', () => {
  it('claims one check for exactly the loosening changes, and names them', async () => {
    const lower: SettingChange = { key: 'backlog_share', from: 0.5, to: 0.2 }
    const tighter: SettingChange = { key: 'promise_target_high', from: 0.9, to: 1 }
    expect(await guard([up, lower, tighter])).toEqual({ proofId: 'proof-1' })
    expect(claimed).toHaveLength(1)
    expect(claimed[0]).toMatchObject({ p_purpose: 'setting_loosen', p_items: [`attention_budget:${OWNER}:60>120`, `backlog_share:${OWNER}:0.5>0.2`] })
    // The same check does not open a second change.
    const again = (await guard([{ ...up, to: 600 }])) as Response
    expect(again.status).toBe(403)
    expect(((await again.json()) as { error: { reason: string } }).error.reason).toBe('proof_used')
  })

  it('without a fresh check it refuses with the change to show; tightening asks for nothing', async () => {
    amr = []
    const res = (await guard([up])) as Response
    expect(res.status).toBe(403)
    expect(((await res.json()) as { error: unknown }).error).toMatchObject({ code: 'PERSON_PROOF_REQUIRED', reason: 'not_fresh', changes: [{ key: 'attention_budget', from: 60, to: 120 }] })
    expect(await guard([{ ...up, to: 30 }])).toEqual({ proofId: null })
    expect(claimed).toEqual([])
  })

  it("an agent's account and an API key cannot loosen; whether someone has an authenticator must be readable", async () => {
    expect(((await guard([up], 'apiKey')) as Response).status).toBe(403)
    amr = []
    factors = null
    expect(((await guard([up])) as Response).status).toBe(403)
    factors = []
    state.agents.add(OWNER)
    const res = (await guard([up])) as Response
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('AGENT_ACCOUNT')
    expect(await guard([{ ...up, to: 30 }])).toEqual({ proofId: null })
  })

  it('someone with no authenticator at all may still change their own setting, and it reads not verified', async () => {
    amr = []
    factors = []
    expect(await guard([up])).toEqual({ proofId: null })
    await marks.markSettings(db as never, { projectId: P, userId: OWNER }, [up], null)
    expect(await marks.readMarks(db as never, P, OWNER)).toMatchObject({ attention_budget: { setBy: 'owner', verified: false } })
  })
})

describe('the marks', () => {
  const owner = { projectId: P, userId: OWNER }

  it('a verified loosening reads verified; tightening it later reads set by, not verified', async () => {
    await marks.markSettings(db as never, owner, [up, { key: 'ai_budget', part: 'monthly_llm_budget_usd', from: 20, to: 50 }], 'proof-1')
    expect(await marks.readMarks(db as never, P, OWNER)).toMatchObject({ attention_budget: { setBy: 'owner', verified: true }, 'ai_budget.monthly_llm_budget_usd': { verified: true } })
    expect(db.table('setting_marks').map((m) => [m.scope, m.scope_id])).toEqual([['user', OWNER], ['project', P]])
    await marks.markSettings(db as never, owner, [{ ...up, from: 120, to: 30 }], null)
    expect(await marks.readMarks(db as never, P, OWNER)).toMatchObject({ attention_budget: { verified: false } })
    expect(db.table('setting_marks')).toHaveLength(2)
  })

  it("an agent's save says so, saving the same value marks nothing, and an unreadable mark is not a blank one", async () => {
    state.agents.add('agent')
    await marks.markSettings(db as never, { projectId: P, userId: 'agent' }, [{ key: 'decide_for_me', from: true, to: false }, { key: 'release_ring', from: 1, to: 1 }], null)
    expect(await marks.readMarks(db as never, P, OWNER)).toEqual({ decide_for_me: { setAt: expect.any(String), setBy: 'agent', verified: false } })
    const broken = makeFakeDb({ setting_marks: [] }, { failRead: () => 'timeout' })
    expect(await marks.readMarks(broken as never, P, OWNER)).toBeNull()
  })

  it('the proof item fits the stored limit', () => {
    expect(changeItem(P, { key: 'north_star_baseline', from: 'x'.repeat(300), to: null }).length).toBeLessThanOrEqual(200)
  })
})
