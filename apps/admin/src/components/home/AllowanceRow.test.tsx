/**
 * @vitest-environment jsdom
 *
 * Lead, 2026-12-25: somebody who keeps "All apps" on their phone never saw that new bugs get no
 * diagnosis. The figures below go through the real rule (lib/diagnosisAllowance.ts).
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const m = vi.hoisted(() => ({ org: 'team-a' as string | null, role: 'owner' as string | null, projects: null as unknown }))
vi.mock('../OrgSwitcher', () => ({ useActiveOrgId: () => m.org }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string) => ({
    data: path === '/v1/org' ? { organizations: m.role ? [{ id: 'team-a', role: m.role }] : [] } : m.projects ? { projects: m.projects } : null,
  }),
}))

import { AllowanceRow } from './AllowanceRow'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const app = (org: string, used: number, over: object = {}) => ({
  project_id: `${org}-1`, organization_id: org, project_name: 'Tally', plan: 'free', subscription: null, billing_mode: 'stripe', period_start: '2026-12-01T00:00:00Z',
  tier: { id: 'free_cloud', display_name: 'Free', monthly_price_usd: 0, overage_unit_amount_decimal_diagnoses: null },
  diagnoses_used: used, limit_diagnoses: 300, usage: { reports: 0, fixes: 0, tokens: 0 }, limit_reports: null, over_quota: false, ...over,
})
let host: HTMLDivElement
let root: Root
const row = (projects: unknown, projectId?: string) => {
  m.projects = projects
  act(() => root.render(<MemoryRouter><AllowanceRow projectId={projectId} /></MemoryRouter>))
  return host.querySelector<HTMLAnchorElement>('[data-testid="home-allowance"]')
}
beforeEach(() => {
  Object.assign(m, { org: 'team-a', role: 'owner', projects: null })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it('stays away with room left, and before the answer is here', () => {
  expect(row(null)).toBeNull()
  expect(row([app('team-a', 239)])).toBeNull()
})

it('near: one line, and the way to Billing', () => {
  const near = row([app('team-a', 252)])!
  expect([near.textContent, near.dataset.tone, near.getAttribute('href')]).toEqual([expect.stringContaining('Approaching the monthly allowance: 84% used'), 'warn', '/billing'])
  expect(near.textContent).not.toContain('left this period')
})

it('reached: says that new bugs get no diagnosis, and names no button that is not here', () => {
  const stopped = row([app('team-a', 300)])!
  expect(stopped.dataset.tone).toBe('danger')
  expect(stopped.textContent).toContain('New diagnoses are paused until the quota resets. Reports are still captured.')
  expect(stopped.textContent).not.toContain('Upgrade team')
})

it('reached on a free team whose apps all have their own AI key: nothing stops, so nothing is said', () => {
  expect(row([app('team-a', 300, { byok_uncapped: true })])).toBeNull()
})

it('is about the open team only, and not for a guest', () => {
  expect(row([app('team-b', 300), app('team-a', 10)])).toBeNull()
  m.role = 'guest'
  expect(row([app('team-a', 300)])).toBeNull()
  m.role = 'viewer'
  expect(row([app('team-a', 300)])).not.toBeNull()
})

it("on one app's Home: about the team that owns the app, whichever team is open", () => {
  m.org = 'team-b'
  expect(row([app('team-b', 10), app('team-a', 300)], 'team-a-1')?.textContent).toContain('Diagnosis quota reached')
  expect(row([app('team-b', 300), app('team-a', 10)], 'team-a-1')).toBeNull()
  // An app of a team this person is not on, one they are a guest of, and an app that is not in the answer.
  expect(row([app('team-b', 300)], 'team-b-1')).toBeNull()
  expect(row([app('team-a', 300)], 'gone')).toBeNull()
  m.role = 'guest'
  expect(row([app('team-a', 300)], 'team-a-1')).toBeNull()
})

it("on the Home of an app with its own AI key: silent, while the team's other app is told", () => {
  const apps = [app('team-a', 300, { byok_uncapped: true }), app('team-a', 300, { project_id: 'team-a-2' })]
  expect(row(apps, 'team-a-1')).toBeNull()
  expect(row(apps, 'team-a-2')).not.toBeNull()
  expect(row(apps)).not.toBeNull()
})

it('past the allowance but billed: orange, with the price, because nothing stops', () => {
  const billed = row([
    app('team-a', 310, {
      subscription: { status: 'active', plan_id: 'builder', billing_interval: 'month', overage_subscription_item_id: 'si_1' },
      tier: { id: 'builder', display_name: 'Builder', monthly_price_usd: 19, overage_unit_amount_decimal_diagnoses: 0.05 },
    }),
  ], 'team-a-1')!
  expect(billed.dataset.tone).toBe('warn')
  expect(billed.textContent).toContain('New diagnoses go on at $0.05 each')
})

// `pricing_plans.included_reports_per_month` is empty on our plans; an own server's operator can fill it.
it('a report limit set on an own server: said before the diagnoses when reports are refused', () => {
  const reports = (n: number, over: object = {}) => app('team-a', 300, { limit_reports: 100, usage: { reports: n, fixes: 0, tokens: 0 }, ...over })
  const refused = row([reports(105)])!
  expect([refused.dataset.tone, refused.textContent]).toEqual(['danger', expect.stringContaining('5 reports rejected this period.')])
  expect(row([reports(85, { diagnoses_used: 0 })])!.textContent).toContain('15 reports left this period.')
  // Two apps share the limit.
  expect(row([reports(60, { diagnoses_used: 0 }), reports(45, { project_id: 'team-a-2', diagnoses_used: 0 })])!.dataset.tone).toBe('danger')
  // Billed past the limit: reports still arrive, so the stopped diagnoses lead.
  const both = row([reports(105, { tier: { id: 'old', display_name: 'Old', monthly_price_usd: 0, overage_unit_amount_decimal: 0.01 } })])!
  expect(both.textContent).toContain('Diagnosis quota reached')
})
