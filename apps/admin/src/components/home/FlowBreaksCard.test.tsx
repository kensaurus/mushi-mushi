/**
 * @vitest-environment jsdom
 */

/**
 * Home's "Where flow breaks" (ADR 0131): area rows × families, each cell a link to the Bugs list
 * that lists exactly its reports; your users first, everyone on request; one plain line when
 * nothing is diagnosed yet. The rendered card must read (comprehension guard).
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FlowBreaksView } from './FlowBreaksCard'
import { comprehensionProblems } from '../../lib/comprehension'
import type { ExperienceHeatData, ExperienceHeatRow } from '../../lib/experienceView'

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

  it('is one plain line with a next step before anything is diagnosed', async () => {
    await render(createElement(FlowBreaksView, { data: { ...heat([]), pending: true } }))
    const empty = byTestId('flow-breaks-empty')!
    expect(empty.textContent).toContain('No breakdowns yet. They appear as new reports are diagnosed.')
    expect(empty.querySelector('a')!.getAttribute('href')).toBe('/reports')
    expect(container.querySelector('[role="radiogroup"], [role="tablist"]')).toBeNull()
    expect(comprehensionProblems(container)).toEqual([])
  })
})
