/**
 * @vitest-environment jsdom
 */

/**
 * Team → Billing: the team's line and its app rows (round-2 review 2026-11-18): "24 / 3,000" and
 * "1% used" drew twice, "Fixes merged 0" (this app) sat beside the team's "Fixes merged 191", and
 * "0 reports · 0 active days" had no scope.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { AppUsageRows } from './AppUsageRows'
import { OWN_KEY_NOTE, diagnosisAllowance } from '../../lib/diagnosisAllowance'
import { TeamUsageLine } from './TeamUsageLine'
import type { BillingProject } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type TeamUsageLineProps = Parameters<typeof TeamUsageLine>[0]

const DAYS = Array.from({ length: 30 }, (_, i) => ({ day: `2026-10-${String(i + 1).padStart(2, '0')}`, reports: 0 }))

function props(over: Partial<TeamUsageLineProps> = {}): TeamUsageLineProps {
  return {
    reports: 0,
    limitReports: null,
    pct: 1,
    periodStart: '2026-11-01T00:00:00Z',
    periodEnd: '2026-12-01T00:00:00Z',
    allowance: null,
    overQuota: false,
    overageRate: null,
    diagnosesUsed: 24,
    diagnosesLimit: 3000,
    noCharge: true,
    ...over,
  }
}

const app = (over: Partial<BillingProject> = {}): BillingProject => ({
  project_id: 'p1', organization_id: 't1', project_name: 'kensaur.us', plan: 'free', subscription: null, customer: null,
  period_start: '2026-11-01T00:00:00Z', usage: { reports: 0, fixes: 0, tokens: 0 }, limit_reports: null, over_quota: false,
  usage_series: { days: DAYS }, ...over,
})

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

async function renderLine(over: Partial<TeamUsageLineProps> = {}) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(TeamUsageLine, props(over))))
  })
  return container.textContent ?? ''
}
async function renderRows(apps: BillingProject[], alerts?: Parameters<typeof AppUsageRows>[0]['alerts']) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(AppUsageRows, { apps, alerts })))
  })
  return container.textContent ?? ''
}

describe('the team line', () => {
  it('free apps on their own AI key past the cap read Own AI key, never paused (ADR 0063)', async () => {
    const at = (ownKey: boolean) => diagnosisAllowance({ used: 340, limit: 300, rateUsd: null, capUsd: null, resetsAt: null, ownKey })
    const over = { noCharge: false, diagnosesUsed: 340, diagnosesLimit: 300, pct: 113, overageRateDiagnoses: null }
    expect(await renderLine({ ...over, allowance: at(false) })).toMatch(/paused/)
    // The banner above the tabs speaks for the open team: not twice.
    expect(await renderLine({ ...over, allowance: at(false), saidAbove: true })).not.toMatch(/paused/)
    const own = await renderLine({ ...over, allowance: at(true) })
    // The team meters draw the count; this line names it to screen readers.
    expect(container.querySelector('section')?.getAttribute('aria-label')).toContain('Own AI key')
    expect(own).not.toMatch(/paused|Limit reached/)
  })

  it('under the team meters it draws no second count and no fixes', async () => {
    const text = await renderLine()
    expect(container.querySelector('[role="progressbar"]')).toBeNull()
    expect(text).not.toContain('/ 3,000')
    expect(text).not.toMatch(/% used/)
    expect(text).not.toMatch(/Fixes merged/)
  })

  it('a team that pays nothing gets no price and no projection; one that pays gets both', async () => {
    const pays = { diagnosesUsed: 1500, periodStart: new Date(Date.now() - 10 * 864e5).toISOString(), periodEnd: new Date(Date.now() + 20 * 864e5).toISOString(), basePriceUsd: 79, overageRateDiagnoses: 0.03, spendCapUsd: 200 }
    expect(await renderLine({ ...pays, noCharge: false })).toMatch(/About \$\d+ this month at this pace/)
    expect(await renderLine(pays)).not.toMatch(/\$|pace|rate/)
  })

  it('a team with no meters (not the open one) gets its count here', async () => {
    expect(await renderLine({ showCount: true })).toContain('24 / 3,000 diagnoses')
  })

  // Billing screen review 2026-12-18: "AI cost $0.0412" and "Classifier tokens" were Mushi Mushi's
  // own cost of running the AI, not anything the customer pays.
  it("shows no AI cost or token count, and points to AI spend for the team's own key", async () => {
    const text = await renderLine({ noCharge: false })
    expect(text).not.toMatch(/AI cost|Classifier tokens|\$0\.0/)
    const link = [...container.querySelectorAll('a')].find((a) => a.textContent === 'AI spend')
    expect(link?.getAttribute('href')).toBe('/team?view=spend')
  })
})

describe('the app rows', () => {
  it('each app has its own row, and an empty one links to SDK health', async () => {
    const text = await renderRows([app(), app({ project_id: 'p2', project_name: 'glot.it' })])
    expect(text).toContain('2 apps')
    expect(text).toContain('Counted reports · last 30 days')
    const rows = [...container.querySelectorAll('[data-testid="billing-app-row"]')]
    expect(rows.map((r) => r.querySelector('p')?.textContent)).toEqual(['kensaur.us', 'glot.it'])
    expect(rows[1]!.querySelector('a')?.getAttribute('href')).toBe('/connect?project=p2#connect-sdk-health')
  })

  // Screens check 2026-12-04, review 2026-12-18: reports are never billed, on any account.
  it('says counted, never billed', async () => {
    const text = await renderRows([app({ usage_series: { days: DAYS.map((d, i) => ({ ...d, reports: i === 29 ? 5 : 0 })) } })])
    expect(text).toContain('5 counted reports')
    expect(text).not.toMatch(/billed/i)
  })

  it('an app its own key keeps going says so while the rest of the team is paused', async () => {
    await renderRows([app({ byok_uncapped: true, diagnoses_usage_pct: 100 }), app({ project_id: 'p2', diagnoses_usage_pct: 100 })])
    const rows = [...container.querySelectorAll('[data-testid="billing-app-row"]')]
    expect(rows[0]!.textContent).toContain(OWN_KEY_NOTE)
    expect(rows[1]!.textContent).not.toContain(OWN_KEY_NOTE)
  })

  it('who may not change the alert address reads it; where none are sent there is no column', async () => {
    const text = await renderRows([app({ alert_email: 'ops@acme.example' }), app({ project_id: 'p2' })], { readOnly: true })
    expect(text).toContain('ops@acme.example')
    expect(text).toContain("App's owner")
    expect(text).toContain("goes to one of these, or the team owner.")
    expect(container.querySelector('input')).toBeNull()
    expect(await renderRows([app()])).not.toContain('Alert email')
  })
})
