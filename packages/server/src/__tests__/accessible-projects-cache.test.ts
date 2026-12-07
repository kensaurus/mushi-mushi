/**
 * FILE: packages/server/src/__tests__/accessible-projects-cache.test.ts
 * PURPOSE: MB-089. A read keeps a user's accessible project ids for 30 s per worker; a write
 *          never uses them (request-write-scope.ts), so a member removed inside the window is
 *          refused on the next write at once. A console write forgets every kept answer. A
 *          lenient read that failed part-way is never kept. Made-up ids.
 */

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => { throw new Error('no real db') } }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

let access: typeof import('../../supabase/functions/_shared/project-access.ts')
let scope: typeof import('../../supabase/functions/_shared/request-write-scope.ts')
let kept: typeof import('../../supabase/functions/_shared/accessible-projects-cache.ts')
beforeAll(async () => {
  access = await import('../../supabase/functions/_shared/project-access.ts')
  scope = await import('../../supabase/functions/_shared/request-write-scope.ts')
  kept = await import('../../supabase/functions/_shared/accessible-projects-cache.ts')
})
afterEach(() => vi.useRealTimers())

const USER = 'user-a'
const ORG = '5000000a-0000-4000-8000-000000000000'
const P_ORG = '1000000c-0000-4000-8000-000000000000'
const P_OWNED = '1000000a-0000-4000-8000-000000000000'

function seeded(opts: Parameters<typeof makeFakeDb>[1] = {}) {
  return makeFakeDb(
    {
      projects: [
        { id: P_OWNED, owner_id: USER, organization_id: null },
        { id: P_ORG, owner_id: 'someone', organization_id: ORG },
      ],
      project_members: [],
      organization_members: [{ organization_id: ORG, user_id: USER, role: 'member' }],
    },
    opts,
  )
}

const rpcCount = (db: ReturnType<typeof seeded>) => db.rpcCalls.filter((c) => c.fn === 'mushi_accessible_project_ids').length
const read = (db: ReturnType<typeof seeded>) => access.accessibleProjectIds(db as never, USER)
const write = (db: ReturnType<typeof seeded>) => scope.runForRequestMethod('POST', () => access.accessibleProjectIds(db as never, USER))

/** A write request that only checks access, as a route would before changing anything. */
async function writeAllowed(db: ReturnType<typeof seeded>, projectId: string): Promise<boolean> {
  return (await write(db)).includes(projectId)
}

describe('accessible project ids: kept for reads, never for writes', () => {
  it('a second read inside 30 s asks the database once in all', async () => {
    const db = seeded()
    expect((await read(db)).sort()).toEqual([P_OWNED, P_ORG].sort())
    expect((await read(db)).sort()).toEqual([P_OWNED, P_ORG].sort())
    expect(rpcCount(db)).toBe(1)
  })

  it('reads again after the 30 s window', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-12-07T02:00:00Z'))
    const db = seeded()
    await read(db)
    vi.setSystemTime(new Date('2026-12-07T02:00:29Z'))
    await read(db)
    expect(rpcCount(db)).toBe(1)
    vi.setSystemTime(new Date('2026-12-07T02:00:30Z'))
    await read(db)
    expect(rpcCount(db)).toBe(2)
  })

  it('SECURITY: a member removed inside the window is refused on the next write at once', async () => {
    const db = seeded()
    expect(await read(db)).toContain(P_ORG)
    db.tables.organization_members = []
    // A read inside the window may still show the project (bounded by the TTL)...
    expect(await read(db)).toContain(P_ORG)
    // ...a write never does: it reads afresh.
    expect(await writeAllowed(db, P_ORG)).toBe(false)
    expect(rpcCount(db)).toBe(2)
  })

  it('a fresh write answer replaces the kept one, so later reads follow it', async () => {
    const db = seeded()
    await read(db)
    db.tables.organization_members = []
    await write(db)
    expect(await read(db)).not.toContain(P_ORG)
    expect(rpcCount(db)).toBe(2)
  })

  it('forgetting (a console write on this worker) makes the next read ask again', async () => {
    const db = seeded()
    await read(db)
    db.tables.projects.push({ id: 'new-project', owner_id: USER, organization_id: null })
    kept.forgetAccessibleProjects()
    expect(await read(db)).toContain('new-project')
    expect(rpcCount(db)).toBe(2)
  })

  it('a lenient read that failed part-way is not kept', async () => {
    const db = seeded({
      rpcError: (fn) => (fn === 'mushi_accessible_project_ids' ? { code: 'PGRST202', message: 'not found' } : null),
      failRead: (t) => (t === 'organization_members' ? 'boom' : null),
    })
    const first = await read(db)
    expect(first).not.toContain(P_ORG)
    expect(kept.keptAccessibleProjects(USER)).toBeNull()
  })
})
