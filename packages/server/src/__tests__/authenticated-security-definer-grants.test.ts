/**
 * FILE: authenticated-security-definer-grants.test.ts
 * PURPOSE: Signed-in users must not be able to execute SECURITY DEFINER
 *          functions (Supabase advisor
 *          authenticated_security_definer_function_executable).
 *
 * OVERVIEW:
 * - Edge callers that used the user JWT (getUserClient) required EXECUTE
 *   for `authenticated` on those RPCs, which is what the advisor flags.
 * - They now run as the service role and pass the JWT user id.
 * - A catalog sweep revokes authenticated EXECUTE on every public
 *   SECURITY DEFINER function; a PGlite case checks a leftover grant
 *   disappears when that sweep runs.
 *
 * DEPENDENCIES:
 * - packages/server/supabase/migrations/20261204120000_revoke_authenticated_security_definer.sql
 * - community.ts, organizations.ts
 * - @electric-sql/pglite
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ROOT = resolve(__dirname, '../../supabase')
const MIGRATION = '20261204120000_revoke_authenticated_security_definer.sql'
const sql = readFileSync(resolve(ROOT, 'migrations', MIGRATION), 'utf8')
const community = readFileSync(resolve(ROOT, 'functions/api/routes/community.ts'), 'utf8')
const orgs = readFileSync(resolve(ROOT, 'functions/api/routes/organizations.ts'), 'utf8')

function between(src: string, start: string, end: string): string {
  const a = src.indexOf(start)
  const b = src.indexOf(end, a + start.length)
  if (a < 0 || b < 0) throw new Error(`markers ${start} / ${end}`)
  return src.slice(a, b)
}

describe('user-JWT clients no longer call SECURITY DEFINER RPCs', () => {
  it('community tester RPCs run as the service role and pass the JWT user id', () => {
    expect(community).not.toMatch(/getUserClient/)
    expect(community).toMatch(/getServiceClient\(\)[\s\S]{0,400}mushi_link_reporter_token/)
    expect(community).toMatch(/p_user_id:\s*userId/)
    expect(community).toMatch(/mushi_get_my_cross_app_reports[\s\S]{0,200}p_user_id:\s*userId/)
    expect(community).toMatch(/mushi_get_my_reputation[\s\S]{0,80}p_user_id:\s*userId/)
  })

  it('accept_invitation runs as the service role and passes the JWT user id', () => {
    expect(orgs).not.toMatch(/getUserClient/)
    expect(orgs).toMatch(/rpc\(\s*['"]accept_invitation['"]\s*,\s*\{\s*p_token:\s*token\s*,\s*p_user_id:/)
  })
})

describe('migration 20261204120000 revokes authenticated EXECUTE on SECURITY DEFINER functions', () => {
  it('recreates the caller-scoped RPCs with a service-role user id and no authenticated grant', () => {
    expect(sql).toMatch(/coalesce\(\s*auth\.uid\(\)\s*,\s*p_user_id\s*\)/)
    expect(sql).toMatch(/drop function if exists public\.accept_invitation\s*\(\s*text\s*\)/i)
    expect(sql).toMatch(/drop function if exists public\.mushi_link_reporter_token\s*\(\s*text\s*\)/i)
    expect(sql).toMatch(/drop function if exists public\.mushi_get_my_cross_app_reports\s*\(\s*integer\s*,\s*integer\s*\)/i)
    expect(sql).toMatch(/drop function if exists public\.mushi_get_my_reputation\s*\(\s*\)/i)
    expect(sql).not.toMatch(/grant execute on function public\.(accept_invitation|mushi_link_reporter_token|mushi_get_my_cross_app_reports|mushi_get_my_reputation)[^;]*to authenticated/i)
  })

  it('sweeps every public SECURITY DEFINER function and fails the migration if any leftover remains', () => {
    expect(sql).toMatch(/p\.prosecdef/)
    expect(sql).toMatch(/has_function_privilege\(\s*'authenticated'\s*,\s*p\.oid\s*,\s*'EXECUTE'\s*\)/)
    expect(sql).toMatch(/REVOKE EXECUTE ON FUNCTION.*FROM PUBLIC, anon, authenticated/i)
    expect(sql).toMatch(/raise exception.*authenticated still has EXECUTE on SECURITY DEFINER/i)
  })
})

describe('the sweep on Postgres', () => {
  let db: PGlite
  const sweep = between(sql, '-- ── Sweep', '-- ── End sweep')

  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
    `)
  })

  afterAll(async () => {
    await db?.close()
  })

  it('authenticated can execute a public SECURITY DEFINER function before the sweep, and cannot after', async () => {
    await db.exec(`
      create function public.leaky_definer()
      returns int
      language sql
      security definer
      set search_path = public
      as $$ select 1 $$;
      grant execute on function public.leaky_definer() to public, anon, authenticated;
    `)
    const before = await db.query<{ ok: boolean }>(
      `select has_function_privilege('authenticated', 'public.leaky_definer()', 'execute') as ok`,
    )
    expect(before.rows).toEqual([{ ok: true }])

    await db.exec(sweep)

    const after = await db.query<{ auth: boolean; svc: boolean }>(`
      select has_function_privilege('authenticated', 'public.leaky_definer()', 'execute') as auth,
             has_function_privilege('service_role', 'public.leaky_definer()', 'execute') as svc`)
    expect(after.rows).toEqual([{ auth: false, svc: true }])
  })
})
