/**
 * "accepted_risk" (owner's live walk 2026-12-09, F14): a security finding with no patched version
 * closes as "Accept the risk", with a required reason and a day to look again. Only on a security
 * finding; it tells nobody. Migration 20261215130000 adds it to reports_closed_reason_check on real
 * Postgres (PGlite), keeps every older value, runs twice, refuses to guess when the CHECK is missing,
 * and its helm copy is byte-identical.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { PGlite } from '@electric-sql/pglite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  ACCEPTED_RISK_MAX_DAYS,
  CLOSED_REASONS,
  acceptedRiskUntil,
  bulkClosedReason,
  closedReasonAllowed,
  silentClosedReason,
} from '../../supabase/functions/_shared/report-close-reasons.ts'

const NAME = '20261215130000_report_close_reasons.sql'
const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations', NAME), 'utf8')
const OLD = ['duplicate', 'not_reproducible', 'wont_fix', 'working_as_intended', 'spam', 'false_alarm', 'deferred_over_cap', 'expired_no_progress', 'sample_data', 'moved_to_other_app']

describe('the accepted_risk close reason', () => {
  it('is a known, silent reason a person may set only on a security finding', () => {
    expect(CLOSED_REASONS.has('accepted_risk')).toBe(true)
    expect(silentClosedReason('accepted_risk')).toBe(true)
    for (const source of ['security_advisory', 'security_scan', 'security_check']) expect(closedReasonAllowed('accepted_risk', source)).toBe(true)
    for (const source of ['widget', 'sentry', 'code_audit', null, undefined]) expect(closedReasonAllowed('accepted_risk', source)).toBe(false)
    // "Happened once, not reproducible" reuses not_reproducible, allowed on any report.
    expect(closedReasonAllowed('not_reproducible', 'widget')).toBe(true)
  })

  it('is not a bulk reason: each acceptance needs its own reason and date', () => {
    expect(bulkClosedReason('dismissed', 'accepted_risk').ok).toBe(false)
  })

  it('takes a day after today and at most a year ahead', () => {
    const now = new Date('2026-12-09T10:00:00Z')
    expect(acceptedRiskUntil('2027-03-09', now)).toEqual({ ok: true, value: '2027-03-09' })
    expect(acceptedRiskUntil('2026-12-10', now).ok).toBe(true)
    expect(acceptedRiskUntil('2026-12-09', now).ok).toBe(false)
    expect(acceptedRiskUntil('2026-12-01', now).ok).toBe(false)
    expect(acceptedRiskUntil(new Date(now.getTime() + ACCEPTED_RISK_MAX_DAYS * 86_400_000).toISOString().slice(0, 10), now).ok).toBe(true)
    expect(acceptedRiskUntil('2027-12-11', now).ok).toBe(false)
    for (const bad of ['next year', '2027-3-9', 20270309, null, undefined, '2027-13-45']) expect(acceptedRiskUntil(bad, now).ok).toBe(false)
  })
})

describe(`migration ${NAME} on Postgres`, () => {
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
    await expect(d.exec(`insert into public.reports values (1, 'accepted_risk')`)).rejects.toThrow(/reports_closed_reason_check/)
    await d.exec(MIGRATION)
    await d.exec(MIGRATION)
    await d.exec(`insert into public.reports values (1, 'accepted_risk')`)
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

  it('has a byte-identical helm copy', () => {
    expect(readFileSync(resolve(__dirname, '../../../../deploy/helm/migrations', NAME), 'utf8')).toBe(MIGRATION)
  })
})
