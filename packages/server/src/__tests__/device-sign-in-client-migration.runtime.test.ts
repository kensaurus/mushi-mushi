/**
 * Runs migration 20261223100000_device_sign_in_client on real Postgres (PGlite), twice (it must be idempotent): the
 * rows that are there are the CLI's, a sign-in may name Lazycow, and nothing else.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261223100000_device_sign_in_client.sql'), 'utf8')
let db: PGlite

describe('migration 20261223100000_device_sign_in_client on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`create table public.cli_auth_requests (id int primary key, user_code text not null); insert into public.cli_auth_requests values (1, 'BCDF-GHJK');`)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
  }, 60_000)
  afterAll(async () => {
    await db?.close()
  })

  it("the rows that are there are the CLI's", async () => {
    expect((await db.query(`select client from public.cli_auth_requests`)).rows).toEqual([{ client: 'cli' }])
  })
  it('takes lazycow and refuses any other name', async () => {
    await db.query(`insert into public.cli_auth_requests values (2, 'BCDF-GHJL', 'lazycow')`)
    await expect(db.query(`insert into public.cli_auth_requests values (3, 'BCDF-GHJM', 'other')`)).rejects.toThrow(/cli_auth_requests_client_check/)
  })
})
