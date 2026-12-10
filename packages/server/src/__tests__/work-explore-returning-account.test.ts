/**
 * FILE: packages/server/src/__tests__/work-explore-returning-account.test.ts
 * PURPOSE: An explore run (ADR 0137) on Mushi Mushi's own sign-in mints a new
 *          account. A returning persona's account reads the app it tests as a
 *          viewer, so it does not land on setup; so does a signed-in Screens
 *          check that plays no persona (review r4). A persona new to the app
 *          stays a new account. A failed grant never stops the run.
 */

import { describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

const fakeLog = { info: () => {}, warn: vi.fn(), error: () => {}, debug: () => {}, child: () => fakeLog }
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => null }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => ({ log: fakeLog, createLogger: () => fakeLog }))

const { webCaptureAccount } = await import('../../supabase/functions/api/routes/work-fresh-eyes.ts')

const APP = '67a6453c-375d-41d7-833a-b33471159442'
const OPERATOR = 'b850e61a-d32b-4221-a78a-68e9c35eb272'
const NOW = new Date('2026-12-09T14:00:00Z')

function persona(id: string, expertise: string) {
  return { id, project_id: APP, name: expertise === 'new' ? 'First-timer' : 'Power user', goal: null, notes: null, device: 'desktop', locale: 'en-US', preset: null, expertise, accessibility: [], patience_steps: 60, cost_cap_usd: 2, archived_at: null, created_at: NOW.toISOString(), updated_at: NOW.toISOString(), created_by: OPERATOR }
}

function setup(opts: { memberInsertFails?: boolean } = {}) {
  const db = makeFakeDb({
    project_settings: [{ project_id: APP, fresh_eyes_accounts: 'mushi' }],
    project_personas: [persona('p-power', 'power'), persona('p-new', 'new')],
    project_members: [],
  }, { autoId: true, rpc: () => null })
  if (opts.memberInsertFails) {
    const from = db.from.bind(db)
    db.from = ((t: string) => (t === 'project_members' ? { insert: async () => ({ data: null, error: { message: 'denied' } }) } : from(t))) as never
  }
  const userId = crypto.randomUUID()
  const deps = {
    mint: vi.fn(async () => ({ ok: true as const, account: { userId, email: 'explore@synthetic.kensaur.us', password: 'Pw-not-logged-123456', name: 'Explore', expiresAt: '2026-12-10T14:00:00Z' } })),
    isOperator: (id: string) => id === OPERATOR,
    hookAccount: vi.fn(),
  }
  const row = { project_id: APP, local_run_id: '20261209-140000-abcd', account_granted_by: OPERATOR, account_grant_until: '2026-12-09T15:00:00Z' }
  return { db, deps, row, userId }
}

describe('explore account for a returning persona (mushi sign-in)', () => {
  it('adds the minted account to the tested app as a viewer, so it does not land on setup', async () => {
    const { db, deps, row, userId } = setup()
    const got = await webCaptureAccount(db as never, row, { owner_user_id: OPERATOR }, NOW, deps as never, { personaId: 'p-power' })
    expect(got.account?.email).toBe('explore@synthetic.kensaur.us')
    expect(db.tables.project_members).toEqual([expect.objectContaining({ project_id: APP, user_id: userId, role: 'viewer', invited_by: OPERATOR })])
  })

  it('grants nothing when the named persona cannot be read (fail closed, review r5)', async () => {
    const { db, deps, row } = setup()
    const got = await webCaptureAccount(db as never, row, { owner_user_id: OPERATOR }, NOW, deps as never, { personaId: 'p-gone' })
    expect(got.account).not.toBeNull()
    expect(db.tables.project_members).toEqual([])
  })

  it('leaves a persona new to the app as a new account, with no membership', async () => {
    const { db, deps, row } = setup()
    const got = await webCaptureAccount(db as never, row, { owner_user_id: OPERATOR }, NOW, deps as never, { personaId: 'p-new' })
    expect(got.account).not.toBeNull()
    expect(db.tables.project_members).toEqual([])
  })

  it('a signed-in Screens check with no persona reads the app it checks, as a viewer (review r4)', async () => {
    // Was: no membership. The 2026-12-10 check then judged every page of an empty account.
    const { db, deps, row, userId } = setup()
    await webCaptureAccount(db as never, row, { owner_user_id: OPERATOR }, NOW, deps as never)
    expect(db.tables.project_members).toEqual([expect.objectContaining({ project_id: APP, user_id: userId, role: 'viewer', invited_by: OPERATOR })])
  })

  it('never grants more than viewer, and only on the app being checked', async () => {
    const { db, deps, row } = setup()
    await webCaptureAccount(db as never, row, { owner_user_id: OPERATOR }, NOW, deps as never)
    const rows = db.tables.project_members as Array<{ role: string; project_id: string }>
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ role: 'viewer', project_id: APP })
    expect(db.tables.organization_members ?? []).toEqual([])
  })

  it('makes no account and no membership when the grant is not usable (signed out)', async () => {
    const { db, deps, row } = setup()
    const got = await webCaptureAccount(db as never, { ...row, account_granted_by: null }, { owner_user_id: OPERATOR }, NOW, deps as never)
    expect(got.account).toBeNull()
    expect(deps.mint).not.toHaveBeenCalled()
    expect(db.tables.project_members).toEqual([])
  })

  it('still returns the account when the grant fails, and says so in the log', async () => {
    const { db, deps, row } = setup({ memberInsertFails: true })
    fakeLog.warn.mockClear()
    const got = await webCaptureAccount(db as never, row, { owner_user_id: OPERATOR }, NOW, deps as never, { personaId: 'p-power' })
    expect(got.account).not.toBeNull()
    expect(fakeLog.warn).toHaveBeenCalledWith(expect.stringContaining('not added as a viewer'), expect.objectContaining({ err: 'denied' }))
  })
})
