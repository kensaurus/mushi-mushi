/**
 * @vitest-environment jsdom
 */

/**
 * Team → Billing app card (round-2 review 2026-11-18): "24 / 3,000" and
 * "1% used" drew twice, "Fixes merged 0" (this app) sat beside the team's
 * "Fixes merged 191", and "0 reports · 0 active days" had no scope.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { BillingUsageBar, type BillingUsageBarProps } from './BillingUsageBar'

const DAYS = Array.from({ length: 30 }, (_, i) => ({ day: `2026-10-${String(i + 1).padStart(2, '0')}`, reports: 0 }))

function props(over: Partial<BillingUsageBarProps> = {}): BillingUsageBarProps {
  return {
    usage: { reports: 0, fixes: 28, fixesSucceeded: 0, tokens: 0 },
    limitReports: null,
    pct: 1,
    periodStart: '2026-11-01T00:00:00Z',
    periodEnd: '2026-12-01T00:00:00Z',
    overQuota: false,
    overageRate: null,
    tierId: 'pro',
    usageSeries: { days: DAYS },
    diagnosesUsed: 24,
    diagnosesLimit: 3000,
    complimentary: true,
    appName: 'kensaur.us',
    projectId: 'p1',
    ...over,
  }
}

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

async function renderBar(over: Partial<BillingUsageBarProps> = {}) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(BillingUsageBar, props(over))))
  })
  return container.textContent ?? ''
}

describe('BillingUsageBar', () => {
  it('a free app on its own AI key past the cap reads Own AI key, never paused (ADR 0063)', async () => {
    const over = { tierId: 'free_cloud', diagnosesUsed: 340, diagnosesLimit: 300, pct: 113, overQuota: false, overageRateDiagnoses: null }
    const paused = await renderBar(over)
    expect(paused).toMatch(/paused/)
    const own = await renderBar({ ...over, byokUncapped: true })
    // The team meters draw the chip; this card names it to screen readers.
    expect(container.querySelector('section')?.getAttribute('aria-label')).toContain('Own AI key')
    expect(own).not.toMatch(/paused|Limit reached/)
  })

  it('with the team meters shown, draws no second quota meter or fixes count', async () => {
    const text = await renderBar()
    expect(container.querySelector('[role="progressbar"]')).toBeNull()
    expect(text).not.toContain('/ 3,000')
    expect(text).not.toMatch(/% used/)
    expect(text).not.toMatch(/Fixes merged/)
  })

  it('scopes the 30-day line to the app and links an empty app to SDK health', async () => {
    // The fixture is a no-charge account: its reports are "counted", never "billed" (changed 2026-12-04).
    const text = await renderBar()
    expect(text).toContain('Counted reports from kensaur.us · last 30 days')
    const link = [...container.querySelectorAll('a')].find((a) => a.textContent === 'Check SDK health')
    expect(link?.getAttribute('href')).toBe('/connect?project=p1#connect-sdk-health')
  })

  // Billing screen review 2026-12-18: "AI cost $0.0412" and "Classifier tokens" were Mushi Mushi's
  // own cost of running the AI, not anything the customer pays.
  it("shows no AI cost or token count, and points to AI spend for the team's own key", async () => {
    const text = await renderBar({ complimentary: false })
    expect(text).not.toMatch(/AI cost|Classifier tokens|\$0\.0/)
    const link = [...container.querySelectorAll('a')].find((a) => a.textContent === 'AI spend')
    expect(link?.getAttribute('href')).toBe('/team?view=spend')
  })

  // Screens check 2026-12-04, review 2026-12-18: reports are never billed, on any account.
  it('says counted, never billed, on every account', async () => {
    const days = DAYS.map((d, i) => ({ ...d, reports: i === 29 ? 5 : 0 }))
    for (const complimentary of [true, false]) {
      const text = await renderBar({ usageSeries: { days }, complimentary })
      expect(text).toContain('Counted reports from kensaur.us')
      expect(text).toContain('5 counted reports')
      expect(text).not.toMatch(/billed/i)
    }
  })
})
