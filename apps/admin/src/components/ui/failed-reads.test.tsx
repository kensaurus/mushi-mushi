/**
 * @vitest-environment jsdom
 */

/**
 * Blocks that show nothing while there is nothing to say: when their read fails they say so and can
 * read again. A block that only goes away looks like a team or an app without it.
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const read = vi.hoisted(() => ({ failed: '', data: {} as Record<string, unknown>, reload: vi.fn() }))
vi.mock('../../lib/usePageData', async (original) => ({
  ...(await original<object>()),
  usePageData: (path: string | null) => {
    const failed = Boolean(path && read.failed && path.includes(read.failed))
    const key = Object.keys(read.data).find((k) => path?.includes(k))
    return { data: failed || !key ? null : read.data[key], loading: false, error: failed ? 'no answer' : null, errorCode: null, isValidating: false, lastFetchedAt: null, reload: read.reload }
  },
}))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null }) }))
vi.mock('../security/YourPasskeys', () => ({ YourPasskeys: () => null }))
vi.mock('../security/LiveTestSettings', () => ({ LiveTestSettings: () => null }))

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', async (original) => ({ ...(await original<object>()), apiFetch: api.apiFetch }))
vi.mock('../../lib/useActiveOrgRole', () => ({ useActiveOrgRole: () => ({ role: 'owner', canManage: true }) }))

import { AuditIntegrityBadge } from '../audit/AuditTrailPanels'
import { BillingSupportPanel } from '../billing/BillingSupportPanel'
import { BudgetForecastCard } from '../cost/BudgetForecastCard'
import { buildDailySpendSeries } from '../cost/dailySpendSeries'
import { ReporterFixLinkToggle } from '../notifications/ReporterFixLinkToggle'
import { ReporterOutboxPanel } from '../notifications/ReporterOutboxPanel'
import { TeamSignInRulesCard } from '../security/TeamSignInRulesCard'
import { FixAgentChoice } from '../settings/FixAgentChoice'
import { FixRoleModels } from '../settings/FixRoleModels'
import { SecuritySettingsPanel } from '../settings/SecuritySettingsPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  Object.assign(read, { failed: '', data: { '/support/info': { email: 'help@acme.example' } } })
  read.reload.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const CASES: Array<[string, string, () => ReactElement, RegExp]> = [
  ['the sign-in rule of a team', '/security', () => createElement(TeamSignInRulesCard, { orgId: 't1' }), /Could not read whether this team requires two-step/],
  ['where to ask for help', '/support/info', () => createElement(BillingSupportPanel, { projects: [] }), /Could not read where to ask for help/],
  ['earlier tickets', '/support/tickets', () => createElement(BillingSupportPanel, { projects: [] }), /Could not read your earlier tickets/],
  ['the test of the AI endpoint', '/ai-probes', () => createElement(SecuritySettingsPanel), /Could not read the test of your AI endpoint/],
  ['whether updates wait for a review', '/reporter-updates-mode', () => createElement(ReporterOutboxPanel, { projectId: 'p1' }), /Could not read whether updates wait for your review/],
  ['the check of the activity log', '/audit/integrity', () => createElement(AuditIntegrityBadge), /Could not check the log/],
]

describe('a block whose read failed', () => {
  it.each(CASES)('%s says so and reads again', (_name, path, element, words) => {
    const show = () => act(() => root.render(createElement(MemoryRouter, null, element())))
    show()
    expect(host.textContent).not.toMatch(/Could not/)
    read.failed = path
    show()
    expect(host.textContent).toMatch(words)
    const retry = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Retry')!
    act(() => retry.click())
    expect(read.reload).toHaveBeenCalledTimes(1)
  })
})

const DAY = buildDailySpendSeries({ [new Date().toISOString().slice(0, 10)]: 1 })
const DIRECT: Array<[string, () => ReactElement, unknown, RegExp, RegExp]> = [
  ['the monthly budget', () => createElement(BudgetForecastCard, { projectId: 'p1', series: DAY, fmtSpend: String, spendMonthUsd: 1 }), { monthly_llm_budget_usd: null }, /Could not read the budget/, /Set budget/],
  ['who writes the fixes', () => createElement(FixAgentChoice, { projectId: 'p1' }), { agent: 'claude', can_change: true }, /Could not read who writes/, /\S/],
  ['the link to the fix', () => createElement(ReporterFixLinkToggle), { reporter_fix_link: true }, /Could not read whether reporters get a link/, /Link reporters to the fix PR/],
  ['the models of a fix', () => createElement(FixRoleModels, { projectId: 'p1' }), { on: false }, /Could not read which model/, /^$/],
]

describe('a setting whose read failed', () => {
  it.each(DIRECT)('%s says so, and a second read brings the setting', async (_name, element, answer, words, setting) => {
    api.apiFetch.mockResolvedValue({ ok: false, error: { code: 'TEST', message: 'no answer' } })
    await act(async () => root.render(createElement(MemoryRouter, null, element())))
    expect(host.textContent).toMatch(words)
    expect(host.textContent).not.toMatch(/No budget set|Set budget/)
    api.apiFetch.mockResolvedValue({ ok: true, data: answer })
    const retry = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Retry')!
    await act(async () => retry.click())
    expect(host.textContent).not.toMatch(/Could not read/)
    expect(host.textContent).toMatch(setting)
  })
})
