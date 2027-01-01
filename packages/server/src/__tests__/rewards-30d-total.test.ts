/**
 * FILE: packages/server/src/__tests__/rewards-30d-total.test.ts
 * PURPOSE: The Rewards 30-day all-app total and the top tester's points are
 *          the same window. A stored points_30d column from an earlier count,
 *          or a sum cut off at PostgREST max_rows, must not be what the page shows.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { makeFakeDb, type FakeDb, type Row } from './__stubs__/fake-supabase.ts'

const ORG = 'a0000000-0000-4000-8000-000000000001'
const USER = 'c0000000-0000-4000-8000-000000000001'
const PROJECT = 'b0000000-0000-4000-8000-000000000001'
/** Tester #23ba: the stored column still says 9,787. */
const TESTER = 'd0000000-0000-4000-8000-00000000023b'
/** Earned the rest of the window. The stored column is far behind. */
const CROWD = 'd0000000-0000-4000-8000-0000000000c1'
/** High stored points_30d, no award in the window. */
const WHALE = 'd0000000-0000-4000-8000-0000000000ee'

const DAY = 24 * 60 * 60 * 1000
const inWindow = new Date(Date.now() - 10 * DAY).toISOString()

let db: FakeDb

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => db }))
/** The app whose public SDK key asks; unset for a signed-in person. */
const sdkKeyFor: { project?: string } = {}
vi.mock('../../supabase/functions/_shared/auth.ts', () => {
  const pass = async (c: { set: (k: string, v: string) => void }, next: () => Promise<void>) => {
    if (sdkKeyFor.project) c.set('projectId', sdkKeyFor.project)
    c.set('userId', USER)
    c.set('authMethod', 'jwt')
    await next()
  }
  return { jwtAuth: pass, apiKeyAuth: pass, adminOrApiKey: () => pass }
})
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))
vi.mock('../../supabase/functions/_shared/entitlements.ts', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  organizationHasPlanFeature: async () => true,
}))

let app: Hono

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  const { registerRewardsRoutes } = await import('../../supabase/functions/api/routes/rewards.ts')
  app = new Hono()
  registerRewardsRoutes(app as never)
})

function pointsRow(id: string, points30d: number, external: string): Row {
  return {
    end_user_id: id,
    organization_id: ORG,
    total_points: points30d,
    points_30d: points30d,
    points_lifetime: points30d,
    current_tier_id: null,
    end_users: {
      id,
      external_user_id: external,
      display_name: null,
      anti_fraud_flags: [],
      last_seen_at: inWindow,
      first_seen_at: inWindow,
    },
    reward_tiers: null,
  }
}

function seed() {
  const activity: Row[] = []
  for (let i = 0; i < 1231; i++) {
    activity.push({
      id: `a${String(i).padStart(6, '0')}`,
      organization_id: ORG,
      end_user_id: CROWD,
      points_awarded: 1,
      created_at: inWindow,
    })
  }
  activity.push({
    id: 'b000001',
    organization_id: ORG,
    end_user_id: TESTER,
    points_awarded: 10,
    created_at: inWindow,
  })
  db = makeFakeDb(
    {
      organizations: [{ id: ORG, name: 'Team' }],
      organization_members: [{ organization_id: ORG, user_id: USER, role: 'owner' }],
      projects: [{ id: PROJECT, organization_id: ORG, name: 'App' }],
      project_settings: [{ project_id: PROJECT, rewards_enabled: true }],
      end_user_activity: activity,
      end_user_points: [
        pointsRow(TESTER, 9787, '23ba'),
        pointsRow(CROWD, 50, 'crowd'),
        pointsRow(WHALE, 5000, 'whale'),
      ],
    },
    { maxRows: 1000 },
  )
}

async function get(path: string) {
  const res = await app.request(path, { headers: { 'X-Mushi-Org-Id': ORG } })
  return { status: res.status, body: (await res.json()) as { ok: boolean; data: Record<string, any> } }
}

describe('rewards 30-day total vs top tester', () => {
  it('counts every award in the window, and ranks testers by that sum', async () => {
    seed()
    const stats = await get('/v1/admin/rewards/stats')
    const board = await get('/v1/admin/rewards/leaderboard?range=30d&limit=5&offset=0')
    expect(stats.status).toBe(200)
    expect(board.status).toBe(200)

    const total = stats.body.data.pointsAwarded30d as number
    const rows = board.body.data.data as Array<{ end_user_id: string; points_30d: number }>
    const listed = rows.reduce((sum, row) => sum + row.points_30d, 0)

    // 1,231 + 10. A .limit(10000) stops at max_rows (1,000) and reports 1,000.
    expect(total).toBe(1241)
    expect(stats.body.data.activeContributors30d).toBe(2)
    // Tester #23ba's stored column is 9,787. The window awarded 10.
    expect(rows.find((row) => row.end_user_id === TESTER)?.points_30d).toBe(10)
    expect(rows.some((row) => row.end_user_id === WHALE)).toBe(false)
    expect(rows[0]).toMatchObject({ end_user_id: CROWD, points_30d: 1231 })
    expect(listed).toBe(total)
    expect(total).toBeGreaterThanOrEqual(Math.max(...rows.map((row) => row.points_30d)))
  })
})

describe('rewards activity feed: the last 24 hours', () => {
  const today = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const feedDb = (failure?: { code: string; message: string; status: number }) => {
    const activity: Row[] = Array.from({ length: 1230 }, (_, i) => ({
      id: `a${String(i).padStart(6, '0')}`,
      organization_id: ORG,
      project_id: PROJECT,
      end_user_id: CROWD,
      action: i < 30 ? 'unknown_step' : 'session_minute',
      points_awarded: i < 30 ? 0 : 1,
      rejected_reason: i < 30 ? 'unknown_action' : null,
      created_at: today,
    }))
    activity.push({ id: 'old', organization_id: ORG, project_id: PROJECT, end_user_id: CROWD, action: 'session_minute', points_awarded: 1, rejected_reason: null, created_at: inWindow })
    db = makeFakeDb(
      {
        organizations: [{ id: ORG, name: 'Team' }],
        organization_members: [{ organization_id: ORG, user_id: USER, role: 'owner' }],
        projects: [{ id: PROJECT, organization_id: ORG, name: 'App' }],
        project_settings: [{ project_id: PROJECT, rewards_enabled: true }],
        reward_rules: [{ id: 'r1', organization_id: ORG, enabled: true }],
        end_user_activity: activity,
      },
      { maxRows: 1000, failRead: (table) => (failure && table === 'end_user_activity' ? failure : null) },
    )
  }

  it('counts every event of the day, past the first 1,000, and says which app each came from', async () => {
    feedDb()
    const { status, body } = await get('/v1/admin/rewards/activity')
    expect(status).toBe(200)
    expect(body.data.stats_24h).toEqual({ total: 1230, accepted: 1200, rejected: 30, points_awarded: 1200, rejection_rate_pct: 2, top_actions: [{ action: 'session_minute', count: 1200 }] })
    expect(body.data.events).toHaveLength(50)
    expect(body.data.events[0]).toMatchObject({ project_id: PROJECT })
    // The status line above the feed counts the same day.
    expect((await get('/v1/admin/rewards/stats')).body.data).toMatchObject({ activity24hTotal: 1230, activity24hRejected: 30 })
  })

  it('a feed that could not be read is an error, never "nothing came in"', async () => {
    feedDb({ code: 'XX000', message: 'connection lost', status: 500 })
    const { status, body } = await get('/v1/admin/rewards/activity')
    expect(status).toBeGreaterThanOrEqual(500)
    expect(body.ok).toBe(false)
    feedDb({ code: '', message: '', status: 503 })
    expect((await get('/v1/admin/rewards/activity')).status).toBe(503)
  })
})

describe('rewards overview: how many people hold each tier', () => {
  const tier = (id: string, slug: string): Row => ({ id, slug, organization_id: ORG })
  const holder = (i: number, id: string, slug: string): Row => ({
    ...pointsRow(`e0000000-0000-4000-8000-${String(i).padStart(12, '0')}`, 1, `u${i}`),
    current_tier_id: id,
    reward_tiers: { slug, display_name: slug },
  })
  const overviewDb = (failing?: string, failure: string | { code: string; message: string; status: number } = 'connection lost') => {
    db = makeFakeDb(
      {
        organizations: [{ id: ORG, name: 'Team' }],
        organization_members: [{ organization_id: ORG, user_id: USER, role: 'owner' }],
        reward_tiers: [tier('t1', 'explorer'), tier('t2', 'champion'), tier('t3', 'legend')],
        end_user_points: [...Array.from({ length: 600 }, (_, i) => holder(i, 't1', 'explorer')), ...Array.from({ length: 3 }, (_, i) => holder(600 + i, 't2', 'champion'))],
      },
      { maxRows: 1000, failRead: (table) => (table === failing ? failure : null) },
    )
  }

  it('counts everybody, past the first 500', async () => {
    overviewDb()
    const { status, body } = await get('/v1/admin/rewards/overview')
    expect(status).toBe(200)
    expect(body.data.tier_distribution).toEqual({ explorer: 600, champion: 3 })
  })

  it.each(['reward_tiers', 'end_user_points'])('an unread %s is an error, never "nobody has a tier"', async (table) => {
    overviewDb(table)
    const { status, body } = await get('/v1/admin/rewards/overview')
    expect(status).toBeGreaterThanOrEqual(500)
    expect(body.ok).toBe(false)
  })

  it.each(['reward_tiers', 'end_user_points'])('a gateway that is down while %s is read, with no message, answers 503', async (table) => {
    overviewDb(table, { code: '', message: '', status: 503 })
    expect((await get('/v1/admin/rewards/overview')).status).toBe(503)
  })
})

describe('one app chosen: its own testers, points and events (BL-217)', () => {
  const OTHER_APP = 'b0000000-0000-4000-8000-000000000002'
  const OTHER_ORG = 'a0000000-0000-4000-8000-000000000009'
  const FOREIGN = 'b0000000-0000-4000-8000-000000000009'
  const today = new Date(Date.now() - 60 * 60 * 1000).toISOString()
  const award = (id: string, project: string | null, user: string, points: number, org = ORG): Row => ({
    id, organization_id: org, project_id: project, end_user_id: user, action: 'session_minute', points_awarded: points, rejected_reason: null, created_at: today,
  })
  const as = async (path: string, project?: string) => {
    const res = await app.request(path, { headers: { 'X-Mushi-Org-Id': ORG, ...(project ? { 'X-Mushi-Project-Id': project } : {}) } })
    return { status: res.status, data: ((await res.json()) as { data: Record<string, any> }).data }
  }
  const setup = () => {
    const tiered = (row: Row, external: string): Row => ({ ...row, current_tier_id: 't1', end_users: { ...(row.end_users as Row), external_user_id: external } })
    db = makeFakeDb({
      organizations: [{ id: ORG, name: 'Team' }, { id: OTHER_ORG, name: 'Strangers' }],
      organization_members: [{ organization_id: ORG, user_id: USER, role: 'owner' }],
      projects: [{ id: PROJECT, organization_id: ORG, name: 'App' }, { id: OTHER_APP, organization_id: ORG, name: 'Second' }, { id: FOREIGN, organization_id: OTHER_ORG, name: 'Theirs' }],
      project_settings: [{ project_id: PROJECT, rewards_enabled: true }],
      reward_tiers: [{ id: 't1', slug: 'explorer', organization_id: ORG, enabled: true }],
      end_user_activity: [
        award('a1', PROJECT, TESTER, 10), award('a2', PROJECT, CROWD, 4), award('a3', OTHER_APP, CROWD, 100),
        award('a4', OTHER_APP, WHALE, 7), award('a5', null, TESTER, 1), award('a6', FOREIGN, 'stranger', 999, OTHER_ORG),
      ],
      end_user_points: [tiered(pointsRow(TESTER, 11, '23ba'), 'x-1'), tiered(pointsRow(CROWD, 104, 'crowd'), 'x-2'), tiered(pointsRow(WHALE, 7, 'whale'), 'x-3')],
    }, { maxRows: 1000 })
  }
  const board = (d: Record<string, any>) => (d.data as Array<{ end_user_id: string; points_30d: number }>).map((r) => [r.end_user_id, r.points_30d])

  it('counts the chosen app in every number, and says so', async () => {
    setup()
    expect((await as('/v1/admin/rewards/stats', PROJECT)).data).toMatchObject({ countedProjectId: PROJECT, activeContributors30d: 2, pointsAwarded30d: 14, activity24hTotal: 2 })
    expect((await as('/v1/admin/rewards/overview', PROJECT)).data).toMatchObject({ project_id: PROJECT, active_contributors_30d: 2, points_awarded_30d: 14, tier_distribution: { explorer: 3 } })
    const feed = (await as('/v1/admin/rewards/activity', PROJECT)).data
    expect(feed.project_id).toBe(PROJECT)
    expect(feed.stats_24h).toMatchObject({ total: 2, points_awarded: 14 })
    expect((feed.events as Row[]).map((e) => e.id).sort()).toEqual(['a1', 'a2'])
    const top = (await as('/v1/admin/rewards/leaderboard?range=30d', PROJECT)).data
    expect(top.meta).toMatchObject({ total: 2, project_id: PROJECT })
    expect(board(top)).toEqual([[TESTER, 10], [CROWD, 4]])
  })

  it("a tier keeps to the app's testers, page by page", async () => {
    setup()
    const first = (await as('/v1/admin/rewards/leaderboard?range=30d&tier=explorer&limit=1', PROJECT)).data
    expect(first.meta).toMatchObject({ total: 2, project_id: PROJECT })
    expect(board(first)).toEqual([[TESTER, 10]])
    expect(board((await as('/v1/admin/rewards/leaderboard?range=30d&tier=explorer&limit=1&offset=1', PROJECT)).data)).toEqual([[CROWD, 4]])
  })

  it('all time is the team, since stored points know no app', async () => {
    setup()
    const all = (await as('/v1/admin/rewards/leaderboard?range=all', PROJECT)).data
    expect(all.meta).toMatchObject({ total: 3, project_id: null })
  })

  it('counts the whole team with no app chosen', async () => {
    setup()
    expect((await as('/v1/admin/rewards/stats')).data).toMatchObject({ countedProjectId: null, activeContributors30d: 3, pointsAwarded30d: 122, activity24hTotal: 5 })
    expect((await as('/v1/admin/rewards/activity')).data).toMatchObject({ project_id: null, stats_24h: { total: 5 } })
    expect((await as('/v1/admin/rewards/leaderboard?range=30d')).data.meta).toMatchObject({ total: 3, project_id: null })
  })

  it("shows nothing of another team's app, whoever asks", async () => {
    setup()
    // The status line names an app of the team, so it counts the team, never an app it cannot name.
    expect((await as('/v1/admin/rewards/stats', FOREIGN)).data).toMatchObject({ projectName: 'App', countedProjectId: null, activeContributors30d: 3, pointsAwarded30d: 122, activity24hTotal: 5 })
    expect((await as('/v1/admin/rewards/activity', FOREIGN)).data.events).toEqual([])
    expect((await as('/v1/admin/rewards/leaderboard?range=30d', FOREIGN)).data.data).toEqual([])
    const res = await app.request('/v1/admin/rewards/activity', { headers: { 'X-Mushi-Org-Id': OTHER_ORG, 'X-Mushi-Project-Id': FOREIGN } })
    expect(res.status).toBe(403)
  })

  it('names the app it counts, by header or by query', async () => {
    setup()
    expect((await as('/v1/admin/rewards/stats', OTHER_APP)).data).toMatchObject({ projectName: 'Second', countedProjectId: OTHER_APP, pointsAwarded30d: 107 })
    expect((await as(`/v1/admin/rewards/stats?project_id=${OTHER_APP}`)).data).toMatchObject({ projectName: 'Second', countedProjectId: OTHER_APP, pointsAwarded30d: 107 })
  })

  describe('a bonus given by hand', () => {
    const bonus = async (project?: string, person = TESTER) => {
      const res = await app.request('/v1/admin/rewards/bonus-points', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Mushi-Org-Id': ORG, ...(project ? { 'X-Mushi-Project-Id': project } : {}) },
        body: JSON.stringify({ end_user_id: person, points: 500, reason: 'private note' }),
      })
      return { status: res.status, row: db.table('end_user_activity').find((r) => r.action === 'bonus_manual') }
    }
    const withPeople = () => {
      setup()
      db.table('end_users').push(...[TESTER, CROWD, WHALE].map((id) => ({ id, organization_id: ORG, external_user_id: `ext-${id.slice(-2)}`, opted_in_to_rewards: true })))
    }

    it('counts for the open app: status line, board and feed', async () => {
      withPeople()
      const given = await bonus(PROJECT)
      expect([given.status, given.row?.project_id]).toEqual([200, PROJECT])
      given.row!.created_at = today
      expect((await as('/v1/admin/rewards/stats', PROJECT)).data).toMatchObject({ pointsAwarded30d: 514, activity24hTotal: 3 })
      expect(board((await as('/v1/admin/rewards/leaderboard?range=30d', PROJECT)).data)).toEqual([[TESTER, 510], [CROWD, 4]])
      expect(((await as('/v1/admin/rewards/activity', PROJECT)).data.events as Row[]).map((e) => e.action)).toContain('bonus_manual')
      expect((await as('/v1/admin/rewards/stats', OTHER_APP)).data).toMatchObject({ pointsAwarded30d: 107 })
    })

    it("is the team's with no app open, or with an app of another team", async () => {
      for (const project of [undefined, FOREIGN]) {
        withPeople()
        const given = await bonus(project)
        expect([given.status, given.row?.project_id]).toEqual([200, null])
      }
    })

    it('is not given when the app cannot be read', async () => {
      withPeople()
      const from = db.from.bind(db)
      vi.spyOn(db, 'from').mockImplementation(((table: string) => {
        const read = from(table)
        if (table !== 'projects') return read
        const failed = { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } }
        return Object.assign(read, { maybeSingle: async () => failed })
      }) as never)
      const given = await bonus(PROJECT)
      expect(given.status).toBeGreaterThanOrEqual(500)
      expect(given.row).toBeUndefined()
    })

    it('does not make an app know a person it has never seen', async () => {
      withPeople()
      const { projectHasSeenEndUser } = await import('../../supabase/functions/_shared/end-user-footprint.ts')
      expect((await bonus(PROJECT, WHALE)).row?.project_id).toBe(PROJECT)
      expect(await projectHasSeenEndUser(db as never, PROJECT, WHALE)).toBe(false)
      expect(await projectHasSeenEndUser(db as never, OTHER_APP, WHALE)).toBe(true)
    })

    it("keeps the owner's note out of the history the public key reads", async () => {
      withPeople()
      await bonus(PROJECT)
      sdkKeyFor.project = PROJECT
      const res = await app.request('/v1/sdk/me/history?userId=ext-3b')
      sdkKeyFor.project = undefined
      const text = await res.text()
      expect(res.status).toBe(200)
      expect((JSON.parse(text) as { data: { items: Row[] } }).data.items.map((i) => i.points_awarded)).toEqual([10])
      expect(text).not.toContain('private note')
    })
  })
})

describe('one app chosen: quests counted for that app (BL-217)', () => {
  const OTHER_APP = 'b0000000-0000-4000-8000-000000000002'
  const OTHER_ORG = 'a0000000-0000-4000-8000-000000000009'
  const FOREIGN = 'b0000000-0000-4000-8000-000000000009'
  const quest = (id: string, project: string | null, org = ORG, enabled = true): Row => ({
    id, organization_id: org, project_id: project, name: id, enabled, steps: [], completion_points: 1,
  })
  const as = async (project?: string) => {
    const res = await app.request('/v1/admin/rewards/stats', {
      headers: { 'X-Mushi-Org-Id': ORG, ...(project ? { 'X-Mushi-Project-Id': project } : {}) },
    })
    return ((await res.json()) as { data: Record<string, any> }).data
  }
  const setup = () => {
    db = makeFakeDb({
      organizations: [{ id: ORG, name: 'Team' }, { id: OTHER_ORG, name: 'Strangers' }],
      organization_members: [{ organization_id: ORG, user_id: USER, role: 'owner' }],
      projects: [
        { id: PROJECT, organization_id: ORG, name: 'App' },
        { id: OTHER_APP, organization_id: ORG, name: 'Second' },
        { id: FOREIGN, organization_id: OTHER_ORG, name: 'Theirs' },
      ],
      project_settings: [{ project_id: PROJECT, rewards_enabled: true }],
      reward_quests: [
        quest('q-app', PROJECT),
        quest('q-team', null),
        quest('q-other', OTHER_APP),
        quest('q-off', PROJECT, ORG, false),
        quest('q-foreign', FOREIGN, OTHER_ORG),
      ],
    })
  }

  it('counts the open app and team-wide quests, not another app or another team', async () => {
    setup()
    expect((await as(PROJECT)).enabledQuestsCount).toBe(2)
    expect((await as(OTHER_APP)).enabledQuestsCount).toBe(2)
  })

  it('counts the whole team with no app chosen', async () => {
    setup()
    expect((await as()).enabledQuestsCount).toBe(3)
  })

  it("does not count another team's app", async () => {
    setup()
    expect(await as(FOREIGN)).toMatchObject({ countedProjectId: null, enabledQuestsCount: 3 })
  })
})
