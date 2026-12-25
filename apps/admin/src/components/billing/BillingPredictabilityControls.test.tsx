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

import { SpendCapControl } from './BillingPredictabilityControls'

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

function show(props: Partial<Parameters<typeof SpendCapControl>[0]>) {
  act(() => {
    root.render(
      createElement(SpendCapControl, {
        projectId: 'p1',
        isSubscribed: true,
        spendCapUsd: null,
        planDefaultCapUsd: 50,
        ...props,
      }),
    )
  })
  return host.textContent ?? ''
}

describe('spend cap', () => {
  it('a paid monthly plan can set its cap', () => {
    const text = show({})
    expect(text).toContain('Spend cap')
    // One word for one thing (2026-12-24): the tile, the heading and the field said cap, limit and cap.
    expect(text).not.toMatch(/limit/i)
    expect(text).toContain('Plan default: $50 a month.')
    expect(text).toContain('Monthly spend cap (USD)')
    expect(host.querySelector('input[type="number"]')).not.toBeNull()
    expect(text).not.toMatch(/Predictability/)
  })

  it('a plan that is not in the plan list names no default', () => {
    const text = show({ planDefaultCapUsd: null, spendCapUsd: 75 })
    expect(text).toContain("Leave blank for the plan's own cap.")
    expect(text).not.toMatch(/Plan default:|no extra charges/)
  })

  it('Free has no cap to set: it is never charged for extra use', () => {
    const text = show({ isSubscribed: false, planDefaultCapUsd: null })
    expect(text).not.toContain('Monthly spend cap')
    expect(text).toMatch(/never charged/)
  })

  it('an annual plan has no cap to set either', () => {
    const text = show({ noOverage: true })
    expect(text).not.toContain('Monthly spend cap')
    expect(text).toMatch(/Annual plans/)
  })

  it('somebody who may not change it reads the cap, with no field and no button', () => {
    const text = show({ readOnly: true, spendCapUsd: 120 })
    expect(text).toContain('Monthly spend cap (USD): $120')
    expect(host.querySelector('input, button')).toBeNull()
  })
})
