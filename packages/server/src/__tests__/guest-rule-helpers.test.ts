/**
 * FILE: packages/server/src/__tests__/guest-rule-helpers.test.ts
 * PURPOSE: Security review r5, round 4. Helpers outside the api access layer that decided "may
 *          change" from a project_members row alone: fix dispatch (_shared/dispatch.ts), data
 *          governance (_shared/data-governance-role.ts) and the SDK-config gate (api/helpers.ts
 *          canManageProjectSdkConfig). A viewer, and a guest (an app row on a team they are not
 *          on, whatever its role), change nothing; the team's members above viewer do.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

const state = vi.hoisted(() => ({ db: null as unknown }))
vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => state.db }))
vi.mock('../../supabase/functions/_shared/sentry.ts', () => ({ reportError: vi.fn(), reportMessage: vi.fn() }))

const T = 'a0000000-0000-4000-8000-0000000000a1'
const P1 = 'b0000000-0000-4000-8000-000000000001'
const OWNER = 'c0000000-0000-4000-8000-000000000001'
const MEMBER = 'c0000000-0000-4000-8000-000000000002'
const TEAM_VIEWER = 'c0000000-0000-4000-8000-000000000003'
const GUEST_ADMIN = 'c0000000-0000-4000-8000-000000000004'
const GUEST_VIEWER = 'c0000000-0000-4000-8000-000000000005'

function db(): FakeDb {
  return makeFakeDb({
    projects: [{ id: P1, owner_id: OWNER, organization_id: T }],
    organization_members: [
      { organization_id: T, user_id: OWNER, role: 'owner' },
      { organization_id: T, user_id: MEMBER, role: 'member' },
      { organization_id: T, user_id: TEAM_VIEWER, role: 'viewer' },
    ],
    project_members: [
      { project_id: P1, user_id: GUEST_ADMIN, role: 'admin' },
      { project_id: P1, user_id: GUEST_VIEWER, role: 'viewer' },
    ],
    project_settings: [{ project_id: P1, autofix_enabled: false }],
  })
}

let dispatch: typeof import('../../supabase/functions/_shared/dispatch.ts')
let governance: typeof import('../../supabase/functions/_shared/data-governance-role.ts')
let helpers: typeof import('../../supabase/functions/api/helpers.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  dispatch = await import('../../supabase/functions/_shared/dispatch.ts')
  governance = await import('../../supabase/functions/_shared/data-governance-role.ts')
  helpers = await import('../../supabase/functions/api/helpers.ts')
})

describe('the guest rule outside the access layer', () => {
  it('fix dispatch: a team viewer and guests (any role) are refused; a team member is not', async () => {
    for (const user of [TEAM_VIEWER, GUEST_ADMIN, GUEST_VIEWER]) {
      state.db = db()
      const out = await dispatch.dispatchFixForReport({ projectId: P1, reportId: 'r1', userId: user, trigger: 'manual' } as never)
      expect(out, user).toMatchObject({ ok: false, code: 'FORBIDDEN' })
    }
    state.db = db()
    const member = await dispatch.dispatchFixForReport({ projectId: P1, reportId: 'r1', userId: MEMBER, trigger: 'manual' } as never)
    expect((member as { code?: string }).code).not.toBe('FORBIDDEN')
  })

  it('data governance: a guest admin manages no app of a team it is not on', async () => {
    const d = db()
    expect(await governance.manageableProjectIds(d as never, GUEST_ADMIN, [P1])).toEqual(new Set())
    expect(await governance.manageableProjectIds(d as never, OWNER, [P1])).toEqual(new Set([P1]))
  })

  it('SDK config gate: a guest admin may not manage it; the team owner may', async () => {
    const d = db()
    expect(await helpers.canManageProjectSdkConfig(d as never, P1, GUEST_ADMIN)).toBe(false)
    expect(await helpers.canManageProjectSdkConfig(d as never, P1, OWNER)).toBe(true)
  })
})
