/**
 * @vitest-environment jsdom
 */

/**
 * The bug page's "Felt · Broke · Saw" strip (ADR 0131, N7): what the person felt, the layer
 * trace with a mark per hypothesis, and links to the evidence. Hidden without a breakdown.
 * ADR 0133: the evidence in words and kinds of sign, never a model's number; a person corrects
 * the breakdown with "Not how it broke?".
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { FeltBrokeSawStrip, type FeltBrokeSawReport } from './FeltBrokeSawStrip'
import { comprehensionProblems } from '../../lib/comprehension'
import { apiFetch } from '../../lib/supabase'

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

function render(report: FeltBrokeSawReport, onChanged?: () => void) {
  act(() => root.render(createElement(FeltBrokeSawStrip, { report, onChanged })))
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
    // Words (the feeling), a picture (the replay) and a trace (the Sentry event): two kinds agree.
    // One line per claim (P1-C): what happened, how it broke, is it fixed.
    expect(byTestId('fbs-claim-happened')!.textContent).toBe('What happened: Two kinds of evidence agree')
    expect(byTestId('fbs-claim-broke')!.textContent).toBe('How it broke: Who named it is not recorded')
    expect(byTestId('fbs-claim-fixed')!.textContent).toBe('Is it fixed: No fix yet')
    const signs = Array.from(byTestId('fbs-signs')!.querySelectorAll('[data-sign]')).map((e) => [e.getAttribute('data-sign'), e.getAttribute('data-present')])
    expect(signs).toEqual([['symbol', 'true'], ['icon', 'true'], ['index', 'true']])

    // Codes never show.
    expect(container.textContent).not.toMatch(/\b(reg|mis|fe|db)\b/)
    expect(comprehensionProblems(container)).toEqual([])
  })

  it("never shows a model's own number, in text or in attributes (ADR 0133)", () => {
    render({ ...REPORT, experience: { ...REPORT.experience, p: null, layer_trace: [{ layer: 'db', hypothesis: 'replica lag', confidence: 0.95, test_result: 'supports' }] } })
    expect(container.innerHTML).not.toMatch(/\d+(\.\d+)?\s?%/)
    expect(container.innerHTML).not.toMatch(/aria-valuenow/)
  })

  it('counts only failures in the logs, keeps a stored reproduction, and shows the probability word only when calibrated', () => {
    render({ eb_primary: 'ack', user_intent: 'pay', console_logs: [{ level: 'log' }], network_logs: [{ status: 200 }] })
    expect(byTestId('fbs-claim-happened')!.textContent).toBe('What happened: One sign')
    expect(byTestId('fbs-signs')!.querySelector('[data-sign="index"]')!.getAttribute('data-present')).toBe('false')

    render({ eb_primary: 'ack', user_intent: 'pay', experience: { grade: { level: 'E3', signs: ['symbol'] }, p: 0.9 } })
    expect(byTestId('fbs-claim-happened')!.textContent).toBe('What happened: Likely, reproduced')
  })

  it("\"Not how it broke?\" sends the person's label and reason, and marks it as theirs", async () => {
    const onChanged = vi.fn()
    render({ ...REPORT, id: 'r1' }, onChanged)
    expect(byTestId('fbs-by-person')).toBeNull()
    expect(comprehensionProblems(container)).toEqual([])
    act(() => (byTestId('fbs-correct') as HTMLElement).click())
    const select = document.body.querySelector('[data-testid="fbs-correct-code"]') as HTMLSelectElement
    // "No experience impact" is not offered (it would hide this strip and the way back).
    expect(Array.from(select.options).map((o) => o.textContent)).not.toContain('No experience impact')
    expect(Array.from(select.options).find((o) => o.value === 'reg')!.disabled).toBe(true)
    act(() => {
      select.value = 'mis'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const box = document.body.querySelector('[data-testid="fbs-correct-reason"]') as HTMLInputElement
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'the total is wrong')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const save = Array.from(document.body.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Save')!
    await act(async () => save.click())
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/reports/r1', expect.objectContaining({ method: 'PATCH' }))
    expect(JSON.parse(String((vi.mocked(apiFetch).mock.calls[0]![1] as { body: string }).body))).toEqual({
      breakdown: { primary: 'mis', reason: 'the total is wrong' },
    })
    expect(onChanged).toHaveBeenCalled()

    render({ ...REPORT, eb_primary: 'mis', experience: { ...REPORT.experience, source: 'person' } })
    expect(byTestId('fbs-by-person')!.textContent).toContain('set by a person')
    // No reload handler, no control.
    expect(byTestId('fbs-correct')).toBeNull()
  })

  it('falls back to the reporter intent and says when nothing is traced', () => {
    render({ eb_primary: 'ack', user_intent: 'pay for my order', experience: null })
    expect(byTestId('fbs-felt')!.textContent).toContain('Trying to pay for my order')
    expect(byTestId('fbs-broke')!.textContent).toContain('No layer traced yet.')
    expect(byTestId('fbs-saw')!.textContent).toContain('Only the report itself.')
  })

  it('a first read with words and a picture says two kinds agree it happened, and only the breakdown is provisional (P1-C)', () => {
    render({
      eb_primary: 'mis', source: 'widget', description: 'the total is wrong', screenshot_url: 'https://x/s.png',
      experience: { source: 'stage1', grade: { level: 'E1', signs: ['symbol'] } },
      status: 'classified', bug_state: { state: 'diagnosed' },
    })
    expect(byTestId('fbs-claim-happened')!.textContent).toBe('What happened: Two kinds of evidence agree')
    expect(byTestId('fbs-claim-happened')!.hasAttribute('data-provisional')).toBe(false)
    expect(byTestId('fbs-claim-broke')!.textContent).toBe('How it broke: First read, not checked yet')
    expect(byTestId('fbs-claim-broke')!.getAttribute('data-provisional')).toBe('true')
    expect(byTestId('fbs-claim-fixed')!.textContent).toBe('Is it fixed: No fix yet')
    expect(container.textContent).not.toContain('One sign')
    expect(comprehensionProblems(container)).toEqual([])

    render({ eb_primary: 'mis', description: 'x', experience: { source: 'stage2' }, status: 'fixed', bug_state: { state: 'live' } })
    expect(byTestId('fbs-claim-broke')!.textContent).toBe('How it broke: Checked by the diagnosis')
    expect(byTestId('fbs-claim-fixed')!.textContent).toBe('Is it fixed: Live, not confirmed yet')
    expect(byTestId('fbs-claim-fixed')!.getAttribute('data-provisional')).toBe('true')
  })

  it('is hidden without a breakdown, or with no experience impact', () => {
    render({ eb_primary: null })
    expect(byTestId('felt-broke-saw')).toBeNull()
    render({ eb_primary: 'none' })
    expect(byTestId('felt-broke-saw')).toBeNull()
  })
})
