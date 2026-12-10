/**
 * @vitest-environment jsdom
 */

/**
 * Home's "Where flow breaks" (ADR 0131): area rows × families, each cell a link to the Bugs list
 * that lists exactly its reports; your users first, everyone on request. A coverage line says how
 * many of the week's reports have a breakdown at all, and a zero says whether it was measured
 * (P0-1 of the 2026-12-09 review). The rendered card must read (comprehension guard).
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FlowBreaksView } from './FlowBreaksCard'
import { comprehensionProblems } from '../../lib/comprehension'
import type { BreakdownCoverageData, ExperienceHeatData, ExperienceHeatRow } from '../../lib/experienceView'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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

async function render(el: ReactElement) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, el))
  })
}
const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`)
const cells = () => Array.from(container.querySelectorAll<HTMLAnchorElement>('[data-testid="flow-breaks-cell"]'))

const row = (over: Partial<ExperienceHeatRow>): ExperienceHeatRow => ({ area: 'Checkout', family: 'T', code: 'ack', reporter_kind: 'end_user', n: 1, ...over })
const heat = (rows: ExperienceHeatRow[]): ExperienceHeatData => ({
  rows,
  total: rows.reduce((s, r) => s + r.n, 0),
  since: '2026-11-09T00:00:00.000Z',
  days: 30,
  truncated: false,
})

describe('FlowBreaksView', () => {
  it('draws one cell per area and family, linked to the Bugs list it counts', async () => {
    await render(
      createElement(FlowBreaksView, {
        data: heat([row({ n: 3 }), row({ area: 'Settings', family: 'R', code: 'mis', n: 2 }), row({ reporter_kind: 'agent', n: 7 }), row({ area: null, n: 1 })]),
        speciesShown: true,
      }),
    )
    expect(byTestId('flow-breaks-grid')).not.toBeNull()
    const links = cells()
    expect(links.map((a) => a.textContent)).toEqual(['3', '2'])
    const q = new URLSearchParams(links[0].getAttribute('href')!.split('?')[1])
    expect(Object.fromEntries(q)).toEqual({ status: 'active', days: '30', area: 'Checkout', breakdown: 'T', reporter_kind: 'end_user' })
    expect(links[0].getAttribute('aria-label')).toContain('mostly "Nothing happened"')
    // Codes never show.
    expect(container.textContent).not.toMatch(/\back\b|\bmis\b/)
    expect(byTestId('flow-breaks-no-area')!.textContent).toBe('1 more has no area yet.')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('marks first reads with ◇ beside the checked count, and Checked hides them (review r3)', async () => {
    await render(
      createElement(FlowBreaksView, {
        data: heat([row({ n: 3, first_read: 2, checked: 1 }), row({ area: 'Settings', family: 'R', code: 'mis', n: 2, first_read: 0, checked: 2 })]),
      }),
    )
    const [checkout, settings] = cells()
    expect(checkout.querySelector('[data-testid="flow-breaks-checked"]')!.textContent).toBe('1')
    expect(checkout.querySelector('[data-testid="flow-breaks-first-read"]')!.textContent).toBe('◇2')
    expect(checkout.getAttribute('aria-label')).toContain('3 reports (first read 2 · checked 1)')
    // All checked: a plain number.
    expect(settings.textContent).toBe('2')
    expect(byTestId('flow-breaks-legend')!.textContent).toContain('First read, not checked yet')
    expect(comprehensionProblems(container)).toEqual([])
    const checkedButton = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Checked')!
    await act(async () => checkedButton.click())
    expect(cells().map((a) => a.textContent)).toEqual(['2', '1'])
    expect(cells().every((a) => a.getAttribute('href')!.includes('breakdown_by=checked'))).toBe(true)
    expect(byTestId('flow-breaks-legend')).toBeNull()
    expect(byTestId('flow-breaks-grid')!.textContent).toContain('checked only')
  })

  it('names no breakdown in a cell that may hold first reads while first reads show only their family (review r7 S4)', async () => {
    await render(
      createElement(FlowBreaksView, {
        data: heat([row({ n: 3, first_read: 2, checked: 1 }), row({ area: 'Settings', family: 'R', code: 'mis', n: 2, first_read: 0, checked: 2 }), row({ area: 'Search', n: 1 })]),
        speciesShown: false,
      }),
    )
    const labels = Object.fromEntries(cells().map((a) => [a.getAttribute('aria-label')!.split(':')[0], a.getAttribute('aria-label')!]))
    expect(labels.Checkout).not.toContain('mostly')
    // No split from the server: it may hold first reads too.
    expect(labels.Search).not.toContain('mostly')
    // Only checked breakdowns: named in full.
    expect(labels.Settings).toContain(`mostly "Numbers don't agree"`)
    expect(byTestId('flow-breaks-legend')!.textContent).toContain('First read, not checked yet, named by kind only.')
    const checkedButton = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Checked')!
    await act(async () => checkedButton.click())
    const checkout = cells().find((a) => a.getAttribute('aria-label')!.startsWith('Checkout'))!
    expect(checkout.getAttribute('aria-label')).toContain('mostly "Nothing happened"')
  })

  it('offers Checked only when the server sends the split', async () => {
    await render(createElement(FlowBreaksView, { data: heat([row({ n: 3 })]) }))
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent === 'Checked')).toBe(false)
    expect(byTestId('flow-breaks-legend')).toBeNull()
  })

  it("adds the team's, agents' and machine reports under Everyone", async () => {
    await render(createElement(FlowBreaksView, { data: heat([row({ n: 3 }), row({ reporter_kind: 'agent', n: 7 })]) }))
    const everyone = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Everyone')!
    await act(async () => everyone.click())
    expect(cells().map((a) => a.textContent)).toEqual(['10'])
    expect(cells()[0].getAttribute('href')).not.toContain('reporter_kind')
  })

  it('says so when only agents or machines reported', async () => {
    await render(createElement(FlowBreaksView, { data: heat([row({ reporter_kind: 'machine', n: 2 })]) }))
    expect(byTestId('flow-breaks-empty-scope')).not.toBeNull()
    expect(byTestId('flow-breaks-grid')).toBeNull()
  })

  it('before the columns exist: one plain line that says it was not measured, with a next step', async () => {
    await render(createElement(FlowBreaksView, { data: { ...heat([]), pending: true, coverage: cov({ notMeasured: 'pending', total: 0, missing: 0 }) } }))
    const empty = byTestId('flow-breaks-empty')!
    expect(empty.textContent).toContain('Not checked: breakdowns are not stored for this app yet.')
    expect(empty.getAttribute('data-measured')).toBe('no')
    expect(empty.querySelector('a')!.getAttribute('href')).toBe('/reports')
    expect(container.querySelector('[role="radiogroup"], [role="tablist"]')).toBeNull()
    expect(container.textContent).not.toContain('No breakdowns yet')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('a measured zero names the count, never "no breakdowns"', async () => {
    await render(createElement(FlowBreaksView, { data: { ...heat([]), coverage: cov({ total: 56, missing: 56 }) } }))
    const empty = byTestId('flow-breaks-empty')!
    expect(empty.textContent).toContain('0 of all 56 reports in the last 7 days have a breakdown yet.')
    expect(empty.getAttribute('data-measured')).toBe('yes')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('with breakdowns off for the app, the zero is not checked, with or without reports', async () => {
    await render(createElement(FlowBreaksView, { data: { ...heat([]), coverage: cov({ notMeasured: 'flag_off', total: 12, missing: 12 }) } }))
    expect(byTestId('flow-breaks-empty')!.textContent).toContain('Not checked: breakdowns are off for this app, so none of the 12 reports from the last 7 days were looked at.')
    expect(comprehensionProblems(container)).toEqual([])
    await render(createElement(FlowBreaksView, { data: { ...heat([]), coverage: cov({ notMeasured: 'flag_off', total: 0 }) } }))
    expect(byTestId('flow-breaks-empty')!.textContent).toContain('Not checked: breakdowns are off for this app.')
    expect(container.textContent).not.toContain(' 0 reports')
  })

  it('partial coverage sits above the grid: diagnosed and first read apart, the week apart from the grid', async () => {
    await render(
      createElement(FlowBreaksView, {
        data: { ...heat([row({ n: 3 }), row({ area: 'Settings', family: 'R', code: 'mis', n: 2 })]), coverage: cov({ total: 56, diagnosed: 3, provisional: 9, other: 1, missing: 43 }) },
      }),
    )
    const line = byTestId('flow-breaks-coverage')!
    expect(line.textContent).toBe('13 of all 56 reports in the last 7 days have a breakdown: 3 diagnosed, 9 first read only, 1 by a fixed rule or the reporter.')
    expect(byTestId('flow-breaks-grid')).not.toBeNull()
    expect(byTestId('flow-breaks-empty')).toBeNull()
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('a server that sends no coverage reads as not measured, not as zero', async () => {
    await render(createElement(FlowBreaksView, { data: heat([]) }))
    expect(byTestId('flow-breaks-empty')!.textContent).toContain('Not checked')
  })
})

function cov(over: Partial<BreakdownCoverageData>): BreakdownCoverageData {
  return { days: 7, since: '2026-12-02T00:00:00.000Z', notMeasured: null, total: 0, diagnosed: 0, provisional: 0, other: 0, missing: 0, truncated: false, ...over }
}
