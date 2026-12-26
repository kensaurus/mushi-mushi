// @vitest-environment jsdom
/** The drift score over the last checks: a check without a score is a gap in the line, never a 0. */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DriftTrend, driftChecks, driftStrokes } from './DriftTrend'

type Checks = Parameters<typeof driftChecks>[0]
const on = (day: number, score: number | null, status: Checks[number]['status'] = score === null ? 'error' : 'pass'): Checks[number] => ({ at: `2026-10-${String(day).padStart(2, '0')}T00:00:00Z`, score, status })

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const draw = (checks: Checks, small = false) => act(() => root.render(createElement(DriftTrend, { checks, small })))

describe('DriftTrend', () => {
  it('puts the checks in order and leaves out the one still running', () => {
    expect(driftChecks([on(9, 22), on(12, null, 'running'), on(1, 40)]).map((c) => c.score)).toEqual([40, 22])
  })

  it('breaks the line at a check without a score', () => {
    const checks = [on(1, 40), on(2, 30), on(3, null), on(4, 0), on(5, 12)]
    expect(driftStrokes(checks)).toEqual([[0, 1], [3, 4]])
    draw(checks)
    expect(host.querySelectorAll('[data-stroke]')).toHaveLength(2)
    expect(host.querySelectorAll('[data-check="scored"]')).toHaveLength(4)
    expect(host.querySelectorAll('[data-check="none"]')).toHaveLength(1)
    expect(host.textContent).toContain('1 check without a score')
    const said = host.querySelector('[role="img"]')!.getAttribute('aria-label')!
    expect(said).toMatch(/: no score/)
    // A real 0 is a score.
    expect(said).toMatch(/: 0,/)
  })

  it('in a row: the line, the newest dot, and a dot for a score with no line', () => {
    draw([on(1, 40), on(2, null), on(3, 30), on(4, 20)], true)
    expect(host.querySelectorAll('[data-check="scored"]')).toHaveLength(2)
    expect(host.textContent).not.toContain('without a score')
  })

  it('draws nothing for one check, or when none has a score', () => {
    draw([on(1, 40)])
    expect(host.innerHTML).toBe('')
    draw([on(1, null), on(2, null)])
    expect(host.innerHTML).toBe('')
  })
})
