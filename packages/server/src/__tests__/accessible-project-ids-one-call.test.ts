/**
 * FILE: packages/server/src/__tests__/accessible-project-ids-one-call.test.ts
 * PURPOSE: accessibleProjectIds asks the database once (mushi_accessible_project_ids, migration
 *          20261206130000) instead of 3-4 table reads, and still answers the same when that
 *          function is not there yet, fails, or the client has no rpc. Made-up ids.
 */

import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let access: typeof import('../../supabase/functions/_shared/project-access.ts')
beforeAll(async () => {
  access = await import('../../supabase/functions/_shared/project-access.ts')
})

const USER = 'user-a'
const ORG = '5000000a-0000-4000-8000-000000000000'
const P_OWNED = '1000000a-0000-4000-8000-000000000000'
const P_MEMBER = '1000000b-0000-4000-8000-000000000000'
const P_ORG = '1000000c-0000-4000-8000-000000000000'
const P_OTHER = '1000000d-0000-4000-8000-000000000000'
const EXPECTED = [P_MEMBER, P_ORG, P_OWNED].sort()

function seeded(opts: Parameters<typeof makeFakeDb>[1] = {}) {
  return makeFakeDb(
    {
      projects: [
        { id: P_OWNED, owner_id: USER, organization_id: null },
        { id: P_MEMBER, owner_id: 'someone', organization_id: null },
        { id: P_ORG, owner_id: 'someone', organization_id: ORG },
        { id: P_OTHER, owner_id: 'someone', organization_id: 'other-org' },
      ],
      project_members: [{ project_id: P_MEMBER, user_id: USER }],
      organization_members: [{ organization_id: ORG, user_id: USER, role: 'member' }],
    },
    opts,
  )
}

describe('accessibleProjectIds in one call', () => {
  it('asks the database once and reads no table', async () => {
    const db = seeded()
    const from = vi.spyOn(db, 'from')
    expect((await access.accessibleProjectIds(db as never, USER)).sort()).toEqual(EXPECTED)
    expect(db.rpcCalls.map((c) => c.fn)).toEqual(['mushi_accessible_project_ids'])
    expect(from).not.toHaveBeenCalled()
  })

  it('answers the same from the tables before the function exists (PGRST202)', async () => {
    const db = seeded({ rpcError: (fn) => (fn === 'mushi_accessible_project_ids' ? { code: 'PGRST202', message: 'not found' } : null) })
    const from = vi.spyOn(db, 'from')
    expect((await access.accessibleProjectIds(db as never, USER)).sort()).toEqual(EXPECTED)
    expect(from).toHaveBeenCalled()
  })

  it('answers the same from the tables when the client has no rpc', async () => {
    const db = seeded()
    ;(db as unknown as { rpc: unknown }).rpc = undefined
    expect((await access.accessibleProjectIds(db as never, USER)).sort()).toEqual(EXPECTED)
  })

  it('a failing read still fails strictly with the table it was, as before', async () => {
    const db = seeded({ failRead: (t) => (t === 'project_members' ? 'boom' : null) })
    await expect(access.accessibleProjectIds(db as never, USER, { strict: true })).rejects.toThrow(/project_members/)
  })

  // MB-089: a read may keep the answer for 30 s on this worker; a write never does
  // (accessible-projects-cache.test.ts covers the window). A changing request reads afresh.
  it('a member removed between two calls is gone on the next changing request at once', async () => {
    const { runForRequestMethod } = await import('../../supabase/functions/_shared/request-write-scope.ts')
    const db = seeded()
    expect(await access.accessibleProjectIds(db as never, USER)).toContain(P_ORG)
    db.tables.organization_members = []
    const onWrite = await runForRequestMethod('POST', () => access.accessibleProjectIds(db as never, USER))
    expect(onWrite).not.toContain(P_ORG)
  })
})
