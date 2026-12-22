/**
 * Runs migration 20261222100000_project_videos on real Postgres (PGlite), twice (it must be idempotent), and checks
 * what the route relies on: members read their own app's rows only, nobody signed in writes, one row per file in an
 * app, the limits, and rows that go with their project.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261222100000_project_videos.sql'), 'utf8')
const P = '1000000a-0000-4000-8000-000000000000'
const OTHER = '1000000b-0000-4000-8000-000000000000'

let db: PGlite

const insert = (over: Record<string, string> = {}) => {
  const v: Record<string, string> = {
    project_id: `'${P}'`, title: `'Cheezu'`, app: `'Cheezu'`, format: `'tall'`, source: `'lazycow'`, ref: `'cheezu/social-9x16'`,
    storage_path: `'${P}/videos/' || gen_random_uuid() || '.mp4'`, bytes: '1000', sha256: `'${'a'.repeat(64)}'`, width: '1080', height: '1920', duration_ms: '24000', ...over,
  }
  return db.exec(`insert into public.project_videos (${Object.keys(v).join(', ')}) values (${Object.values(v).join(', ')})`)
}

describe('migration 20261222100000_project_videos on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create schema private;
      create table public.projects (id uuid primary key, name text);
      create table public.project_api_keys (id uuid primary key default gen_random_uuid(), scopes text[] not null constraint project_api_keys_scopes_valid check (scopes <@ array['report:write', 'mcp:write']::text[]));
      insert into public.project_api_keys (scopes) values (array['mcp:write']);
      create function public.api_key_has_scope(p_scopes text[], p_required text) returns boolean language sql immutable as $$ select p_required = any(p_scopes) $$;
      insert into public.projects values ('${P}', 'Cheezu'), ('${OTHER}', 'Another team');
      create function private.is_project_member(p uuid) returns boolean language sql stable as $$ select p = '${P}'::uuid $$;
      grant usage on schema private to authenticated;
      -- Supabase's default privileges, which the migration has to take back.
      alter default privileges in schema public grant all on tables to anon, authenticated;
      create function public.require_second_step(t regclass) returns void language plpgsql as $$
      begin
        execute format('drop policy if exists second_step_required on %s', t);
        execute format('create policy second_step_required on %s as restrictive for all to authenticated using (true) with check (true)', t);
      end $$;
    `)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
  }, 60_000)

  afterAll(async () => {
    await db?.close()
  })

  it('has row security, the member read, the service write and the second step', async () => {
    const { rows } = await db.query<{ policyname: string }>(`select policyname from pg_policies where tablename = 'project_videos' order by 1`)
    expect(rows.map((r) => r.policyname)).toEqual(['project_videos_member_select', 'project_videos_service_write', 'second_step_required'])
    const rls = await db.query<{ relrowsecurity: boolean }>(`select relrowsecurity from pg_class where relname = 'project_videos'`)
    expect(rls.rows[0].relrowsecurity).toBe(true)
  })

  it('a member reads their own app and writes nothing; anon reaches nothing', async () => {
    await insert()
    await insert({ project_id: `'${OTHER}'` })
    await db.exec('set role authenticated')
    try {
      const { rows } = await db.query<{ project_id: string }>('select project_id from public.project_videos')
      expect(rows.map((r) => r.project_id)).toEqual([P])
      await expect(db.exec(`update public.project_videos set title = 'x'`)).rejects.toThrow(/permission denied/)
      await expect(db.exec('delete from public.project_videos')).rejects.toThrow(/permission denied/)
      await db.exec('set role anon')
      await expect(db.query('select 1 from public.project_videos')).rejects.toThrow(/permission denied/)
    } finally {
      await db.exec('reset role')
    }
  })

  it('keeps one row per file in an app, and the limits', async () => {
    await expect(insert()).rejects.toThrow(/project_videos_once/)
    const sha256 = `'${'b'.repeat(64)}'`
    await expect(insert({ sha256, bytes: '104857601' })).rejects.toThrow(/check/)
    await expect(insert({ sha256, duration_ms: '120001' })).rejects.toThrow(/check/)
    await expect(insert({ sha256, format: `'round'` })).rejects.toThrow(/check/)
    await expect(insert({ sha256, take: '-1' })).rejects.toThrow(/check/)
    await insert({ sha256, take: '0' })
  })

  it('lets a key hold videos:write, keeps every scope it allowed before, and still refuses others', async () => {
    const earlier = readFileSync(resolve(__dirname, '../../supabase/migrations/20261202200000_merge_scopes_and_approvals.sql'), 'utf8')
    const before = /scopes <@ array\[([^\]]*)\]/.exec(earlier)![1]
    await db.exec(`insert into public.project_api_keys (scopes) values (array[${before}]), (array['videos:write'])`)
    await expect(db.exec(`insert into public.project_api_keys (scopes) values (array['anything:else'])`)).rejects.toThrow(/project_api_keys_scopes_valid/)
    await expect(db.exec(`insert into public.project_api_keys (scopes) values (array[]::text[])`)).rejects.toThrow(/project_api_keys_scopes_valid/)
  })

  it('goes with its project', async () => {
    await db.exec(`delete from public.projects where id = '${P}'`)
    const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from public.project_videos where project_id = '${P}'`)
    expect(rows[0].n).toBe(0)
  })
})
