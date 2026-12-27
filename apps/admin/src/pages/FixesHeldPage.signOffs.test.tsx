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
  usePageData: (path: string | null) => ({ data: path?.endsWith('/sample') ? null : page.data, loading: false, error: null, isValidating: false, lastFetchedAt: null, reload: vi.fn() }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => P }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: null })) }))

import { FixesHeldPage } from './FixesHeldPage'
import { useKnownSignOffCounts } from '../lib/useSignOffCounts'
import { comprehensionProblems } from '../lib/comprehension'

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
    row(1, 'High risk one', {
      prUrl: 'https://github.com/o/r/pull/1401',
      diffUrl: 'https://github.com/o/r/pull/1401/files',
      high: true,
      areas: ['server functions'],
      highFiles: ['supabase/functions/_shared/db.ts', 'supabase/functions/api/index.ts'],
      reviewSummary: 'The route fix is right, but tolerated failures now fail the request.',
      needsHumanDecision: 'Keep the old fallback?',
      findings: [{ severity: 'major', file: 'supabase/functions/_shared/db.ts', line: 40, issue: 'A tolerated `fix_attempts` failure now fails the whole request.' }],
      readBucket: 'le30',
      readBasis: 'contract',
    }),
    row(2, 'High risk two', { high: true, areas: ['payments'] }),
    row(3, 'Low risk one', { prUrl: 'https://github.com/o/r/pull/1403', diffUrl: 'https://github.com/o/r/pull/1403/files' }),
    row(4, 'Came back, low risk', { cameBack: true, bugBack: true, reviewSummary: 'No test covers the last row.', findings: [], readBucket: 'le10', readBasis: 'file_list' }),
    row(5, 'Low risk two'),
  ],
  counts: { shipped: 5, unreviewed: 5, high: 2, highUnreviewed: 2, riskUnknown: 0, riskUnknownUnreviewed: 0, highUnreadLeastMinutes: 40 },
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
const titles = () => Array.from(container.querySelectorAll('[data-testid="fixes-held-title"]')).map((a) => a.textContent)

describe('Changes to read page', () => {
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
    expect(container.querySelector('[data-testid="sign-offs-progress"]')!.textContent).toBe('0 of 2 high risk read · at least 40 minutes to read the 2 left')
  })

  it('gives the sidebar count what it read', async () => {
    await render('/sign-offs')
    expect(container.querySelector('[data-testid="badge"]')!.textContent).toBe('5')
  })
})

// P2 (spec §3.4): selecting a fix opens it beside the queue: why the review held it, what to look at
// in the diff (local ticks only), its reading time and the decisions it already had.
describe('Changes to read detail pane', () => {
  const pane = () => container.querySelector('[data-testid="sign-off-detail"]')!
  const select = async (title: string) => {
    const btn = Array.from(container.querySelectorAll('[data-testid="fixes-held-select"]')).find((b) => b.textContent?.includes(title))!
    await act(async () => {
      ;(btn as HTMLElement).click()
    })
  }

  it('opens the first fix in reading order, and the one you pick', async () => {
    await render('/sign-offs')
    expect(container.querySelectorAll('[data-testid="sign-off-detail"]')).toHaveLength(1)
    expect(pane().textContent).toContain('Came back, low risk')
    expect(pane().querySelector('[data-testid="sign-off-read-time"]')!.textContent).toBe('About 10 minutes to read, from its file list')
    expect(pane().querySelector('[data-testid="sign-off-look-for"]')!.textContent).toContain('The review named nothing to look at in particular')
    await select('High risk one')
    expect(pane().textContent).toContain('High risk one')
    expect(container.querySelector('[data-open="yes"] [data-testid="fixes-held-title"]')!.textContent).toBe('High risk one')
  })

  it('says why the review held it and lists the things to look at, finding first, then a risk file', async () => {
    await render('/sign-offs')
    await select('High risk one')
    expect(pane().querySelector('[data-testid="fixes-held-review"]')!.textContent).toBe(
      'AI reviewer: The route fix is right, but tolerated failures now fail the request. It leaves this to a person: Keep the old fallback?',
    )
    const items = Array.from(pane().querySelectorAll('[data-testid="sign-off-look-item"]'))
    expect(items.map((i) => i.getAttribute('data-source'))).toEqual(['finding', 'risk_file'])
    expect(items[0]!.textContent).toContain('A tolerated fix_attempts failure now fails the whole request.')
    expect(items[0]!.querySelector('code')!.textContent).toBe('fix_attempts')
    expect(items[1]!.textContent).toContain('supabase/functions/api/index.ts')
    expect(pane().querySelector('legend')!.textContent).toBe('Look for these 2 things in the diff')
    expect(pane().querySelector('[data-testid="sign-off-read-time"]')!.textContent).toBe('About 30 minutes to read')
  })

  it('keeps the ticks local: nothing is sent, the decisions do not change, and another fix starts unticked', async () => {
    const { apiFetch } = await import('../lib/supabase')
    const calls = vi.mocked(apiFetch).mock.calls.length
    await render('/sign-offs')
    await select('High risk one')
    const box = pane().querySelector('[data-testid="sign-off-look-item"] input') as HTMLInputElement
    await act(async () => {
      box.click()
    })
    expect(box.checked).toBe(true)
    expect(vi.mocked(apiFetch).mock.calls.length).toBe(calls)
    expect((pane().querySelector('[data-testid="fixes-held-fine"]') as HTMLButtonElement).disabled).toBe(false)
    await select('Came back, low risk')
    await select('High risk one')
    expect((pane().querySelector('[data-testid="sign-off-look-item"] input') as HTMLInputElement).checked).toBe(false)
  })

  it('passes the comprehension check: the queue and the open fix say nothing twice', async () => {
    await render('/sign-offs')
    await select('High risk one')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('shows a row\'s reading time only when it is known; the pane says why when it is not', async () => {
    await render('/sign-offs')
    const rowText = (title: string) => Array.from(container.querySelectorAll('[data-testid="fixes-held-select"]')).find((b) => b.textContent?.includes(title))!.textContent
    expect(rowText('High risk one')).toContain('About 30 minutes to read')
    expect(rowText('Low risk one')).not.toContain('Reading time')
    await select('Low risk one')
    expect(pane().querySelector('[data-testid="sign-off-read-time"]')!.textContent).toBe('Reading time not sent by this server yet')
  })

  // Review r4 §6.3: "Revert it" joined the two decisions, behind a reason and the same check.
  it('offers the two decisions and Revert it', async () => {
    await render('/sign-offs')
    await select('High risk one')
    expect(pane().querySelector('[data-testid="fixes-held-fine"]')!.textContent).toContain('I read it: fine')
    expect(pane().querySelector('[data-testid="fixes-held-needs-fix"]')!.textContent).toContain('Needs a fix')
    expect(pane().querySelector('[data-testid="sign-off-revert-open"]')!.textContent).toBe('Revert it')
  })

  // ADR 0163: the first action is to read. "Fine" and "Needs a fix" weigh the same, after what each does.
  it('fills the button that opens the diff, never an answer, and says what each answer does', async () => {
    await render('/sign-offs')
    const filled = () => Array.from(pane().querySelectorAll('[data-button-strength="main"]')).map((b) => b.textContent)
    await select('High risk one')
    expect(filled()).toEqual(['Read the diff here'])
    expect(pane().querySelector('[data-testid="sign-off-what-happens"]')!.textContent).toBe('Fine keeps it as it shipped. Needs a fix opens the bug again with your note.')
    await act(async () => {
      pane().querySelector<HTMLElement>('[data-testid="sign-off-open-diff"]')!.click()
    })
    expect(filled()).toEqual([])
    // Low risk: its diff opens on GitHub, from the one filled button.
    await select('Low risk one')
    expect(filled()).toEqual(['Open the diff'])
    expect(pane().querySelectorAll('a[href$="/files"]')).toHaveLength(1)
  })

  it('draws one mark for each high-risk fix, a ring until it is read', async () => {
    await render('/sign-offs')
    expect(container.querySelector('[data-testid="state-marks"] [role="img"]')!.getAttribute('aria-label')).toBe('High-risk fixes: 2 not read')
  })
})
