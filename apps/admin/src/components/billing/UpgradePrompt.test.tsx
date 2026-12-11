/**
 * @vitest-environment jsdom
 */

/**
 * A Studio plan's upgrade lock said "Locked on your current plan" and
 * "You're on Studio" and never named the plan that includes the feature
 * (Team → Compliance and Single sign-on, report 67aa9a06).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/track', () => ({ trackSelf: vi.fn(), trackAdHoc: vi.fn() }))

import { UpgradePrompt } from './UpgradePrompt'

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

function render(flag: 'sso' | 'soc2') {
  act(() => {
    root.render(
      createElement(MemoryRouter, null, createElement(UpgradePrompt, { flag, currentPlan: 'Studio' })),
    )
  })
}

describe('UpgradePrompt names the plan that includes the feature', () => {
  it('says Enterprise includes Single Sign-On when the current plan is Studio', () => {
    render('sso')
    expect(host.textContent).toContain('Locked on your current plan')
    expect(host.textContent).toContain("You're on")
    expect(host.textContent).toContain('Studio')
    expect(host.textContent).toContain('Enterprise includes Single Sign-On')
  })

  it('says Enterprise includes SOC 2 controls on the compliance lock', () => {
    render('soc2')
    expect(host.textContent).toContain("You're on")
    expect(host.textContent).toContain('Studio')
    expect(host.textContent).toContain('Enterprise includes SOC 2 controls')
  })
})

// Screens check f27bd011: /inventory's lock never said which plan unlocks User stories.
describe('UpgradePrompt with the plan that unlocks it', () => {
  it('heads the lock with "Needs <plan> or higher" from the plan it is given', () => {
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(UpgradePrompt, {
            flag: 'inventory_v2',
            currentPlan: 'Builder',
            upgradeTo: { id: 'pro', display_name: 'Studio', monthly_price_usd: 79, is_self_serve: true },
          }),
        ),
      )
    })
    expect(host.querySelector('[data-testid="upgrade-prompt-needs"]')?.textContent).toBe('Needs Studio or higher')
    expect(host.textContent).not.toContain('Locked on your current plan')
  })
})
