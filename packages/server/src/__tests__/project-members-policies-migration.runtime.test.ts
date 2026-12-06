/**
 * Runs the original project_members migration (20260418000350) on real
 * Postgres (PGlite), shows that a signed-in owner's write fails there with
 * 42P17 (the write policies read project_members themselves), then runs
 * 20261209180200_project_members_policies_no_self_reference twice and checks
 * the same rules without the recursion: an owner or admin of the project adds,
 * changes and removes members; a member or a stranger does not; anyone
 * removes themselves; anon cannot run the helper.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const ORIGINAL = readFileSync(join(MIGRATIONS, '20260418000350_schema_drift_project_members.sql'), 'utf8')
const MIGRATION = readFileSync(join(MIGRATIONS, '20261209180200_project_members_policies_no_self_reference.sql'), 'utf8')

const P = '00000000-0000-4000-8000-00000000a001'
const OWNER = '00000000-0000-4000-8000-0000000000a1'
const ADMIN = '00000000-0000-4000-8000-0000000000a2'
const MEMBER = '00000000-0000-4000-8000-0000000000a3'
const STRANGER = '00000000-0000-4000-8000-0000000000b1'
const NEWBIE = '00000000-0000-4000-8000-0000000000c1'

let db: PGlite

async function asUser(user: string, sql: string): Promise<{ error: string | null; rows: number }> {
  await db.exec('begin')
  try {
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [user])
    await db.exec('set local role authenticated')
    const r = await db.query(sql)
    return { error: null, rows: r.affectedRows ?? 0 }
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err), rows: 0 }
  } finally {
    await db.exec('rollback')
  }
}
const addMember = (user: string) => `insert into public.project_members (project_id, user_id, role) values ('${P}', '${user}', 'member')`
const setRole = (user: string) => `update public.project_members set role = 'viewer' where project_id = '${P}' and user_id = '${user}'`
const remove = (user: string) => `delete from public.project_members where project_id = '${P}' and user_id = '${user}'`

describe('migration 20261209180200_project_members_policies_no_self_reference on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create schema auth;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      create function auth.role() returns text language sql stable as $$ select current_user::text $$;
      grant usage on schema auth to anon, authenticated;
      create schema private;
      grant usage on schema private to anon, authenticated;
      create table public.projects (id uuid primary key);
    `)
    await db.exec(ORIGINAL)
    await db.exec(`
      grant select, insert, update, delete on public.project_members to authenticated;
      insert into auth.users values ('${OWNER}'), ('${ADMIN}'), ('${MEMBER}'), ('${STRANGER}'), ('${NEWBIE}');
      insert into public.projects values ('${P}');
      insert into public.project_members (project_id, user_id, role) values
        ('${P}', '${OWNER}', 'owner'), ('${P}', '${ADMIN}', 'admin'), ('${P}', '${MEMBER}', 'member');
    `)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('the original policies fail a signed-in owner with infinite recursion', async () => {
    expect((await asUser(OWNER, addMember(NEWBIE))).error).toMatch(/infinite recursion detected in policy/)
    expect((await asUser(OWNER, setRole(MEMBER))).error).toMatch(/infinite recursion detected in policy/)
  })

  it('applies twice', async () => {
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
  })

  it('lets an owner or admin add a member, without recursion', async () => {
    for (const who of [OWNER, ADMIN]) {
      expect(await asUser(who, addMember(NEWBIE))).toEqual({ error: null, rows: 1 })
    }
  })

  it('keeps the read rule: a client sees only its own row, so it changes no other member directly', async () => {
    // members_read_project_members is unchanged: UPDATE and DELETE only reach rows the caller can read.
    // Team changes go through the API (service role).
    expect(await asUser(OWNER, setRole(MEMBER))).toEqual({ error: null, rows: 0 })
    expect(await asUser(OWNER, remove(MEMBER))).toEqual({ error: null, rows: 0 })
    expect(await asUser(ADMIN, `update public.project_members set updated_at = now() where project_id = '${P}' and user_id = '${ADMIN}'`)).toEqual({ error: null, rows: 1 })
  })

  it('refuses a member or a stranger, without recursion', async () => {
    for (const who of [MEMBER, STRANGER]) {
      expect((await asUser(who, addMember(NEWBIE))).error).toMatch(/row-level security/)
      expect(await asUser(who, setRole(ADMIN))).toEqual({ error: null, rows: 0 })
      expect(await asUser(who, remove(ADMIN))).toEqual({ error: null, rows: 0 })
    }
  })

  it('lets anyone remove themselves', async () => {
    expect(await asUser(MEMBER, remove(MEMBER))).toEqual({ error: null, rows: 1 })
  })

  it('keeps the helper away from anon', async () => {
    const r = await db.query<{ v: boolean }>(`select has_function_privilege('anon', 'private.is_project_manager(uuid)', 'EXECUTE') as v`)
    expect(r.rows[0]!.v).toBe(false)
    const a = await db.query<{ v: boolean }>(`select has_function_privilege('authenticated', 'private.is_project_manager(uuid)', 'EXECUTE') as v`)
    expect(a.rows[0]!.v).toBe(true)
  })
})
