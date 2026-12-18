/**
 * @vitest-environment jsdom
 */

/**
 * Billing screen review 2026-12-18: Free was shown a disabled spend-cap field ("Upgrade to a paid
 * plan to set a custom spend cap") although it is never charged for extra use, and the section was
 * titled "Predictability controls". A cap is offered only where extra use is billed.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('../ConfigHelp', () => ({ ConfigHelp: () => null }))

import { BillingPredictabilityControls } from './BillingPredictabilityControls'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function show(props: Partial<Parameters<typeof BillingPredictabilityControls>[0]>) {
  act(() => {
    root.render(
      createElement(BillingPredictabilityControls, {
        projectId: 'p1',
        isSubscribed: true,
        spendCapUsd: null,
        planDefaultCapUsd: 50,
        alertEmail: null,
        ...props,
      }),
    )
  })
  return host.textContent ?? ''
}

describe('spend limit and alerts', () => {
  it('a paid monthly plan can set its cap and its alert email', () => {
    const text = show({})
    expect(text).toContain('Spend limit and usage alerts')
    expect(text).toContain('Monthly spend cap (USD)')
    expect(text).toContain('Usage alert email')
    expect(text).not.toMatch(/Predictability/)
  })

  it('Free sets only where alerts go: it is never charged for extra use', () => {
    const text = show({ isSubscribed: false, planDefaultCapUsd: null })
    expect(text).not.toContain('Monthly spend cap')
    expect(text).toContain('Usage alert email')
    expect(text).toMatch(/never charged/)
  })

  it('an annual plan has no cap to set either', () => {
    const text = show({ noOverage: true })
    expect(text).not.toContain('Monthly spend cap')
    expect(text).toMatch(/Annual plans/)
  })
})
