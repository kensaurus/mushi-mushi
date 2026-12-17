/**
 * Migration 20261218280000 on real Postgres (PGlite): the two vector-search functions end up callable by
 * the service role only, PUBLIC included; the migration's own check refuses a grant left behind; its
 * rollback comment puts back exactly the grants production had on 2026-12-17.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const SQL = readFileSync(join(resolve(__dirname, '../../supabase/migrations'), '20261218280000_match_functions_service_role_only.sql'), 'utf8')
const ROLLBACK = SQL.split('\n').filter((l) => /^--\s+grant execute/.test(l)).map((l) => l.replace(/^--\s+/, '')).join('\n')
const FNS = ['public.match_codebase_files(vector, uuid, integer, text)', 'public.match_knowledge_chunks(vector, uuid, integer, uuid)']

let pg: PGlite
beforeEach(async () => {
  pg = new PGlite()
  // The real signatures, with production's grants of 2026-12-17: PUBLIC, anon, authenticated, service_role.
  await pg.exec(`
    create role anon nologin; create role authenticated nologin; create role service_role nologin;
    create type public.vector as (x float8);
    create function public.match_codebase_files(q vector, p uuid, k integer, f text) returns int language sql as 'select 1';
    create function public.match_knowledge_chunks(q vector, p uuid, k integer, s uuid) returns int language sql as 'select 1';
    grant execute on function public.match_codebase_files(vector, uuid, integer, text) to anon, authenticated, service_role;
    grant execute on function public.match_knowledge_chunks(vector, uuid, integer, uuid) to anon, authenticated, service_role;
  `)
}, 60_000)
afterEach(() => pg.close())

const can = async (role: string, fn: string) =>
  (await pg.query<{ ok: boolean }>(`select has_function_privilege($1, $2, 'execute') as ok`, [role, fn])).rows[0]!.ok

describe('20261218280000', () => {
  it('before: anon and authenticated can run both (the reason for the change)', async () => {
    for (const fn of FNS) for (const role of ['anon', 'authenticated']) expect(await can(role, fn), `${role} ${fn}`).toBe(true)
  })

  it('after: only the service role can run them, PUBLIC included', async () => {
    await pg.exec(SQL)
    for (const fn of FNS) {
      expect(await can('anon', fn), fn).toBe(false)
      expect(await can('authenticated', fn), fn).toBe(false)
      expect(await can('service_role', fn), fn).toBe(true)
    }
    const acl = await pg.query<{ acl: string }>(`select array_to_string(proacl, ' ') as acl from pg_proc where proname = 'match_codebase_files'`)
    expect(acl.rows[0]!.acl).not.toMatch(/(^| )=X\//)
  })

  it('its own check refuses a grant that survives', async () => {
    await pg.exec(`create role other nologin; grant other to anon; grant execute on function ${FNS[0]} to other`)
    await expect(pg.exec(SQL)).rejects.toThrow(/anon can still execute/)
  })

  it('the rollback comment puts the grants back as they were', async () => {
    await pg.exec(SQL)
    expect(ROLLBACK.split('\n')).toHaveLength(2)
    await pg.exec(ROLLBACK)
    for (const fn of FNS) for (const role of ['anon', 'authenticated', 'service_role']) expect(await can(role, fn), `${role} ${fn}`).toBe(true)
  })
})
