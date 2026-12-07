/**
 * "moved_to_other_app": a Security drift report whose objects now show on the app that
 * made them closes as moved, never as fixed (security-check/run.ts, flag drift_attribution_v2).
 * Only the scan sets it; it tells nobody. Migration 20261211100000 adds it to
 * reports_closed_reason_check on real Postgres (PGlite), keeps every older value,
 * runs twice, and refuses to guess when the CHECK is missing.
 */
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, describe, expect, it } from 'vitest'
import { CLOSED_REASONS, closedReasonAllowed, silentClosedReason } from '../../supabase/functions/_shared/report-close-reasons.ts'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations', '20261211100000_reports_closed_reason_moved_to_other_app.sql'), 'utf8')
const OLD = ['duplicate', 'not_reproducible', 'wont_fix', 'working_as_intended', 'spam', 'false_alarm', 'deferred_over_cap', 'expired_no_progress', 'sample_data']

describe('the moved_to_other_app close reason', () => {
  it('is a known, silent reason that no person or key may set', () => {
    expect(CLOSED_REASONS.has('moved_to_other_app')).toBe(true)
    expect(silentClosedReason('moved_to_other_app')).toBe(true)
    for (const source of ['security_check', 'widget', 'code_audit', null]) expect(closedReasonAllowed('moved_to_other_app', source)).toBe(false)
  })
})

describe('migration 20261211100000 on Postgres', () => {
  let db: PGlite | null = null
  afterEach(async () => {
    await db?.close()
    db = null
  })

  const withCheck = async (values: string[] | null) => {
    db = new PGlite()
    await db.waitReady
    await db.exec('create table public.reports (id int primary key, closed_reason text)')
    if (values) await db.exec(`alter table public.reports add constraint reports_closed_reason_check check (closed_reason is null or closed_reason in (${values.map((v) => `'${v}'`).join(', ')}))`)
    return db
  }

  it('adds the value, keeps the old ones, and runs twice', async () => {
    const d = await withCheck(OLD)
    await expect(d.exec(`insert into public.reports values (1, 'moved_to_other_app')`)).rejects.toThrow(/reports_closed_reason_check/)
    await d.exec(MIGRATION)
    await d.exec(MIGRATION)
    await d.exec(`insert into public.reports values (1, 'moved_to_other_app')`)
    let id = 2
    for (const v of OLD) await d.exec(`insert into public.reports values (${id++}, '${v}')`)
    await d.exec(`insert into public.reports values (${id++}, null)`)
    await expect(d.exec(`insert into public.reports values (${id}, 'made_up')`)).rejects.toThrow(/reports_closed_reason_check/)
    const r = await d.query<{ n: number }>(`select count(*)::int as n from pg_constraint where conname = 'reports_closed_reason_check'`)
    expect(r.rows[0]!.n).toBe(1)
  })

  it('refuses to guess when the CHECK is gone', async () => {
    const d = await withCheck(null)
    await expect(d.exec(MIGRATION)).rejects.toThrow(/reports_closed_reason_check not found/)
  })
})
