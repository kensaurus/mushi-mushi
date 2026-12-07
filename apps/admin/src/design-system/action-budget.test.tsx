/**
 * @vitest-environment jsdom
 *
 * The button hierarchy (owner 2026-12-06: "all the buttons are same color? … users need less
 * verbosity and more intuitive user design"). lib/actionBudget.ts reads a rendered page: a row shows
 * at most 2 visible actions (its one recommended action and ⋯), and a row, card or dialog has at
 * most one filled primary. The /fixes row showed 4-5 identical outlined buttons.
 */
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: vi.fn(async () => ({ ok: true, data: null })),
  apiFetchMutate: vi.fn(async () => ({ ok: true, data: null })),
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: { hosts: [], lanes: [{ id: 'l1', name: 'glot', projectId: 'p1', kind: 'fix', mine: true, config: {} }] }, loading: false, error: null, reload: () => {} }),
}))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), push: vi.fn() }) }))

import { actionBudgetProblems } from '../lib/actionBudget'
import { AgentVerdictChoices } from '../components/fixes/AgentVerdictChoices'
import { Btn } from '../components/ui'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const html = (s: string) => {
  const el = document.createElement('div')
  el.innerHTML = s
  return el
}

describe('action budget checker', () => {
  it('flags a row with more than 2 visible actions (the old /fixes row)', () => {
    const el = html('<div data-action-row><button>Not a code bug</button><button>It is fixed: close</button><button>Answer and try again</button><button>Send to my worker</button></div>')
    expect(actionBudgetProblems(el)).toEqual(['row: 4 visible actions (Not a code bug | It is fixed: close | Answer and try again | Send to my worker)'])
  })

  it('flags two filled primaries in one dialog, and counts nothing inside a menu', () => {
    const p = 'data-button-strength="main"'
    expect(actionBudgetProblems(html(`<div role="dialog"><button ${p}>Save</button><button ${p}>Publish</button></div>`))).toEqual(['div: 2 primary buttons (Save | Publish)'])
    expect(actionBudgetProblems(html('<div data-action-row><button>Fix</button><button aria-label="more">⋯</button><ul role="menu"><li><button>A</button></li><li><button>B</button></li></ul></div>'))).toEqual([])
  })

  it('counts a filled button of any kind, as Btn draws it, and never an outline', () => {
    const host = document.createElement('div')
    const root = createRoot(host)
    const show = (a: 'fix' | 'open', b: 'send' | 'quiet') => act(() => root.render(createElement(MemoryRouter, null, createElement('section', null, createElement(Btn, { kind: a, children: 'A' }), createElement(Btn, { kind: b, children: 'B' })))))
    show('fix', 'send')
    expect(actionBudgetProblems(host)).toEqual(['section: 2 primary buttons (A | B)'])
    show('open', 'send')
    expect(actionBudgetProblems(host)).toEqual([])
    act(() => root.unmount())
  })
})

describe('the /fixes row keeps the budget for every verdict', () => {
  it.each(['needs_human', 'not_actionable', 'already_fixed', 'wrong_repo'])('%s: one recommended action and ⋯', async (verdict) => {
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(AgentVerdictChoices, { reportId: 'r1', projectId: 'p1', verdict, onDone: () => {}, checkCommit: true, question: 'Which version?' })))
    })
    expect(actionBudgetProblems(host)).toEqual([])
    act(() => root.unmount())
    host.remove()
  })
})
