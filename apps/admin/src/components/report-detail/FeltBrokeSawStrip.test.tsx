/**
 * @vitest-environment jsdom
 */

/**
 * The bug page's "Felt · Broke · Saw" strip (ADR 0131, N7): what the person felt, the layer
 * trace with a mark per hypothesis, and links to the evidence. Hidden without a breakdown.
 * ADR 0133: the evidence in words and kinds of sign, never a model's number; a person corrects
 * the breakdown with "Not how it broke?".
 * Review r7 (2026-12-11): Felt names whose experience it is (reporter_kind); a first read shows
 * only its family below the bar and says when it changed; a check's finding reads "Would show as";
 * a layer's mark fills only after a real test; an absent trace says why.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
const gate = vi.hoisted(() => ({ shown: false }))
vi.mock('../../lib/firstReadAgreement', () => ({
  get FIRST_READ_SPECIES_SHOWN() {
    return gate.shown
  },
}))

import { FeltBrokeSawStrip, type FeltBrokeSawReport } from './FeltBrokeSawStrip'
import { comprehensionProblems } from '../../lib/comprehension'
import { apiFetch } from '../../lib/supabase'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  gate.shown = false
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
  // Completion review 2026-12-14: a monitor's intent is already a sentence; it read "Trying to The app attempted…".
  it('shows a monitor report\'s intent sentence without "Trying to"', () => {
    render({ ...REPORT, reporter_kind: 'machine', experience: { ...REPORT.experience!, intent: 'The app attempted to fetch word-sync data.' } })
    expect(byTestId('fbs-intent')!.textContent).toBe('The app attempted to fetch word-sync data.')
    expect(byTestId('fbs-felt')!.textContent).not.toContain('Trying to')
  })

  it('leaves out a sentence the head of the page says as Tried, and keeps the reporter\'s own', () => {
    const read = { action: 'The page set a preference.', expected: 'It saves.', actual: 'Denied.' }
    render({ ...REPORT, stage1_classification: read, experience: { ...REPORT.experience!, intent: 'The page set a preference. (expected: It saves.)' } })
    expect(byTestId('fbs-intent')).toBeNull()
    expect(byTestId('fbs-felt-heading')).not.toBeNull()
    render({ ...REPORT, stage1_classification: read, experience: { ...REPORT.experience!, intent: 'I want my words big' } })
    expect(byTestId('fbs-intent')!.textContent).toContain('I want my words big')
  })

  it('joins what the person felt with the trace and the evidence', () => {
    render(REPORT)
    const felt = byTestId('fbs-felt')!.textContent!
    expect(felt).toContain('Trying to save my expense')
    expect(felt).toContain('Something disappeared, went back, or happened twice')
    // North Star §3.3: how it broke is the Broke column's, not Felt's.
    const broke = byTestId('fbs-broke')!.textContent!
    expect(broke).toContain('It went back')
    expect(broke).toContain("Numbers don't agree")
    expect(felt).not.toContain('It went back')

    const layers = Array.from(container.querySelectorAll('[data-testid="fbs-layer"]'))
    // The model's own "supports" / "refutes" fill nothing: no test ran (review r7).
    expect(layers.map((l) => l.getAttribute('data-mark'))).toEqual(['untested', 'untested', 'untested'])
    expect(layers.map((l) => l.querySelector('[role="img"]')!.getAttribute('aria-label'))).toEqual(['Not tested yet', 'Not tested yet', 'Not tested yet'])
    expect(byTestId('fbs-broke-key')!.textContent).toBe('○ not tested. ● only once the check that found it failed before the fix and passed after it.')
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

  it('names whose experience it is from the stored reporter_kind', () => {
    const heading = (reporter_kind: string | null) => {
      render({ ...REPORT, reporter_kind })
      return [byTestId('fbs-felt-heading')!.textContent, byTestId('fbs-felt-by')!.textContent]
    }
    expect(heading('end_user')).toEqual(['Felt', 'by a user'])
    expect(heading('operator')).toEqual(['Felt', 'by your team'])
    expect(heading('agent')).toEqual(['Observed', 'by an agent'])
    expect(heading('machine')).toEqual(['Observed', 'by a monitor or check'])
    expect(heading(null)).toEqual(['Felt', ''])
  })

  it('quotes `code` without its backticks, also when the cut falls inside it', () => {
    render({ ...REPORT, description: 'After `mushi login` nothing happens.' })
    expect(byTestId('fbs-quote')!.textContent).toBe('“After mushi login nothing happens.”')
    render({ ...REPORT, description: `${'It stops every time I try this. '.repeat(4)}I ran \`mushi login --project-id 0000 --endpoint https://example.test/v1 --verbose\` and it stopped.` })
    expect(byTestId('fbs-quote')!.textContent).toMatch(/I ran mushi login.*…”$/)
    expect(byTestId('fbs-quote')!.textContent).not.toContain('`')
  })

  it('a first read below the bar shows only its family, its mark, and when it changed', () => {
    render({
      eb_primary: 'exp', eb_secondary: 'body', source: 'widget', reporter_kind: 'end_user', description: 'hard to review',
      experience: { source: 'stage1', history: [{ code: 'dead', at: '2026-12-10T05:00:00Z', why: 'Quick sort: blocked' }] },
    })
    const bd = byTestId('fbs-breakdown')!
    expect(bd.getAttribute('data-mark')).toBe('first_read')
    expect(bd.getAttribute('data-family-only')).toBe('true')
    expect(bd.textContent).toContain('Reality')
    expect(byTestId('fbs-felt')!.textContent).not.toMatch(/Not what I expected|Hard to use|Stuck, no way forward/)
    expect(byTestId('fbs-first-read-changed')!.textContent).toMatch(/^First read changed from Failure on 1[01] Dec$/)
    expect(byTestId('fbs-first-read-changed')!.getAttribute('title')).toBe('Quick sort: blocked')
    expect(comprehensionProblems(container)).toEqual([])

    gate.shown = true
    render({ eb_primary: 'exp', source: 'widget', experience: { source: 'stage1' } })
    expect(byTestId('fbs-breakdown')!.textContent).toContain('Not what I expected')
    expect(byTestId('fbs-first-read-changed')).toBeNull()
  })

  it("a check's finding reads as a prediction with its own mark", () => {
    render({ eb_primary: 'mis', source: 'ux_scorecard', reporter_kind: 'machine', experience: { source: 'stage2' } })
    const bd = byTestId('fbs-breakdown')!
    expect(bd.getAttribute('data-mark')).toBe('predicted')
    expect(bd.textContent).toContain('◌')
    expect(bd.textContent).toContain("Would show as: Numbers don't agree")
    expect(byTestId('fbs-felt')!.textContent).toContain('Observedby a monitor or check')
  })

  it('fills a layer only when the check that found it passed after the fix', () => {
    render({ ...REPORT, live_confirmation: { by: 'check', at: '2026-12-10T00:00:00Z' } })
    const marks = Array.from(container.querySelectorAll('[data-testid="fbs-layer"]')).map((l) => l.getAttribute('data-mark'))
    expect(marks).toEqual(['untested', 'confirmed', 'untested'])
  })

  it('an absent trace says whether logs came at all', () => {
    const trace = () => byTestId('fbs-signs')!.querySelector('[data-sign="index"]')!
    render({ eb_primary: 'ack', user_intent: 'pay', console_logs: [{ level: 'log' }], network_logs: [{ status: 200 }] })
    expect(trace().getAttribute('data-trace')).toBe('collected')
    expect(trace().textContent).toContain('(collected, no errors)')
    render({ eb_primary: 'ack', source: 'widget', sdk_package: '@mushi-mushi/web', user_intent: 'pay', console_logs: null, network_logs: null })
    expect(trace().getAttribute('data-trace')).toBe('not_collected')
    expect(trace().getAttribute('title')).toContain('capture is off')
    render({ ...REPORT })
    expect(trace().hasAttribute('data-trace')).toBe(false)
  })

  it('is hidden without a breakdown, or with no experience impact', () => {
    render({ eb_primary: null })
    expect(byTestId('felt-broke-saw')).toBeNull()
    render({ eb_primary: 'none' })
    expect(byTestId('felt-broke-saw')).toBeNull()
  })
  // ---- North Star R1/G6/G7 (the owner's spec 2026-12-14) ----------------------------------------

  it("quotes the reporter's own words in Felt, only when a person wrote them", () => {
    render({ ...REPORT, source: 'widget', reporter_kind: 'end_user', description: 'My expense vanished after I pressed save twice.' })
    expect(byTestId('fbs-quote')!.textContent).toBe('“My expense vanished after I pressed save twice.”')
    render({ ...REPORT, source: 'widget', description: `${'word '.repeat(60)}end` })
    expect(byTestId('fbs-quote')!.textContent!.length).toBeLessThan(170)
    expect(byTestId('fbs-quote')!.getAttribute('title')).toContain('end')
    // A Sentry event or a check is not a person's words.
    render({ ...REPORT, source: 'sentry', description: 'TypeError: x is undefined' })
    expect(byTestId('fbs-quote')).toBeNull()
  })

  it('puts the breakdown first in Broke, and one falsifier line under every hypothesis', () => {
    render(REPORT)
    const broke = byTestId('fbs-broke')!
    expect(broke.firstElementChild!.nextElementSibling!.getAttribute('data-testid')).toBe('fbs-breakdown')
    const lines = Array.from(container.querySelectorAll('[data-testid="fbs-falsifier"]'))
    expect(lines.map((l) => [l.textContent, l.getAttribute('data-stated')])).toEqual([
      ['Wrong if “reload after saving” does not show “a reload shows the row”', 'true'],
      ['Wrong if “query both right after a save” does not show “the primary has the row”', 'true'],
      ['No falsifier stated yet', 'false'],
    ])
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('shows the evidence rung first in Saw: ○ not reproduced, ◐ reproduced, ● a test failed before and passed after', () => {
    const rung = () => [byTestId('fbs-rung')!.getAttribute('data-rung'), byTestId('fbs-rung')!.textContent]
    render(REPORT)
    expect(rung()).toEqual(['unreproduced', '○Not reproduced yet'])
    expect(byTestId('fbs-saw')!.firstElementChild!.nextElementSibling!.getAttribute('data-testid')).toBe('fbs-rung')
    render({ ...REPORT, experience: { ...REPORT.experience, grade: { level: 'E3', signs: ['symbol'] } } })
    expect(rung()).toEqual(['reproduced', '◐Reproduced'])
    act(() => root.render(createElement(FeltBrokeSawStrip, { report: REPORT, guards: [{ state: 'active', testPath: 'e2e/save.spec.ts' }] })))
    expect(rung()).toEqual(['proven', '●A test failed before the fix and passed after it'])
    expect(byTestId('fbs-rung')!.getAttribute('title')).toBe('The test e2e/save.spec.ts failed before the fix and passed after it.')
    // The key is the Saw heading's tooltip now (text walls round 3), with the same words.
    expect(byTestId('fbs-rung-key')!.querySelector('[aria-label]')!.getAttribute('aria-label')).toBe('○ not reproduced · ◐ reproduced · ● a test failed before the fix and passed after')
    expect(comprehensionProblems(container)).toEqual([])
  })

  it('reads at 14 px: only a label, a tag or the marks\' key is 12 px, and a phone gets label: value rows (console review 2026-12-18, P1)', () => {
    render({
      ...REPORT,
      experience: { ...REPORT.experience, source: 'stage1', history: [{ code: 'dead', at: '2026-12-10T05:00:00Z', why: 'Quick sort: blocked' }] },
    })
    // The lines that used to be 12 px are on the page: the first read's change, the falsifiers, the key.
    expect(byTestId('fbs-first-read-changed')).not.toBeNull()
    expect(container.querySelectorAll('[data-testid="fbs-falsifier"]').length).toBeGreaterThan(0)
    expect(byTestId('fbs-broke-key')).not.toBeNull()
    const small = /(^|\s)text-(2xs|3xs)(\s|$)/
    // A value (a dd and what it holds) inherits the strip's 14 px. A dt is a label; the key under
    // Broke and a provenance tag are caveat-level words (ADR 0147 §2).
    const twelve = Array.from(container.querySelectorAll('dd, dd *'))
      .filter((el) => small.test(el.getAttribute('class') ?? ''))
      .map((el) => el.getAttribute('data-testid') ?? el.tagName)
    expect(twelve.filter((id) => id !== 'fbs-broke-key' && id !== 'provenance-tag')).toEqual([])
    expect(container.querySelector('dl')!.className).toMatch(/(^|\s)text-xs(\s|$)/)
    for (const id of ['fbs-felt', 'fbs-broke', 'fbs-saw']) {
      const cls = byTestId(id)!.className
      expect(cls, id).toContain('grid-cols-[5.5rem_minmax(0,1fr)]')
      expect(cls, id).toContain('@min-[44.25rem]:block')
    }
    // The strip's own width decides, and an element never matches its own container.
    const list = container.querySelector('dl')!
    expect(list.className).toContain('@min-[44.25rem]:grid-cols-3')
    expect(list.className).not.toContain('@container')
    expect(byTestId('felt-broke-saw')!.className).toContain('@container')
  })
})
