/**
 * FILE: packages/server/src/__tests__/guest-rule-helpers.test.ts
 * PURPOSE: Security review r5, round 4. Helpers outside the api access layer that decided "may
 *          change" from a project_members row alone: fix dispatch (_shared/dispatch.ts), data
 *          governance (_shared/data-governance-role.ts) and the SDK-config gate (api/helpers.ts
 *          canManageProjectSdkConfig). A viewer, and a guest (an app row on a team they are not
 *          on, whatever its role), change nothing; the team's members above viewer do.
 *          The access layer's own answers say "viewer" for a guest, so a route may decide by the
 *          role it is given; the last test finds every other place that reads an app row's role.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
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
let access: typeof import('../../supabase/functions/api/shared.ts')
beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno = { env: { get: () => undefined } }
  dispatch = await import('../../supabase/functions/_shared/dispatch.ts')
  governance = await import('../../supabase/functions/_shared/data-governance-role.ts')
  helpers = await import('../../supabase/functions/api/helpers.ts')
  access = await import('../../supabase/functions/api/shared.ts')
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

const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const sources = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? sources(join(dir, e.name)) : /(?<!\.test)\.ts$/.test(e.name) ? [join(dir, e.name)] : []))

describe('the role a route is given', () => {
  const ask = (user: string) => {
    const kept: Record<string, unknown> = { userId: user, authMethod: 'jwt' }
    const req = { method: 'GET', query: () => undefined, header: (h: string) => (h.toLowerCase() === 'x-mushi-project-id' ? P1 : undefined) }
    return { req, get: (k: string) => kept[k], set: (k: string, v: unknown) => { kept[k] = v }, json: (b: unknown, status: number) => ({ b, status }) } as never
  }

  it.each([[GUEST_ADMIN, 'viewer'], [GUEST_VIEWER, 'viewer'], [TEAM_VIEWER, 'viewer'], [MEMBER, 'member'], [OWNER, 'owner']])('%s is answered %s by every way to ask', async (user, role) => {
    const d = db() as never
    expect((await access.userCanAccessProject(d, user, P1)).role).toBe(role)
    expect((await access.callerCanAccessProject(ask(user), d, user, P1)).role).toBe(role)
    expect((await access.callerCanAccessProjects(ask(user), d, user, [P1])).get(P1)?.role).toBe(role)
    expect(await access.resolveOwnedProject(ask(user), d, user)).toMatchObject({ project: { id: P1, organization_role: role } })
  })

  // A new place that reads the role of an app row: use one of the ways above, or ask the team too
  // and name it here.
  it('nothing else reads the role of an app row, but for these', () => {
    const readers = sources(FUNCTIONS).flatMap((file) => {
      const text = readFileSync(file, 'utf8')
      const reads = [...text.matchAll(/from\(\s*['"`]project_members['"`]\s*\)\s*\.select\(([^)]*)\)([^\n]*)/g)]
      return reads.some((m) => /\brole\b|\*/.test(m[1]!)) ? [file.slice(FUNCTIONS.length + 1).replaceAll('\\', '/')] : []
    })
    expect(readers.sort()).toEqual([
      '_shared/data-governance-role.ts', // only where the app has no team
      '_shared/dispatch.ts', // only where the app has no team
      '_shared/mcp-tasks.ts', // whether there is a row: to read, never to change
      'api/helpers.ts', // for someone on the team above viewer
      'api/routes/project-home.ts', // lists the people on the app
      'api/routes/projects-crud.ts', // goes through projectCapabilities
      'api/shared.ts', // the answers above
    ])
  })
})
