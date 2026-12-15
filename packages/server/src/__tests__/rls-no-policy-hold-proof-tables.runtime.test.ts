/**
 * Runs migration 20261217000000 on PGlite: the five service-role tables that
 * 20261216150000 and 20261216180000 created with row level security on and no
 * policy (Supabase advisor rls_enabled_no_policy) each get one policy for
 * service_role, as jwks_cache did in 20260521250000. anon and authenticated
 * still read and write nothing; the 51 tables accepted on 2026-12-09 are not
 * touched; a missing table fails the migration instead of being skipped.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8')
const NAME = '20261217000000_rls_policy_hold_proof_tables.sql'
const MIGRATION = read(`../../supabase/migrations/${NAME}`)
const HELM = read(`../../../../deploy/helm/migrations/${NAME}`)

const TABLES = ['fix_hold_decisions', 'fix_verified_reads', 'person_factor_trust', 'person_proof_uses', 'person_proofs']
const ACCEPTED = 'agent_behaviour_daily'

// The advisor's 0008 lint: RLS on, no policy at all.
const NO_POLICY = `
  select c.relname::text as name from pg_class c join pg_namespace n on n.oid = c.relnamespace
   where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
     and not exists (select 1 from pg_policy p where p.polrelid = c.oid)
   order by 1`

let db: PGlite

async function noPolicyTables(): Promise<string[]> {
  return (await db.query<{ name: string }>(NO_POLICY)).rows.map((r) => r.name)
}

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
  `)
  for (const t of [...TABLES, ACCEPTED]) {
    await db.exec(`
      create table public.${t} (id int primary key);
      insert into public.${t} values (1);
      alter table public.${t} enable row level security;
      grant all on public.${t} to service_role;
      revoke all on public.${t} from anon, authenticated;
    `)
  }
})

afterAll(async () => { await db?.close() })

describe('migration 20261217000000: a policy on the hold and proof tables', () => {
  // mushi-report: f22ee9ef-2877-4270-ad52-1f924579ac2e
  it('leaves none of the five new tables in the advisor rls_enabled_no_policy list', async () => {
    expect(await noPolicyTables()).toEqual([ACCEPTED, ...TABLES].sort())
    await db.exec(MIGRATION)
    expect(await noPolicyTables()).toEqual([ACCEPTED])
  })

  it('gives each table exactly one policy, for service_role only', async () => {
    const rows = (await db.query<{ t: string; roles: string; cmd: string; qual: string; chk: string }>(`
      select tablename::text as t, roles::text as roles, cmd, qual, with_check as chk
        from pg_policies where schemaname = 'public' order by 1`)).rows
    expect(rows.map((r) => r.t)).toEqual(TABLES)
    for (const r of rows) expect(r).toMatchObject({ roles: '{service_role}', cmd: 'ALL', qual: 'true', chk: 'true' })
  })

  it('still gives anon and authenticated no rows, and service_role all of them', async () => {
    await db.exec(`grant select on ${TABLES.map((t) => `public.${t}`).join(', ')} to anon, authenticated`)
    for (const role of ['anon', 'authenticated']) {
      await db.exec(`set role ${role}`)
      for (const t of TABLES) expect((await db.query(`select * from public.${t}`)).rows).toEqual([])
      await db.exec('reset role')
    }
    await db.exec(`revoke select on ${TABLES.map((t) => `public.${t}`).join(', ')} from anon, authenticated`)
    await db.exec('set role service_role')
    for (const t of TABLES) expect((await db.query(`select * from public.${t}`)).rows).toHaveLength(1)
    await db.exec('reset role')
  })

  it('runs twice', async () => {
    await db.exec(MIGRATION)
    expect(await noPolicyTables()).toEqual([ACCEPTED])
  })

  it('fails when a table is missing instead of skipping it', async () => {
    const other = new PGlite()
    await other.exec('create role service_role;')
    await expect(other.exec(MIGRATION)).rejects.toThrow()
    await other.close()
  })

  it('keeps the helm copy byte-identical', () => {
    expect(HELM).toBe(MIGRATION)
  })
})
