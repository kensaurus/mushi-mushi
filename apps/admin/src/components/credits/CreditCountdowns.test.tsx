/**
 * @vitest-environment jsdom
 */

/**
 * Spend credits told the owner "Turn it on so the credits fix bugs" about a
 * Cursor key another member owns, while the switch for it was greyed out
 * with "An owner or admin of this key can change it." (2026-10-28).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreditCountdowns } from './CreditCountdowns'
import type { SpendDownKeyStatus } from '../settings/spendDown'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn() }))

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

const NOW = new Date('2026-10-28T00:00:00Z')

const KEY: SpendDownKeyStatus = {
  id: 'k1',
  label: 'spare-key',
  keyHint: 'crsr_a4c…ea3d',
  scope: 'universal',
  ownedByMe: false,
  status: 'active',
  enabled: false,
  creditsExpireAt: '2026-10-31T23:59:00Z',
  model: null,
  dailyLimit: 100,
  windowDays: 14,
  state: 'off',
  startsAt: null,
  dispatchedToday: 0,
  remainingToday: 0,
  projects: [{ id: 'p1', name: 'mushi-mushi' }],
  lastRunAt: null,
  lastSummary: null,
} as SpendDownKeyStatus

async function render(key: SpendDownKeyStatus) {
  await act(async () => {
    root.render(
      createElement(MemoryRouter, null, createElement(CreditCountdowns, { keys: [key], balance: null, canManageOrg: true, now: NOW, onChanged: vi.fn() })),
    )
  })
  return container.textContent ?? ''
}

describe('CreditCountdowns', () => {
  it('does not ask someone to turn on a key only its owner can change', async () => {
    const text = await render(KEY)
    expect(text).toContain('spend-down is off.')
    expect(text).not.toContain('Turn it on')
    expect(text).toContain('Only the person who added it can turn spend-down on or change the date.')
  })

  it('asks the owner to turn it on', async () => {
    const text = await render({ ...KEY, ownedByMe: true })
    expect(text).toContain('Turn it on so the credits fix bugs.')
  })
})

// Fresh-eyes 2026-11-18: an expired key led with "0 days", an empty bar and
// "0 of 100 fixes sent today".
describe('CreditCountdowns expired key', () => {
  it('says Credits ended with a hatched bar, after the live keys', async () => {
    const expired = { ...KEY, id: 'old', label: 'old-key', creditsExpireAt: '2026-10-27T00:00:00Z' } as SpendDownKeyStatus
    const live = { ...KEY, id: 'live', label: 'live-key' } as SpendDownKeyStatus
    await act(async () => {
      root.render(
        createElement(MemoryRouter, null, createElement(CreditCountdowns, { keys: [expired, live], balance: null, canManageOrg: true, now: NOW, onChanged: vi.fn() })),
      )
    })
    const cards = Array.from(container.querySelectorAll('[aria-label="Credits by expiry date"] > li'))
    expect(cards.length).toBe(2)
    expect(cards[0].textContent).toContain('live-key')
    const old = cards[1].querySelector('[data-testid="credit-countdown-expired"]')!
    expect(old.textContent).toContain('Credits ended')
    // Live walk 2026-12-01: "Expired" here while Integrations said Cursor "Working".
    expect(container.querySelector('[data-testid="cursor-credits-ended-note"]')?.textContent).toBe(
      'The free credits on 1 old Cursor key ended. The current key works, so fixes still run.',
    )
    expect(old.textContent).not.toContain('fixes sent today')
    expect(old.querySelector('.ci-nodata')).not.toBeNull()
    expect(old.querySelector('[role="meter"]')).toBeNull()
  })

  // Scorecard 2026-12-02: "Every key with an expiry date is being spent … expires in 0 days" over
  // two "Credits ended" cards.
  it('never says ended credits are being spent', async () => {
    const ended: SpendDownKeyStatus = { ...KEY, enabled: true, state: 'expired', creditsExpireAt: '2026-10-27T00:00:00Z' }
    const text = await render(ended)
    expect(text).not.toMatch(/Every key .* is being spent/)
    expect(text).toContain('have ended, so nothing is being spent')
  })
})
