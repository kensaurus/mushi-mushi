/**
 * FILE: packages/server/src/__tests__/console-event-silence.runtime.test.ts
 * PURPOSE: Migration 20261212600500 on a real Postgres (PGlite). The daily check writes a
 *          'degraded' cron_runs row when people (not operators, not synthetic accounts) signed in
 *          to the console in the last 24 hours and the console sent no product events; otherwise
 *          'success'. Made-up ids; counts only.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261212600500_console_event_silence_check.sql'), 'utf8')
const SELF = '00000000-0000-0000-0000-0000000000a1'
const OTHER_APP = '00000000-0000-0000-0000-0000000000a2'
const PERSON = '00000000-0000-0000-0000-0000000000b1'
const OPERATOR = '00000000-0000-0000-0000-0000000000b2'
const TEST_ACCOUNT = '00000000-0000-0000-0000-0000000000b3'

let db: PGlite

const run = async () => {
  await db.query('select mushi.console_event_silence_check()')
  const r = await db.query<{ status: string; error_message: string | null; metadata: Record<string, number> }>(
    "select status, error_message, metadata from public.cron_runs where job_name = 'product-events:console' order by started_at desc, id desc limit 1",
  )
  return r.rows[0]
}
const signIn = (id: string, hoursAgo: number, synthetic = false) =>
  db.query(`insert into auth.users (id, last_sign_in_at, raw_app_meta_data) values ($1, now() - make_interval(hours => $2), $3::jsonb)`, [id, hoursAgo, JSON.stringify(synthetic ? { synthetic: true } : {})])
const event = (project: string, surface: string, writtenBy: string, hoursAgo: number) =>
  db.query(`insert into public.product_events (project_id, surface, written_by, received_at) values ($1, $2, $3, now() - make_interval(hours => $4))`, [project, surface, writtenBy, hoursAgo])

describe('migration 20261212600500_console_event_silence_check on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon; create role authenticated;
      create schema auth; create schema mushi;
      create table auth.users (id uuid primary key, last_sign_in_at timestamptz, deleted_at timestamptz, raw_app_meta_data jsonb default '{}');
      create table public.mushi_runtime_config (key text primary key, value text);
      create table public.operator_users (user_id uuid primary key);
      create table public.synthetic_accounts (user_id uuid primary key);
      create table public.product_events (id bigserial primary key, project_id uuid, surface text, written_by text, received_at timestamptz);
      create table public.cron_runs (id bigserial primary key, job_name text, trigger text, started_at timestamptz, finished_at timestamptz,
        status text, rows_affected integer, error_message text, metadata jsonb);
    `)
    await db.exec(MIGRATION)
  }, 60_000)
  afterAll(async () => { await db.close() })

  beforeEach(async () => {
    await db.exec(`truncate auth.users, public.mushi_runtime_config, public.operator_users, public.synthetic_accounts, public.product_events, public.cron_runs;`)
    await db.query(`insert into public.mushi_runtime_config values ('self_project_id', $1)`, [SELF])
    await db.query('insert into public.operator_users values ($1)', [OPERATOR])
    await db.query('insert into public.synthetic_accounts values ($1)', [TEST_ACCOUNT])
  })

  it('is degraded when a person signed in and the console sent nothing', async () => {
    await signIn(PERSON, 3)
    await event(SELF, 'console', 'sdk', 30) // older than a day
    await event(SELF, 'console', 'server', 2) // a server milestone, not the browser
    await event(OTHER_APP, 'console', 'sdk', 2) // another app
    const row = await run()
    expect(row.status).toBe('degraded')
    expect(row.error_message).toBe('1 people signed in to the console in the last 24 hours and it sent no product events')
    expect(row.metadata).toMatchObject({ events: 0, people_signed_in: 1 })
  })

  it('is fine when the console sent an event', async () => {
    await signIn(PERSON, 3)
    await event(SELF, 'console', 'sdk', 1)
    expect((await run()).status).toBe('success')
  })

  it('never counts operators, synthetic test accounts or old sign-ins as people', async () => {
    await signIn(OPERATOR, 1)
    await signIn(TEST_ACCOUNT, 1)
    await signIn('00000000-0000-0000-0000-0000000000b4', 1, true)
    await signIn('00000000-0000-0000-0000-0000000000b5', 30)
    const row = await run()
    expect(row.status).toBe('success')
    expect(row.metadata).toMatchObject({ events: 0, people_signed_in: 0 })
  })

  it('does nothing without a self project', async () => {
    await db.exec('truncate public.mushi_runtime_config')
    await signIn(PERSON, 1)
    await db.query('select mushi.console_event_silence_check()')
    expect((await db.query('select count(*)::int n from public.cron_runs')).rows[0]).toEqual({ n: 0 })
  })

  it('is for the service role only', async () => {
    const r = await db.query<{ acl: string | null }>("select proacl::text acl from pg_proc where proname = 'console_event_silence_check'")
    expect(r.rows[0].acl ?? '').not.toMatch(/(^|[{,])(anon|authenticated|)=X/)
  })
})
