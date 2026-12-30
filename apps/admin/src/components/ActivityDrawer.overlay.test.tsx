/**
 * @vitest-environment jsdom
 *
 * The Activity drawer is one row per fix (owner 2026-12-06): named by its report, never its
 * branch; its state as a dot and a word; "N events" that opens its history; actions on hover or
 * focus; filters as text tabs; counts as one inline line; and no box, scroll or mono inside.
 * The old drawer listed every event with a mono branch chip, three bordered KPI tiles and
 * boxed filter pills.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const FIX_A = '4000000a-0000-4000-8000-000000000000'
const FIX_B = '4000000b-0000-4000-8000-000000000000'
const recent = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

const events = vi.hoisted(() => ({ value: [] as unknown[] }))

vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: { events: events.value } })) }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => {} }))
vi.mock('./ProjectSwitcher', () => ({ useActiveProjectId: () => '1000000a-0000-4000-8000-000000000000' }))

import { ActivityDrawer } from './ActivityDrawer'
import { overlayProblems } from '../lib/overlayRules'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

function ev(fix: string, kind: string, minAgo: number, extra: Record<string, unknown> = {}) {
  return {
    at: recent(minAgo),
    kind,
    fix_attempt_id: fix,
    report_id: 'r-' + fix.slice(7, 8),
    report_title: fix === FIX_A ? 'Checkout button does nothing on Safari' : null,
    branch: `bugfix/MUSHI-${fix}`,
    pr_url: null,
    pr_number: null,
    label: kind,
    ...extra,
  }
}

beforeEach(() => {
  // At noon: "PRs today" counts from midnight, so a run just after midnight put these minutes-old events on yesterday.
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 11, 15, 12) })
  window.localStorage.clear()
  events.value = [
    ev(FIX_A, 'pr_opened', 2, { pr_url: 'https://github.com/o/r/pull/7', pr_number: 7 }),
    ev(FIX_B, 'failed', 3, { status: 'fail' }),
    ev(FIX_A, 'commit', 4),
    ev(FIX_A, 'dispatched', 6),
    ev(FIX_B, 'dispatched', 9),
  ]
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

async function openDrawer() {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(ActivityDrawer, { open: true, onClose: () => {} })))
  })
  await act(async () => {})
  return document.querySelector('[data-testid="activity-body"]') as HTMLElement
}

describe('Activity drawer', () => {
  it('shows one row per fix, named by its report and never by its branch', async () => {
    const body = await openDrawer()
    const rows = [...body.querySelectorAll('[data-testid="activity-fix-row"]')]
    expect(rows).toHaveLength(2)
    expect(rows[0]!.querySelector('a')?.textContent).toBe('Checkout button does nothing on Safari (new)')
    expect(rows[1]!.querySelector('a')?.textContent).toBe('Untitled report (new)')
    // One dot per row, the state's; "new" is a bold title, not a second dot.
    for (const r of rows) expect(r.querySelectorAll('.rounded-full')).toHaveLength(1)
    expect(body.textContent).not.toContain('bugfix/MUSHI-')
  })

  it('gives each fix its state as one word, and its events behind "N events"', async () => {
    const body = await openDrawer()
    const rows = [...body.querySelectorAll('[data-testid="activity-fix-row"]')]
    expect(rows.map((r) => r.querySelector('[data-testid="activity-fix-state"]')?.textContent)).toEqual(['PR open', 'Failed'])
    const toggle = [...rows[0]!.querySelectorAll('button')].find((b) => b.textContent?.startsWith('3 events'))!
    expect(rows[0]!.querySelector('[aria-label="History"]')).toBeNull()
    await act(async () => toggle.click())
    expect(rows[0]!.querySelectorAll('[aria-label="History"] li')).toHaveLength(3)
  })

  it('says the counts on one line and filters with text tabs', async () => {
    const body = await openDrawer()
    expect(body.querySelector('[data-testid="activity-counts"]')?.textContent).toBe('Live· 1 active · 1 failed · 1 PR today')
    const tabs = [...body.querySelectorAll('[role="tab"]')]
    expect(tabs.map((t) => t.textContent)).toEqual(['All', 'Active', 'Failed', 'PRs'])
    await act(async () => (tabs[2] as HTMLElement).click())
    expect(body.querySelectorAll('[data-testid="activity-fix-row"]')).toHaveLength(1)
  })

  it('keeps actions to hover and focus, and keeps the overlay rules', async () => {
    const body = await openDrawer()
    const actions = body.querySelector('[data-testid="activity-fix-actions"]')!
    expect(actions.className).toContain('opacity-0')
    expect(actions.className).toContain('group-focus-within:opacity-100')
    expect([...actions.querySelectorAll('a')].map((a) => a.textContent)).toEqual(['Open fix', 'Open PR #7'])
    expect(overlayProblems(body, { maxWidthPx: null })).toEqual([])
  })
})
