import { describe, expect, it } from 'vitest'
import { vendorCheckFrame, vendorCheckLines } from './vendorCheck'
import { upgradeHintText } from '../../lib/billingView'
import type { ReconcileRow } from './types'

const row = (over: Partial<ReconcileRow>): ReconcileRow => ({
  connector_instance_id: 'i1',
  provider: 'openai',
  day: '2026-11-24',
  status: 'ok',
  vendor_usd: 2,
  ledger_usd: 2.02,
  ledger_unpriced_calls: 0,
  gap_usd: 0.02,
  gap_pct: 1,
  detail: {},
  updated_at: '2026-11-25T03:40:00Z',
  ...over,
})

describe('vendorCheckLines', () => {
  it('says a provider without an admin key is not checked', () => {
    const lines = vendorCheckLines({ providers: [{ provider: 'anthropic', connected: false, hasAdminKey: false }], rows: [] })
    expect(lines).toEqual([{ provider: 'anthropic', status: 'idle', text: 'Anthropic: not checked, no admin key.' }])
  })

  it('shows the latest day billed against recorded, with the gap and unpriced calls', () => {
    const lines = vendorCheckLines({
      providers: [{ provider: 'openai', connected: true, hasAdminKey: true }],
      rows: [row({ status: 'gap', ledger_usd: 1.5, vendor_usd: 2, gap_pct: -25, ledger_unpriced_calls: 3 })],
    })
    expect(lines[0]!.status).toBe('failed')
    expect(lines[0]!.text).toMatch(/OpenAI 2026-11-24: billed .*2.*recorded .*1\.5.*\(-25\.0%\), 3 unpriced\./)
  })

  it('explains a skipped day in words', () => {
    const lines = vendorCheckLines({
      providers: [{ provider: 'openai', connected: true, hasAdminKey: true }],
      rows: [row({ status: 'skipped', detail: { reason: 'nothing_bound' } })],
    })
    expect(lines[0]!.text).toBe('OpenAI 2026-11-24: not checked, no app is bound to a provider project or workspace.')
  })
})

describe('upgradeHintText', () => {
  it('is built from the plan row, not a literal', () => {
    expect(upgradeHintText({
      display_name: 'Builder',
      monthly_price_usd: 29,
      included_diagnoses_per_month: 1000,
      retention_days: 90,
      feature_flags: { audit_log: true, email_support: true },
    })).toBe('Get 1,000 diagnoses a month, 90 days of history and email support on')
    expect(upgradeHintText({ display_name: 'X', monthly_price_usd: 5, retention_days: 30, feature_flags: {} })).toBe('Get 30 days of history on')
  })
})

// Screens check 2026-12-04: "Checked against the provider's bill … Checked daily" with no admin key added.
describe('vendorCheckFrame', () => {
  it('says the bill is not checked yet until a key is added', () => {
    const f = vendorCheckFrame({ providers: [{ provider: 'openai', connected: false, hasAdminKey: false }], rows: [] })
    expect(f.title).toBe("Not checked against the provider's bill yet")
    expect(f.note).not.toMatch(/Checked daily/)
  })
  it('names the last day compared once a key is in', () => {
    const f = vendorCheckFrame({ providers: [{ provider: 'openai', connected: true, hasAdminKey: true }], rows: [row({ day: '2026-11-24' }), row({ day: '2026-11-25' })] })
    expect(f).toEqual({ title: "Checked against the provider's bill", note: 'Checked daily, last on 2026-11-25. With Alarms turned on, a difference above 3% raises an alert there.' })
    expect(vendorCheckFrame({ providers: [{ provider: 'openai', connected: true, hasAdminKey: true }], rows: [] }).note).toMatch(/first check tomorrow/)
  })
})
