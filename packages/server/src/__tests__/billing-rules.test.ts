import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  blocksNewCheckout,
  customerPaymentMethodChanged,
  isSalesLedPlan,
  meterDayDisposition,
  retiredPlanCheckoutError,
  salesLedCheckoutError,
  salesLedStep,
  tierFromBasePrice,
} from '../../supabase/functions/_shared/billing-rules.ts'

describe('isSalesLedPlan', () => {
  it('refuses Enterprise checkout even if its row says self-serve', () => {
    expect(isSalesLedPlan({ id: 'enterprise', is_self_serve: true })).toBe(true)
    expect(isSalesLedPlan({ id: 'enterprise', is_self_serve: false })).toBe(true)
  })
  it('keeps Indie and Pro self-serve', () => {
    expect(isSalesLedPlan({ id: 'indie', is_self_serve: true })).toBe(false)
    expect(isSalesLedPlan({ id: 'pro', is_self_serve: true })).toBe(false)
  })
  it('honours is_self_serve = false on any other plan', () => {
    expect(isSalesLedPlan({ id: 'pro', is_self_serve: false })).toBe(true)
  })
})

// Paid-trust 2026-12-17: a direct POST with plan_id=starter opened a Starter checkout.
describe('retiredPlanCheckoutError', () => {
  it('refuses a retired plan by name and points to the plans still sold', () => {
    const err = retiredPlanCheckoutError({ active: false, display_name: 'Starter' })
    expect(err?.code).toBe('PLAN_RETIRED')
    expect(err?.message).toContain('Starter plan is no longer sold')
    expect(err?.message).toContain('Builder or Studio')
  })
  it('lets the plans still sold through', () => {
    expect(retiredPlanCheckoutError({ active: true, display_name: 'Builder' })).toBeNull()
    expect(retiredPlanCheckoutError({ active: true, display_name: 'Studio' })).toBeNull()
  })
  it('is checked in the checkout route before Stripe is called', () => {
    const src = readFileSync(resolve(__dirname, '../../supabase/functions/api/routes/admin-ops.ts'), 'utf8')
    const checkout = src.slice(src.indexOf("app.post('/v1/admin/billing/checkout'"), src.indexOf("app.post('/v1/admin/billing/portal'"))
    const guard = checkout.indexOf('retiredPlanCheckoutError(plan)')
    expect(guard).toBeGreaterThan(checkout.indexOf('await getPlan(planId)'))
    expect(guard).toBeLessThan(checkout.indexOf('stripeFromEnv()'))
    expect(guard).toBeLessThan(checkout.indexOf('createCheckoutSession('))
  })
})

describe('salesLedCheckoutError', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })
  const server = (env: Record<string, string>) => vi.stubGlobal('Deno', { env: { get: (k: string) => env[k] } })

  it('a self-hosted server without an address sends people to whoever runs it', () => {
    server({ MUSHI_INSTANCE_MODE: 'self-hosted' })
    const err = salesLedCheckoutError('Enterprise')
    expect(err.message).toBe('Enterprise is not bought online. Ask the person who runs this server.')
    expect(err.contact).toBe('https://github.com/kensaurus/mushi-mushi/discussions')
    expect(salesLedStep()).toBe('not bought online: ask the person who runs this server')
  })

  it('names the plan and gives the address to write to', () => {
    server({ SUPPORT_EMAIL: 'help@example.test' })
    const err = salesLedCheckoutError('Enterprise')
    expect(err.code).toBe('PLAN_SALES_LED')
    expect(err.message).toContain('Enterprise')
    expect(err.message).toContain('Email help@example.test')
    expect(err.contact).toBe('mailto:help@example.test?subject=Mushi%20Mushi%20Enterprise%20inquiry')
  })
})

describe('blocksNewCheckout', () => {
  it('blocks every status that still bills or can start billing', () => {
    for (const s of ['active', 'trialing', 'past_due', 'unpaid', 'incomplete', 'paused']) {
      expect(blocksNewCheckout(s)).toBe(true)
    }
  })
  it('allows a new checkout after a terminal status or with no subscription', () => {
    for (const s of ['canceled', 'incomplete_expired', null, undefined, '']) {
      expect(blocksNewCheckout(s)).toBe(false)
    }
  })
})

describe('meterDayDisposition', () => {
  const now = Date.parse('2026-10-09T09:00:00Z')

  it('waits on the current UTC day (its 23:59:59 stamp would be future-dated)', () => {
    expect(meterDayDisposition('2026-10-09', now)).toBe('wait')
  })
  it('pushes a completed day', () => {
    expect(meterDayDisposition('2026-10-08', now)).toBe('push')
    expect(meterDayDisposition('2026-09-05', now)).toBe('push')
  })
  it('expires days outside Stripe’s 35-day window', () => {
    expect(meterDayDisposition('2026-09-03', now)).toBe('expired')
    expect(meterDayDisposition('2026-08-10', now)).toBe('expired')
  })
  it('treats an unparseable day as expired rather than pushing it', () => {
    expect(meterDayDisposition('not-a-date', now)).toBe('expired')
  })
})

describe('tierFromBasePrice', () => {
  const base = (tier: string) => ({ price: { metadata: { kind: 'base', project: 'mushi-mushi', tier } } })
  const overage = { price: { metadata: { kind: 'overage', project: 'mushi-mushi', tier: 'indie' } } }

  it('reads the tier from the base price, wherever it sits in the items', () => {
    expect(tierFromBasePrice([overage, base('pro')])).toBe('pro')
  })
  it('ignores overage prices and other products on the shared account', () => {
    expect(tierFromBasePrice([overage])).toBeNull()
    expect(tierFromBasePrice([{ price: { metadata: { kind: 'base', project: 'yen-yen', tier: 'pro' } } }])).toBeNull()
    expect(tierFromBasePrice([{ price: null }, {}])).toBeNull()
  })
})

describe('customerPaymentMethodChanged', () => {
  it('is true only when the default payment method changed', () => {
    expect(customerPaymentMethodChanged({ invoice_settings: { default_payment_method: null } })).toBe(true)
  })
  it('ignores address and name updates that Checkout makes', () => {
    expect(customerPaymentMethodChanged({ address: null, name: null })).toBe(false)
    expect(customerPaymentMethodChanged({ invoice_settings: { footer: null } })).toBe(false)
    expect(customerPaymentMethodChanged(undefined)).toBe(false)
  })
})
