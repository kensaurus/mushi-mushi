/**
 * FILE: promise-health-vitals.test.ts
 * PURPOSE: N2's visit vitals are held to web.dev's "good" line at the 75th percentile (console review
 *          2026-12-18: the label said "Good is 2.5 s" while a 4.0 s row read "Measured, no target").
 *          Under VISIT_MIN_MEASURED measured visits the value is shown, never judged. The console's
 *          words read the same bars (apps/admin/src/lib/vitalTargets.ts).
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { buildPromiseHealth, VISIT_MIN_MEASURED, VISIT_VITAL_GOOD } from '../../supabase/functions/_shared/promise-health.ts'

const NOW = new Date('2026-12-19T00:00:00Z')
const vitals = (lcp: number[], inp: number[] = [], cls: number[] = []) => ({
  visitVitals: { lcp, inp, cls, windowDays: 7, lastAt: '2026-12-18T12:00:00Z', sessions: lcp.length, measured: lcp.length },
})
const n2 = (lcp: number[]) =>
  buildPromiseHealth(vitals(lcp) as never, NOW).promises.find((p) => p.promise === 'N2')!.metrics.find((m) => m.id === 'visit_lcp_p75')!

describe('N2 visit vitals against their good line', () => {
  it('a slow p75 on enough visits needs you', () => {
    const m = n2(Array.from({ length: 24 }, (_, i) => (i < 12 ? 2000 : 4500)))
    expect(m.value).toBeGreaterThan(VISIT_VITAL_GOOD.visit_lcp_p75)
    expect(m).toMatchObject({ state: 'needs_you' })
  })

  it('a fast p75 on enough visits is OK', () => {
    expect(n2(Array.from({ length: 24 }, () => 1800))).toMatchObject({ state: 'ok', value: 1800 })
  })

  it('too few visits: the number is shown, never judged', () => {
    const m = n2(Array.from({ length: VISIT_MIN_MEASURED - 1 }, () => 6000))
    expect(m).toMatchObject({ value: 6000, state: 'not_checked', notMeasuredReason: 'too_few' })
  })

  it("the console's words use the same bars", () => {
    const admin = readFileSync(join(__dirname, '../../../../apps/admin/src/lib/vitalTargets.ts'), 'utf8')
    for (const [id, bar] of Object.entries(VISIT_VITAL_GOOD)) expect(admin, id).toMatch(new RegExp(`${id}: ${String(bar).replace('.', '\\.')},`))
  })
})
