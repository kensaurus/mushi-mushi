/**
 * Runs migration 20261217150000 on real Postgres (PGlite): the queue table and
 * SQL functions apply idempotently (run twice), the Helm copy is byte-identical,
 * anon/authenticated have no access, and enqueue / has_work / claim / lease /
 * expired-lease reclaim / finalize ordering behave as specified.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const read = (rel: string) => readFileSync(resolve(__dirname, rel), 'utf8')
const MIGRATION = read('../../supabase/migrations/20261217150100_recipe_collector_queue.sql')
const HELM = read('../../../../deploy/helm/migrations/20261217150100_recipe_collector_queue.sql')
const WAIT_400S = read('../../supabase/migrations/20261219110000_slow_daily_crons_wait_400s.sql')
const CRON_RESTORE = read('../../supabase/migrations/20261220120000_recipe_collector_queue_cron.sql')
const CRON_RESTORE_HELM = read('../../../../deploy/helm/migrations/20261220120000_recipe_collector_queue_cron.sql')
const CATCHUP = read('../../supabase/migrations/20261222120000_recipe_collector_queue_catchup.sql')
const CATCHUP_HELM = read('../../../../deploy/helm/migrations/20261222120000_recipe_collector_queue_catchup.sql')

const P1 = '1000000a-0000-4000-8000-000000000001'
const P2 = '1000000b-0000-4000-8000-000000000002'
const P3 = '1000000c-0000-4000-8000-000000000003'

let db: PGlite

beforeAll(async () => {
  db = new PGlite()
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema mushi;
    create table public.projects (id uuid primary key);
    create table public.project_repos (project_id uuid not null, is_primary boolean not null default false);
    create table public.connector_bindings (project_id uuid not null);
    create table public.connector_instances (project_id uuid);
    create table public.connector_snapshots (project_id uuid, is_current boolean not null default true, observed_at timestamptz not null);
    create table public.app_recipe_snapshots (project_id uuid, is_current boolean not null default true, captured_at timestamptz not null);

    insert into public.projects values ('${P1}'), ('${P2}'), ('${P3}');
    insert into public.project_repos values ('${P1}', true), ('${P2}', true);
    insert into public.connector_bindings values ('${P3}');
    insert into public.app_recipe_snapshots values
      ('${P1}', true, '2026-12-15T03:35:00Z'),
      ('${P2}', true, '2026-12-15T03:36:00Z');
    insert into public.connector_snapshots values
      ('${P2}', true, '2026-12-14T03:41:00Z'),
      ('${P1}', true, '2026-12-15T03:40:00Z');
  `)
  // Apply twice to prove idempotency.
  await db.exec(MIGRATION)
  await db.exec(MIGRATION)
})

afterAll(async () => db.close())

describe('migration 20261217150000 on real Postgres (PGlite)', () => {
  it('keeps the Helm mirror byte-identical and locks privileges to service_role', async () => {
    expect(HELM).toBe(MIGRATION)
    const priv = (await db.query<{ anon_sel: boolean; auth_sel: boolean; svc_sel: boolean; anon_exec: boolean }>(`
      select
        has_table_privilege('anon', 'public.recipe_collection_jobs', 'select') as anon_sel,
        has_table_privilege('authenticated', 'public.recipe_collection_jobs', 'select') as auth_sel,
        has_table_privilege('service_role', 'public.recipe_collection_jobs', 'select') as svc_sel,
        has_function_privilege('anon', 'public.claim_next_recipe_collection_job(integer)', 'execute') as anon_exec
    `)).rows[0]!
    expect(priv).toEqual({ anon_sel: false, auth_sel: false, svc_sel: true, anon_exec: false })
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('enqueues oldest-snapshot-first idempotently, prevents overlap under lease, reclaims expired leases, and finalizes last', async () => {
    const first = (await db.query<{ n: number }>(`select mushi.enqueue_daily_recipe_collection('2026-12-16'::date) as n`)).rows[0]!.n
    expect(first).toBe(3)
    const second = (await db.query<{ n: number }>(`select mushi.enqueue_daily_recipe_collection('2026-12-16'::date) as n`)).rows[0]!.n
    expect(second).toBe(0)

    expect((await db.query<{ w: boolean }>(`select mushi.recipe_collector_has_work() as w`)).rows[0]!.w).toBe(true)

    // Claim 1: P3 (no snapshot yet = oldest).
    const c1 = (await db.query<{ id: string; kind: string; project_id: string | null; attempts: number }>(`select id, kind, project_id, attempts from public.claim_next_recipe_collection_job(300)`)).rows
    expect(c1).toHaveLength(1)
    expect(c1[0]).toMatchObject({ kind: 'project', project_id: P3, attempts: 1 })

    // Active lease blocks both has_work() and concurrent claim.
    expect((await db.query<{ w: boolean }>(`select mushi.recipe_collector_has_work() as w`)).rows[0]!.w).toBe(false)
    expect((await db.query(`select * from public.claim_next_recipe_collection_job(300)`)).rows).toHaveLength(0)

    // Mark P3 done.
    await db.query(`update public.recipe_collection_jobs set status = 'done', finished_at = now(), lease_until = null where id = $1`, [c1[0]!.id])
    expect((await db.query<{ w: boolean }>(`select mushi.recipe_collector_has_work() as w`)).rows[0]!.w).toBe(true)

    // Claim 2: P2 (Dec 14 connector snapshot, older than P1's Dec 15).
    const c2 = (await db.query<{ id: string; project_id: string }>(`select id, project_id from public.claim_next_recipe_collection_job(300)`)).rows[0]!
    expect(c2.project_id).toBe(P2)

    // Expire P2's lease (simulating a worker crash / 546).
    await db.query(`update public.recipe_collection_jobs set lease_until = now() - interval '1 second' where id = $1`, [c2.id])
    expect((await db.query<{ w: boolean }>(`select mushi.recipe_collector_has_work() as w`)).rows[0]!.w).toBe(true)

    // Next claim reclaims P2 (back to queued with 5 min backoff, attempts=1) and claims P1 immediately.
    const c3 = (await db.query<{ id: string; project_id: string }>(`select id, project_id from public.claim_next_recipe_collection_job(300)`)).rows[0]!
    expect(c3.project_id).toBe(P1)
    const p2State = (await db.query<{ status: string; attempts: number; future: boolean }>(
      `select status, attempts, (run_after > now()) as future from public.recipe_collection_jobs where id = $1`,
      [c2.id],
    )).rows[0]!
    expect(p2State).toEqual({ status: 'queued', attempts: 1, future: true })

    // Complete P1. Finalize must wait while P2 is still queued for retry.
    await db.query(`update public.recipe_collection_jobs set status = 'done', finished_at = now(), lease_until = null where id = $1`, [c3.id])
    expect((await db.query<{ w: boolean }>(`select mushi.recipe_collector_has_work() as w`)).rows[0]!.w).toBe(false)
    expect((await db.query(`select * from public.claim_next_recipe_collection_job(300)`)).rows).toHaveLength(0)

    // Advance P2 past backoff, claim attempt 2, expire lease again -> reclaimed as permanently 'failed', and finalize is claimed!
    await db.query(`update public.recipe_collection_jobs set run_after = now() - interval '1 second' where id = $1`, [c2.id])
    const cRetry = (await db.query<{ id: string; project_id: string; attempts: number }>(`select id, project_id, attempts from public.claim_next_recipe_collection_job(300)`)).rows[0]!
    expect(cRetry).toMatchObject({ id: c2.id, project_id: P2, attempts: 2 })
    await db.query(`update public.recipe_collection_jobs set lease_until = now() - interval '1 second' where id = $1`, [c2.id])

    const cFin = (await db.query<{ id: string; kind: string; project_id: string | null }>(`select id, kind, project_id from public.claim_next_recipe_collection_job(300)`)).rows[0]!
    expect(cFin).toMatchObject({ kind: 'finalize', project_id: null })
    const p2Final = (await db.query<{ status: string }>(`select status from public.recipe_collection_jobs where id = $1`, [c2.id])).rows[0]!
    expect(p2Final.status).toBe('failed')

    await db.query(`update public.recipe_collection_jobs set status = 'done', finished_at = now(), lease_until = null where id = $1`, [cFin.id])
    expect((await db.query<{ w: boolean }>(`select mushi.recipe_collector_has_work() as w`)).rows[0]!.w).toBe(false)
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('rewires mushi-recipe-collector-daily and schedules gated mushi-recipe-collector-tick when pg_cron is present', async () => {
    const cronDb = new PGlite()
    try {
      await cronDb.exec(`
        create role anon;
        create role authenticated;
        create role service_role;
        create schema mushi;
        create schema cron;
        create table public.projects (id uuid primary key);
        create table public.project_repos (project_id uuid not null, is_primary boolean not null default false);
        create table public.connector_bindings (project_id uuid not null);
        create table public.connector_instances (project_id uuid);
        create table public.connector_snapshots (project_id uuid, is_current boolean not null default true, observed_at timestamptz not null);
        create table public.app_recipe_snapshots (project_id uuid, is_current boolean not null default true, captured_at timestamptz not null);

        create table cron.job (jobid serial primary key, jobname text unique not null, schedule text not null, command text not null);
        insert into cron.job (jobname, schedule, command)
        values ('mushi-recipe-collector-daily', '35 3 * * *', 'select old();');

        create or replace function cron.schedule(p_name text, p_schedule text, p_command text) returns integer language plpgsql as $$
        declare v_id integer;
        begin
          insert into cron.job (jobname, schedule, command) values (p_name, p_schedule, p_command)
          on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command
          returning jobid into v_id;
          return v_id;
        end;
        $$;

        create or replace function cron.alter_job(job_id integer, schedule text default null, command text default null) returns void language plpgsql as $$
        begin
          update cron.job
             set schedule = coalesce(alter_job.schedule, cron.job.schedule),
                 command = coalesce(alter_job.command, cron.job.command)
           where jobid = job_id;
        end;
        $$;
      `)
      await cronDb.exec(MIGRATION)
      await cronDb.exec(MIGRATION)

      const jobs = (await cronDb.query<{ jobname: string; schedule: string; command: string }>(
        `select jobname, schedule, command from cron.job order by jobname`,
      )).rows
      expect(jobs).toEqual([
        {
          jobname: 'mushi-recipe-collector-daily',
          schedule: '35 3 * * *',
          command: 'select mushi.enqueue_daily_recipe_collection();',
        },
        {
          jobname: 'mushi-recipe-collector-tick',
          schedule: '* * * * *',
          command: "select mushi.cron_http_post('recipe-collector', jsonb_build_object('trigger', 'cron', 'mode', 'tick'), 150000) where mushi.recipe_collector_has_work();",
        },
      ])

      // Master's later 400 s wait migration rewrites the daily job to HTTP.
      await cronDb.exec(WAIT_400S)
      const afterWait = (await cronDb.query<{ command: string }>(
        `select command from cron.job where jobname = 'mushi-recipe-collector-daily'`,
      )).rows[0]!
      expect(afterWait.command).toContain("cron_http_post('recipe-collector'")

      expect(CRON_RESTORE_HELM).toBe(CRON_RESTORE)
      expect(CATCHUP_HELM).toBe(CATCHUP)
      await cronDb.exec(CRON_RESTORE)
      await cronDb.exec(CATCHUP)
      const restored = (await cronDb.query<{ jobname: string; command: string }>(
        `select jobname, command from cron.job order by jobname`,
      )).rows
      expect(restored).toEqual([
        { jobname: 'mushi-recipe-collector-daily', command: 'select mushi.enqueue_daily_recipe_collection();' },
        {
          jobname: 'mushi-recipe-collector-tick',
          command: "select mushi.cron_http_post('recipe-collector', jsonb_build_object('trigger', 'cron', 'mode', 'tick'), 150000) where mushi.recipe_collector_has_work();",
        },
      ])
    } finally {
      await cronDb.close()
    }
  })

  // mushi-report: 186662b9-0612-452e-a30f-4d2dce7e256a
  it('leaves the HTTP daily cron alone when the queue functions are missing, then the catch-up migration installs them', async () => {
    const cronDb = new PGlite()
    try {
      await cronDb.exec(`
        create role anon;
        create role authenticated;
        create role service_role;
        create schema mushi;
        create schema cron;
        create table public.projects (id uuid primary key);
        create table public.project_repos (project_id uuid not null, is_primary boolean not null default false);
        create table public.connector_bindings (project_id uuid not null);
        create table public.connector_instances (project_id uuid);
        create table public.connector_snapshots (project_id uuid, is_current boolean not null default true, observed_at timestamptz not null);
        create table public.app_recipe_snapshots (project_id uuid, is_current boolean not null default true, captured_at timestamptz not null);
        create table cron.job (jobid serial primary key, jobname text unique not null, schedule text not null, command text not null);
        insert into cron.job (jobname, schedule, command)
        values ('mushi-recipe-collector-daily', '35 3 * * *', $$select mushi.cron_http_post('recipe-collector', jsonb_build_object('trigger', 'cron'), 400000);$$);
        create or replace function cron.schedule(p_name text, p_schedule text, p_command text) returns integer language plpgsql as $$
        declare v_id integer;
        begin
          insert into cron.job (jobname, schedule, command) values (p_name, p_schedule, p_command)
          on conflict (jobname) do update set schedule = excluded.schedule, command = excluded.command
          returning jobid into v_id;
          return v_id;
        end;
        $$;
        create or replace function cron.alter_job(job_id integer, schedule text default null, command text default null) returns void language plpgsql as $$
        begin
          update cron.job
             set schedule = coalesce(alter_job.schedule, cron.job.schedule),
                 command = coalesce(alter_job.command, cron.job.command)
           where jobid = job_id;
        end;
        $$;
      `)
      await cronDb.exec(CRON_RESTORE)
      const skipped = (await cronDb.query<{ command: string }>(
        `select command from cron.job where jobname = 'mushi-recipe-collector-daily'`,
      )).rows[0]!
      expect(skipped.command).toContain("cron_http_post('recipe-collector'")

      await cronDb.exec(CATCHUP)
      const jobs = (await cronDb.query<{ jobname: string; command: string }>(
        `select jobname, command from cron.job order by jobname`,
      )).rows
      expect(jobs).toEqual([
        { jobname: 'mushi-recipe-collector-daily', command: 'select mushi.enqueue_daily_recipe_collection();' },
        {
          jobname: 'mushi-recipe-collector-tick',
          command: "select mushi.cron_http_post('recipe-collector', jsonb_build_object('trigger', 'cron', 'mode', 'tick'), 150000) where mushi.recipe_collector_has_work();",
        },
      ])
    } finally {
      await cronDb.close()
    }
  })
})
