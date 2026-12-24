/**
 * FILE: packages/server/src/__tests__/reward-rules.test.ts
 * PURPOSE: Which point rule counts for an app, and what the rule and quest routes save and show.
 */
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

let db: FakeDb
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (_c: unknown, next: () => Promise<void>) => next()
  return { apiKeyAuth: pass, jwtAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/api/shared.ts', () => ({
  jsonError: (c: { json: (b: unknown, s: number) => Response }, code: string, message: string, status: number) => c.json({ ok: false, error: { code, message } }, status),
  resolveAccessibleOrg: async () => ({ ok: true, organizationId: TEAM, role: 'owner' }),
}))
vi.mock('../../supabase/functions/_shared/entitlements.ts', () => ({ organizationHasPlanFeature: async () => true }))
vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } })

const { basePointsFor, invalidateRuleCache } = await import('../../supabase/functions/_shared/reputation.ts')
const { registerRewardsRoutes } = await import('../../supabase/functions/api/routes/rewards.ts')

const TEAM = 'team-1'
const APP = '00000000-0000-4000-8000-000000000001'
const SECOND_APP = '00000000-0000-4000-8000-000000000002'
const FOREIGN_APP = '00000000-0000-4000-8000-000000000009'

const app = new Hono()
registerRewardsRoutes(app as never)
const send = (method: string, path: string, body?: unknown, project = APP) =>
  app.request(path, { method, headers: { 'Content-Type': 'application/json', 'X-Mushi-Project-Id': project }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })

/** One rule row; `project_id` null is team-wide. */
const row = (action: string, base_points: number, o: Record<string, unknown> = {}) =>
  ({ id: `${action}-${base_points}`, organization_id: TEAM, project_id: null, action, base_points, max_per_day: null, enabled: true, ...o })
const withRules = (...rules: Array<Record<string, unknown>>) => db.table('reward_rules').push(...rules)
const points = (action: string, project = APP) => basePointsFor(db as never, project, action)

beforeEach(() => {
  invalidateRuleCache()
  db = makeFakeDb({
    projects: [{ id: APP, organization_id: TEAM }, { id: SECOND_APP, organization_id: TEAM }, { id: FOREIGN_APP, organization_id: 'team-2' }],
    reward_rules: [],
    reward_tiers: [],
    reward_quests: [],
  }, { autoId: true })
})

describe('which rule counts', () => {
  it("the app's own, then the team's, then the built-in points", async () => {
    withRules(row('comment_posted', 3, { project_id: APP }), row('comment_posted', 4), row('report.triaged', 70))
    expect(await points('comment_posted')).toBe(3)
    expect(await points('comment_posted', SECOND_APP)).toBe(4)
    expect(await points('report.triaged')).toBe(70)
    expect(await points('report.submitted')).toBe(10)
  })

  it("an app can switch an action off for itself, and a team for all its apps", async () => {
    withRules(row('comment_posted', 3, { project_id: APP, enabled: false }), row('comment_posted', 4), row('report.triaged', 70, { enabled: false }))
    expect(await points('comment_posted')).toBe(0)
    expect(await points('comment_posted', SECOND_APP)).toBe(4)
    expect(await points('report.triaged')).toBe(0)
  })

  it("never another team's", async () => {
    withRules(row('comment_posted', 900, { organization_id: 'team-2' }), row('report.triaged', 900, { organization_id: 'team-2', project_id: APP }))
    expect(await points('comment_posted')).toBe(8)
    expect(await points('report.triaged')).toBe(50)
  })

  it.each(['projects', 'reward_rules'])('is read once more when reading %s fails', async (table) => {
    withRules(row('comment_posted', 3))
    let failures = 1
    db.options.failRead = (t: string) => (t === table && failures-- > 0 ? 'connection reset' : null)
    expect(await points('comment_posted')).toBe(3)
  })

  it('is not remembered when the second try fails too', async () => {
    withRules(row('comment_posted', 3))
    db.options.failRead = () => 'connection reset'
    expect(await points('comment_posted')).toBe(8)
    db.options.failRead = undefined
    expect(await points('comment_posted')).toBe(3)
  })

  it('a saved team-wide rule counts at once, not a minute later', async () => {
    expect(await points('comment_posted')).toBe(8)
    expect((await send('PUT', '/v1/admin/rewards/rules', [{ action: 'comment_posted', base_points: 5, project_id: null }])).status).toBe(200)
    expect(await points('comment_posted')).toBe(5)
  })
})

describe('GET /v1/admin/rewards/rules', () => {
  it('lists the rules that count for the open app, off ones too', async () => {
    withRules(row('b', 1, { project_id: APP, enabled: false }), row('b', 2), row('a', 3), row('c', 4, { project_id: SECOND_APP }))
    const { data } = (await (await send('GET', '/v1/admin/rewards/rules')).json()) as { data: Array<Record<string, unknown>> }
    expect(data.map((r) => [r.action, r.base_points, r.project_id, r.enabled])).toEqual([['a', 3, null, true], ['b', 1, APP, false]])
  })
})

describe('POST /v1/admin/rewards/simulate', () => {
  it('counts with the rules of the open app; one that is off gives 0', async () => {
    withRules(row('a', 3), row('a', 9, { project_id: SECOND_APP }), row('b', 5, { enabled: false }))
    const res = await send('POST', '/v1/admin/rewards/simulate', { events: [{ action: 'a', count: 2 }, { action: 'b' }, { action: 'z' }] })
    const { data } = (await res.json()) as { data: { total_points: number; breakdown: Array<Record<string, unknown>> } }
    expect(data.total_points).toBe(6)
    expect(data.breakdown.map((b) => [b.action, b.per_event, b.unknown])).toEqual([['a', 3, false], ['b', 0, false], ['z', 0, true]])
  })
})

describe('POST /v1/admin/rewards/quests', () => {
  const quest = { name: 'First steps', steps: [{ action: 'a', label: 'A' }], completion_points: 50 }
  const saved = () => db.table('reward_quests').map((q) => [q.organization_id, q.project_id, q.completion_points])

  it('saves a quest for an app of the team and one for the whole team', async () => {
    for (const project_id of [APP, null]) expect((await send('POST', '/v1/admin/rewards/quests', { ...quest, project_id })).status).toBe(201)
    expect(saved()).toEqual([[TEAM, APP, 50], [TEAM, null, 50]])
  })

  it('neither saves nor moves a quest to an app of another team', async () => {
    const id = '00000000-0000-4000-8000-0000000000c1'
    db.table('reward_quests').push({ id, organization_id: TEAM, project_id: APP, ...quest })
    for (const body of [{ ...quest, project_id: FOREIGN_APP }, { ...quest, id, project_id: FOREIGN_APP }]) {
      const res = await send('POST', '/v1/admin/rewards/quests', body)
      expect(res.status).toBe(404)
      expect(await res.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } })
    }
    expect(saved()).toEqual([[TEAM, APP, 50]])
  })

  it('refuses new steps that only the server records, and still lets an older quest be changed otherwise', async () => {
    const id = '00000000-0000-4000-8000-0000000000c1'
    const reported = { action: 'report.submitted', label: 'Send a report', metadata_match: { b: 1, a: 2 } }
    const sent = async (body: Record<string, unknown>) => {
      const res = await send('POST', '/v1/admin/rewards/quests', { ...quest, ...body })
      return [res.status, ((await res.json()) as { error?: { message: string } }).error?.message]
    }
    const refused = [422, expect.stringMatching(/“Send a report” uses report\.submitted.*recordActivity/)]
    expect(await sent({ steps: [quest.steps[0], reported] })).toEqual(refused)
    expect(saved()).toEqual([])

    db.table('reward_quests').push({ id, organization_id: TEAM, project_id: APP, ...quest, steps: [reported] })
    const same = { ...reported, metadata_match: { a: 2, b: 1 } }
    expect(await sent({ id, steps: [same], enabled: false, name: 'Renamed', completion_points: 7 })).toEqual([201, undefined])
    expect(db.table('reward_quests')[0]).toMatchObject({ enabled: false, name: 'Renamed', completion_points: 7 })
    expect(await sent({ id, steps: [same, quest.steps[0]] })).toEqual(refused)
    const list = (await (await send('GET', '/v1/admin/rewards/quests')).json()) as { data: Array<Record<string, unknown>> }
    expect(list.data.map((q) => q.server_only_steps)).toEqual([['Send a report']])
    expect(await sent({ id, steps: quest.steps })).toEqual([201, undefined])
  })
})

describe('PUT /v1/admin/rewards/rules', () => {
  const rule = { action: 'report.submitted', base_points: 10 }

  it('saves a rule for an app of the team and one for the whole team', async () => {
    expect((await send('PUT', '/v1/admin/rewards/rules', [{ ...rule, project_id: APP }, { ...rule, project_id: null }])).status).toBe(200)
    expect(db.table('reward_rules').map((r) => [r.organization_id, r.project_id])).toEqual([[TEAM, APP], [TEAM, null]])
  })

  it('saves nothing when one of the rules names an app of another team', async () => {
    const res = await send('PUT', '/v1/admin/rewards/rules', [{ ...rule, project_id: APP }, { ...rule, project_id: FOREIGN_APP }])
    expect(res.status).toBe(404)
    expect(await res.json()).toMatchObject({ error: { code: 'PROJECT_NOT_FOUND' } })
    expect(db.table('reward_rules')).toEqual([])
  })
})
