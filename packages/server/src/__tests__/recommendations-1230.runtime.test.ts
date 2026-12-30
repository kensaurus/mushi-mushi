/**
 * FILE: packages/server/src/__tests__/recommendations-1230.runtime.test.ts
 * PURPOSE: The four migrations of 2026-12-30 on a real Postgres (PGlite), made-up rows:
 *          - control jobs keep their run history 400 days, the others 7 (ADR 0090);
 *          - github_rate_limit and branch_naming are allowed failure reasons (BL-404);
 *          - a thumbs-up is in the Signals lane, as _shared/report-signal.ts says (BL-429);
 *          - a CI gate that only sums up a failed job is named, and not counted again (BL-430).
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { reportLane } from '../../supabase/functions/_shared/report-signal.ts'

const sql = (f: string) => readFileSync(resolve(__dirname, '../../supabase/migrations', f), 'utf8')
let db: PGlite
const rows = async <T>(q: string, p: unknown[] = []) => (await db.query<T>(q, p)).rows

const P = '1000000a-0000-4000-8000-000000000001'
const step = (name: string, conclusion = 'success') => ({ name, conclusion })
const OWN = [step('Set up job'), step('Checkout'), step('Install'), step('Run tests', 'failure'), step('Complete job')]
const GATE = [step('Set up job'), step('Draft PRs run no CI', 'skipped'), step('Fail unless every needed job succeeded', 'failure'), step('Complete job')]

const REPORTS: Array<{ source: string | null; description: string; status: string; signal_kind?: string; signal_promoted_at?: string }> = [
  { source: 'sdk', description: '[feedback-pulse] vote:up · "love it"', status: 'dismissed' },
  { source: 'sdk', description: '[feedback-pulse] vote:up', status: 'new' },
  { source: 'sdk', description: '[feedback-pulse] vote:down · "slow"', status: 'new' },
  { source: 'sdk', description: 'The [feedback-pulse] vote:up button is broken', status: 'new' },
  { source: 'sdk', description: '[feedback-pulse] vote:upside down', status: 'new' },
  { source: 'sdk', description: '[feedback-pulse] vote:up', status: 'fixing' },
  { source: 'sdk', description: '[feedback-pulse] vote:up', status: 'new', signal_promoted_at: '2026-12-30T00:00:00Z' },
  { source: 'sentry', description: 'Rage click: 3x on button[Play]', status: 'new' },
  { source: 'code_audit', description: 'x', status: 'new' },
  { source: 'sentry', description: 'boom', status: 'new', signal_kind: 'web_vital' },
  { source: 'sentry', description: 'boom', status: 'new' },
]

beforeAll(async () => {
  db = new PGlite()
  await db.waitReady
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema mushi; create schema cron;
    create table cron.job (jobid bigint primary key, jobname text);
    create table cron.job_run_details (jobid bigint, runid bigint, start_time timestamptz, end_time timestamptz);
    create table public.cron_runs (id bigint, job_name text, started_at timestamptz);
    create table public.fix_attempts (id int, failure_category text,
      constraint fix_attempts_failure_category_check check (failure_category is null or failure_category in ('github_403')));
    create table public.reports (id int primary key, source text, description text, status text, signal_kind text, signal_promoted_at timestamptz,
      lane text generated always as (case when source = 'code_audit' then 'signal' else 'bug' end) stored);
    create table public.ci_jobs (id uuid primary key default gen_random_uuid(), project_id uuid, run_id bigint, run_attempt int, job_id bigint, job_name text,
      ci_kind text, infra boolean default false, status text default 'completed', steps jsonb, gh_created_at timestamptz, started_at timestamptz, completed_at timestamptz);
    create function mushi.prune_cron_history(p_batch integer) returns jsonb language sql as 'select null::jsonb';
    drop function mushi.prune_cron_history(integer);
  `)
  for (const [i, r] of REPORTS.entries())
    await db.query('insert into public.reports (id, source, description, status, signal_kind, signal_promoted_at) values ($1,$2,$3,$4,$5,$6)', [i, r.source, r.description, r.status, r.signal_kind ?? null, r.signal_promoted_at ?? null])
  for (const f of ['20261230111000_cron_history_keeps_control_jobs.sql', '20261230111100_fix_failure_github_rate_limit.sql', '20261230111200_report_lane_praise.sql', '20261230111300_ci_repeated_failures.sql'])
    await db.exec(`begin; ${sql(f)} commit;`)
}, 60_000)
afterAll(async () => {
  await db.close()
})

describe('mushi.prune_cron_history', () => {
  it('deletes after 7 days, but a control job\'s history after 400', async () => {
    await db.exec(`
      insert into cron.job values (1, 'mushi-security-check'), (2, 'mushi-ops-sweep');
      insert into cron.job_run_details select j, d, now() - make_interval(days => d), now() - make_interval(days => d) from (values (1), (2), (9)) a(j), (values (1), (8), (399), (401)) b(d);
    `)
    const [out] = await rows<{ r: { job_run_details: number } }>('select mushi.prune_cron_history() as r')
    // Job 9 no longer exists: nobody can say whose history it is, so 7 days.
    expect(await rows('select jobid::int as job, runid::int as days from cron.job_run_details order by 1, 2')).toEqual([
      { job: 1, days: 1 }, { job: 1, days: 8 }, { job: 1, days: 399 }, { job: 2, days: 1 }, { job: 9, days: 1 },
    ])
    expect(out.r.job_run_details).toBe(7)
  })

  it('names only itself as the pruner, and nobody else may run it', async () => {
    const [{ jobs }] = await rows<{ jobs: string[] }>('select public.cron_history_control_jobs() as jobs')
    expect(jobs).toContain('mushi-cron-history-prune')
    expect(jobs).not.toContain('mushi-cron-history-retention')
    expect(new Set(jobs).size).toBe(jobs.length)
    for (const role of ['anon', 'authenticated'])
      expect(await rows(`select has_function_privilege('${role}', 'mushi.prune_cron_history(integer)', 'execute') as may`)).toEqual([{ may: false }])
  })
})

it('fix_attempts takes every reason the fix worker writes, and still refuses a made-up one', async () => {
  const src = readFileSync(resolve(__dirname, '../../supabase/functions/fix-worker/index.ts'), 'utf8')
  const fn = src.slice(src.indexOf('function categorizeFailure('))
  const written = [...new Set([...fn.slice(0, fn.indexOf('\n}\n')).matchAll(/return '([a-z0-9_]+)'/g)].map((m) => m[1]))]
  expect(written).toEqual(expect.arrayContaining(['github_rate_limit', 'branch_naming']))
  for (const c of written) await db.query('insert into public.fix_attempts values (1, $1)', [c])
  await expect(db.query("insert into public.fix_attempts values (1, 'nonsense')")).rejects.toThrow(/failure_category_check/)
})

it('reports.lane and reportLane agree on every kind of report; a thumbs-up is a signal', async () => {
  const lanes = (await rows<{ lane: string }>('select lane from public.reports order by id')).map((r) => r.lane)
  expect(lanes).toEqual(REPORTS.map((r) => reportLane(r)))
  expect(lanes).toEqual(['signal', 'signal', 'bug', 'bug', 'bug', 'bug', 'bug', 'signal', 'signal', 'signal', 'bug'])
})

describe('ci_repeated_failures', () => {
  const at = (min: number) => new Date(Date.parse('2026-12-29T10:00:00Z') + min * 60_000).toISOString()
  let job = 0
  const add = (o: { run: number; name: string; kind?: string; steps?: unknown; start: number; end: number; attempt?: number }) =>
    db.query('insert into public.ci_jobs (project_id, run_id, run_attempt, job_id, job_name, ci_kind, steps, gh_created_at, started_at, completed_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)', [
      P, o.run, o.attempt ?? 1, ++job, o.name, o.kind ?? 'code_failure', JSON.stringify(o.steps ?? OWN), at(o.start), at(o.start), at(o.end),
    ])

  it('names the gate that failed because another job did, and nothing else', async () => {
    await add({ run: 1, name: 'tests', start: 0, end: 5 })
    await add({ run: 1, name: 'gate', steps: GATE, start: 6, end: 7 })
    // Alone in its run: the only word there is about the failure.
    await add({ run: 2, name: 'gate alone', steps: GATE, start: 0, end: 1 })
    // Two real failures in one run are two failures.
    await add({ run: 3, name: 'lint', start: 0, end: 1 })
    await add({ run: 3, name: 'tests', start: 2, end: 5 })
    // The other job failed only after it began, or on another try.
    await add({ run: 4, name: 'quick', steps: GATE, start: 0, end: 1 })
    await add({ run: 4, name: 'tests', start: 0, end: 5 })
    await add({ run: 5, name: 'tests', start: 0, end: 5, attempt: 1 })
    await add({ run: 5, name: 'gate', steps: GATE, start: 9, end: 10, attempt: 2 })
    await add({ run: 6, name: 'gate', steps: GATE, kind: 'passed', start: 0, end: 1 })
    const named = await rows(`select j.run_id::int as run, j.job_name from public.ci_repeated_failures(array['${P}']::uuid[], $1) r join public.ci_jobs j using (id)`, [at(-60)])
    expect(named).toEqual([{ run: 1, job_name: 'gate' }])
  })

  it('the heatmap counts that failure once and still counts every job', async () => {
    const [h] = await rows<Record<string, unknown>>(`select jobs::int, passed::int, code_failures::int from public.ci_jobs_hourly(array['${P}']::uuid[], $1)`, [at(-60)])
    expect(h).toEqual({ jobs: 10, passed: 1, code_failures: 8 })
  })

  it('only the server may call it', async () => {
    for (const [role, may] of [['anon', false], ['authenticated', false], ['service_role', true]] as const)
      expect(await rows(`select has_function_privilege('${role}', 'public.ci_repeated_failures(uuid[], timestamptz)', 'execute') as may`)).toEqual([{ may }])
  })
})
