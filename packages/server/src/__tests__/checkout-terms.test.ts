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

  it('is sent as the text above the Pay button', async () => {
    const calls: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
      calls.push(String(init.body))
      return Response.json({ id: 'cs_test', url: 'https://example.com' })
    })
    await stripe.createCheckoutSession(
      { secretKey: 'sk_test_x', successUrl: 'https://example.com/ok', cancelUrl: 'https://example.com/no' } as never,
      { customer: 'cus_x', projectId: 'p', organizationId: 'o', planId: 'builder', lineItems: [{ price: 'price_x', quantity: 1 }] },
    )
    expect(new URLSearchParams(calls[0]).get('custom_text[submit][message]')).toMatch(/自動更新[\s\S]*renews automatically[\s\S]*@/)
  })
})
