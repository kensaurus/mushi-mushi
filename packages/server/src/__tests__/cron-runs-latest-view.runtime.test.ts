/**
 * FILE: packages/server/src/__tests__/cron-runs-latest-view.runtime.test.ts
 * PURPOSE: Migration 20261206140000 on a real Postgres (PGlite): cron_runs_latest walks the
 *          (job_name, started_at desc) index instead of sorting every run, and answers exactly
 *          what the DISTINCT ON definition answered: the newest run of each job, same columns.
 *          A tie on started_at resolves to the higher id. Made-up rows.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261206140000_cron_runs_latest_skip_scan.sql'), 'utf8')
const COLS = 'id, job_name, trigger, started_at, finished_at, duration_ms, status, rows_affected, error_message, metadata, created_at'
const OLD = `select distinct on (job_name) ${COLS} from public.cron_runs order by job_name, started_at desc`

let db: PGlite

describe('migration 20261206140000_cron_runs_latest_skip_scan on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create table public.cron_runs (
        id bigint primary key, job_name text not null, trigger text, started_at timestamptz not null,
        finished_at timestamptz, duration_ms integer, status text, rows_affected integer,
        error_message text, metadata jsonb, created_at timestamptz default now()
      );
      create index idx_cron_runs_job_started on public.cron_runs (job_name, started_at desc);
      create view public.cron_runs_latest with (security_invoker = true) as ${OLD};
    `)
    await db.exec(MIGRATION)
  })
  afterAll(async () => {
    await db.close()
  })

  it('an empty table has no latest runs', async () => {
    expect((await db.query('select * from public.cron_runs_latest')).rows).toEqual([])
  })

  it('answers the newest run of every job, the same rows and columns as DISTINCT ON', async () => {
    const rows: string[] = []
    let id = 1
    for (const job of ['ops-sweep', 'ci-sync', 'fix-verifier', 'a-weekly', 'z-last']) {
      for (let k = 0; k < 40; k++) {
        rows.push(`(${id++}, '${job}', 'cron', timestamptz '2026-12-05 00:00Z' + interval '${k * 5 + job.length} minutes', null, ${k}, '${k % 7 === 0 ? 'failed' : 'success'}', ${k}, null, '{"n":${k}}', now())`)
      }
    }
    rows.push(`(${id++}, 'only-once', 'manual', timestamptz '2026-11-01 00:00Z', null, 1, 'success', 0, null, null, now())`)
    await db.exec(`insert into public.cron_runs (${COLS}) values ${rows.join(',\n')}`)
    const next = await db.query<Record<string, unknown>>(`select ${COLS} from public.cron_runs_latest order by job_name`)
    const old = await db.query<Record<string, unknown>>(`select * from (${OLD}) o order by job_name`)
    expect(next.rows).toHaveLength(6)
    expect(next.rows).toEqual(old.rows)
    expect(next.fields.map((f) => f.name)).toEqual(COLS.split(', '))
  })

  it('two runs of a job that started at the same instant resolve to the higher id', async () => {
    await db.exec(`
      insert into public.cron_runs (${COLS}) values
        (9001, 'tie-job', 'cron', '2026-12-06 01:00Z', null, 1, 'success', 0, null, null, now()),
        (9002, 'tie-job', 'cron', '2026-12-06 01:00Z', null, 2, 'failed', 0, 'boom', null, now());
    `)
    const r = await db.query<{ id: number; status: string }>(`select id, status from public.cron_runs_latest where job_name = 'tie-job'`)
    expect(r.rows).toEqual([{ id: 9002, status: 'failed' }])
  })

  it('keeps security_invoker', async () => {
    const r = await db.query<{ opts: string[] }>(`select reloptions as opts from pg_class where oid = 'public.cron_runs_latest'::regclass`)
    expect(r.rows[0]?.opts).toContain('security_invoker=true')
  })
})
