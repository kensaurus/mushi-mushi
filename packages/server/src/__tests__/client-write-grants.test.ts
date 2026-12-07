/**
 * Which tables a signed-in browser may write without the API.
 *
 * Migration 20261212300000 leaves anon and authenticated no write grant in
 * public except on ALLOWED, and gives new tables none. This runs it on real
 * Postgres (PGlite), then reads every later migration: a write grant to a
 * client role must name a table in ALLOWED.
 *
 * To let a browser write a table, add it here with the reason an API route
 * is not needed. A table whose rows an API route checks (a role, a plan, a
 * limit, an audit record) does not belong here.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ALLOWED: Record<string, string> = {
  report_comments: 'Team notes on a report. Policies tie each row to its author, a project they are on, and the report\'s own project (20261212300200).',
  report_presence: 'Who is looking at a report now. Short-lived, own row only, on the report\'s own project, shown to the same team.',
}

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const CLOSING = '20261212300000_client_write_grants.sql'
const SQL = readFileSync(join(MIGRATIONS, CLOSING), 'utf8')

/** Write grants to a client role in a migration, as [table or scope, statement]. */
function clientWriteGrants(sql: string): Array<[string, string]> {
  const code = sql.replace(/--[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
  const out: Array<[string, string]> = []
  for (const m of code.matchAll(/\bgrant\s+([^;]*?)\s+on\s+(?!(?:all\s+)?(?:functions?|procedures?|routines?|schemas?|sequences?|types?|database|language)\b)([^;]*?)\s+to\s+([^;]*)/gi)) {
    const [statement, privileges, target, roles] = m
    if (!/\b(insert|update|delete|truncate|all)\b/i.test(privileges)) continue
    if (!/\b(anon|authenticated|public)\b/i.test(roles)) continue
    for (const t of target.replace(/^table\s+/i, '').split(',')) {
      const name = t.trim().replace(/"/g, '').replace(/^public\./i, '').toLowerCase()
      if (/^(private|storage|auth|realtime|vault)\./.test(name)) continue
      out.push([name, statement.replace(/\s+/g, ' ').slice(0, 140)])
    }
  }
  return out
}

describe('client write grants', () => {
  let db: PGlite
  const can = async (role: string, table: string, privilege: string) =>
    (await db.query<{ p: boolean }>(`select has_any_column_privilege('${role}', 'public.${table}', '${privilege}') as p`)).rows[0].p

  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
      alter default privileges for role postgres in schema public
        grant select, insert, update, delete on tables to anon, authenticated, service_role;
      create table public.organizations (id int, plan_id text);
      create table public.report_comments (id int);
      create table public.report_presence (id int);
      create view public.org_names as select id, plan_id from public.organizations;
      grant update (plan_id) on public.organizations to authenticated;
    `)
  }, 60_000)
  afterAll(() => db.close())

  it('closes direct writes, keeps reads, the service role and the two console tables, and runs twice', async () => {
    expect(await can('authenticated', 'organizations', 'UPDATE')).toBe(true)
    await db.exec(SQL)
    await db.exec(SQL)
    await db.exec('create table public.made_later (id int)')
    for (const table of ['organizations', 'org_names', 'made_later']) {
      for (const role of ['anon', 'authenticated']) {
        expect(await can(role, table, 'INSERT'), `${role} ${table}`).toBe(false)
        expect(await can(role, table, 'UPDATE'), `${role} ${table}`).toBe(false)
        expect(await can(role, table, 'SELECT'), `${role} ${table}`).toBe(true)
      }
      expect(await can('service_role', table, 'UPDATE'), table).toBe(true)
    }
    for (const table of Object.keys(ALLOWED)) {
      expect(await can('authenticated', table, 'INSERT'), table).toBe(true)
      expect(await can('anon', table, 'INSERT'), table).toBe(false)
    }
  })

  it('a caller-rights function that deletes rows is not for browsers (20261212300300)', async () => {
    await db.exec(`create table public.stripe_processed_events (id int, processed_at timestamptz);
      create function public.prune_stripe_processed_events() returns void language sql as $$ delete from public.stripe_processed_events $$;`)
    await db.exec(readFileSync(join(MIGRATIONS, '20261212300300_prune_stripe_events_execute.sql'), 'utf8'))
    const x = async (role: string) =>
      (await db.query<{ p: boolean }>(`select has_function_privilege('${role}', 'public.prune_stripe_processed_events()', 'EXECUTE') as p`)).rows[0].p
    expect(await x('anon')).toBe(false)
    expect(await x('authenticated')).toBe(false)
    expect(await x('service_role')).toBe(true)
  })

  it('reads a grant the way people write them', () => {
    const names = (sql: string) => clientWriteGrants(sql).map(([t]) => t)
    expect(names('grant select, insert on public.a, "public"."b" to authenticated;')).toEqual(['a', 'b'])
    expect(names('GRANT ALL ON TABLE c TO anon, authenticated;')).toEqual(['c'])
    expect(names('grant update (x, y) on public.d to authenticated;')).toEqual(['d'])
    expect(names('grant all on all tables in schema public to authenticated;')).toEqual(['all tables in schema public'])
    expect(names('alter default privileges in schema public grant insert on tables to authenticated;')).toEqual(['tables'])
    expect(names('grant select on public.e to authenticated; grant all on public.e to service_role;')).toEqual([])
    expect(names('grant execute on function public.f(uuid) to authenticated; -- grant insert on g to anon;')).toEqual([])
  })

  it('no migration from here on grants a browser another table', () => {
    const later = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql') && f >= CLOSING)
    expect(later).toContain(CLOSING)
    const found = later.flatMap((f) => clientWriteGrants(readFileSync(join(MIGRATIONS, f), 'utf8')).map(([t, s]) => ({ f, t, s })))
    expect(found.filter(({ t }) => !(t in ALLOWED))).toEqual([])
  })
})
