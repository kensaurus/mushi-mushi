/**
 * Points follow the person's answer about rewards (_shared/rewards-consent.ts),
 * whoever awards them: report ingest, triage, a status change or the app.
 *   never asked: a report they send earns points, nothing else is recorded;
 *   no:          nothing is recorded and nothing earns points, reports too.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/tier-evaluator.ts', () => ({ evaluateTier: async () => ({ tierChanged: false }) }))

let reputation: typeof import('../../supabase/functions/_shared/reputation.ts')
let consent: typeof import('../../supabase/functions/_shared/rewards-consent.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  reputation = await import('../../supabase/functions/_shared/reputation.ts')
  consent = await import('../../supabase/functions/_shared/rewards-consent.ts')
})

const AT = '2026-12-01T00:00:00.000Z'
const ANSWERS = {
  yes: { opted_in_to_rewards: true, rewards_consent_at: AT, rewards_consent_text: 't1' },
  no: { opted_in_to_rewards: false, rewards_consent_at: AT, rewards_consent_text: null },
  'never asked': { opted_in_to_rewards: false },
  'a flag nobody can date': { opted_in_to_rewards: true },
  'a yes to an unknown text': { opted_in_to_rewards: true, rewards_consent_at: AT },
}

const dbWith = (answer: keyof typeof ANSWERS, failRead?: (t: string) => string | null) =>
  makeFakeDb(
    {
      projects: [{ id: 'p', organization_id: 'o' }],
      end_users: [{ id: 'eu', organization_id: 'o', external_user_id: 'x', ...ANSWERS[answer] }],
      end_user_points: [{ end_user_id: 'eu', total_points: 0 }],
      reports: [
        { id: 'linked', project_id: 'p', end_user_id: 'eu', reporter_user_id: 'x' },
        { id: 'not-yet-linked', project_id: 'p', end_user_id: null, reporter_user_id: 'x' },
        { id: 'anonymous', project_id: 'p', end_user_id: null, reporter_user_id: null },
      ],
    },
    { autoId: true, failRead },
  )

const rows = (db: ReturnType<typeof makeFakeDb>) => db.table('end_user_activity').map((r) => r.action)

describe('awardPointsForEndUser', () => {
  const ACTIONS = ['report.submitted', 'report.triaged', 'session_minute', 'lesson_complete', 'quest_completed:q']
  it.each([
    ['yes', ACTIONS],
    ['no', []],
    ['never asked', ['report.submitted', 'report.triaged']],
    ['a flag nobody can date', ['report.submitted', 'report.triaged']],
    ['a yes to an unknown text', ['report.submitted', 'report.triaged']],
  ] as const)('%s: records %j and nothing else', async (answer, recorded) => {
    const db = dbWith(answer)
    for (const action of ACTIONS) {
      await reputation.awardPointsForEndUser(db as never, { projectId: 'p', organizationId: 'o', endUserId: 'eu', action })
    }
    expect(rows(db)).toEqual(recorded)
  })

  it('awards nothing when the answer cannot be read', async () => {
    const db = dbWith('yes', (t) => (t === 'end_users' ? 'pooler reset' : null))
    const res = await reputation.awardPointsForEndUser(db as never, { projectId: 'p', organizationId: 'o', endUserId: 'eu', action: 'report.submitted' })
    expect(res).toMatchObject({ pointsAwarded: 0, rejectedReason: 'consent_unread' })
    expect(rows(db)).toEqual([])
  })
})

describe('awardPoints for a report', () => {
  it.each(['linked', 'not-yet-linked'])('writes nothing after a no: %s', async (reportId) => {
    const db = dbWith('no')
    expect((await reputation.awardPoints(db as never, 'p', 'h', { action: 'confirmed' }, reportId)).declined).toBe(true)
    expect(db.table('reporter_reputation')).toEqual([])
  })

  it.each([['never asked', 'linked'], ['yes', 'linked'], ['no', 'anonymous']] as const)('%s, %s report: earns points', async (answer, reportId) => {
    const db = dbWith(answer)
    expect((await reputation.awardPoints(db as never, 'p', 'h', { action: 'confirmed' }, reportId)).points).toBe(50)
    expect(db.table('reporter_reputation')).toHaveLength(1)
  })
})

describe('saveRewardsAnswer', () => {
  const yes = { granted: true, text: 't2', sdk: null, how: 'question' as const }
  it('as a first answer it leaves an earlier no alone; as a change it replaces it', async () => {
    const db = dbWith('no')
    expect((await consent.saveRewardsAnswer(db as never, 'eu', yes, true)).answer).toBe('no')
    expect((await consent.saveRewardsAnswer(db as never, 'eu', yes)).answer).toBe('yes')
  })
})
