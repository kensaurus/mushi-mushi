/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/ui/snapshot-strips.test.tsx
 * PURPOSE: The snapshot strips moved to StatLineSection (ADR 0081) are one line of
 *          numbers with no card or tile around it. Since 2026-12-06 (ADR 0081 amended,
 *          the owner's sieve rule) a strip whose numbers are all zero hides until there
 *          is data, so the page's empty state comes first. SSO keeps its line (its plan
 *          and domain facts are not counts); Billing's plan and seat meters stay too.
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
import { JudgeSnapshotStrip } from '../judge/JudgeSnapshotStrip'
import { EMPTY_JUDGE_STATS } from '../judge/JudgeStatsTypes'
import { NotificationsSnapshotStrip } from '../notifications/NotificationsSnapshotStrip'
import { EMPTY_NOTIFICATIONS_STATS } from '../notifications/types'
import { McpSnapshotStrip } from '../mcp/McpSnapshotStrip'
import { EMPTY_MCP_STATS } from '../mcp/types'
import { PromptLabSnapshotStrip } from '../prompt-lab/PromptLabSnapshotStrip'
import { EMPTY_PROMPT_LAB_STATS } from '../prompt-lab/PromptLabStatsTypes'
import { promptRecommendation } from '../prompt-lab/promptRecommendation'

const render = (el: ReactElement) => {
  const host = document.createElement('div')
  host.innerHTML = renderToStaticMarkup(<MemoryRouter initialEntries={['/team']}>{el}</MemoryRouter>)
  return host
}

// With a little data each strip draws every number as one line.
const cases: Array<[string, ReactElement, string, string[]]> = [
  ['Compliance', <ComplianceSnapshotStrip stats={{ ...EMPTY_COMPLIANCE_STATS, controlsTotal: 4, controlsPass: 4 }} statsFetchedAt={null} />, 'compliance-snapshot', ['controls', 'open-dsars', 'legal-holds', 'cluster']],
  ['Spend', <CostSnapshotStrip stats={{ ...EMPTY_COST_STATS, totalSpendUsd: 1.5, operationsCount: 3 }} fetchedAt={null} />, 'cost-snapshot', ['total', 'day24h', 'month', 'top-driver', 'operations', 'key-source']],
  ['SSO', <SsoSnapshotStrip stats={EMPTY_SSO_STATS} statsFetchedAt={null} />, 'sso-snapshot', ['registered', 'pending-failed', 'domains', 'plan']],
  ['Users', <UsersSnapshotStrip stats={{ ...EMPTY_USERS_STATS, total_users: 12 }} fetchedAt={null} />, 'users-snapshot', ['total-signups', 'paid-users', 'mrr', 'signups-7d', 'signups-30d', 'churn-30d']],
]

// Owner's sieve rule (2026-12-06, F12): a strip of zeros on a project with no data hides.
const zeroOnly: Array<[string, ReactElement]> = [
  ['Compliance', <ComplianceSnapshotStrip stats={EMPTY_COMPLIANCE_STATS} statsFetchedAt={null} />],
  ['Spend', <CostSnapshotStrip stats={EMPTY_COST_STATS} fetchedAt={null} />],
  ['Users', <UsersSnapshotStrip stats={EMPTY_USERS_STATS} fetchedAt={null} />],
  ['Triage grading', <JudgeSnapshotStrip stats={EMPTY_JUDGE_STATS} statsFetchedAt={null} />],
  ['Notifications', <NotificationsSnapshotStrip stats={{ ...EMPTY_NOTIFICATIONS_STATS, notificationsEnabled: true }} fetchedAt={null} />],
  ['MCP', <McpSnapshotStrip stats={EMPTY_MCP_STATS} statsFetchedAt={null} />],
  ['AI prompts', <PromptLabSnapshotStrip stats={EMPTY_PROMPT_LAB_STATS} statsFetchedAt={null} recommendation={promptRecommendation([])} />],
]

describe('zero-only strips hide until there is data', () => {
  it.each(zeroOnly)('%s: nothing while every number is zero', (_name, el) => {
    expect(render(el).innerHTML).toBe('')
  })

  it('notifications that are off still say so: that is not a zero', () => {
    expect(render(<NotificationsSnapshotStrip stats={EMPTY_NOTIFICATIONS_STATS} fetchedAt={null} />).innerHTML).not.toBe('')
  })
})

describe('snapshot strips with data', () => {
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
