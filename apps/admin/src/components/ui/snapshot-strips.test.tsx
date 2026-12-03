/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/ui/snapshot-strips.test.tsx
 * PURPOSE: The four snapshot strips moved to StatLineSection (ADR 0081) render
 *          for a brand-new project with no data: every number is there, as a
 *          line, with no card or tile around it.
 */
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it } from 'vitest'
import type { ReactElement } from 'react'
import { ComplianceSnapshotStrip } from '../compliance/ComplianceSnapshotStrip'
import { EMPTY_COMPLIANCE_STATS } from '../compliance/types'
import { CostSnapshotStrip } from '../cost/CostSnapshotStrip'
import { EMPTY_COST_STATS } from '../cost/types'
import { SsoSnapshotStrip } from '../sso/SsoSnapshotStrip'
import { EMPTY_SSO_STATS } from '../sso/types'
import { UsersSnapshotStrip } from '../users/UsersSnapshotStrip'
import { EMPTY_USERS_STATS } from '../users/UsersStatsTypes'

const render = (el: ReactElement) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<MemoryRouter initialEntries={['/team']}>{el}</MemoryRouter>)
  return host
}

const cases: Array<[string, ReactElement, string, string[]]> = [
  ['Compliance', <ComplianceSnapshotStrip stats={EMPTY_COMPLIANCE_STATS} statsFetchedAt={null} />, 'compliance-snapshot', ['controls', 'open-dsars', 'legal-holds', 'cluster']],
  ['Spend', <CostSnapshotStrip stats={EMPTY_COST_STATS} fetchedAt={null} />, 'cost-snapshot', ['total', 'day24h', 'month', 'top-driver', 'operations', 'key-source']],
  ['SSO', <SsoSnapshotStrip stats={EMPTY_SSO_STATS} statsFetchedAt={null} />, 'sso-snapshot', ['registered', 'pending-failed', 'domains', 'plan']],
  ['Users', <UsersSnapshotStrip stats={EMPTY_USERS_STATS} fetchedAt={null} />, 'users-snapshot', ['total-signups', 'paid-users', 'mrr', 'signups-7d', 'signups-30d', 'churn-30d']],
]

describe('snapshot strips on an empty project', () => {
  it.each(cases)('%s: every number as one line, no tiles', (_name, el, testId, keys) => {
    const section = render(el).querySelector(`[data-testid="${testId}"]`)!
    expect(section).not.toBeNull()
    expect(section.tagName).toBe('SECTION')
    for (const k of keys) expect(section.querySelector(`[data-testid="stat-${k}"]`), k).not.toBeNull()
    expect(section.querySelector('.rounded-card, .card-elevated')).toBeNull()
  })
})

const USERS_METRIC_KEYS = ['total-signups', 'paid-users', 'mrr', 'signups-7d', 'signups-30d', 'churn-30d']

describe('users snapshot while the metrics load', () => {
  it('shows a dash for every number and never "0" or "No paid users"', () => {
    const section = render(<UsersSnapshotStrip stats={null} fetchedAt={null} loading />).querySelector('[data-testid="users-snapshot"]')!
    for (const k of USERS_METRIC_KEYS) {
      const item = section.querySelector(`[data-testid="stat-${k}"]`)!
      expect(item.textContent, k).toContain('—')
      expect(item.textContent, k).toContain('Loading…')
      expect(item.textContent, k).not.toMatch(/\b0\b/)
    }
    expect(section.innerHTML).not.toContain('No paid users')
  })
})

describe('users snapshot when the metrics request fails', () => {
  it('says unavailable and never "Loading…", "0", or "No paid users"', () => {
    const section = render(
      <UsersSnapshotStrip stats={null} fetchedAt={null} loading={false} error="Request failed" />,
    ).querySelector('[data-testid="users-snapshot"]')!
    for (const k of USERS_METRIC_KEYS) {
      const item = section.querySelector(`[data-testid="stat-${k}"]`)!
      expect(item.textContent, k).toContain('Unavailable')
      expect(item.textContent, k).not.toContain('Loading')
      expect(item.textContent, k).not.toMatch(/\b0\b/)
    }
    expect(section.innerHTML).not.toContain('No paid users')
  })
})
