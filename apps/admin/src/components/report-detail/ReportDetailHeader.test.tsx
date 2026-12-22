/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/report-detail/ReportDetailHeader.test.tsx
 * PURPOSE: The header says whether a merged fix runs in production
 *          (completeness gap #10): "Merged — not live yet (prod is on <sha>)"
 *          vs "Live", from `deploy_live` on the report detail (ADR 0139: never "Fixed").
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReportDeployLive, ReportDetail } from './types'

vi.mock('../../lib/reportPresence', () => ({ useReportPresence: () => ({ others: [] }) }))
vi.mock('./DeleteReportMenu', () => ({ DeleteReportMenu: () => null }))

import { ReportDetailHeader } from './ReportDetailHeader'
import { deployLiveLabel } from './deployLive'
import { feltHeading } from '../../lib/reporterLabel'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function report(overrides: Partial<ReportDetail>): ReportDetail {
  return {
    id: 'c0e99783-a48f-43bf-9fd9-84708dec1a3c',
    project_id: '11111111-2222-4333-8444-555555555555',
    project_name: 'glot.it',
    description: 'Checkout button does nothing',
    summary: 'Checkout button does nothing',
    category: 'bug',
    severity: 'high',
    status: 'fixed',
    reporter_token_hash: 'rk1_abc',
    environment: {},
    created_at: '2026-10-01T10:00:00Z',
    session_id: null,
    end_user_id: null,
    ...overrides,
  } as ReportDetail
}

const PROD = '9999999aaaaaaabbbbbbbcccccccdddddddeeeee'

function live(overrides: Partial<ReportDeployLive>): ReportDeployLive {
  return {
    state: 'live',
    merged_at: '2026-10-02T10:00:00Z',
    prod_commit: PROD,
    target_id: 'web',
    checked_at: '2026-10-03T03:34:00Z',
    reason: 'Every deploy target runs the default-branch commit that has the fix.',
    ...overrides,
  }
}

function render(r: ReportDetail): HTMLElement | null {
  act(() =>
    root.render(createElement(MemoryRouter, null, createElement(ReportDetailHeader, { report: r, reporterShort: 'abc123' }))),
  )
  return container.querySelector('[data-testid="deploy-live"]')
}

describe('ReportDetailHeader deploy chip', () => {
  it('says "Merged — not live yet (prod is on <sha>)" with the short prod commit', () => {
    const chip = render(
      report({ deploy_live: live({ state: 'not_live', reason: 'web still runs an older commit than the default branch, which has the fix.' }) }),
    )
    expect(chip?.textContent).toBe('Merged — not live yet (prod is on 9999999)')
    expect(chip?.parentElement?.getAttribute('title')).toContain('web still runs an older commit')
    expect(chip?.parentElement?.getAttribute('title')).toContain('Target: web.')
  })

  it('says "Live" once production runs the fix', () => {
    expect(render(report({ deploy_live: live({}) }))?.textContent).toBe('Live')
  })

  it('does not claim live when the deploy state is unknown', () => {
    const chip = render(report({ deploy_live: live({ state: 'unknown', prod_commit: null, target_id: null, reason: 'Deploys have not been checked since this fix merged.' }) }))
    expect(chip?.textContent).toBe('Merged — live status unknown')
    expect(chip?.parentElement?.getAttribute('title')).toBe('Deploys have not been checked since this fix merged.')
  })

  it('renders no chip when no fix merged', () => {
    expect(render(report({ deploy_live: null, status: 'classified' }))).toBeNull()
    expect(render(report({ status: 'classified' }))).toBeNull()
  })
})

describe('reporter chip spacing', () => {
  // Walk r8 #39: the owner, an operator, read "Signed-in user b850e61a". Ids go to the title.
  it('separates the label and "view all", with the app user id on hover, for an operator too', () => {
    const appUserId = 'b850e61a-1d1c-4b2e-9a8e-2f0c5de9d7a1'
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(ReportDetailHeader, {
            report: report({ reporter_display_name: appUserId, end_user_id: 'eu-1', status: 'classified' }),
            reporterShort: 'abc123',
            showInternals: true,
          }),
        ),
      ),
    )
    const label = Array.from(container.querySelectorAll('span')).find((s) => s.textContent === 'Reporter:')
    const value = label?.nextElementSibling
    expect(Array.from(value?.children ?? []).map((c) => c.textContent)).toEqual(['A signed-in user', '· view all'])
    // jsdom applies no Tailwind, so the gap is checked on the value row's
    // classes: a flex row with a gap is what puts space between the spans.
    expect(value?.className).toContain('inline-flex')
    expect(value?.className).toMatch(/\bgap-1\b/)
    // Copied text and screen readers get real spaces.
    expect(value?.textContent).toBe('A signed-in user · view all')
    expect(value?.textContent).not.toContain('b850e61a')
    expect(value?.firstElementChild?.getAttribute('title')).toBe(`App user id ${appUserId}`)
  })
})

describe('reporter chip outside operator accounts', () => {
  it('reads "A signed-in user", with no piece of the id', () => {
    const appUserId = 'b850e61a-1d1c-4b2e-9a8e-2f0c5de9d7a1'
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(ReportDetailHeader, {
            report: report({ reporter_display_name: appUserId, end_user_id: 'eu-1', status: 'classified' }),
            reporterShort: 'abc123',
          }),
        ),
      ),
    )
    const label = Array.from(container.querySelectorAll('span')).find((s) => s.textContent === 'Reporter:')
    expect(label?.nextElementSibling?.textContent).toBe('A signed-in user · view all')
  })
})

// Review 2026-12-14 M4 (T5): the Reporter row said "A signed-in user" while the Felt strip said
// "Felt — by your team" for the same report. Both read the stored reporter_kind now.
describe('reporter chip for a report your team wrote', () => {
  it('names the team, the same as the Felt heading, never "A signed-in user"', () => {
    const appUserId = 'b850e61a-1d1c-4b2e-9a8e-2f0c5de9d7a1'
    act(() =>
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(ReportDetailHeader, {
            report: report({ reporter_display_name: appUserId, end_user_id: 'eu-1', status: 'classified', reporter_kind: 'operator' }),
            reporterShort: 'abc123',
          }),
        ),
      ),
    )
    const label = Array.from(container.querySelectorAll('span')).find((s) => s.textContent === 'Reporter:')
    expect(label?.nextElementSibling?.textContent).toBe('Someone on your team · view all')
    expect(feltHeading('operator')).toBe('Felt — by your team')
    expect(container.textContent).not.toContain('signed-in user')
  })
})

describe('deployLiveLabel', () => {
  it('omits the sha when no observation named one', () => {
    expect(deployLiveLabel(live({ state: 'not_live', prod_commit: null }))).toBe('Merged — not live yet')
  })
})

describe('header title and chips (round-3 sweep 2026-11-19)', () => {
  it('titles a clipped summary with the summary, not the raw description, and drops severity and category chips', () => {
    const raw = 'retention_sweep_failed (captured by Sentry) Where: scope=x Event extra: err: projects read failed'
    render(report({ description: raw, summary: 'The retention sweep failed while reading projects…', severity: 'medium', category: 'bug' }))
    const title = container.querySelector('[data-testid="report-detail-title"]')
    expect(title?.textContent).toBe('The retention sweep failed while reading projects…')
    expect(title?.getAttribute('title')).toBe(raw)
    expect(container.textContent).not.toContain('Medium')
    expect(container.textContent).not.toMatch(/\bBug\b/)
  })
})

// Walk r8 #39: "Session: ms_mxcwc · view all" showed a raw id to everyone.
describe('session chip', () => {
  const sessionChip = () => Array.from(container.querySelectorAll('span')).find((s) => s.textContent === 'Session:')?.nextElementSibling
  it('says what the link does, without the id, for a person and an operator alike', () => {
    for (const showInternals of [false, true]) {
      act(() => root.render(createElement(MemoryRouter, null, createElement(ReportDetailHeader, { report: report({ session_id: 'ms_mxcwc_123456', status: 'classified' }), reporterShort: 'abc123', showInternals }))))
      expect(sessionChip()?.textContent).toBe('all reports from this visit')
      expect(sessionChip()?.closest('a')?.getAttribute('title')).toContain('ms_mxcwc_123456')
    }
  })
})
