/**
 * Price parity (paid-trust 2026-12-17): the public pricing rows (PRICING_TIERS), the estimator's
 * TIERS and the plan catalog the migrations write must state the same prices and limits. A
 * mismatch is a false price on a paid screen (Apple App Review 2.3.1(a), Google Play's
 * subscriptions policy), so it fails here instead of shipping.
 *
 * The catalog side replays every `UPDATE public.pricing_plans SET col = <number|NULL> ...
 * WHERE id = '<id>'` in the server migrations, in file order. Since 20261028180000 each plan
 * row's prices and limits are written that way. Live rows can still drift from the files; this
 * test checks the repo, not the live database.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PRICING_TAX_NOTE, PRICING_TIERS } from './public-copy'
import { LANDING_PRICING_STRIP } from './landing-copy'
import { landingCopy } from './landing-copy-ja'
import { TIERS, annualTotalUsd, displayBaseUsd } from './pricing-estimator'

const MIGRATIONS = join(dirname(fileURLToPath(import.meta.url)), '../../../packages/server/supabase/migrations')

type Row = Record<string, number | null>

function catalogFromMigrations(): Record<string, Row> {
  const rows: Record<string, Row> = {}
  const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith('.sql')).sort()
  for (const file of files) {
    const sql = readFileSync(join(MIGRATIONS, file), 'utf8').replace(/--[^\n]*/g, '')
    const updates = sql.matchAll(/update\s+public\.pricing_plans\s+set\s+([^;]*?)\s+where\s+id\s*=\s*'([a-z_]+)'\s*;/gi)
    for (const [, setList, id] of updates) {
      const row = (rows[id] ??= {})
      for (const [, col, value] of setList.matchAll(/(\w+)\s*=\s*(-?\d+(?:\.\d+)?|null)\s*(?:,|$)/gi)) {
        row[col] = value.toLowerCase() === 'null' ? null : Number(value)
      }
    }
  }
  return rows
}

const catalog = catalogFromMigrations()
const num = (s: string | undefined) => Number(String(s).replace(/[^\d.]/g, ''))
/** The public rows call Free `free`; the catalog and the estimator call it `free_cloud`. */
const publicRow = (catalogId: string) =>
  PRICING_TIERS.find((t) => t.id === (catalogId === 'free_cloud' ? 'free' : catalogId))!

describe('price parity: estimator TIERS = plan catalog in migrations', () => {
  for (const tier of TIERS) {
    it(`${tier.name} (${tier.id})`, () => {
      const row = catalog[tier.id]
      expect(row, `no migration UPDATE for ${tier.id}`).toBeDefined()
      expect(tier.baseUsd).toBe(row.monthly_price_usd)
      expect(tier.included).toBe(row.included_diagnoses_per_month)
      expect(tier.overageUsd).toBe(row.overage_unit_amount_decimal_diagnoses ?? null)
      expect(tier.apps).toBe(row.max_projects)
    })
  }
})

describe('price parity: public PRICING_TIERS = estimator and catalog', () => {
  for (const tier of TIERS) {
    it(`${tier.name} (${tier.id})`, () => {
      const pub = publicRow(tier.id)
      const row = catalog[tier.id]
      expect(pub.name).toBe(tier.name)
      expect(num(pub.monthly)).toBe(tier.baseUsd)
      expect(num(pub.apps)).toBe(row.max_projects)
      expect(num(pub.diagnoses)).toBe(row.included_diagnoses_per_month)
      expect(num(pub.retention)).toBe(row.retention_days)
      expect(num(pub.seats)).toBe(row.seat_limit)
      if (tier.baseUsd > 0) {
        // "$290 / yr ($24.17/mo)": the billed amount first, then the per-month figure.
        const [billed, perMonth] = [...(pub.annual ?? '').matchAll(/\$([\d,.]+)/g)].map((m) => num(m[1]))
        expect(billed).toBe(annualTotalUsd(tier))
        expect(perMonth).toBeCloseTo(displayBaseUsd(tier, true), 2)
      }
    })
  }

  // The Stripe prices are tax-exclusive with automatic tax, so every price display says so.
  it('says tax is added where it applies, in English and Japanese, and claims no popularity', () => {
    expect(PRICING_TAX_NOTE).toMatch(/plus tax where it applies/)
    expect(LANDING_PRICING_STRIP.priceNote).toMatch(/plus tax where it applies/)
    expect(landingCopy('ja').LANDING_PRICING_STRIP.priceNote).toMatch(/税金/)
    const docs = join(dirname(fileURLToPath(import.meta.url)), '..', 'components')
    for (const f of ['PricingEstimator.tsx', 'PricingTiersTable.tsx', 'landing/PricingStrip.tsx']) {
      expect(readFileSync(join(docs, f), 'utf8'), f).not.toMatch(/popular/i)
    }
  })

  it('Enterprise starts at the catalog price', () => {
    expect(num(publicRow('enterprise').monthly)).toBe(catalog.enterprise.monthly_price_usd)
  })
})
