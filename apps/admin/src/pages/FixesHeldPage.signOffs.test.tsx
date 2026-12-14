/**
 * @vitest-environment jsdom
 */

/**
 * Sign-offs (owner's North Star UI spec, 2026-12-14, §3.4, G9): the page reads the fixes that came
 * back after shipping first, then the high-risk ones, then the rest, with the fix a link opened
 * first; above the list, "N of M high risk read" and how long the rest take. What it read is what
 * the sidebar's Sign-offs count shows.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HeldFixRow, HeldFixesData } from '../lib/heldFixes'

const P = '22222222-2222-4222-8222-222222222222'
const page = vi.hoisted(() => ({ data: null as unknown }))

vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: page.data, loading: false, error: null, isValidating: false, lastFetchedAt: null, reload: vi.fn() }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => P }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: null })) }))

import { FixesHeldPage } from './FixesHeldPage'
import { useKnownSignOffCounts } from '../lib/useSignOffCounts'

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

const id = (n: number) => `6000000e-0000-4000-8000-00000000000${n}`
const row = (n: number, title: string, over: Partial<HeldFixRow> = {}): HeldFixRow => ({
  attemptId: id(n),
  reportId: `4000000e-0000-4000-8000-00000000000${n}`,
  reportTitle: title,
  prNumber: 1400 + n,
  prUrl: null,
  diffUrl: null,
  batchPrNumber: 1500,
  batchPrUrl: null,
  shippedAt: '2026-12-10T09:00:00Z',
  verdict: 'hold',
  reviewSummary: null,
  high: false,
  areas: [],
  highFiles: [],
  person: null,
  decidedAt: null,
  note: null,
  cameBack: false,
  pending: false,
  ...over,
})
// The server sends high risk first; Sign-offs puts what came back above it.
const data: HeldFixesData = {
  projectId: P,
  days: 30,
  rows: [
    row(1, 'High risk one', { high: true, areas: ['server functions'] }),
    row(2, 'High risk two', { high: true, areas: ['payments'] }),
    row(3, 'Low risk one'),
    row(4, 'Came back, low risk', { cameBack: true }),
    row(5, 'Low risk two'),
  ],
  counts: { shipped: 5, unreviewed: 5, high: 2, highUnreviewed: 2, riskUnknown: 0, riskUnknownUnreviewed: 0 },
}

function Badge() {
  const c = useKnownSignOffCounts(P, true)
  return createElement('span', { 'data-testid': 'badge' }, c ? String(c.unreviewed) : 'none')
}

async function render(entry: string) {
  page.data = data
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [entry] }, createElement(FixesHeldPage), createElement(Badge)))
  })
}
const titles = () => Array.from(container.querySelectorAll('[data-testid="fixes-held-row"] a')).map((a) => a.textContent)

describe('Sign-offs page', () => {
  it('reads came back first, then high risk, then the rest', async () => {
    await render('/sign-offs')
    expect(titles()).toEqual(['Came back, low risk', 'High risk one', 'High risk two', 'Low risk one', 'Low risk two'])
  })

  it('keeps the fix a link opened first', async () => {
    await render(`/sign-offs?held=${id(5)}`)
    expect(titles()[0]).toBe('Low risk two')
  })

  it('says how many of the high-risk ones were read and how long the rest take (G9)', async () => {
    await render('/sign-offs')
    expect(container.querySelector('[data-testid="sign-offs-progress"]')!.textContent).toBe('0 of 2 high risk read · about 20 minutes at 10 minutes or more each for the 2 left')
  })

  it('gives the sidebar count what it read', async () => {
    await render('/sign-offs')
    expect(container.querySelector('[data-testid="badge"]')!.textContent).toBe('5')
  })
})
