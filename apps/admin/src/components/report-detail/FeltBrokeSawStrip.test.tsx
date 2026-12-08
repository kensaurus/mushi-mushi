/**
 * @vitest-environment jsdom
 */

/**
 * The bug page's "Felt · Broke · Saw" strip (ADR 0131, N7): what the person felt, the layer
 * trace with a mark per hypothesis, and links to the evidence. Hidden without a breakdown.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { FeltBrokeSawStrip, type FeltBrokeSawReport } from './FeltBrokeSawStrip'
import { comprehensionProblems } from '../../lib/comprehension'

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

function render(report: FeltBrokeSawReport) {
  act(() => root.render(createElement(FeltBrokeSawStrip, { report })))
}
const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`)

const REPORT: FeltBrokeSawReport = {
  eb_primary: 'reg',
  eb_secondary: 'mis',
  reporter_feeling: 'lost_or_reverted',
  experience: {
    intent: 'save my expense',
    layer_trace: [
      { layer: 'fe', hypothesis: 'the list is not refetched after the save', predicts: 'a reload shows the row', test: 'reload after saving', test_result: 'refutes' },
      { layer: 'db', hypothesis: 'reads hit a replica that lags the write', predicts: 'the primary has the row', test: 'query both right after a save', test_result: 'supports' },
      { layer: 'api', hypothesis: 'the cache keeps the old list', predicts: null, test: null, test_result: null },
    ],
  },
  sentry_event_id: 'abc',
  network_logs: [{}],
  console_logs: [],
  custom_metadata: { replayPath: 'replays/1.json' },
}

describe('FeltBrokeSawStrip', () => {
  it('joins what the person felt with the trace and the evidence', () => {
    render(REPORT)
    const felt = byTestId('fbs-felt')!.textContent!
    expect(felt).toContain('Trying to save my expense')
    expect(felt).toContain('Something disappeared, went back, or happened twice')
    expect(felt).toContain('It went back')
    expect(felt).toContain("Numbers don't agree")

    const layers = Array.from(container.querySelectorAll('[data-testid="fbs-layer"]'))
    expect(layers.map((l) => l.getAttribute('data-mark'))).toEqual(['refutes', 'supports', 'untested'])
    expect(layers.map((l) => l.querySelector('[role="img"]')!.getAttribute('aria-label'))).toEqual(['Tested, ruled out', 'Tested, it held', 'Not tested yet'])
    expect(layers[1].textContent).toContain('Database')

    const saw = Array.from(byTestId('fbs-saw')!.querySelectorAll('a')).map((a) => [a.textContent, a.getAttribute('href')])
    expect(saw).toEqual([
      ['Sentry', '#report-sentry'],
      ['Replay', '#report-replay'],
      ['Network and trace', '#report-network'],
    ])
    // Codes never show.
    expect(container.textContent).not.toMatch(/\b(reg|mis|fe|db)\b/)
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('falls back to the reporter intent and says when nothing is traced', () => {
    render({ eb_primary: 'ack', user_intent: 'pay for my order', experience: null })
    expect(byTestId('fbs-felt')!.textContent).toContain('Trying to pay for my order')
    expect(byTestId('fbs-broke')!.textContent).toContain('No layer traced yet.')
    expect(byTestId('fbs-saw')!.textContent).toContain('Only the report itself.')
  })

  it('is hidden without a breakdown, or with no experience impact', () => {
    render({ eb_primary: null })
    expect(byTestId('felt-broke-saw')).toBeNull()
    render({ eb_primary: 'none' })
    expect(byTestId('felt-broke-saw')).toBeNull()
  })
})
