/**
 * FILE: packages/server/src/__tests__/rewards-me-export.test.ts
 * PURPOSE: GET /v1/sdk/me/export returns the person's project data under
 *          `project` (G-07), and a failed project export is a 500, never a
 *          partial answer that looks complete.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'

// A plain function, not vi.fn: the failing case must reach the route as a
// rejection the route handles, with no mock bookkeeping around it.
let exportImpl: (...args: unknown[]) => Promise<Record<string, unknown>> = async () => ({})
const exportCalls: unknown[][] = []
const exportSubjectData = (...args: unknown[]) => {
  exportCalls.push(args)
  return exportImpl(...args)
}

function fakeDb() {
  const chain: Record<string, unknown> = {}
  let table = ''
  for (const m of ['select', 'eq', 'limit', 'in', 'order']) chain[m] = () => chain
  chain.maybeSingle = async () => ({ data: table === 'end_users' ? { id: 'eu-1' } : null, error: null })
  // No host auth provider; the end user has a footprint in this project.
  chain.then = (resolve: (v: unknown) => unknown) =>
    Promise.resolve({ data: null, error: null, count: table === 'host_auth_providers' ? 0 : 1 }).then(resolve)
  return {
    from: (t: string) => {
      table = t
      return chain
    },
    rpc: async () => ({ data: 1, error: null }),
  }
}

vi.mock('../../supabase/functions/_shared/db.ts', () => ({ getServiceClient: () => fakeDb() }))
vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, audit: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/auth.ts', () => ({
  apiKeyAuth: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set('projectId', 'proj-1')
    await next()
  },
  jwtAuth: async (_c: unknown, next: () => Promise<void>) => next(),
  adminOrApiKey: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../../supabase/functions/_shared/project-org.ts', () => ({
  projectOrgRow: async () => ({ data: { organization_id: 'org-1' }, error: null }),
}))
vi.mock('../../supabase/functions/_shared/end-user-identity.ts', () => ({
  MUSHI_USER_TOKEN_HEADER: 'X-Mushi-User-Token',
  verifyEndUserToken: async (_db: unknown, _p: string, token: string | undefined) =>
    token ? { externalUserId: 'user-42', endUserId: 'eu-1' } : null,
}))
vi.mock('../../supabase/functions/_shared/report-objects.ts', () => ({ exportSubjectData }))

vi.stubGlobal('Deno', { env: { get: () => undefined, toObject: () => ({}) } })

const { registerRewardsRoutes } = await import('../../supabase/functions/api/routes/rewards.ts')

function app() {
  const a = new Hono()
  registerRewardsRoutes(a as never)
  return a
}
const get = () =>
  app().request('/v1/sdk/me/export?userId=user-42', { headers: { 'X-Mushi-User-Token': 'signed' } })

beforeEach(() => {
  exportCalls.length = 0
  exportImpl = async () => ({})
})

describe('GET /v1/sdk/me/export', () => {
  it("returns the identity export plus the project's data under `project`", async () => {
    exportImpl = async () => ({
      identity: { end_user: { id: 'eu-1' } },
      reports: [{ id: 'r1' }],
      screenshots: [{ report_id: 'r1', url: 'https://signed' }],
      subject_known: true,
    })
    const res = await get()
    expect(res.status).toBe(200)
    const body = (await res.json()) as { ok: boolean; data: Record<string, unknown> }
    expect(exportCalls).toEqual([[expect.anything(), 'proj-1', 'user-42']])
    expect(body).toEqual({
      ok: true,
      data: {
        end_user: { id: 'eu-1' },
        project: { reports: [{ id: 'r1' }], screenshots: [{ report_id: 'r1', url: 'https://signed' }], subject_known: true },
      },
    })
  })

  it('answers 500 EXPORT_FAILED when the project export fails', async () => {
    exportImpl = async () => {
      throw new Error('export_subject failed')
    }
    const res = await get()
    expect(res.status).toBe(500)
    expect(await res.json()).toMatchObject({ ok: false, error: { code: 'EXPORT_FAILED' } })
  })

  it('still needs proof that the request is for this user', async () => {
    const res = await app().request('/v1/sdk/me/export?userId=user-42')
    expect(res.status).toBe(401)
    expect(exportCalls).toEqual([])
  })
})
