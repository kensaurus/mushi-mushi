/**
 * Runs migration 20261204720000_work_lane_takes_captures_only on real Postgres
 * (PGlite), twice (it must be idempotent), against a stub of work_lanes,
 * work_claims and safety_gate.
 *
 * A "Captures only" lane gets captures and first-time user tests, and the
 * work_claims insert trigger refuses any other claim on it, whatever wrote it.
 * Other lanes keep the safety gate as before.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261204720000_work_lane_takes_captures_only.sql'), 'utf8')

const P = '00000000-0000-0000-0000-00000000000a'
const CAP = '00000000-0000-0000-0000-000000000101'
const FIX = '00000000-0000-0000-0000-000000000102'
const STOPPED = '00000000-0000-0000-0000-000000000103'

let db: PGlite

async function claim(lane: string, kind: string): Promise<string | null> {
  try {
    await db.query(`insert into public.work_claims (lane_id, project_id, kind) values ($1, $2, $3)`, [lane, P, kind])
    return null
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
}

describe('migration 20261204720000_work_lane_takes_captures_only on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon nologin;
      create role authenticated nologin;
      create role service_role nologin;
      create table public.work_lanes (
        id uuid primary key,
        project_id uuid,
        min_severity text,
        constraint work_lanes_min_severity_check check (min_severity is null or min_severity in ('critical', 'high', 'medium', 'queue_only'))
      );
      create table public.work_queue (
        id uuid primary key default gen_random_uuid(),
        lane_id uuid references public.work_lanes(id) on delete cascade,
        project_id uuid,
        report_id uuid,
        position integer,
        source text,
        constraint work_queue_source_check check (source = any (array['console', 'report_file', 'requeue', 'lease_expired', 'skill_run']))
      );
      create table public.work_claims (
        id uuid primary key default gen_random_uuid(),
        lane_id uuid,
        project_id uuid,
        kind text
      );
      -- The live gate reads safety stops; the stub stops one lane.
      create function public.safety_gate(p_project uuid, p_action text, p_lane uuid default null) returns jsonb
      language sql as $f$
        select case when p_lane = '${STOPPED}'::uuid
          then jsonb_build_object('allowed', false, 'reason', 'stopped', 'code', 'LANE_STOP')
          else jsonb_build_object('allowed', true) end
      $f$;
      -- The function the migration replaces, and its trigger.
      create function public.safety_guard_claim_insert() returns trigger language plpgsql as $f$ begin return new; end $f$;
      create trigger safety_guard_claim_insert before insert on public.work_claims
        for each row execute function public.safety_guard_claim_insert();
    `)
    await db.exec(MIGRATION)
    await db.exec(MIGRATION)
    await db.query(`insert into public.work_lanes (id, project_id, min_severity) values ($1, $4, 'captures_only'), ($2, $4, 'critical'), ($3, $4, null)`, [CAP, FIX, STOPPED, P])
  })
  afterAll(async () => {
    await db?.close()
  })

  it('accepts captures_only as a Takes value and still refuses an unknown one', async () => {
    const r = await db.query<{ min_severity: string }>(`select min_severity from public.work_lanes where id = $1`, [CAP])
    expect(r.rows[0]!.min_severity).toBe('captures_only')
    await expect(db.query(`update public.work_lanes set min_severity = 'everything' where id = $1`, [FIX])).rejects.toThrow(/work_lanes_min_severity_check/)
  })

  it('lets a captures-only lane take captures and first-time user tests', async () => {
    expect(await claim(CAP, 'capture')).toBeNull()
    expect(await claim(CAP, 'fresh_eyes')).toBeNull()
  })

  it('refuses every code claim on a captures-only lane, a missing kind included', async () => {
    for (const kind of ['fix', 'conflict', 'audit', 'followup']) {
      expect(await claim(CAP, kind)).toMatch(/captures_only/)
    }
    await expect(db.query(`insert into public.work_claims (lane_id, project_id) values ($1, $2)`, [CAP, P])).rejects.toThrow(/captures_only/)
  })

  it('leaves other lanes to the safety gate as before', async () => {
    expect(await claim(FIX, 'fix')).toBeNull()
    expect(await claim(STOPPED, 'fix')).toMatch(/safety_stop: stopped/)
    expect(await claim(STOPPED, 'capture')).toBeNull()
  })

  it('a moved queue row keeps where it came from and why; an unknown reason is refused', async () => {
    const R1 = '00000000-0000-0000-0000-000000000201'
    await db.query(`insert into public.work_queue (lane_id, project_id, report_id, position, source, moved_from_lane, moved_reason) values ($1, $2, $3, 0, 'moved', $4, 'captures_only')`, [FIX, P, R1, CAP])
    const r = await db.query<{ moved_from_lane: string; moved_reason: string }>(`select moved_from_lane, moved_reason from public.work_queue where report_id = $1`, [R1])
    expect(r.rows[0]).toEqual({ moved_from_lane: CAP, moved_reason: 'captures_only' })
    await expect(db.query(`insert into public.work_queue (lane_id, project_id, report_id, position, source, moved_reason) values ($1, $2, $3, 1, 'moved', 'because')`, [FIX, P, R1])).rejects.toThrow(/work_queue_moved_reason_check/)
    await expect(db.query(`insert into public.work_queue (lane_id, project_id, report_id, position, source) values ($1, $2, $3, 2, 'carried')`, [FIX, P, R1])).rejects.toThrow(/work_queue_source_check/)
    // The lane it came from is deleted: the row stays, without the link.
    await db.query(`delete from public.work_lanes where id = $1`, [CAP])
    const after = await db.query<{ moved_from_lane: string | null }>(`select moved_from_lane from public.work_queue where report_id = $1`, [R1])
    expect(after.rows[0]!.moved_from_lane).toBeNull()
  })
})
