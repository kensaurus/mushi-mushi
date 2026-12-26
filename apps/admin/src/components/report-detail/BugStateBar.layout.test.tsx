/**
 * @vitest-environment jsdom
 */

/**
 * The status bar's rows, the panel's order (ADR 0153 §6): the steps, the mark (only when the steps do not
 * say it) with the line, then the one main button on a row of its own. At 390 px the line was once squeezed
 * into a five-line column between the mark and Try again (live walk 2026-12-08 finding 8): the button now
 * never shares its row. jsdom has no layout, so this checks the rows and the classes that make them.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../pipeline/SendToWorkerButton', () => ({
  SendToWorkerButton: () => null,
  useSendToWorker: () => ({ lanes: [], ids: [], busy: false, send: vi.fn() }),
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { BugStateBar } from './BugStateBar'
import type { BugState } from '../../lib/bugState'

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

const FAILED: BugState = {
  state: 'fix_failed',
  label: 'Fix failed',
  line: 'The last fix attempt failed before it opened a pull request. The details are below.',
  action: { kind: 'retry', label: 'Try again' },
  fix_offered: true,
}

function render(bugState: BugState, extra: Partial<Parameters<typeof BugStateBar>[0]> = {}) {
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(BugStateBar, { bugState, onDispatch: vi.fn(), onCopyPrompt: vi.fn(), dispatchBusy: false, githubConnected: true, ...extra }),
      ),
    )
  })
}

const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
const classes = (el: Element | null) => (el?.getAttribute('class') ?? '').split(/\s+/)

const follows = (a: Element | null, b: Element | null) => Boolean(a!.compareDocumentPosition(b!) & Node.DOCUMENT_POSITION_FOLLOWING)
const mark = () => byTestId('bug-state-chip')?.textContent ?? null
const steps = () => container.querySelector('[role="img"][aria-label^="Status:"]')?.getAttribute('aria-label') ?? null

describe('the rows of the status bar', () => {
  it('steps, then the mark with the line, then the main button on its own row, a full thumb high on a phone', () => {
    render(FAILED, { status: 'fixing' })
    const line = byTestId('bug-state-line')
    const button = byTestId('bug-state-action')
    expect(follows(container.querySelector('[role="img"]'), line)).toBe(true)
    expect(follows(line, button)).toBe(true)
    expect(byTestId('bug-state-chip')!.parentElement).toBe(line!.parentElement)
    expect(button!.parentElement).not.toBe(line!.parentElement)
    expect(classes(button)).toEqual(expect.arrayContaining(['flex-1', 'phone:min-h-11']))
  })

  it('has "Fix it" beside "Copy the fix prompt" on a phone where a fix may start, and asks the same way', () => {
    const ready: BugState = { state: 'diagnosed', label: 'Diagnosed', line: 'A fix can start.', action: { kind: 'fix', label: 'Copy the fix prompt' }, fix_offered: true }
    const onDispatch = vi.fn()
    const width = window.matchMedia
    const at = (phone: boolean) => { window.matchMedia = ((q: string) => ({ matches: phone && q.includes('639.98'), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia }
    at(true)
    render(ready, { fixOffered: true, onDispatch })
    expect(byTestId('bug-state-fix-it')?.textContent).toBe('Fix it')
    act(() => byTestId('bug-state-fix-it')!.click())
    expect(onDispatch).toHaveBeenCalledTimes(1)
    // Not where nothing may start, and not on a wide page, whose own "Fix it" stands below.
    for (const extra of [{ fixOffered: false }, { fixOffered: true, githubConnected: false }, { fixOffered: true, dispatchBlockedReason: 'Fixes are paused.' }]) {
      render(ready, extra)
      expect(byTestId('bug-state-fix-it')).toBeNull()
    }
    act(() => root.unmount())
    root = createRoot(container)
    at(false)
    render(ready, { fixOffered: true })
    expect(byTestId('bug-state-fix-it')).toBeNull()
    window.matchMedia = width
  })

  it("keeps the agent's answer and the decision below the line", () => {
    render({ ...FAILED, state: 'needs_you', label: 'Needs you', answer: 'A long answer from the agent.' })
    expect(follows(byTestId('bug-state-line'), byTestId('bug-state-answer-toggle'))).toBe(true)
    render(
      { ...FAILED, state: 'needs_you', label: 'Needs you', agent_verdict: 'needs_human', agent_reason: 'I need the store login.' },
      { decide: { reportId: 'r1', projectId: null, onDone: vi.fn() } },
    )
    expect(follows(byTestId('bug-state-line'), byTestId('bug-state-decide'))).toBe(true)
  })
})

describe('the steps and the mark never say two things', () => {
  const at = (state: BugState['state'], label: string, status: string, over: Partial<BugState> = {}) => render({ state, label, line: 'A line.', action: { kind: 'none', label: '' }, fix_offered: false, ...over }, { status })

  it('a state the steps already say has no mark', () => {
    at('diagnosed', 'Diagnosed', 'classified')
    expect([steps(), mark()]).toEqual(['Status: Sorted, step 2 of 5', null])
    at('drafting', 'Drafting', 'classified')
    expect([steps(), mark()]).toEqual(['Status: Fixing, step 3 of 5', null])
  })

  it('a merged fix is not Live, whatever the stored status says', () => {
    at('merged', 'Merged', 'fixed')
    expect([steps(), mark()]).toEqual(['Status: Fixing, step 3 of 5', 'Merged'])
    at('live', 'Live', 'fixed')
    expect([steps(), mark()]).toEqual(['Status: Live, step 4 of 5', 'Live'])
  })

  it('a failed fix, a reopened bug and a closed one keep their mark; a report that was only sorted is said by the step and the line', () => {
    at('fix_failed', 'Fix failed', 'fixing')
    expect(mark()).toBe('Fix failed')
    at('diagnosed', 'Sorted', 'classified')
    expect([steps(), mark(), byTestId('bug-state-line')!.textContent]).toEqual(['Status: Sorted, step 2 of 5', null, 'A line.'])
    at('diagnosed', 'Reopened', 'reopened', { reopened: { pr_number: 7, shipped_at: null, reopened_at: null, line: 'It came back.' } })
    expect(mark()).toBe('Reopened')
    at('closed', 'Closed', 'dismissed')
    expect([steps(), mark()]).toEqual([null, 'Closed'])
  })
})
