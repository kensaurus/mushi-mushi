/**
 * FILE: packages/server/src/__tests__/sec1216-reward-award-guards.test.ts
 * PURPOSE: Guards inside awardPointsForEndUser (_shared/reputation.ts) and the
 *          server-awarded action list (_shared/reward-actions.ts):
 *            - a reward rule with requires_jwt_verification awards nothing to
 *              an unverified end user (the flag used to be stored, never read);
 *            - the actions an app's client sends have a daily cap even when the
 *              project has no reward_rules row for them;
 *            - every action the server awards is on the server-only list, so
 *              POST /v1/sdk/activity refuses it.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/tier-evaluator.ts', () => ({ evaluateTier: async () => ({ tierChanged: false }) }))
vi.mock('../../supabase/functions/_shared/notifications.ts', () => ({
  createNotification: async () => {},
  buildNotificationMessage: () => '',
}))

type Reputation = typeof import('../../supabase/functions/_shared/reputation.ts')
let reputation: Reputation
let actions: typeof import('../../supabase/functions/_shared/reward-actions.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  reputation = await import('../../supabase/functions/_shared/reputation.ts')
  actions = await import('../../supabase/functions/_shared/reward-actions.ts')
})

let db: FakeDb
let seq = 0
const BASE = { organizationId: 'o1', endUserId: 'eu-1' }

function seed(rules: Array<Record<string, unknown>>, verifiedAt: string | null, projectId: string) {
  db = makeFakeDb({
    projects: [{ id: projectId, organization_id: 'o1' }],
    reward_rules: rules.map((r) => ({ organization_id: 'o1', project_id: projectId, enabled: true, max_per_day: null, max_per_user_lifetime: null, multiplier_eligible: false, requires_jwt_verification: false, ...r })),
    end_users: [{ id: 'eu-1', jwt_verified_at: verifiedAt, opted_in_to_rewards: true, rewards_consent_at: '2026-12-01T00:00:00.000Z', rewards_consent_text: 't1' }],
    end_user_points: [{ end_user_id: 'eu-1', total_points: 0 }],
  }, { autoId: true })
}

const credited = () => db.table('end_user_activity').filter((r) => !r.rejected_reason).length

beforeEach(() => {
  seq += 1
})

describe('requires_jwt_verification', () => {
  const rule = { id: 'r1', action: 'lesson_complete', base_points: 75, requires_jwt_verification: true }

  it('awards nothing when the request did not prove the end user', async () => {
    const projectId = `p-${seq}`
    seed([rule], null, projectId)
    const res = await reputation.awardPointsForEndUser(db as never, { ...BASE, projectId, action: 'lesson_complete', identityVerified: false })
    expect(res).toMatchObject({ pointsAwarded: 0, rejectedReason: 'identity_unverified' })
    expect(credited()).toBe(0)
  })

  it('falls back to the recorded verification when the caller does not say', async () => {
    const projectId = `p-${seq}`
    seed([rule], null, projectId)
    expect((await reputation.awardPointsForEndUser(db as never, { ...BASE, projectId, action: 'lesson_complete' })).pointsAwarded).toBe(0)
  })

  it('awards when the end user is verified', async () => {
    const projectId = `p-${seq}`
    seed([rule], null, projectId)
    const res = await reputation.awardPointsForEndUser(db as never, { ...BASE, projectId, action: 'lesson_complete', identityVerified: true })
    expect(res.pointsAwarded).toBe(75)
    expect(credited()).toBe(1)
  })
})

describe('default daily caps for client actions', () => {
  it('stops session_minute at 60 a day when the project has no rule for it', async () => {
    const projectId = `p-${seq}`
    seed([], null, projectId)
    for (let i = 0; i < 65; i++) {
      await reputation.awardPointsForEndUser(db as never, { ...BASE, projectId, action: 'session_minute' })
    }
    expect(credited()).toBe(60)
  })

  it("keeps a project's own rule, even one without a cap", async () => {
    const projectId = `p-${seq}`
    seed([{ id: 'r2', action: 'session_minute', base_points: 1, max_per_day: null }], null, projectId)
    for (let i = 0; i < 65; i++) {
      await reputation.awardPointsForEndUser(db as never, { ...BASE, projectId, action: 'session_minute' })
    }
    expect(credited()).toBe(65)
  })
})

describe('a rule that is off', () => {
  it('gives nothing, also where the built-in table has points, and uses up nothing of the daily cap', async () => {
    const projectId = `p-${seq}`
    seed([{ id: 'r3', action: 'report.submitted', base_points: 10, max_per_day: 1, enabled: false }], null, projectId)
    const award = () => reputation.awardPointsForEndUser(db as never, { ...BASE, projectId, action: 'report.submitted' })
    expect(await award()).toMatchObject({ pointsAwarded: 0, rejectedReason: 'rule_off' })
    expect(db.table('end_user_activity')).toEqual([])

    db.table('reward_rules')[0]!.enabled = true
    reputation.invalidateRuleCache(projectId)
    expect((await award()).pointsAwarded).toBe(10)
    expect((await award()).pointsAwarded).toBe(0)
  })
})

describe('server-awarded actions', () => {
  it('lists every action the server itself awards', () => {
    const fnRoot = join(__dirname, '../../supabase/functions')
    const files: string[] = []
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name)
        if (statSync(p).isDirectory()) walk(p)
        else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) files.push(p)
      }
    }
    walk(fnRoot)
    const found = new Set<string>()
    for (const f of files) {
      const src = readFileSync(f, 'utf8')
      // awardPoints(db, p, hash, { action: 'x' }) and awardPointsForEndUser(db, { …, action: 'x' | `x:${…}` })
      for (const m of src.matchAll(/awardPoints(?:ForEndUser)?\([\s\S]{0,400}?action:\s*(['`])([^'`$]+)/g)) {
        found.add(m[2])
      }
      // awardReportPointsOnce(db, p, reportId, 'x'): one call, one line.
      for (const m of src.matchAll(/awardReportPointsOnce\([^\n]*,\s*'([^']+)'\)/g)) found.add(m[1])
    }
    expect(found.size).toBeGreaterThan(5)
    expect([...found]).toEqual(expect.arrayContaining(['confirmed', 'fixed', 'dismissed', 'submit', 'report.triaged']))
    for (const a of found) expect(actions.isServerAwardedAction(a), a).toBe(true)
  })

  it('leaves app actions and host-defined actions alone', () => {
    for (const a of ['session_minute', 'screen_view_unique_per_day', 'element_selected', 'lesson_complete', 'comment_posted']) {
      expect(actions.isServerAwardedAction(a), a).toBe(false)
    }
    expect(actions.isServerAwardedAction(' Report.Triaged ')).toBe(true)
  })
})
