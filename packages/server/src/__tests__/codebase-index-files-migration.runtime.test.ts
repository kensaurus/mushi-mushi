/**
 * Runs migration 20261224200000 (which version of each file the codebase index
 * holds) on PGlite: the table's key, who may read it, what
 * codebase_index_state answers, and the writes indexFiles makes.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261224200000_codebase_index_files.sql'), 'utf8')
const STUB = `
  create role anon nologin;
  create role authenticated nologin;
  create role service_role nologin bypassrls;
  grant usage on schema public to anon, authenticated, service_role;
  -- As on Supabase: a new table or function is open to the API roles unless the migration closes it.
  alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
  alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  create function public.require_second_step(regclass) returns void language sql as $$ select $$;
  create table public.projects (id uuid primary key);
  create table public.project_repos (id uuid primary key, project_id uuid not null references public.projects(id) on delete cascade);
  create table public.project_codebase_files (
    id uuid primary key default gen_random_uuid(), project_id uuid not null, file_path text not null, symbol_name text,
    last_modified timestamptz, indexed_at timestamptz default now(), created_at timestamptz default now(), tombstoned_at timestamptz);
`
const P = '10000000-0000-4000-8000-000000000001'
const Q = '10000000-0000-4000-8000-000000000002'
const R1 = '20000000-0000-4000-8000-000000000001'
const R2 = '20000000-0000-4000-8000-000000000002'
let db: PGlite

const state = async (repo = R1, project = P) => {
  const { rows } = await db.query<{ s: Array<[string, string | null, string | null, number | null, string | null, boolean]> }>('select public.codebase_index_state($1, $2) as s', [project, repo])
  return Object.fromEntries(rows[0]!.s.map(([path, ...rest]) => [path, rest]))
}
/** The upsert PostgREST makes of `upsert(rows, { onConflict: 'project_id,repo_id,file_path' })`. */
const record = (path: string, repo: string | null, sha: string) => db.query(
  `insert into public.project_codebase_index_files (project_id, repo_id, file_path, blob_sha, parts, indexed_at, failed_at) values ($1, $2, $3, $4, 1, now(), null)
   on conflict (project_id, repo_id, file_path) do update set blob_sha = excluded.blob_sha, parts = excluded.parts, indexed_at = excluded.indexed_at, failed_at = excluded.failed_at`,
  [P, repo, path, sha],
)
const fail = (path: string) => db.query(
  `insert into public.project_codebase_index_files (project_id, repo_id, file_path, failed_at) values ($1, $2, $3, now())
   on conflict (project_id, repo_id, file_path) do update set failed_at = excluded.failed_at`,
  [P, R1, path],
)

describe('codebase index files (migration 20261224200000)', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.exec(STUB)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION) // Runs twice without an error.
  }, 60_000)
  afterAll(async () => { await db.close() })
  beforeEach(async () => {
    await db.exec(`delete from public.projects; delete from public.project_codebase_files;
      insert into public.projects values ('${P}'), ('${Q}');
      insert into public.project_repos (id, project_id) values ('${R1}', '${P}'), ('${R2}', '${P}');`)
  })

  it('starts without anything recorded, and a repo is not "left over" until a run says so', async () => {
    const { rows } = await db.query('select index_files_behind, index_continue, index_gone_held from public.project_repos where id = $1', [R1])
    expect(rows[0]).toEqual({ index_files_behind: null, index_continue: false, index_gone_held: null })
    expect(await state()).toEqual({})
  })

  it('answers one row per file: live, deleted, recorded for this repo, failed, sent', async () => {
    await db.query(`insert into public.project_codebase_files (project_id, file_path, symbol_name, last_modified, tombstoned_at) values
      ($1, 'live.ts', 'a', '2026-11-01T00:00:00Z', null), ($1, 'live.ts', 'b', '2026-11-02T00:00:00Z', null), ($1, 'live.ts', 'c', '2026-12-01T00:00:00Z', now()),
      ($1, 'gone.ts', 'a', '2026-11-01T00:00:00Z', now()), ($2, 'other-app.ts', 'a', now(), null)`, [P, Q])
    await record('live.ts', R1, 'sha-1')
    await record('live.ts', R2, 'sha-of-the-other-repo')
    await record('empty.ts', R1, 'sha-2')
    await db.query('insert into public.project_codebase_index_files (project_id, repo_id, file_path) values ($1, null, $2)', [P, 'sent.ts'])
    const s = await state()
    expect(Object.keys(s).sort()).toEqual(['empty.ts', 'live.ts', 'sent.ts'])
    expect(Date.parse(s['live.ts']![0]!)).toBe(Date.parse('2026-11-02T00:00:00Z'))
    expect(s['live.ts']!.slice(1)).toEqual(['sha-1', 1, null, false])
    expect(s['empty.ts']).toEqual([null, 'sha-2', 1, null, false])
    expect(s['sent.ts']).toEqual([null, null, null, null, true])
    expect((await state(R2))['live.ts']![1]).toBe('sha-of-the-other-repo')
  })

  it('a failed attempt keeps the recorded version, and the next success clears it', async () => {
    await record('a.ts', R1, 'sha-1')
    await fail('a.ts')
    const failed = (await state())['a.ts']!
    expect(failed[1]).toBe('sha-1')
    expect(failed[3]).not.toBeNull()
    await record('a.ts', R1, 'sha-2')
    expect((await state())['a.ts']).toEqual([null, 'sha-2', 1, null, false])
  })

  it('a sent file has one row, though it has no repo', async () => {
    const send = () => db.query('insert into public.project_codebase_index_files (project_id, repo_id, file_path) values ($1, null, $2)', [P, 'sent.ts'])
    await send()
    await expect(send()).rejects.toThrow(/project_codebase_index_files_key/)
  })

  it('goes with its repo and its app', async () => {
    await record('a.ts', R1, 'x')
    await record('b.ts', R2, 'y')
    const left = async () => (await db.query<{ file_path: string }>('select file_path from public.project_codebase_index_files')).rows.map((r) => r.file_path)
    await db.query('delete from public.project_repos where id = $1', [R1])
    expect(await left()).toEqual(['b.ts'])
    await db.query('delete from public.projects where id = $1', [P])
    expect(await left()).toEqual([])
  })

  it.each(['anon', 'authenticated'])('%s can neither read the table nor call the function', async (role) => {
    await db.exec(`set role ${role}`)
    try {
      for (const sql of ['select * from public.project_codebase_index_files', `insert into public.project_codebase_index_files (project_id, file_path) values ('${P}', 'x')`, `select public.codebase_index_state('${P}', '${R1}')`]) {
        await expect(db.query(sql)).rejects.toThrow(/permission denied/)
      }
    } finally {
      await db.exec('reset role')
    }
    const { rows } = await db.query<{ relrowsecurity: boolean }>("select relrowsecurity from pg_class where relname = 'project_codebase_index_files'")
    expect(rows[0]!.relrowsecurity).toBe(true)
  })

  it('the service role reads and writes through both', async () => {
    await db.exec('set role service_role')
    try {
      await db.query('insert into public.project_codebase_index_files (project_id, repo_id, file_path, blob_sha, parts) values ($1, $2, $3, $4, 1)', [P, R1, 'a.ts', 'x'])
      await db.query("delete from public.project_codebase_index_files where file_path = 'a.ts'")
    } finally {
      await db.exec('reset role')
    }
  })
})
