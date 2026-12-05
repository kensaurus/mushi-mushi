/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/report-detail/ReportRelatedFooter.test.tsx
 * PURPOSE: "More on this bug" links open the Bugs list on every status.
 *          Live walk 2026-12-05: "View all reports filed against <component>"
 *          opened the default Open tab, which said "No reports match" while
 *          that component had 2 reports under Fixing.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ReportRelatedFooter } from './ReportRelatedFooter'
import type { ReportDetail } from './types'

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

const REPORT = {
  id: 'r1',
  project_id: 'p1',
  status: 'fixing',
  component: 'Checkout page',
  source: 'widget',
  end_user_id: null,
  reporter_token_hash: 'rk1_0123456789abcdef0123',
} as unknown as ReportDetail

async function render(report: ReportDetail = REPORT) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(ReportRelatedFooter, { report, dispatchState: { status: 'idle' } })))
  })
}

function hrefOf(label: string): URL {
  const link = Array.from(container.querySelectorAll('a')).find((a) => a.textContent?.includes(label))
  expect(link).toBeDefined()
  return new URL(link!.getAttribute('href')!, 'https://x.test')
}

describe('ReportRelatedFooter', () => {
  it('"Other reports for this component" lists every status, not just Open', async () => {
    await render()
    const href = hrefOf('Other reports for this component')
    expect(href.pathname).toBe('/reports')
    expect(href.searchParams.get('component')).toBe('Checkout page')
    expect(href.searchParams.get('status')).toBe('all')
  })

  it("the reporter's history lists every status too", async () => {
    await render()
    const href = hrefOf('This reporter')
    expect(href.searchParams.get('reporter')).toBe('rk1_0123456789abcdef0123')
    expect(href.searchParams.get('status')).toBe('all')
  })
})
