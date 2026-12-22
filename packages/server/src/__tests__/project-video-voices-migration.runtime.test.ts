/**
 * Runs migration 20261222140000_project_video_voices on real Postgres (PGlite), twice (it must be idempotent), and
 * checks what the route relies on: members read their own app's rows only, nobody signed in writes, the limits, a pick
 * found among the voices, and rows that go with their project.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261222140000_project_video_voices.sql'), 'utf8')
const P = '1000000a-0000-4000-8000-000000000000'
const OTHER = '1000000b-0000-4000-8000-000000000000'
const voices = (n: number, audio = 'SUQz') => Array.from({ length: n }, (_, i) => ({ id: `v${i}`, name: `Voice ${i}`, group: 'Engine', paid: false, audio }))

let db: PGlite

const insert = (over: Record<string, unknown> = {}) => {
  const v: Record<string, unknown> = { project_id: P, ref: 'cheezu/social-9x16', app: 'Cheezu', lang: 'ja', line: 'レシートを、ひとつに。', current: 'v0', options: JSON.stringify(voices(2)), ...over }
  const keys = Object.keys(v)
  return db.query(`insert into public.project_video_voices (${keys.join(', ')}) values (${keys.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(v))
}

describe('migration 20261222140000_project_video_voices on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin bypassrls;
      create schema private;
      create table public.projects (id uuid primary key, name text);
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
    const { rows } = await db.query<{ policyname: string }>(`select policyname from pg_policies where tablename = 'project_video_voices' order by 1`)
    expect(rows.map((r) => r.policyname)).toEqual(['project_video_voices_member_select', 'project_video_voices_service_write', 'second_step_required'])
    const rls = await db.query<{ relrowsecurity: boolean }>(`select relrowsecurity from pg_class where relname = 'project_video_voices'`)
    expect(rls.rows[0].relrowsecurity).toBe(true)
  })

  it('a member reads their own app and writes nothing; anon reaches nothing', async () => {
    await insert()
    await insert({ project_id: OTHER })
    await db.exec('set role authenticated')
    try {
      const { rows } = await db.query<{ project_id: string }>('select project_id from public.project_video_voices')
      expect(rows.map((r) => r.project_id)).toEqual([P])
      await expect(db.exec(`update public.project_video_voices set pick = 'v1', picked_at = now()`)).rejects.toThrow(/permission denied/)
      await expect(db.exec('delete from public.project_video_voices')).rejects.toThrow(/permission denied/)
      await db.exec('set role anon')
      await expect(db.query('select 1 from public.project_video_voices')).rejects.toThrow(/permission denied/)
    } finally {
      await db.exec('reset role')
    }
  })

  it('keeps one set per video, takes the largest set the route lets in, and refuses more', async () => {
    await expect(insert()).rejects.toThrow(/project_video_voices_pkey/)
    // 16 samples of 90,000 bytes are 120,000 characters each in base64.
    await insert({ ref: 'largest', options: JSON.stringify(voices(16, 'A'.repeat(120_000))) })
    const bad: Array<Record<string, unknown>> = [
      { options: JSON.stringify(voices(16, 'A'.repeat(135_000))) },
      { options: JSON.stringify(voices(1)) },
      { options: JSON.stringify(voices(17)) },
      { options: '{}' },
      { lang: 'fr' },
      { line: '' },
      { pick: 'v0' },
    ]
    for (const over of bad) await expect(insert({ ref: 'bad', ...over }), JSON.stringify(over).slice(0, 60)).rejects.toThrow(/check|non-array/)
  })

  it('finds a pick among the voices, as the route asks for it', async () => {
    const pick = (id: string) =>
      db.query(
        `update public.project_video_voices set pick = $1, picked_at = now() where project_id = '${P}' and ref = 'cheezu/social-9x16' and options @> $2::jsonb returning pick`,
        [id, JSON.stringify([{ id }])],
      )
    expect((await pick('v1')).rows).toEqual([{ pick: 'v1' }])
    expect((await pick('v9')).rows).toEqual([])
  })

  it('goes with its project', async () => {
    await db.exec(`delete from public.projects where id = '${P}'`)
    const { rows } = await db.query<{ n: number }>(`select count(*)::int as n from public.project_video_voices where project_id = '${P}'`)
    expect(rows[0].n).toBe(0)
  })
})
