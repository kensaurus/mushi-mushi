/**
 * @vitest-environment jsdom
 *
 * A fix row shows its state and its CI as status marks (2026-11-18): running
 * pulses blue, merged is a green ✓, failed a red ✕, a machine that never came
 * is waiting (never passed or failed), and a vital in the summary is a graded
 * badge.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/usePageData', () => ({
  usePageData: () => ({ data: { continues: true, runner: 'cursor_cloud', builtin: false, lanes: [], laneId: null, startWith: null, repoId: null }, loading: false, error: null, reload: () => {} }),
}))
vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async () => ({ ok: true, data: { cursor: true, accounts: [], auto: true, note: null } }),
  apiFetchMutate: async () => ({ ok: true }),
}))

import { FixRowCard, FixRowView } from './FixRowView'
import { fixRunStatus } from './fixRunStatus'
import type { FixAttempt } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function fix(over: Partial<FixAttempt>): FixAttempt {
  return { id: 'f1', report_id: 'r1', agent: 'cursor_cloud', status: 'completed', started_at: '2026-11-18T00:00:00Z', ...over } as FixAttempt
}

function render(f: FixAttempt, onToggle: () => void = vi.fn(), isExpanded = false, onRetry: (() => void) | null = vi.fn()) {
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement('table', null, createElement('tbody', null, createElement(FixRowView, { fix: f, index: 0, isExpanded, isInFlight: false, onToggle, onRetry: onRetry ?? undefined }))),
      ),
    )
  })
}

const pills = () => [...host.querySelectorAll('[data-testid="status-pill"]')].map((p) => [p.getAttribute('data-status'), p.textContent])

describe('fix states as marks', () => {
  it('maps every fix and dispatch state to one status', () => {
    expect(fixRunStatus('running')).toBe('running')
    expect(fixRunStatus('queued')).toBe('waiting')
    expect(fixRunStatus('merged')).toBe('passed')
    expect(fixRunStatus('dead_letter')).toBe('failed')
    expect(fixRunStatus('cancelled')).toBe('cancelled')
    expect(fixRunStatus('skipped_no_sandbox')).toBe('idle')
    expect(fixRunStatus('completed_no_pr')).toBe('slow')
    expect(fixRunStatus(null)).toBe('idle')
  })

  it('a row draws its state as a pill', () => {
    render(fix({ status: 'failed', check_run_conclusion: 'failure' }))
    expect(pills()).toEqual(expect.arrayContaining([['failed', 'Failed']]))
    render(fix({ status: 'running', check_run_status: 'in_progress' }))
    expect(pills()).toEqual(expect.arrayContaining([['running', 'Running']]))
  })

  it('grades a vital in the summary', () => {
    render(fix({ summary: 'Homepage LCP 6408ms after the hero change' }))
    expect(host.querySelector('[data-testid="vital-LCP"]')).not.toBeNull()
  })

  it('shows an agent-message summary as one plain line (U15, 2026-12-01)', () => {
    render(fix({ summary: '**Fixed the flake** in `checkout.spec.ts` by waiting for the cart.\n\n1. **`a.ts`**: waits.' }))
    const text = host.textContent ?? ''
    expect(text).toContain('Fixed the flake in checkout.spec.ts by waiting for the cart')
    expect(text).not.toMatch(/\*\*|`|waits\./)
  })
  // ADR 0112: the row says whether the fix made its screens worse, from its own base/head capture.
  it('shows the screens line, red when held, and nothing without one', () => {
    render(fix({ screens_line: 'Screens: 7 → 5 on /settings (held)', screens_status: 'fail' }))
    const line = host.querySelector('[data-testid="fix-row-screens"]')!
    expect(line.textContent).toBe('Screens: 7 → 5 on /settings (held)')
    expect(line.className).toContain('text-danger')
    render(fix({ screens_line: 'Screens: not checked on 2 of 5 pages', screens_status: 'needs_person' }))
    expect(host.querySelector('[data-testid="fix-row-screens"]')!.className).toContain('text-warn')
    render(fix({}))
    expect(host.querySelector('[data-testid="fix-row-screens"]')).toBeNull()
  })
})

describe('row layout (2026-11-22 design pass)', () => {
  function renderRow(props: { phone?: boolean; selectable?: boolean }) {
    const rowProps = {
      fix: fix({ status: 'merged' }),
      index: 0,
      isExpanded: false,
      isInFlight: false,
      onToggle: vi.fn(),
      onRetry: vi.fn(),
      onSelectChange: props.selectable ? vi.fn() : undefined,
    }
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          // A phone gets the stacked row (2026-12-04), wider screens the table row.
          props.phone
            ? createElement('ul', null, createElement(FixRowCard, rowProps))
            : createElement('table', null, createElement('tbody', null, createElement(FixRowView, rowProps))),
        ),
      )
    })
  }

  it('puts the checkbox on the same line as the state it selects', () => {
    renderRow({ selectable: true })
    const box = host.querySelector('input[type="checkbox"]')
    const pill = host.querySelector('[data-testid="status-pill"]')
    expect(box).not.toBeNull()
    // Same flex row: the pill and the checkbox's label share a parent.
    expect(box!.closest('label')!.parentElement).toBe(pill!.parentElement)
    renderRow({ selectable: true, phone: true })
    const phoneBox = host.querySelector('input[type="checkbox"]')
    expect(phoneBox!.closest('label')!.parentElement).toBe(host.querySelector('[data-testid="status-pill"]')!.parentElement)
  })

  it('on a phone is one stacked row with no table cells, and the time beside the agent', () => {
    renderRow({})
    expect(host.querySelectorAll('td')).toHaveLength(5)
    expect(host.querySelector('[data-testid="fix-row-started-phone"]')).toBeNull()
    renderRow({ phone: true })
    expect(host.querySelectorAll('td')).toHaveLength(0)
    const row = host.querySelector('li[data-testid="fix-row"]')
    expect(row?.id).toBe('fix-f1')
    expect(row?.getAttribute('data-tour-id')).toBe('fix-card')
    const started = host.querySelector('[data-testid="fix-row-started-phone"]')
    expect(started?.textContent).toContain('Cursor')
  })
})

// Walk r9 NEW 10: All attempts showed the raw agent id "claude_code"; the row had its own
// name list without it. It now reads the one list (lib/fixAgentName).
describe('the agent on a row', () => {
  it('is named, never the raw id', () => {
    render(fix({ agent: 'claude_code' }))
    const agent = host.querySelector('[data-testid="fix-row-payer"]')!
    expect(agent.textContent).toBe('Mushi Mushi (Claude)')
    expect(host.textContent).not.toContain('claude_code')
    render(fix({ agent: 'cursor_cloud', payer_label: 'kensaurus' }))
    expect(host.querySelector('[data-testid="fix-row-payer"]')!.textContent).toBe('Cursor Cloud · kensaurus')
  })
})

describe('a fix that shipped in another PR (F1)', () => {
  const closed = { pr_url: 'https://github.com/o/r/pull/1307', pr_number: 1307, pr_state: 'closed' as const, merged_at: null }

  it('a closed fix of a report marked fixed by hand offers the link, and opens its details', () => {
    const onToggle = vi.fn()
    render(fix({ ...closed, report_status: 'fixed', report_fix_state: 'resolved' }), onToggle)
    const line = host.querySelector('[data-testid="fix-row-link-shipped"]')
    expect(line?.textContent).toContain('PR #1307 closed without merging.')
    const btn = line!.querySelector('button')!
    expect(btn.textContent).toBe('Shipped in another PR? Link it')
    act(() => btn.dispatchEvent(new MouseEvent('click', { bubbles: true })))
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('the row says "Shipped in PR #N" with the link once linked', () => {
    render(fix({ ...closed, pr_state: 'merged', merged_at: '2026-12-03T05:40:09Z', merged_via_pr_number: 1339, merged_via_pr_url: 'https://github.com/o/r/pull/1339', report_status: 'fixed', report_fix_state: 'resolved' }))
    const link = host.querySelector('[data-testid="fix-row-shipped-in"]') as HTMLAnchorElement
    expect(link.textContent).toBe('Shipped in PR #1339 ↗')
    expect(link.getAttribute('href')).toBe('https://github.com/o/r/pull/1339')
    expect(host.querySelector('[data-testid="fix-row-link-shipped"]')).toBeNull()
  })

  it('an open or merged fix offers no link', () => {
    render(fix({ ...closed, pr_state: 'open' }))
    expect(host.querySelector('[data-testid="fix-row-link-shipped"]')).toBeNull()
    render(fix({ ...closed, pr_state: 'merged', merged_at: '2026-12-03T05:40:09Z' }))
    expect(host.querySelector('[data-testid="fix-row-link-shipped"]')).toBeNull()
  })
})

// MB-007: the row says what became of "Ask for changes".
describe('changes a person asked for', () => {
  it('says needs you with the reason, and who is making them', () => {
    const line = () => host.querySelector('[data-testid="fix-row-changes"]')
    render(fix({}))
    expect(line()).toBeNull()
    render(fix({ changes: { state: 'making', line: 'Cursor (grok-4.7) is making the changes a person asked for.' } }))
    expect(line()!.textContent).toBe('Cursor (grok-4.7) is making the changes a person asked for.')
    // One word per status everywhere: the Queue says Changing too.
    expect(pills()).toEqual(expect.arrayContaining([['running', 'Changing']]))
    expect(line()!.className).toContain('text-fg-muted')
    // Finished reads apart from in progress.
    render(fix({ changes: { state: 'made', line: 'Cursor (grok-4.7) made the changes a person asked for.' } }))
    expect(line()!.className).toMatch(/(^| )text-fg( |$)/)
    render(fix({ changes: { state: 'needs_person', line: 'The changes a person asked for were not made. The pull request is still open.' } }))
    expect(line()!.textContent).toBe('Needs you: The changes a person asked for were not made. The pull request is still open.')
  })
})

describe('a row for a reader who may not start a fix (lead, 2026-12-18)', () => {
  const retry = () => [...host.querySelectorAll('button')].find((b) => /^Retry/.test(b.textContent ?? ''))
  it('with a retry handler the row offers Retry; without one (a viewer) it does not, and the PR link shows instead', () => {
    const failed = fix({ status: 'failed', retryable: true, pr_url: 'https://github.com/o/r/pull/3', pr_number: 3 })
    render(failed)
    expect(retry()).toBeDefined()
    render(failed, vi.fn(), false, null)
    expect(retry()).toBeUndefined()
    expect(host.querySelector('a[href="https://github.com/o/r/pull/3"]')).not.toBeNull()
  })
})

describe('the row action of a finished fix with an open pull request', () => {
  it('shows a labelled Ask for changes button on the row, and clicking it opens the dialog without opening the row', async () => {
    const onToggle = vi.fn()
    render(fix({ status: 'completed', project_id: 'p1', pr_url: 'https://github.com/o/r/pull/1435', pr_number: 1435, pr_state: 'open', merged_at: null }), onToggle)
    const ask = host.querySelector('[data-testid="fix-ask-for-changes"]') as HTMLButtonElement | null
    expect(ask?.textContent).toBe('Ask for changes')
    await act(async () => {
      ask!.click()
    })
    expect(document.querySelector('[data-testid="fix-ask-for-changes-text"]')).not.toBeNull()
    expect(onToggle).not.toHaveBeenCalled()
  })

  it('shows no Ask for changes button once the pull request is merged', () => {
    render(fix({ status: 'merged', project_id: 'p1', pr_url: 'https://github.com/o/r/pull/1435', pr_number: 1435, pr_state: 'merged', merged_at: '2026-12-05T10:00:00Z' }))
    expect(host.querySelector('[data-testid="fix-ask-for-changes"]')).toBeNull()
  })
})

// Report 078fccc7: the button on a finished fix's row was a bare arrow, so nobody found Ask for changes behind it.
describe('the details button', () => {
  it('says what it opens, and its accessible name is the word on it', () => {
    const onToggle = vi.fn()
    const button = () => host.querySelector('[data-testid="fix-row-details"]') as HTMLButtonElement
    render(fix({ pr_url: 'https://github.com/o/r/pull/7', pr_number: 7, pr_state: 'open' }), onToggle)
    expect(button().textContent).toBe('Details')
    expect(button().hasAttribute('aria-label')).toBe(false)
    expect(button().getAttribute('aria-expanded')).toBe('false')
    act(() => button().click())
    // Once: the click does not reach the row, which would close it again.
    expect(onToggle).toHaveBeenCalledTimes(1)
    render(fix({ pr_url: 'https://github.com/o/r/pull/7', pr_number: 7, pr_state: 'open' }), onToggle, true)
    expect(button().textContent).toBe('Hide details')
    expect(button().getAttribute('aria-expanded')).toBe('true')
  })
})
