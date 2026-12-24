/**
 * The text above Stripe's Pay button (特商法 12条の6): renewal, when the charge happens, how to cancel
 * and from when, the refund rule and the disclosure page, in Japanese and English, within our limit,
 * with the same overage price as the 特定商取引法に基づく表記 page.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

let stripe: typeof import('../../supabase/functions/_shared/stripe.ts')

beforeAll(async () => {
  ;(globalThis as { Deno?: unknown }).Deno ??= { env: { get: () => undefined } }
  stripe = await import('../../supabase/functions/_shared/stripe.ts')
})
afterEach(() => {
  vi.unstubAllGlobals()
})

describe('checkout terms', () => {
  it('says everything the order page must say, in both languages', () => {
    const text = stripe.checkoutTerms('help@example.com')
    for (const part of [
      '自動更新されます',
      '本日と各更新日',
      'Billing → Manage',
      '現在の期間の終わりに終了',
      '返金はありません',
      'https://kensaur.us/mushi-mushi/docs/legal/tokushoho',
      'renews automatically until you cancel',
      'You pay today and on each renewal date',
      'It ends with the current period',
      'No refund for a part period',
      'https://kensaur.us/mushi-mushi/docs/legal/terms',
      'help@example.com',
    ]) {
      expect(text).toContain(part)
    }
    expect(text.length).toBeLessThanOrEqual(1000)
  })

  it('names the same overage price as the disclosure page', () => {
    const page = readFileSync(join(__dirname, '../../../../apps/docs/content/legal/tokushoho.mdx'), 'utf8')
    const price = /1 件あたり ([\d.]+) ドル/.exec(page)![1]
    expect(stripe.checkoutTerms('x')).toContain(`1件${price}ドル`)
    expect(stripe.checkoutTerms('x')).toContain(`$${price} each`)
  })

  it('a self-hosted server without an address sends the buyer to whoever runs it, in both languages', () => {
    const text = stripe.checkoutTerms(null)
    expect(text).toContain('the person who runs this server (このサーバーの管理者)')
    expect(text).not.toContain('@')
    expect(text.length).toBeLessThanOrEqual(1000)
  })

  it('is sent as the text above the Pay button', async () => {
    vi.stubGlobal('Deno', { env: { get: (k: string) => (k === 'SUPPORT_EMAIL' ? 'help@example.test' : undefined) } })
    const calls: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      calls.push(String(init.body))
      return Response.json({ id: 'cs_test', url: 'https://example.com' })
    })
    await stripe.createCheckoutSession(
      { secretKey: 'sk_test_x', successUrl: 'https://example.com/ok', cancelUrl: 'https://example.com/no' } as never,
      { customer: 'cus_x', projectId: 'p', organizationId: 'o', planId: 'builder', lineItems: [{ price: 'price_x', quantity: 1 }] },
    )
    expect(new URLSearchParams(calls[0]).get('custom_text[submit][message]')).toMatch(/自動更新[\s\S]*renews automatically[\s\S]*help@example\.test/)
  })
})

// Paid-trust 2026-12-17: the shared Stripe account shows the company, not the product, unless the
// session carries its own branding. branding_settings needs 2025-09-30.clover on that request only.
describe('checkout identity', () => {
  async function createAndCapture() {
    const calls: Array<{ url: string; body: URLSearchParams; version: string | null }> = []
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      calls.push({
        url: String(url),
        body: new URLSearchParams(String(init.body ?? '')),
        version: new Headers(init.headers).get('Stripe-Version'),
      })
      return Response.json(String(url).includes('status=open') ? { data: [] } : { id: 'cs_test', url: 'https://example.com', created: 1 })
    })
    await stripe.createCheckoutSession(
      { secretKey: 'sk_test_x', successUrl: 'https://example.com/ok', cancelUrl: 'https://example.com/no' } as never,
      { customer: 'cus_x', projectId: 'p', organizationId: 'o', planId: 'indie', lineItems: [{ price: 'price_x', quantity: 1 }] },
    )
    return calls
  }

  it('names Mushi Mushi with its icon on the hosted page', async () => {
    const [create] = await createAndCapture()
    expect(create.url).toMatch(/\/checkout\/sessions$/)
    expect(create.body.get('branding_settings[display_name]')).toBe('Mushi Mushi')
    expect(create.body.get('branding_settings[icon][type]')).toBe('url')
    expect(create.body.get('branding_settings[icon][url]')).toBe('https://kensaur.us/mushi-mushi/docs/icon-512.png')
  })

  it('sends the create on clover, keeps classic billing mode, and leaves other calls on the pinned version', async () => {
    const calls = await createAndCapture()
    expect(calls[0].version).toBe('2025-09-30.clover')
    // Clover would default new subscriptions to flexible; this change is branding only.
    expect(calls[0].body.get('subscription_data[billing_mode][type]')).toBe('classic')
    expect(calls.slice(1).length).toBeGreaterThan(0)
    for (const other of calls.slice(1)) expect(other.version).toBe('2025-08-27.basil')
  })
})
