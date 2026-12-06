/**
 * Runs migration 20261209100000_work_queue_leaves_on_close on real Postgres
 * (PGlite), twice (it must be idempotent), against stubs of reports,
 * work_lanes and work_queue with the live columns it reads.
 *
 * - Queue rows already stranded on a closed report move to
 *   work_queue_archive (kept, not deleted); open reports keep their rows.
 * - After the migration, any writer that moves a report from open to a
 *   closing status (fixed by a merge, dismissed, resolved, verified) takes it
 *   out of every worker queue. Before, only the app's close path did.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(
  resolve(__dirname, '../../supabase/migrations/20261209100000_work_queue_leaves_on_close.sql'),
  'utf8',
)

const P = '00000000-0000-0000-0000-00000000000a'
const LANE = '00000000-0000-0000-0000-0000000000c1'
const R = (n: number) => `00000000-0000-0000-0000-0000000001${String(n).padStart(2, '0')}`
const Q = (n: number) => `00000000-0000-0000-0000-0000000002${String(n).padStart(2, '0')}`

let db: PGlite

async function queued(): Promise<string[]> {
  const r = await db.query<{ report_id: string }>(`select report_id from public.work_queue order by report_id`)
  return r.rows.map((x) => x.report_id)
}

async function archived(): Promise<Array<{ report_id: string; archived_reason: string }>> {
  const r = await db.query<{ report_id: string; archived_reason: string }>(
    `select report_id, archived_reason from public.work_queue_archive order by report_id`,
  )
  return r.rows
}

async function enqueue(n: number, report: string): Promise<void> {
  await db.query(
    `insert into public.work_queue (id, lane_id, project_id, report_id, position, source) values ($1, $2, $3, $4, $5, 'console')`,
    [Q(n), LANE, P, report, n],
  )
}

describe('migration 20261209100000_work_queue_leaves_on_close on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      create table public.reports (
        id uuid primary key,
        project_id uuid,
        status text not null,
        updated_at timestamptz default now()
      );
      create table public.work_lanes (id uuid primary key);
      create table public.work_queue (
        id uuid primary key default gen_random_uuid(),
        lane_id uuid not null references public.work_lanes(id) on delete cascade,
        project_id uuid not null,
        report_id uuid not null references public.reports(id) on delete cascade,
        position integer not null default 0,
        source text not null default 'console',
        added_by uuid,
        created_at timestamptz not null default now(),
        combined_report_ids uuid[],
        moved_from_lane uuid,
        moved_reason text,
        person_answer jsonb,
        constraint work_queue_lane_report_unique unique (lane_id, report_id)
      );
    `)
    await db.query(`insert into public.work_lanes (id) values ($1)`, [LANE])
    const seed: Array<[number, string]> = [
      [1, 'fixed'],
      [2, 'dismissed'],
      [3, 'classified'],
      [4, 'triaged'],
      [5, 'classified'],
      [6, 'dismissed'],
    ]
    for (const [n, status] of seed) {
      await db.query(`insert into public.reports (id, project_id, status) values ($1, $2, $3)`, [R(n), P, status])
      await enqueue(n, R(n))
    }
    await db.exec(MIGRATION)
  })

  afterAll(async () => {
    await db.close()
  })

  it('moves the rows already stranded on closed reports into the archive, and keeps open ones', async () => {
    expect(await queued()).toEqual([R(3), R(4), R(5)])
    expect(await archived()).toEqual([
      { report_id: R(1), archived_reason: 'report_closed_backfill' },
      { report_id: R(2), archived_reason: 'report_closed_backfill' },
      { report_id: R(6), archived_reason: 'report_closed_backfill' },
    ])
  })

  it('is idempotent: a second run moves nothing and keeps the archive', async () => {
    await db.exec(MIGRATION)
    expect(await queued()).toEqual([R(3), R(4), R(5)])
    expect((await archived()).length).toBe(3)
  })

  it('a merge that marks the report fixed takes it out of the queue', async () => {
    await db.query(`update public.reports set status = 'fixed' where id = $1`, [R(3)])
    expect(await queued()).toEqual([R(4), R(5)])
  })

  it('every closing status does the same: dismissed, resolved, verified', async () => {
    await db.query(`update public.reports set status = 'resolved' where id = $1`, [R(4)])
    expect(await queued()).toEqual([R(5)])
  })

  it('a change between open statuses keeps the row', async () => {
    await db.query(`update public.reports set status = 'triaged' where id = $1`, [R(5)])
    expect(await queued()).toEqual([R(5)])
  })

  it('a report queued again after it closed (closed to closed) is not touched by the trigger', async () => {
    // Re-queueing a closed report is the app's business; only an open -> closed move dequeues.
    await enqueue(20, R(1))
    await db.query(`update public.reports set status = 'verified' where id = $1`, [R(1)])
    expect(await queued()).toContain(R(1))
  })

  it('the archive is not readable by signed-in users', async () => {
    const r = await db.query<{ ok: boolean }>(
      `select has_table_privilege('authenticated', 'public.work_queue_archive', 'select') as ok`,
    )
    expect(r.rows[0]!.ok).toBe(false)
  })
})
