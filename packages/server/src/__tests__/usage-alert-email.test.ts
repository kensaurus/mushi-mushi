/**
 * What the usage email says happens after the last diagnosis must be what
 * _shared/quota.ts does: Free and annual plans stop, a monthly paid plan goes
 * on and is charged until its spend cap.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { buildQuotaAlertEmail } from '../../supabase/functions/_shared/usage-alert-email.ts'

const base = {
  consoleUrl: 'https://mushi.kensaur.us',
  projectName: 'Acme',
  diagnosesUsed: 1000,
  diagnosesLimit: 1000,
  pct: 100,
  planName: 'Builder',
  spendCapUsd: 20,
  projectId: 'p_123',
  alertTier: 100 as const,
}

describe('usage alert email', () => {
  it('Free: reports are saved, diagnoses wait, nothing is charged', () => {
    const { text } = buildQuotaAlertEmail({ ...base, planName: 'Free', isFree: true, spendCapUsd: null })
    expect(text).toContain('will not diagnose them until the next month starts')
    expect(text).toContain('Nothing is charged on the free plan.')
    expect(text).not.toMatch(/\bcap\b|is charged\./)
  })

  it('annual, or a plan with no extra rate: stops at the limit and names no cap', () => {
    const { text } = buildQuotaAlertEmail({ ...base, noOverage: true })
    expect(text).toContain('will not diagnose them until the next month starts')
    expect(text).toContain('nothing is charged above your plan price')
    expect(text).not.toContain('$20')
  })

  it('monthly paid: goes on, says each extra one is charged, and where that stops', () => {
    const capped = buildQuotaAlertEmail(base).text
    expect(capped).toContain('each extra diagnosis is charged')
    expect(capped).toContain('stops at your cap of $20 a month')
    // This team is counted over its Stripe period (usageWindow), not the calendar month.
    expect(capped).toContain('until your next billing period starts')
    expect(capped).not.toContain('next month')
    expect(capped).not.toContain('will not diagnose')
    expect(buildQuotaAlertEmail({ ...base, spendCapUsd: null }).text).toContain('You have not set a cap')
  })

  it('a cap of $0: stops at the included amount, and says it is the cap', () => {
    const { text } = buildQuotaAlertEmail({ ...base, spendCapUsd: 0 })
    expect(text).toContain('will not diagnose them until your next billing period starts or you change your cap')
    expect(text).toContain('Your cap for the extra cost is $0')
    expect(text).not.toMatch(/not set a cap|each extra diagnosis is charged/)
  })

  it('the cron decides "stops at the limit" by the same two facts as the gate', () => {
    const src = (p: string) => readFileSync(new URL(`../../supabase/functions/${p}`, import.meta.url), 'utf8')
    expect(src('_shared/quota.ts')).toContain('if (!plan.overage_unit_amount_decimal_diagnoses || !overageBillable) {')
    expect(src('usage-alerts/index.ts')).toContain(
      'const stops = !plan.overage_unit_amount_decimal_diagnoses || !diagnosisOverageBillable(sub)',
    )
  })
})
