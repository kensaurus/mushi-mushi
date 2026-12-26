/**
 * @vitest-environment jsdom
 *
 * A service's last answers on Integrations: a column is an answer, a cross is none, a ring is a check
 * that did not run. A check that got no answer has no height, so it never reads as a fast one.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { AnswerMarks, answersInWords } from './AnswerMarks'
import type { HealthRow } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const row = (id: number, status: HealthRow['status'], latency_ms: number | null): HealthRow => ({
  id: String(id), kind: 'github', status, latency_ms, message: null, source: 'cron', checked_at: `2026-12-24T0${id}:00:00Z`,
})
// Newest first, as the server sends them.
const ROWS = [row(5, 'ok', 200), row(4, 'down', 9000), row(3, 'degraded', 400), row(2, 'unknown', null), row(1, 'ok', 100)]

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
const draw = (rows: HealthRow[], time = false) => act(() => root.render(createElement(AnswerMarks, { rows, time })))
const marks = () => [...host.querySelectorAll<HTMLElement>('[data-answer]')]

describe('AnswerMarks', () => {
  it('draws the oldest on the left, each kind of answer in its own shape', () => {
    draw(ROWS)
    expect(marks().map((m) => m.dataset.answer)).toEqual(['ok', 'unknown', 'degraded', 'down', 'ok'])
    expect(marks()[3]!.querySelector('[data-status="failed"]')).not.toBeNull()
    expect(marks()[1]!.querySelector('[data-status="idle"]')).not.toBeNull()
  })

  it('measures the columns against the slowest answer, never against a check that got none', () => {
    draw([row(3, 'ok', 200), row(2, 'down', 9000), row(1, 'ok', 100)])
    const [slowHalf, , full] = marks()
    expect(full!.style.height).toBe('14px')
    expect(slowHalf!.style.height).toBe('7px')
  })

  it('says it in words, with the time of the newest answer', () => {
    expect(answersInWords(ROWS)).toBe('Last 5 checks: 1 no answer, 1 answered with a problem, 2 answered, 1 not checked. The newest took 200 ms')
    expect(answersInWords([row(1, 'down', 30)])).toBe('Last check: 1 no answer')
    draw(ROWS, true)
    expect(host.textContent).toBe('200 ms')
    draw([row(2, 'down', 9000), row(1, 'ok', 100)], true)
    expect(host.textContent).toBe('')
  })

  it('draws at most fourteen, and nothing without a check', () => {
    draw(Array.from({ length: 20 }, (_, i) => ({ ...row(1, 'ok', 100), id: `r${i}` })))
    expect(marks()).toHaveLength(14)
    draw([])
    expect(host.innerHTML).toBe('')
  })
})
