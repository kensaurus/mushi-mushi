/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/report-detail/ReportDiagnosisGraph.test.tsx
 * PURPOSE: The diagnosis graph renders every node as a button in its lane,
 *          opens on the first claim that needs a look, and a step in the path
 *          list, a node, or a "Based on" link all move the side panel.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReportDetail } from './types'
import { DiagnosisVerdict, ReportDiagnosisGraph } from './ReportDiagnosisGraph'
import { buildDiagnosisGraph } from '../../lib/reportDiagnosisGraph'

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
  description: 'Checkout total shows NaN after applying a coupon.',
  category: 'bug',
  severity: 'high',
  summary: 'Checkout total NaN',
  component: 'src/cart/Total.tsx',
  confidence: 0.62,
  status: 'classified',
  environment: { url: 'https://app.test/checkout', userAgent: 'Mozilla/5.0' },
  console_logs: [{ level: 'error', message: 'TypeError: total is undefined', timestamp: 1 }],
  network_logs: null,
  performance_metrics: null,
  screenshot_url: null,
  created_at: '2026-10-19T02:14:09Z',
  // One sign (a console error): the cause needs a look until a second kind of evidence agrees (ADR 0133, 0134).
  // Captured by the SDK on the error, so its text is not a person's words: one kind, as the stored
  // grade says (the graph recounts the signs as the page's "What happened" line does, N4).
  proactive_trigger: 'window-error',
  experience: { grade: { level: 'E1', signs: ['index'] } },
  stage1_model: 'claude-haiku-4-5',
  stage1_classification: { symptom: 'Total shows NaN', confidence: 0.9, category: 'bug', severity: 'high' },
  stage2_analysis: {
    rootCause: 'The coupon reducer returns undefined when the code is unknown.',
    suggestedFix: 'Default the discount to 0.',
    reproductionSteps: ['Add an item', 'Apply coupon XYZ'],
    confidence: 0.62,
  },
  judge_eval: null,
  fix_attempts: [],
} as unknown as ReportDetail

function render(): void {
  // Operator view: "from <stored field>" is asserted below.
  act(() => root.render(createElement(ReportDiagnosisGraph, { report: REPORT, showInternals: true })))
}

function panelTitle(): string {
  return container.querySelector('aside h4')?.textContent ?? ''
}

function click(el: Element | null | undefined): void {
  if (!el) throw new Error('element not found')
  act(() => (el as HTMLElement).click())
}

describe('ReportDiagnosisGraph', () => {
  it('shows the heading, the verdict and how many claims need a look', () => {
    render()
    const text = container.textContent ?? ''
    expect(text).toContain('How Mushi Mushi reached this diagnosis')
    expect(text).toContain('Likely cause, not confirmed')
    expect(text).toMatch(/\d+ things? to check/)
  })

  it("never shows the model's own confidence as a number; a weak claim says what to do (ADR 0133)", () => {
    render()
    expect(container.querySelector('[data-node-id="cause"]')?.textContent).toContain('check this')
    expect(container.innerHTML).not.toContain('62%')
  })

  it('renders every lane and every node as a button', () => {
    render()
    for (const lane of ['Evidence', 'Signals', 'Diagnosis', 'Checks', 'Fix']) {
      expect(container.querySelector(`section[aria-label^="${lane}:"]`), lane).not.toBeNull()
    }
    expect(container.querySelector('[data-node-id="console"]')?.textContent).toContain('1 console error')
    expect(container.querySelector('[data-node-id="cause"]')?.tagName).toBe('BUTTON')
  })

  it('opens on the root cause, the first marked claim on the path', () => {
    render()
    expect(panelTitle()).toContain('Root cause: The coupon reducer returns undefined')
    expect(container.querySelector('[data-node-id="cause"]')?.getAttribute('aria-pressed')).toBe('true')
    // Round-3 sweep 2026-11-19: the stored field is a tooltip on the title, not page text.
    expect(container.querySelector('aside')?.textContent).not.toContain('stage2_analysis')
    expect(container.querySelector('aside h4')?.getAttribute('title')).toBe('Read from stage2_analysis.rootCause')
  })

  it('outside operator accounts leaves out the stored field a claim was read from', () => {
    act(() => root.render(createElement(ReportDiagnosisGraph, { report: REPORT })))
    expect(panelTitle()).toContain('Root cause')
    expect(container.querySelector('aside')?.textContent).not.toContain('stage2_analysis')
  })

  it('keeps short reasoning a paragraph and out of the tab order', () => {
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(40)
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(40)
    const scrollWidth = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(80)
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(80)
    try {
      render()
      const why = container.querySelector('aside p.whitespace-pre-line')
      expect(why?.tagName).toBe('P')
      expect(why?.hasAttribute('tabindex')).toBe(false)
      expect(why?.hasAttribute('role')).toBe(false)
      expect(why?.textContent).toContain('coupon reducer')
      const box = why?.parentElement
      expect(box?.tagName).toBe('DIV')
      expect(box?.hasAttribute('tabindex')).toBe(false)
      expect(box?.hasAttribute('role')).toBe(false)
      expect(box?.className).toContain('max-h-64')
      expect(box?.className).toContain('overflow-y-auto')
    } finally {
      scrollHeight.mockRestore()
      clientHeight.mockRestore()
      scrollWidth.mockRestore()
      clientWidth.mockRestore()
    }
  })

  it('tabs to the reasoning box only when the text overflows', () => {
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(800)
    const clientHeight = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
    const scrollWidth = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(80)
    const clientWidth = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(80)
    try {
      render()
      const why = container.querySelector('aside p.whitespace-pre-line')
      expect(why?.tagName).toBe('P')
      expect(why?.hasAttribute('tabindex')).toBe(false)
      expect(why?.hasAttribute('role')).toBe(false)
      const box = why?.parentElement
      expect(box?.tagName).toBe('DIV')
      expect(box?.getAttribute('tabindex')).toBe('0')
      expect(box?.getAttribute('role')).toBe('region')
      expect(box?.getAttribute('aria-label')).toBe('Why Mushi Mushi believes this')
    } finally {
      scrollHeight.mockRestore()
      clientHeight.mockRestore()
      scrollWidth.mockRestore()
      clientWidth.mockRestore()
    }
  })

  it('numbers the path on its nodes, once, and a node and a "Based on" link each move the panel', () => {
    render()
    // The path is numbered on the nodes; no second list repeats their titles (R2 sweep 2026-11-18).
    expect(container.querySelector('ol[aria-label="Path to the diagnosis"]')).toBeNull()
    expect(container.querySelector('[data-node-id="report"] [data-testid="diagnosis-step"]')?.textContent).toBe('1.')
    expect(container.querySelector('[data-node-id="symptom"] [data-testid="diagnosis-step"]')?.textContent).toBe('2.')
    click(container.querySelector('[data-node-id="symptom"]'))
    expect(panelTitle()).toContain('Symptom: Total shows NaN')

    click(container.querySelector('[data-node-id="fixdir"]'))
    expect(panelTitle()).toContain('Suggested fix')

    const basedOn = Array.from(container.querySelectorAll('aside button')).find((b) => b.textContent === 'Root cause')
    click(basedOn)
    expect(panelTitle()).toContain('Root cause')
  })

  it('links a claim to its evidence section on the page', () => {
    render()
    click(container.querySelector('[data-node-id="console"]'))
    expect(container.querySelector('aside a[href="#report-console-logs"]')).not.toBeNull()
  })

  // ADR 0069: inside the page's "Why Mushi Mushi thinks this" fold the graph has no heading of its own.
  it('bare: the lanes and the panel without the card heading', () => {
    act(() => root.render(createElement(ReportDiagnosisGraph, { report: REPORT, bare: true })))
    expect(container.textContent).not.toContain('How Mushi Mushi reached this diagnosis')
    expect(container.querySelector('section[aria-label^="Evidence:"]')).not.toBeNull()
    expect(container.querySelector('[data-testid="diagnosis-node-panel"]')).not.toBeNull()
  })

  it('DiagnosisVerdict carries the verdict and the count for a fold summary', () => {
    act(() => root.render(createElement(DiagnosisVerdict, { graph: buildDiagnosisGraph(REPORT) })))
    expect(container.textContent).toContain('Likely cause, not confirmed')
    expect(container.textContent).toMatch(/\d+ things? to check/)
  })
})
