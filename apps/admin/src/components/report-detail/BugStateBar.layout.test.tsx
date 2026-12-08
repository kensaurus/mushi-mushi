/**
 * @vitest-environment jsdom
 */

/**
 * The bug page's status bar on a phone (ADR 0131, live walk 2026-12-08 finding 8): at 390 px the
 * line ("The last fix attempt failed before it opened a pull request. The details are below.")
 * was squeezed into a five-line column between the "Fix failed" mark and Try again. Below `sm`
 * the mark and the main button share the first row and the line takes its own full-width row,
 * with the agent's answer and the decision still after it. jsdom has no layout, so this checks
 * the classes that do it; from `sm` up nothing changes.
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

describe('BugStateBar below sm (390 px)', () => {
  it('puts the line on its own full-width row, after the mark and the main button', () => {
    render(FAILED)
    expect(classes(byTestId('bug-state-line'))).toEqual(expect.arrayContaining(['max-sm:order-last', 'max-sm:basis-full']))
    // The mark pushes the button to the row's end, so the two share the first row.
    expect(classes(byTestId('bug-state-chip'))).toContain('max-sm:mr-auto')
  })

  it("keeps the agent's answer and the decision below the line", () => {
    render({ ...FAILED, state: 'needs_you', label: 'Needs you', answer: 'A long answer from the agent.' })
    const answer = container.querySelector('[data-testid="bug-state-answer-toggle"]')!.closest('div')
    expect(classes(answer)).toContain('max-sm:order-last')
    render(
      { ...FAILED, state: 'needs_you', label: 'Needs you', agent_verdict: 'needs_human', agent_reason: 'I need the store login.' },
      { decide: { reportId: 'r1', projectId: null, onDone: vi.fn() } },
    )
    expect(classes(byTestId('bug-state-decide'))).toContain('max-sm:order-last')
  })
})
