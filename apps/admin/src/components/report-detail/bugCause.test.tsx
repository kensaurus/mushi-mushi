/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/report-detail/bugCause.test.tsx
 * PURPOSE: The open bug reads top to bottom: the title, what happened, how sure and why, what to do now, what
 *          fixes it, then who reported it and where.
 *          The cards below do not say any of it again, and keep what the page's top does not show.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReportDetail } from './types'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: null })), apiFetchMutate: vi.fn(async () => ({ ok: true, data: null })) }))
vi.mock('../../lib/reportPresence', () => ({ useReportPresence: () => ({ others: [] }) }))
vi.mock('./DeleteReportMenu', () => ({ DeleteReportMenu: () => null }))
vi.mock('./FixWithAgentPanel', () => ({ FixWithAgentPanel: () => null }))

import { bugCause } from './bugCause'
import { DiagnosisFixHero } from './DiagnosisFixHero'
import { ReportDetailHeader } from './ReportDetailHeader'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const TITLE = 'Checkout charges twice'
const STORY = 'The second press sends the same request because nothing answered yet.'
const CAUSE = 'The button is not locked while the first request is open.'
const r = (over: Partial<ReportDetail> = {}) =>
  ({
    id: 'r1', project_id: 'p1', project_name: 'harbour-shop', title: TITLE, summary: `${TITLE} — the second press sends the same request because nothing answered yet.`, description: 'I pressed it again.',
    category: 'bug', severity: 'high', status: 'classified', source: 'widget', confidence: 0.9, component: null, environment: { route: '/checkout' }, session_id: 's1', reporter_token_hash: 'a'.repeat(64),
    end_user_id: null, created_at: '2026-12-10T00:00:00Z', stage1_classification: {}, processing_error: null, custom_metadata: null,
    stage2_analysis: { rootCause: CAUSE, suggestedFix: 'Lock the button.', reproductionSteps: ['Press Pay', 'Press it again'] },
    ...over,
  }) as unknown as ReportDetail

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
const page = (report: ReportDetail) =>
  act(() =>
    root.render(
      createElement(MemoryRouter, null,
        createElement(ReportDetailHeader, { report, reporterShort: 'a', stateInHeader: true, state: createElement('div', { 'data-testid': 'what-now' }) }),
        createElement('div', { id: 'below' }, createElement(DiagnosisFixHero, { report, above: bugCause(report, TITLE) }))),
    ),
  )
const times = (text: string) => host.textContent!.split(text).length - 1

describe('what happened and why, at the top of the bug', () => {
  it('the story follows the title, the cause leads to what to do now, then the fix and the facts', () => {
    page(r())
    const cause = host.querySelector('[data-testid="bug-sure-why"]')!
    const fix = host.querySelector('[data-testid="bug-cause-fix"]')!
    const title = host.querySelector('[data-testid="report-detail-title"]')!
    const facts = [...host.querySelectorAll('[data-testid="bug-facts"] dt')]
    expect(facts.map((f) => f.textContent)).toEqual(['Filed by', 'App', 'Where', 'See also'])
    const order = [title, host.querySelector('[data-testid="bug-story"]')!, cause, host.querySelector('[data-testid="what-now"]')!, fix, ...facts]
    for (let i = 1; i < order.length; i++) expect(order[i - 1]!.compareDocumentPosition(order[i]!) & Node.DOCUMENT_POSITION_FOLLOWING, String(i)).toBeTruthy()
    expect(order[1]!.textContent).toContain(STORY)
    expect(cause.textContent).toContain(CAUSE)
    expect(fix.textContent).toContain('Lock the button.')
  })

  it('says each once, the fix too, and the diagnosis card keeps the steps', () => {
    page(r())
    expect([times(CAUSE), times(STORY), times(TITLE), times('Lock the button.')]).toEqual([1, 1, 1, 1])
    const below = host.querySelector('#below')!.textContent!
    for (const kept of ['How to reproduce', 'Press it again']) expect(below).toContain(kept)
  })

  it('calls a shaky cause a weak clue, and never calls any cause confirmed', () => {
    page(r({ confidence: 0.4 }))
    expect(host.querySelector('[data-testid="bug-why-word"]')!.textContent).toBe('Only a weak clue')
    page(r())
    expect(host.querySelector('[data-testid="bug-why-word"]')!.textContent).toBe('Likely, not confirmed')
  })

  it('draws `code` instead of its backticks, and two sentences without the dash that joined them', () => {
    page(r({ stage2_analysis: null, summary: 'After `mushi login` the saved key goes to a project folder. — The project setting replaces the address.' }))
    const story = host.querySelector('[data-testid="bug-story"]')!
    expect(story.textContent).toBe('After mushi login the saved key goes to a project folder. The project setting replaces the address.')
    expect(story.querySelector('code')!.textContent).toBe('mushi login')
  })

  it('without a full diagnosis the summary still shows once, and a bug with neither draws no empty block', () => {
    page(r({ stage2_analysis: null }))
    expect(times(STORY)).toBe(1)
    expect(host.querySelector('[data-testid="bug-why-word"]')!.textContent).toBe('Not known yet')
    expect(host.querySelector('[data-testid="bug-cause-fix"]')).toBeNull()
    page(r({ stage2_analysis: null, summary: TITLE, description: TITLE }))
    expect(host.querySelector('[data-testid="bug-story"]')).toBeNull()
    // The title says it all: the card below still answers, as before.
    expect(host.querySelector('#below')!.textContent).toContain(TITLE)
    // A summary that adds nothing gives way to the reporter's own words.
    page(r({ stage2_analysis: null, summary: TITLE }))
    expect(host.querySelector('[data-testid="bug-story"]')!.textContent).toBe('I pressed it again.')
  })

  it('shows Tried, Should and Got in the place of the story', () => {
    page(r({ stage1_classification: { action: 'Pressed Pay', expected: 'One charge', actual: 'Two charges' } as never }))
    expect(host.querySelector('[data-testid="bug-tale"]')!.textContent).toContain('Two charges')
    expect(host.querySelector('[data-testid="bug-story"]')).toBeNull()
  })

  it("a check's finding says its own words, once", () => {
    page(r({ source: 'library_modernizer', stage2_analysis: null, title: 'Update left-pad (major)', summary: null, description: 'Version 2 drops the default export.' } as never))
    expect(host.querySelector('[data-testid="bug-story"]')!.textContent).toBe('Version 2 drops the default export.')
    expect(host.querySelector('[data-testid="bug-why-word"]')!.textContent).toBe('The check says why')
  })

  it('keeps a root cause the summary stood in for', () => {
    page(r({ stage2_analysis: { suggestedFix: 'Lock the button.' } as never }))
    expect(times(STORY)).toBe(1)
  })
})

describe('a summary the server cut', () => {
  it('gives way to the words it was cut from', () => {
    page(r({ stage2_analysis: null, summary: 'The reset wipes the whole conversation when…', description: 'The reset wipes the whole conversation when one message fails.' }))
    expect(host.querySelector('[data-testid="bug-story"]')!.textContent).toBe('The reset wipes the whole conversation when one message fails.')
  })
})

describe("an audit's finding", () => {
  it('names the place, and the page never says that nobody looked into the cause', () => {
    page(r({ source: 'code_audit', confidence: 0.4, stage2_analysis: null, summary: null, description: `${TITLE}\nWhere: app/pay/button.tsx:42\nFix: Lock it.` } as never))
    expect(host.querySelector('[data-testid="bug-why-word"]')!.textContent).toBe('The audit says where')
    expect(host.querySelector('[data-testid="bug-sure-why"] code')!.textContent).toBe('app/pay/button.tsx:42')
    expect(host.textContent).not.toMatch(/Nobody has looked|no single root cause|Low confidence/)
    expect(host.querySelector('[data-testid="bug-how-sure"]')!.textContent).toBe('Read in the code')
    expect(host.querySelector('[data-testid="bug-sure-steps"]')!.getAttribute('data-steps')).toBe('1 of 3')
    expect(host.querySelector('[data-testid="bug-signs"]')!.textContent).toBe('An audit found it by reading the code. Nobody has seen it happen.')
  })
})
