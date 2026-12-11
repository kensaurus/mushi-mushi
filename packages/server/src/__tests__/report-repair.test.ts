/**
 * docs/experience/repair.md: a report's repair axes are derived, never typed in. The view
 * public.report_repair (migration 20261215100000) derives them in SQL; _shared/report-repair.ts
 * holds the same rules. These tests pin the rules and keep the view's values on the TS lists.
 * report-repair-view.runtime.test.ts runs the view itself on Postgres against the same cases.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  INITIATOR_OF_REPORTER_KIND,
  NOT_A_BREAKDOWN_CLOSE_REASONS,
  OBSERVED_REPAIR_PATHS,
  REPAIR_ACTORS,
  REPAIR_PATHS,
  REPAIR_TIMINGS,
  REPAIR_VISIBILITIES,
  deriveReportRepair,
  withFixInWindow,
} from '../../supabase/functions/_shared/report-repair.ts'

const MIGRATION = readFileSync(resolve(__dirname, '../../supabase/migrations/20261215100000_report_repair_view.sql'), 'utf8')
const REPAIR_DOC = readFileSync(resolve(__dirname, '../../../../docs/experience/repair.md'), 'utf8')

const SHIPPED = '2026-12-01T10:00:00Z'
const LIVE = '2026-12-01T12:00:00Z'
const MERGED_NOTICE = '2026-12-01T10:05:00Z'
const FIXED_NOTICE = '2026-12-01T12:10:00Z'

describe('deriveReportRepair', () => {
  it('an end user report fixed by an AI fix PR, live, and told each step', () => {
    expect(
      deriveReportRepair({
        reporter_kind: 'end_user',
        status: 'fixed',
        shipped_at: SHIPPED,
        live_at: LIVE,
        told_merged_at: MERGED_NOTICE,
        told_fixed_at: FIXED_NOTICE,
      }),
    ).toEqual({ initiator: 'user', repairer: 'agent', path: 'agent_fix', timing: 'later', visibility: 'narrated', repaired_at: LIVE })
  })

  it('a shipped fix not live yet is repaired at ship, and one notice is "acknowledged"', () => {
    const r = deriveReportRepair({ reporter_kind: 'end_user', status: 'fixed', shipped_at: SHIPPED, told_merged_at: MERGED_NOTICE })
    expect(r.repaired_at).toBe(SHIPPED)
    expect(r.visibility).toBe('acknowledged')
    expect(deriveReportRepair({ reporter_kind: 'end_user', status: 'fixed', shipped_at: SHIPPED, told_fixed_at: FIXED_NOTICE }).visibility).toBe('acknowledged')
    expect(deriveReportRepair({ reporter_kind: 'end_user', status: 'fixed', shipped_at: SHIPPED }).visibility).toBe('silent')
  })

  it('a report marked fixed with no shipped attempt is an owner fix', () => {
    expect(deriveReportRepair({ reporter_kind: 'end_user', status: 'verified', fixed_at: SHIPPED, told_fixed_at: FIXED_NOTICE })).toEqual({
      initiator: 'user',
      repairer: 'owner',
      path: 'owner_fix',
      timing: 'later',
      visibility: 'acknowledged',
      repaired_at: SHIPPED,
    })
    expect(deriveReportRepair({ reporter_kind: 'end_user', status: 'resolved' }).path).toBe('owner_fix')
  })

  it('a dismissal is "none" and "never", told or not', () => {
    const told = deriveReportRepair({ reporter_kind: 'end_user', status: 'dismissed', closed_reason: 'wont_fix', closed_at: SHIPPED, told_closed_at: FIXED_NOTICE })
    expect(told).toEqual({ initiator: 'user', repairer: null, path: 'none', timing: 'never', visibility: 'acknowledged', repaired_at: SHIPPED })
    expect(deriveReportRepair({ reporter_kind: 'end_user', status: 'dismissed', closed_reason: null }).visibility).toBe('silent')
    // A dismissal outranks a fix that shipped before it.
    expect(deriveReportRepair({ reporter_kind: 'end_user', status: 'dismissed', shipped_at: SHIPPED }).path).toBe('none')
  })

  it('a close that says there was no breakdown is no repair at all', () => {
    for (const reason of NOT_A_BREAKDOWN_CLOSE_REASONS) {
      expect(deriveReportRepair({ reporter_kind: 'end_user', status: 'dismissed', closed_reason: reason })).toMatchObject({ path: null, timing: null, visibility: null })
    }
  })

  it('an open or reopened report is not repaired yet, even with a shipped fix', () => {
    for (const status of ['new', 'classified', 'fixing']) {
      expect(deriveReportRepair({ reporter_kind: 'end_user', status })).toEqual({
        initiator: 'user',
        repairer: null,
        path: null,
        timing: null,
        visibility: null,
        repaired_at: null,
      })
    }
    expect(deriveReportRepair({ reporter_kind: 'end_user', status: 'reopened', shipped_at: SHIPPED }).path).toBeNull()
    // A shipped attempt on a report whose status lags still counts as the AI fix.
    expect(deriveReportRepair({ reporter_kind: 'end_user', status: 'fixing', shipped_at: SHIPPED }).path).toBe('agent_fix')
  })

  it('who noticed first follows the stored reporter kind; nobody is told on a machine or agent report', () => {
    expect(deriveReportRepair({ reporter_kind: 'operator' }).initiator).toBe('owner')
    expect(deriveReportRepair({ reporter_kind: 'agent' }).initiator).toBe('agent')
    expect(deriveReportRepair({ reporter_kind: 'machine' }).initiator).toBe('system')
    // Rows stored before 2026-12-07 have no kind (promise-map N7 gap).
    expect(deriveReportRepair({ reporter_kind: null }).initiator).toBeNull()
    expect(deriveReportRepair({ reporter_kind: 'something_else' }).initiator).toBeNull()
    for (const kind of ['machine', 'agent', 'operator', null]) {
      expect(deriveReportRepair({ reporter_kind: kind, status: 'fixed', shipped_at: SHIPPED, told_merged_at: MERGED_NOTICE }).visibility).toBeNull()
    }
  })

  it('emits only the paths a report can prove', () => {
    const cases = [
      { status: 'fixed', shipped_at: SHIPPED },
      { status: 'fixed' },
      { status: 'dismissed' },
      { status: 'new' },
    ]
    for (const c of cases) {
      const p = deriveReportRepair({ reporter_kind: 'end_user', ...c }).path
      if (p != null) expect(OBSERVED_REPAIR_PATHS).toContain(p)
    }
  })
})

describe('the view and the doc agree with this module', () => {
  it('every value the view emits is on the TS lists, and every observed path is emitted', () => {
    const quoted = (sql: string) => new Set(Array.from(sql.matchAll(/'([a-z_]+)'/g), (m) => m[1]!))
    const body = MIGRATION.slice(MIGRATION.indexOf('create or replace view'))
    const all = quoted(body)
    for (const p of OBSERVED_REPAIR_PATHS) expect(all).toContain(p)
    for (const v of ['later', 'never', 'silent', 'acknowledged', 'narrated']) expect(all).toContain(v)
    for (const v of ['later', 'never']) expect(REPAIR_TIMINGS).toContain(v)
    for (const v of ['silent', 'acknowledged', 'narrated']) expect(REPAIR_VISIBILITIES).toContain(v)
  })

  it('maps the same reporter kinds to the same actors', () => {
    for (const [kind, actor] of Object.entries(INITIATOR_OF_REPORTER_KIND)) {
      expect(MIGRATION).toMatch(new RegExp(`when '${kind}' then '${actor}'`))
      expect(REPAIR_ACTORS).toContain(actor)
    }
  })

  it('sets aside the same close reasons', () => {
    const line = MIGRATION.match(/r\.closed_reason in \(([^)]*)\)/)![1]!
    expect(new Set(Array.from(line.matchAll(/'([a-z_]+)'/g), (m) => m[1]))).toEqual(new Set(NOT_A_BREAKDOWN_CLOSE_REASONS))
  })

  it('every value on the TS lists is a value repair.md defines', () => {
    for (const v of [...REPAIR_ACTORS, ...REPAIR_PATHS, ...REPAIR_TIMINGS, ...REPAIR_VISIBILITIES]) expect(REPAIR_DOC).toContain(`\`${v}\``)
  })

  it('the report detail route reads its own row and answers null on a failed read', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/reports.ts'), 'utf8')
    const start = src.indexOf("app.get('/v1/admin/reports/:id', adminOrApiKey()")
    const route = src.slice(start, src.indexOf('app.', start + 10))
    const at = route.indexOf(".from('report_repair')")
    expect(at).toBeGreaterThan(0)
    expect(route.slice(at, at + 400)).toContain(".eq('report_id', reportId)")
    expect(route).toContain('repair: repairRes.error ? null : (repairRes.data ?? null)')
  })

  it('is never readable by anon', () => {
    expect(MIGRATION).toMatch(/revoke all on public\.report_repair from anon, authenticated;/)
    expect(MIGRATION).not.toMatch(/grant select on public\.report_repair to[^;]*\banon\b/)
    expect(MIGRATION).toMatch(/with \(security_invoker = true\)/)
  })
})

// Console walk r8 (2026-12-11, #1): Timeline "Live, last 30 days 139" (reports.fixed_at) and Judge
// "Bugs repaired 149" (every path, none too) for one app. One rule now gives both their number.
describe('withFixInWindow: "Bugs with a fix, last N days"', () => {
  const now = Date.parse('2026-12-11T00:00:00Z')
  const r = (path: string | null, daysAgo: number | null) => ({ path, repaired_at: daysAgo == null ? null : new Date(now - daysAgo * 86_400_000).toISOString() })
  it('counts a fix path (agent or owner) repaired inside the window, never a dismissal or an open report', () => {
    const rows = [r('agent_fix', 1), r('owner_fix', 29), r('none', 2), r(null, 2), r('agent_fix', 31), r('agent_fix', null)]
    expect(withFixInWindow(rows, 30, now)).toEqual([rows[0], rows[1]])
  })
})
