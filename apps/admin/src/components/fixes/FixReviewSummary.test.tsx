/**
 * @vitest-environment jsdom
 *
 * The Opus verdict is a status pill (merge ✓, hold ✕, fix-first slow,
 * reviewing runs), findings carry their severity shape, and a vital in the
 * summary is a graded badge (2026-11-18).
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FixReviewSummary } from './FixReviewSummary'
import type { FixReview, FixReviewExperience } from '../../lib/fixReview'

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

const base: FixReview = {
  state: 'merge',
  label: 'Merge',
  verdict: 'merge',
  fixesReport: true,
  risk: 'low',
  findings: [],
  scopeCreep: null,
  removesBehavior: [],
  needsHumanDecision: null,
  summary: null,
  rulesApplied: [],
} as unknown as FixReview

function render(review: FixReview) {
  act(() => root.render(createElement(FixReviewSummary, { review, loading: false, error: null, rerunning: false, onRerun: vi.fn() })))
}
const pillStatus = () => host.querySelector('[data-testid="status-pill"]')?.getAttribute('data-status')

describe('FixReviewSummary', () => {
  it('says when the server kept the review of this commit, and offers a paid one anyway (P2-14)', () => {
    const anyway = vi.fn()
    const note = 'Mushi Mushi already reviewed this commit, and nothing the review reads has changed since.'
    act(() => root.render(createElement(FixReviewSummary, { review: base, loading: false, error: null, rerunning: false, onRerun: vi.fn(), reusedNote: note, onRerunAnyway: anyway })))
    expect(host.textContent).toContain(note)
    const button = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Review it again anyway'))!
    act(() => button.click())
    expect(anyway).toHaveBeenCalledOnce()
    render(base)
    expect(host.textContent).not.toContain('Review it again anyway')
  })

  it('shows the line of the pull request comment and why the verdict was raised', () => {
    const heading = 'Look first: this removes something that was there'
    const verdictReason = 'Mushi Mushi set the verdict to "fix first": The diff removes existing behaviour.'
    render({ ...base, state: 'fix_first', verdict: 'fix_first', heading, verdictReason, removesBehavior: ['The old link'] })
    for (const text of [heading, verdictReason, 'The old link']) expect(host.textContent).toContain(text)
    render(base)
    expect(host.textContent).not.toContain('set the verdict')
  })

  it('says when the reviewer gave no answer in time, and offers the review again', () => {
    const queued = { ...base, state: 'queued', label: 'Reviewing', verdict: null } as FixReview
    const show = (late: boolean) => act(() => root.render(createElement(FixReviewSummary, { review: queued, loading: false, error: null, rerunning: false, onRerun: vi.fn(), late })))
    const line = () => host.querySelector('[data-testid="review-running"]')!.textContent
    show(false)
    expect(line()).toContain('Reading the diff')
    const before = host.querySelectorAll('button').length
    show(true)
    expect(line()).toContain('No answer from the reviewer yet.')
    expect(host.querySelectorAll('button').length).toBeGreaterThan(before)
  })

  it('draws the verdict as a status pill', () => {
    const note = () => host.querySelector('[data-testid="hold-note"]')
    render(base)
    expect(pillStatus()).toBe('passed')
    expect(note()).toBeNull()
    render({ ...base, state: 'hold', label: 'Hold', verdict: 'hold' })
    expect(pillStatus()).toBe('failed')
    // The word is explained where it stands, and only there.
    expect(note()).not.toBeNull()
    render({ ...base, state: 'fix_first', label: 'Fix first', verdict: 'fix_first' })
    expect(pillStatus()).toBe('slow')
    render({ ...base, state: 'queued', label: 'Reviewing', verdict: null })
    expect(pillStatus()).toBe('running')
    render({ ...base, state: 'not_reviewed', label: 'Not reviewed', verdict: null })
    expect(pillStatus()).toBe('idle')
  })

  it('gives each finding its severity shape and grades vitals in the summary', () => {
    render({
      ...base,
      state: 'fix_first',
      verdict: 'fix_first',
      summary: 'The change pushes LCP 6408ms on the home page',
      findings: [
        { severity: 'blocker', file: 'a.ts', line: 3, issue: 'Drops the guard', suggested_fix: '' },
        { severity: 'major', file: 'b.ts', line: null, issue: 'No test', suggested_fix: '' },
      ],
    } as FixReview)
    const severities = [...host.querySelectorAll('[data-severity]')]
    expect(severities.map((s) => s.getAttribute('data-severity'))).toEqual(['blocker', 'major'])
    expect(severities.every((s) => s.querySelector('svg'))).toBe(true)
    expect(host.querySelector('[data-testid="vital-LCP"]')).not.toBeNull()
  })
})

// ADR 0131: experience findings, show-only until 2027-01-05.
describe('FixReviewSummary experience findings', () => {
  const experience: FixReviewExperience = { restores_flow: 'partly', new_breakdowns: ['hab', 'dead', 'nonsense'], vertical_fit: 'yes', hypothesis_tested: 'unknown', hides_useful_seam: true }
  const rows = () => [...host.querySelectorAll('[data-testid="review-experience"] li')]

  it('shows one row per finding with a shared status word and plain labels, never codes', () => {
    render({ ...base, experience })
    const section = host.querySelector('[data-testid="review-experience"]')!
    expect(section.textContent).toContain('not part of the verdict')
    expect(rows()).toHaveLength(5)
    const text = section.textContent ?? ''
    expect(text).toContain('Moved what I knew · Stuck, no way forward')
    expect(text).not.toMatch(/\b(hab|dead|nonsense)\b/)
    const word = (key: string) => host.querySelector(`[data-row="${key}"] [data-status-word]`)?.getAttribute('data-status-word')
    expect(word('restores_flow')).toBe('needs_you')
    expect(word('vertical_fit')).toBe('ok')
    expect(word('hypothesis_tested')).toBe('not_checked')
    expect(word('hides_useful_seam')).toBe('needs_you')
  })

  it('leaves the verdict pill as it was', () => {
    render({ ...base, experience })
    expect(pillStatus()).toBe('passed')
  })

  it('shows nothing for an older review or before a verdict', () => {
    render(base)
    expect(host.querySelector('[data-testid="review-experience"]')).toBeNull()
    render({ ...base, state: 'queued', label: 'Reviewing', verdict: null, experience })
    expect(host.querySelector('[data-testid="review-experience"]')).toBeNull()
  })
})
