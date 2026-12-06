/**
 * FILE: cron-http-retry.runtime.test.ts
 * PURPOSE: 20261207150100 on a real Postgres (PGlite) with pg_net stubbed: a scheduled job that
 *          got no answer is posted once more at the next watchdog sweep (only when the job never
 *          started), and a job that answers again stops reading "No answer".
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const MIGRATIONS = resolve(__dirname, '../../supabase/migrations')
const read = (f: string) => readFileSync(join(MIGRATIONS, f), 'utf8')

// The tables and functions the migration builds on, as 20260922000010 and 20261205613700 left them.
const BASE = `
  create role anon; create role authenticated; create role service_role;
  create schema mushi; create schema net;
  create table net._http_response (id bigint primary key, status_code integer, timed_out boolean, error_msg text, created timestamptz not null default now());
  create table net.posted (id bigserial primary key, url text, body jsonb);
  create function net.http_post(url text, headers jsonb, body jsonb, timeout_milliseconds integer) returns bigint language sql as
    $$ insert into net.posted (url, body) values (url, body) returning id $$;
  create function public.mushi_runtime_supabase_url() returns text language sql as $$ select 'https://x.example' $$;
  create function public.mushi_internal_auth_header() returns text language sql as $$ select 'Bearer t' $$;
  create table public.mushi_runtime_config (key text primary key, value text);
  insert into public.mushi_runtime_config values ('supabase_url', 'https://x.example'), ('service_role_key', 'k');
  create table mushi.edge_function_calls (
    request_id bigint constraint edge_function_calls_pkey primary key,
    fn_name text not null, called_at timestamptz not null default now(), checked_at timestamptz);
  create table public.cron_runs (id bigserial primary key, job_name text, trigger text, started_at timestamptz,
    finished_at timestamptz, status text, rows_affected integer, error_message text, metadata jsonb);
`

describe('20261207150100 no-answer retry and recovery', () => {
  let db: PGlite
  const one = async <T>(sql: string) => (await db.query<T>(sql)).rows[0] as T
  const watchdog = () => db.query('select mushi.edge_call_watchdog()')
  const http = async (fn: string) =>
    (await db.query<{ status: string; meta: Record<string, number> }>(`select status, metadata as meta from public.cron_runs where job_name = 'http:${fn}' order by id`)).rows
  const age = (request: number, minutes: number) =>
    db.query(`update mushi.edge_function_calls set called_at = now() - interval '${minutes} minutes' where request_id = ${request}`)

  beforeEach(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(BASE)
    await db.exec(read('20261207150100_cron_http_retry_and_recovery.sql'))
  })
  afterEach(async () => {
    await db.close()
  })

  it('posts a call with no answer once more, with the same body, when the job never started', async () => {
    const { id } = await one<{ id: number }>(`select mushi.cron_http_post('ops-sweep', '{"tick":1}'::jsonb) as id`)
    await age(id, 31)
    await watchdog()
    const posted = (await db.query<{ body: { tick: number } }>('select body from net.posted order by id')).rows
    expect(posted.map((p) => p.body.tick)).toEqual([1, 1])
    const calls = (await db.query<{ attempt: number; retried_as: number | null }>('select attempt, retried_as from mushi.edge_function_calls order by request_id')).rows
    expect(calls).toEqual([{ attempt: 1, retried_as: 2 }, { attempt: 2, retried_as: null }])
    // The retried call writes no problem row: the retry's own answer decides.
    expect(await http('ops-sweep')).toEqual([])

    // The retry gets no answer either: no third post, and now it reads "no answer".
    await age(2, 31)
    await watchdog()
    expect((await one<{ n: number }>('select count(*)::int as n from net.posted')).n).toBe(2)
    expect((await http('ops-sweep')).map((r) => r.status)).toEqual(['degraded'])
  })

  it('never posts twice a job that started: its own run row tells how it went', async () => {
    const { id } = await one<{ id: number }>(`select mushi.cron_http_post('fix-verifier', '{}'::jsonb) as id`)
    await age(id, 3)
    await db.query(`insert into net._http_response (id, timed_out, error_msg) values (${id}, true, 'Timeout of 150000 ms reached')`)
    await db.query(`insert into public.cron_runs (job_name, started_at, status) values ('fix-verifier', now() - interval '2 minutes', 'success')`)
    await watchdog()
    expect((await one<{ n: number }>('select count(*)::int as n from net.posted')).n).toBe(1)
    expect((await http('fix-verifier')).map((r) => r.status)).toEqual(['degraded'])
  })

  it('does not retry a call made before this migration (no stored body)', async () => {
    await db.query(`insert into mushi.edge_function_calls (request_id, fn_name, called_at) values (900, 'judge-batch', now() - interval '40 minutes')`)
    await db.query(`update mushi.edge_function_calls set body = null where request_id = 900`)
    await watchdog()
    expect((await one<{ n: number }>('select count(*)::int as n from net.posted')).n).toBe(0)
    expect((await http('judge-batch')).map((r) => r.status)).toEqual(['degraded'])
  })

  it('a job that answers again after a "no answer" row reads OK at the next sweep', async () => {
    await db.query(`insert into public.cron_runs (job_name, started_at, status) values ('http:ops-sweep', now() - interval '20 minutes', 'degraded')`)
    const { id } = await one<{ id: number }>(`select mushi.cron_http_post('ops-sweep', '{}'::jsonb) as id`)
    await db.query(`insert into net._http_response (id, status_code) values (${id}, 202)`)
    await watchdog()
    expect((await http('ops-sweep')).map((r) => r.status)).toEqual(['degraded', 'success'])
    // Another good window right after: no extra row while the newest is a success.
    const { id: next } = await one<{ id: number }>(`select mushi.cron_http_post('ops-sweep', '{}'::jsonb) as id`)
    await db.query(`insert into net._http_response (id, status_code) values (${next}, 202)`)
    await watchdog()
    expect((await http('ops-sweep')).map((r) => r.status)).toEqual(['degraded', 'success'])
  })

  it('stays out of reach of anon and signed-in users', async () => {
    for (const fn of ['mushi.edge_call_watchdog()', 'mushi.cron_http_post(text, jsonb, integer)', 'mushi.edge_function_post(text, jsonb)']) {
      for (const role of ['anon', 'authenticated']) {
        expect((await one<{ ok: boolean }>(`select has_function_privilege('${role}', '${fn}', 'execute') as ok`)).ok, `${role} ${fn}`).toBe(false)
      }
    }
  })
})
