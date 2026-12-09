/**
 * FILE: packages/server/src/__tests__/report-repair-view.runtime.test.ts
 * PURPOSE: Migration 20261215100000 on a real Postgres (PGlite). The view public.report_repair
 *          returns one row per report and the same axes as deriveReportRepair
 *          (_shared/report-repair.ts) for each case; a follower's copy and a held notice do not
 *          count as telling the reporter; anon can never read it, and an authenticated read fails
 *          while fix_decisions stays service-role only (ADR 0124). Tables are cut to the columns
 *          the view reads. Made-up ids.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { deriveReportRepair, type RepairFacts } from '../../supabase/functions/_shared/report-repair.ts'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261215100000_report_repair_view.sql'), 'utf8')

const P = '00000000-0000-0000-0000-0000000000a1'
const TOKEN = 'rk1_reporter'
const SHIPPED = '2026-12-01T10:00:00.000Z'
const LIVE = '2026-12-01T12:00:00.000Z'
const MERGED_NOTICE = '2026-12-01T10:05:00.000Z'
const FIXED_NOTICE = '2026-12-01T12:10:00.000Z'
const FIXED_AT = '2026-12-02T09:00:00.000Z'
const CLOSED_AT = '2026-12-03T09:00:00.000Z'

interface Case {
  id: string
  facts: RepairFacts
  /** Notices that reached the reporter in the app: type and time. */
  notices?: Array<[type: string, at: string]>
  /** Email or push deliveries that reached the reporter: type and time. */
  deliveries?: Array<[type: string, at: string]>
  decided_by?: string
}

const id = (n: number) => `00000000-0000-0000-0000-${String(n).padStart(12, '0')}`

const CASES: Case[] = [
  { id: id(1), facts: { reporter_kind: 'end_user', status: 'fixed', shipped_at: SHIPPED, live_at: LIVE }, notices: [['merged', MERGED_NOTICE], ['fixed', FIXED_NOTICE]], decided_by: 'person' },
  { id: id(2), facts: { reporter_kind: 'end_user', status: 'fixed', shipped_at: SHIPPED }, notices: [['merged', MERGED_NOTICE]], decided_by: 'fold_agent' },
  { id: id(3), facts: { reporter_kind: 'end_user', status: 'fixed', shipped_at: SHIPPED } },
  { id: id(4), facts: { reporter_kind: 'end_user', status: 'verified', fixed_at: FIXED_AT }, notices: [['fixed', FIXED_NOTICE]] },
  { id: id(5), facts: { reporter_kind: 'end_user', status: 'dismissed', closed_reason: 'wont_fix', closed_at: CLOSED_AT }, notices: [['dismissed', FIXED_NOTICE]] },
  { id: id(6), facts: { reporter_kind: 'end_user', status: 'dismissed', closed_reason: null, closed_at: CLOSED_AT } },
  { id: id(7), facts: { reporter_kind: 'end_user', status: 'dismissed', closed_reason: 'duplicate', closed_at: CLOSED_AT } },
  { id: id(8), facts: { reporter_kind: 'end_user', status: 'reopened', shipped_at: SHIPPED } },
  { id: id(9), facts: { reporter_kind: 'end_user', status: 'classified' } },
  { id: id(10), facts: { reporter_kind: 'machine', status: 'fixed', shipped_at: SHIPPED }, notices: [['merged', MERGED_NOTICE]] },
  { id: id(11), facts: { reporter_kind: 'operator', status: 'fixed', fixed_at: FIXED_AT } },
  { id: id(12), facts: { reporter_kind: null, status: 'fixing', shipped_at: SHIPPED } },
  { id: id(13), facts: { reporter_kind: 'agent', status: 'dismissed', closed_reason: 'not_reproducible', closed_at: CLOSED_AT } },
  { id: id(14), facts: { reporter_kind: 'end_user', status: 'fixed', shipped_at: SHIPPED }, notices: [['released', FIXED_NOTICE]] },
  // In-app updates off: told only by email and push.
  { id: id(15), facts: { reporter_kind: 'end_user', status: 'fixed', shipped_at: SHIPPED, live_at: LIVE }, deliveries: [['merged', MERGED_NOTICE], ['fixed', FIXED_NOTICE]] },
]

const sql = (v: string | null | undefined) => (v == null ? 'null' : `'${v}'`)

let db: PGlite

describe('migration 20261215100000_report_repair_view on Postgres', () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.waitReady
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create table public.reports (
        id uuid primary key, project_id uuid not null, reporter_token_hash text not null, reporter_kind text,
        status text not null, closed_reason text, fixed_at timestamptz, closed_at timestamptz
      );
      create table public.fix_attempts (id uuid primary key, report_id uuid not null, shipped_at timestamptz, live_at timestamptz);
      create table public.fix_decisions (fix_attempt_id uuid unique not null, decided_by_kind text not null);
      create table public.reporter_notifications (
        report_id uuid not null, reporter_token_hash text not null, notification_type text not null,
        status text not null default 'sent', sent_at timestamptz, released_at timestamptz, created_at timestamptz not null default now()
      );
      create table public.notification_deliveries (
        report_id uuid not null, reporter_token_hash text not null, notification_type text not null,
        channel text not null, status text not null default 'pending', sent_at timestamptz, created_at timestamptz not null default now()
      );
      grant select on public.reports, public.fix_attempts, public.reporter_notifications to authenticated, service_role;
      grant select on public.fix_decisions, public.notification_deliveries to service_role;
    `)
    for (const [i, c] of CASES.entries()) {
      const f = c.facts
      await db.exec(`insert into public.reports values ('${c.id}', '${P}', '${TOKEN}', ${sql(f.reporter_kind)}, '${f.status}', ${sql(f.closed_reason)}, ${sql(f.fixed_at)}, ${sql(f.closed_at)});`)
      if (f.shipped_at) {
        const a = id(1000 + i)
        // An older shipped attempt and an unshipped one: the newest shipped attempt is the one read.
        await db.exec(`
          insert into public.fix_attempts values ('${id(2000 + i)}', '${c.id}', '2026-11-01T00:00:00Z', null);
          insert into public.fix_attempts values ('${id(3000 + i)}', '${c.id}', null, null);
          insert into public.fix_attempts values ('${a}', '${c.id}', '${f.shipped_at}', ${sql(f.live_at)});
        `)
        if (c.decided_by) await db.exec(`insert into public.fix_decisions values ('${a}', '${c.decided_by}');`)
      }
      for (const [type, at] of c.notices ?? []) {
        await db.exec(`insert into public.reporter_notifications (report_id, reporter_token_hash, notification_type, sent_at) values ('${c.id}', '${TOKEN}', '${type}', '${at}');`)
      }
      for (const [type, at] of c.deliveries ?? []) {
        await db.exec(`insert into public.notification_deliveries values ('${c.id}', '${TOKEN}', '${type}', '${type === 'fixed' ? 'push' : 'email'}', 'sent', '${at}');`)
      }
    }
    // Case 3: a follower's copy and a held notice reach the reporter of nothing.
    await db.exec(`
      insert into public.reporter_notifications (report_id, reporter_token_hash, notification_type, sent_at) values ('${id(3)}', 'rk1_follower', 'merged', '${MERGED_NOTICE}');
      insert into public.reporter_notifications (report_id, reporter_token_hash, notification_type, status) values ('${id(3)}', '${TOKEN}', 'fixed', 'held');
      insert into public.notification_deliveries values ('${id(3)}', 'rk1_follower', 'fixed', 'email', 'sent', '${FIXED_NOTICE}');
      insert into public.notification_deliveries values ('${id(3)}', '${TOKEN}', 'fixed', 'in_app', 'skipped', null);
      insert into public.notification_deliveries values ('${id(3)}', '${TOKEN}', 'fixed', 'email', 'failed', null);
    `)
    await db.exec(MIGRATION)
  })
  afterAll(async () => {
    await db.close()
  })

  it('returns one row per report, with the axes deriveReportRepair gives', async () => {
    const res = await db.query<Record<string, unknown>>('select * from public.report_repair order by report_id')
    expect(res.rows).toHaveLength(CASES.length)
    const iso = (v: unknown) => (v instanceof Date ? v.toISOString() : (v ?? null))
    for (const c of CASES) {
      const row = res.rows.find((r) => r.report_id === c.id)!
      const told = (types: string[]) => [...(c.notices ?? []), ...(c.deliveries ?? [])].filter(([t]) => types.includes(t)).map(([, at]) => at).sort()[0] ?? null
      const expected = deriveReportRepair({
        ...c.facts,
        told_merged_at: told(['merged']),
        told_fixed_at: told(['fixed', 'released']),
        told_closed_at: told(['dismissed', 'closed']),
      })
      expect(
        { initiator: row.initiator, repairer: row.repairer, path: row.path, timing: row.timing, visibility: row.visibility, repaired_at: iso(row.repaired_at) },
        `report ${c.id}`,
      ).toEqual(expected)
    }
  })

  it('reads the newest shipped attempt, its decision and its live time', async () => {
    const row = (await db.query<Record<string, unknown>>(`select * from public.report_repair where report_id = '${id(1)}'`)).rows[0]!
    expect(row.fix_attempt_id).toBe(id(1000))
    expect(row.decided_by).toBe('person')
    expect((row.live_at as Date).toISOString()).toBe(LIVE)
    expect((row.told_merged_at as Date).toISOString()).toBe(MERGED_NOTICE)
    expect((row.told_fixed_at as Date).toISOString()).toBe(FIXED_NOTICE)
  })

  it('every column the report detail route selects exists on the view', async () => {
    const route = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/reports.ts'), 'utf8')
    const cols = route.match(/\.from\('report_repair'\)\s*\.select\('([^']+)'\)/)![1]!
    expect((await db.query(`select ${cols} from public.report_repair limit 1`)).rows).toHaveLength(1)
  })

  it("a follower's copy, a held notice and an undelivered email do not count as telling the reporter", async () => {
    const row = (await db.query<Record<string, unknown>>(`select visibility from public.report_repair where report_id = '${id(3)}'`)).rows[0]!
    expect(row.visibility).toBe('silent')
  })

  it('only the service role can read it (fix_decisions is service-role only)', async () => {
    const can = async (role: string) =>
      (await db.query<{ ok: boolean }>(`select has_table_privilege('${role}', 'public.report_repair', 'select') as ok`)).rows[0]?.ok
    expect(await can('anon')).toBe(false)
    expect(await can('authenticated')).toBe(false)
    expect(await can('service_role')).toBe(true)
    await db.exec('set role authenticated')
    try {
      await expect(db.query('select * from public.report_repair limit 1')).rejects.toThrow(/permission denied/)
    } finally {
      await db.exec('reset role')
    }
    await db.exec('set role service_role')
    try {
      expect((await db.query('select * from public.report_repair')).rows).toHaveLength(CASES.length)
    } finally {
      await db.exec('reset role')
    }
  })
})
