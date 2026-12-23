/**
 * A request to export or delete a person's data checks the signed user token
 * without storing the person: otherwise deleting twice would add them again.
 */
import { createHmac } from 'node:crypto'
import { beforeEach, expect, it, vi } from 'vitest'
import { makeFakeDb, type FakeDb } from './__stubs__/fake-supabase.ts'

vi.mock('../../supabase/functions/_shared/logger.ts', () => {
  const noop = { info: () => {}, warn: () => {}, error: () => {}, debug: () => {}, child: () => noop }
  return { log: noop }
})
vi.mock('../../supabase/functions/_shared/project-org.ts', () => ({ projectOrgRow: async () => ({ data: { organization_id: 'org-1' }, error: null }) }))

const { checkEndUserToken, verifyEndUserToken } = await import('../../supabase/functions/_shared/end-user-identity.ts')

const P = '10000000-0000-4000-8000-000000000001'
const KEY = 'example-signing-value'
const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
const token = (claims: Record<string, unknown>, key = KEY) => {
  const body = `${b64({ alg: 'HS256' })}.${b64({ exp: Math.floor(Date.now() / 1000) + 60, ...claims })}`
  return `${body}.${createHmac('sha256', key).update(body).digest('base64url')}`
}

let db: FakeDb
beforeEach(() => {
  db = makeFakeDb({ project_settings: [{ project_id: P, assistant_identity_secret_ref: 'vault://ref' }], end_users: [] }, { rpc: () => KEY })
})

it('names the person and stores nothing', async () => {
  expect(await checkEndUserToken(db as never, P, token({ sub: 'user-42', projectId: P }))).toMatchObject({ externalUserId: 'user-42' })
  expect(db.tables.end_users).toEqual([])
})

it('refuses what the storing check refuses', async () => {
  for (const bad of [undefined, 'x', token({ sub: 'user-42' }, 'another'), token({ sub: 'user-42', exp: 1 }), token({ sub: 'user-42', projectId: 'other' }), token({})]) {
    expect(await checkEndUserToken(db as never, P, bad)).toBeNull()
    expect(await verifyEndUserToken(db as never, P, bad)).toBeNull()
  }
  expect(db.tables.end_users).toEqual([])
})
