/**
 * FILE: packages/server/src/__tests__/db-memory-r71.runtime.test.ts
 * PURPOSE: The 2026-12-05 memory fixes on a real Postgres (PGlite), made-up data:
 *   - 20261206140000 (shipped in r6.1): cron_runs_latest is a skip scan (no Unique over every row) and
 *     returns the same newest row per job as the old DISTINCT ON, ties broken by id;
 *   - 20261207120100: the (project_id, updated_at desc) index answers
 *     "newest file of a project" without a sort;
 *   - 20261207120200: the site-check tick runs only when a site check is running or an
 *     app asked for re-checks after deploys; the cron command keeps its call and gains
 *     the guard; only the service side may run the guard;
 *   - edge functions never count with select('*', { head: true }): PostgREST counts the
 *     whole row, which de-TOASTs every row (3.56 s vs 70 ms measured on project_codebase_files).
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const FUNCTIONS = resolve(__dirname, '../../supabase/functions')
const read = (f: string) => readFileSync(join(MIGRATIONS, f), 'utf8')

const OLD_VIEW = `
  create or replace view public.cron_runs_latest with (security_invoker = true) as
  select distinct on (job_name) id, job_name, trigger, started_at, finished_at, duration_ms,
    status, rows_affected, error_message, metadata, created_at
  from public.cron_runs order by job_name, started_at desc;`

async function plan(db: PGlite, sql: string): Promise<string> {
  const r = await db.query<{ 'QUERY PLAN': string }>(`explain ${sql}`)
  return r.rows.map((x) => x['QUERY PLAN']).join('\n')
}

describe('20261206140000 (r6.1) cron_runs_latest skip scan', () => {
  let db: PGlite
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create table public.cron_runs (
        id uuid primary key, job_name text not null, trigger text, started_at timestamptz not null,
        finished_at timestamptz, duration_ms integer, status text, rows_affected integer,
        error_message text, metadata jsonb, created_at timestamptz default now());
      create index idx_cron_runs_job_started on public.cron_runs (job_name, started_at desc);
      insert into public.cron_runs (id, job_name, started_at, status, metadata)
      select ('00000000-0000-0000-0000-' || lpad(to_hex(g), 12, '0'))::uuid,
             'job-' || (g % 40), timestamptz '2026-12-01' + (g || ' minutes')::interval,
             case when g % 7 = 0 then 'error' else 'success' end, jsonb_build_object('n', g)
      from generate_series(1, 4000) g;
      -- a tie on the newest started_at of one job: the larger id must win
      insert into public.cron_runs (id, job_name, started_at, status) values
        ('00000000-0000-0000-0000-0000000fffff', 'job-tie', '2026-12-09', 'success'),
        ('00000000-0000-0000-0000-00000000fffe', 'job-tie', '2026-12-09', 'error'),
        ('00000000-0000-0000-0000-00000000fffd', 'job-tie', '2026-12-08', 'success');
      analyze public.cron_runs;
    `)
    await db.exec(OLD_VIEW)
  })
  afterAll(async () => {
    await db.close()
  })

  it('returns the same newest row per job as the old view, and breaks ties on id', async () => {
    const old = await db.query<{ job_name: string; started_at: string }>('select job_name, started_at from public.cron_runs_latest order by job_name')
    await db.exec(read('20261206140000_cron_runs_latest_skip_scan.sql'))
    const fresh = await db.query<{ job_name: string; started_at: string; id: string; status: string }>(
      'select job_name, started_at, id, status from public.cron_runs_latest order by job_name',
    )
    expect(fresh.rows).toHaveLength(41)
    expect(fresh.rows.map((r) => [r.job_name, String(r.started_at)])).toEqual(old.rows.map((r) => [r.job_name, String(r.started_at)]))
    const tie = fresh.rows.find((r) => r.job_name === 'job-tie')!
    expect(tie.id).toBe('00000000-0000-0000-0000-0000000fffff')
    expect(tie.status).toBe('success')
  })

  it('walks one index entry per job instead of every row, and stays security_invoker', async () => {
    const p = await plan(db, 'select * from public.cron_runs_latest')
    expect(p).toContain('Recursive Union')
    expect(p).not.toMatch(/\bUnique\b/)
    const opts = await db.query<{ reloptions: string[] }>(`select reloptions from pg_class where oid = 'public.cron_runs_latest'::regclass`)
    expect(opts.rows[0]?.reloptions).toContain('security_invoker=true')
  })

  it('keeps the old column list and order', async () => {
    const cols = await db.query<{ column_name: string }>(
      `select column_name from information_schema.columns where table_name = 'cron_runs_latest' order by ordinal_position`,
    )
    expect(cols.rows.map((c) => c.column_name)).toEqual([
      'id', 'job_name', 'trigger', 'started_at', 'finished_at', 'duration_ms', 'status', 'rows_affected', 'error_message', 'metadata', 'created_at',
    ])
  })
})

describe('20261207120100 codebase files (project_id, updated_at desc) index', () => {
  const sql = read('20261207120100_codebase_files_project_updated_index.sql')
  const statements = sql.replace(/--.*$/gm, '').split(';').map((s) => s.trim()).filter(Boolean)
  it('holds only the concurrent build (it cannot run inside a transaction)', () => {
    expect(statements).toHaveLength(1)
    expect(statements[0]).toMatch(/^create index concurrently if not exists idx_codebase_files_project_updated\s+on public\.project_codebase_files \(project_id, updated_at desc\)$/)
  })
  it('answers the newest file of a project without a sort', async () => {
    const db = new PGlite()
    await db.waitReady
    await db.exec(`
      create table public.project_codebase_files (id uuid primary key default gen_random_uuid(), project_id uuid, updated_at timestamptz, content text);
      insert into public.project_codebase_files (project_id, updated_at)
      select ('00000000-0000-0000-0000-0000000000' || lpad((g % 5)::text, 2, '0'))::uuid, now() - (g || ' seconds')::interval
      from generate_series(1, 3000) g;`)
    // PGlite is one connection, and a concurrent build can fail there with "tuple
    // concurrently updated". Taken from the statement: the file's comment has the word too.
    const plainBuild = statements[0]!.replace(/concurrently /i, '')
    expect(plainBuild).toMatch(/^create index if not exists /)
    await db.exec(plainBuild)
    await db.exec('analyze public.project_codebase_files; set enable_seqscan = off;')
    const p = await plan(db, `select id, updated_at from public.project_codebase_files where project_id = '00000000-0000-0000-0000-000000000001' order by updated_at desc limit 1`)
    expect(p).toContain('idx_codebase_files_project_updated')
    expect(p).not.toMatch(/\bSort\b/)
    await db.close()
  })
})

describe('20261207120200 site-check tick guard', () => {
  let db: PGlite
  const OLD_CMD = "select mushi.cron_http_post('api-loop/v1/internal/ux-site-check/tick', jsonb_build_object('trigger', 'cron'));"
  const hasWork = async () => (await db.query<{ w: boolean }>('select mushi.ux_site_check_has_work() as w')).rows[0]?.w
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema mushi; create schema cron;
      create table cron.job (jobid bigint primary key, jobname text, schedule text, command text);
      create function cron.alter_job(job_id bigint, schedule text default null, command text default null,
        database text default null, username text default null, active boolean default null) returns void
        language sql as $$ update cron.job set command = coalesce(alter_job.command, cron.job.command) where jobid = job_id $$;
      insert into cron.job values (136, 'mushi-ux-site-check-tick', '* * * * *', $c$${OLD_CMD}$c$);
      create table public.ux_runs (id uuid primary key default gen_random_uuid(), kind text, status text, current_progress jsonb);
      create table public.project_settings (project_id uuid primary key, screens_recheck_after_deploy boolean, screens_recheck_by uuid);
    `)
    await db.exec(read('20261207120200_ux_site_check_tick_gate.sql'))
  })
  afterAll(async () => {
    await db.close()
  })

  it('keeps the same job, schedule and call, and adds only the guard', async () => {
    const job = (await db.query<{ schedule: string; command: string }>(`select schedule, command from cron.job where jobid = 136`)).rows[0]!
    expect(job.schedule).toBe('* * * * *')
    expect(job.command).toBe(`${OLD_CMD.replace(/;$/, '')} where mushi.ux_site_check_has_work();`)
  })

  it('has no work when nothing is running and no app asked for re-checks', async () => {
    await db.exec(`insert into public.ux_runs (kind, status, current_progress) values
      ('scorecard', 'done', '{"kind":"site_check"}'),
      ('scorecard', 'running', '{"kind":"folder_review"}'),
      ('persona', 'running', '{"kind":"site_check"}');
      insert into public.project_settings values ('00000000-0000-0000-0000-0000000000a1', true, null),
                                                 ('00000000-0000-0000-0000-0000000000a2', false, '00000000-0000-0000-0000-0000000000b1');`)
    expect(await hasWork()).toBe(false)
  })

  it('has work for a running site check', async () => {
    await db.exec(`insert into public.ux_runs (kind, status, current_progress) values ('scorecard', 'running', '{"kind":"site_check"}')`)
    expect(await hasWork()).toBe(true)
    await db.exec(`delete from public.ux_runs where status = 'running' and current_progress->>'kind' = 'site_check' and kind = 'scorecard'`)
    expect(await hasWork()).toBe(false)
  })

  it('has work for an app that asked for re-checks after deploys', async () => {
    await db.exec(`insert into public.project_settings values ('00000000-0000-0000-0000-0000000000a3', true, '00000000-0000-0000-0000-0000000000b2')`)
    expect(await hasWork()).toBe(true)
  })

  it('is not callable by anon or signed-in users', async () => {
    const can = async (role: string) =>
      (await db.query<{ ok: boolean }>(`select has_function_privilege('${role}', 'mushi.ux_site_check_has_work()', 'execute') as ok`)).rows[0]?.ok
    expect(await can('anon')).toBe(false)
    expect(await can('authenticated')).toBe(false)
  })
})

describe('no whole-row head counts in edge functions', () => {
  // A count of a dynamic, user-named table (synthetic-monitor) has no known column.
  const ALLOWED = new Set(['synthetic-monitor/index.ts'])
  const files: string[] = []
  const walk = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n)
      if (statSync(p).isDirectory()) {
        if (n !== 'node_modules') walk(p)
      } else if (p.endsWith('.ts') && !p.endsWith('.test.ts')) files.push(p)
    }
  }
  walk(FUNCTIONS)

  it("counts with a narrow column, never select('*', { head: true })", () => {
    const found: string[] = []
    const re = /from\(\s*['"]([a-z_]+)['"]\s*\)\s*\.select\(\s*['"]\*['"]\s*,\s*\{\s*count:\s*['"](?:exact|planned|estimated)['"]\s*,\s*head:\s*true/g
    const anyHead = /\.select\(\s*['"]\*['"]\s*,\s*\{\s*count:\s*['"](?:exact|planned|estimated)['"]\s*,\s*head:\s*true/g
    for (const f of files) {
      const rel = relative(FUNCTIONS, f).replace(/\\/g, '/')
      const src = readFileSync(f, 'utf8').replace(/\s+/g, ' ')
      const total = (src.match(anyHead) ?? []).length
      if (!total || ALLOWED.has(rel)) continue
      let named = 0
      for (const m of src.matchAll(re)) {
        named++
        if (!ALLOWED.has(`${rel}:${m[1]}`)) found.push(`${rel} (${m[1]})`)
      }
      if (total > named) found.push(`${rel} (${total - named} without a literal table)`)
    }
    expect(found).toEqual([])
  })
})

describe('20261207120300 job-log retention in bounded batches', () => {
  let db: PGlite
  const prune = async (batch: number) =>
    (await db.query<{ r: { job_run_details: number; cron_runs: number } }>(`select mushi.prune_cron_history(${batch}) as r`)).rows[0]!.r
  const runs = async () => (await db.query<{ note: string }>('select metadata->>$1 as note from public.cron_runs order by 1', ['note'])).rows.map((r) => r.note)
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema mushi; create schema cron;
      create table cron.job (jobid bigserial primary key, jobname text, schedule text, command text);
      create table cron.job_run_details (runid bigserial primary key, start_time timestamptz, end_time timestamptz);
      create function cron.schedule(job_name text, schedule text, command text) returns bigint language sql as
        $$ insert into cron.job (jobname, schedule, command) values (job_name, schedule, command) returning jobid $$;
      create function cron.unschedule(job_id bigint) returns boolean language sql as
        $$ delete from cron.job where jobid = job_id returning true $$;
      insert into cron.job (jobname, schedule, command) values
        ('mushi-cron-history-retention', '41 5 * * *', 'delete …'),
        ('mushi-cron-runs-retention', '47 5 * * *', 'delete …'),
        ('mushi-ops-sweep', '*/5 * * * *', 'select 1');
      create table public.cron_runs (id uuid primary key default gen_random_uuid(), job_name text, started_at timestamptz, status text, metadata jsonb);
      insert into public.cron_runs (job_name, started_at, status, metadata) values
        ('a', now() - interval '40 days', 'success', '{"note":"a-success-40d"}'),
        ('a', now() - interval '40 days', 'error',   '{"note":"a-error-40d"}'),
        ('a', now() - interval '100 days', 'error',  '{"note":"a-error-100d"}'),
        ('a', now() - interval '1 day',   'success', '{"note":"a-success-1d"}'),
        ('weekly', now() - interval '120 days', 'success', '{"note":"weekly-only-row-120d"}');
      insert into cron.job_run_details (start_time, end_time) values
        (now() - interval '8 days', now() - interval '8 days'),
        (now() - interval '9 days', null),
        (now() - interval '2 days', null),
        (now() - interval '1 day', now() - interval '1 day');
    `)
    await db.exec(read('20261207120300_cron_history_prune_batched.sql'))
  })
  afterAll(async () => {
    await db.close()
  })

  it('replaces the two daily jobs with one batched job at the quiet hour, and leaves other jobs alone', async () => {
    const jobs = (await db.query<{ jobname: string; schedule: string; command: string }>('select jobname, schedule, command from cron.job order by jobname')).rows
    expect(jobs.map((j) => j.jobname)).toEqual(['mushi-cron-history-prune', 'mushi-ops-sweep'])
    expect(jobs[0]).toMatchObject({ schedule: '41 19-22 * * *', command: 'select mushi.prune_cron_history(5000)' })
  })

  it('deletes at most one batch per table per call', async () => {
    expect(await prune(1)).toEqual({ job_run_details: 1, cron_runs: 1 })
  })

  it('keeps 30 days of runs of any status, each job newest row, and 7 days of job details', async () => {
    await prune(5000)
    expect(await runs()).toEqual(['a-success-1d', 'weekly-only-row-120d'])
    const left = (await db.query<{ n: number }>(`select count(*)::int as n from cron.job_run_details`)).rows[0]!.n
    expect(left).toBe(2) // the 2-day run with no end_time and the 1-day run; the 9-day run with no end_time is gone
    expect(await prune(5000)).toEqual({ job_run_details: 0, cron_runs: 0 })
  })

  it('is not callable by anon or signed-in users', async () => {
    const can = async (role: string) =>
      (await db.query<{ ok: boolean }>(`select has_function_privilege('${role}', 'mushi.prune_cron_history(integer)', 'execute') as ok`)).rows[0]?.ok
    expect(await can('anon')).toBe(false)
    expect(await can('authenticated')).toBe(false)
  })
})
