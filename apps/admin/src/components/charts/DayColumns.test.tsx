/**
 * @vitest-environment jsdom
 */

/**
 * Home's week chart split by who filed each day's reports (console review 2026-12-18 G2: one 60-report
 * audit day flattened every other day). The parts stack to the day's count, each has a key with a shape
 * and this week's total, and the label says each day's split.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DayColumns, type DayPart } from './DayColumns'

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

const NOW = Date.parse('2026-12-18T12:00:00Z')
const zeros = () => new Array(14).fill(0) as number[]
const people = zeros()
const audits = zeros()
const team = zeros()
people[12] = 2
audits[12] = 60
team[13] = 1
const parts: DayPart[] = [
  { key: 'people', label: 'from people', values: people, barClass: 'bg-part-teal-2', textClass: 'text-part-teal-2', glyph: '●' },
  { key: 'team', label: 'from your team', values: team, barClass: 'bg-part-grey-2', textClass: 'text-part-grey-2', glyph: '■' },
  { key: 'audits', label: 'from audits and agents', values: audits, barClass: 'bg-part-grey-1', textClass: 'text-part-grey-1', glyph: '▲' },
]
const values = people.map((v, i) => v + team[i]! + audits[i]!)

describe('DayColumns by who filed', () => {
  it("stacks each day's parts, the people at the bottom, and keys this week's totals", () => {
    act(() => root.render(createElement(DayColumns, { values, label: 'Bug reports', now: NOW, parts })))
    const spike = container.querySelector('[data-day="12"] [data-stack]')!
    expect(Array.from(spike.querySelectorAll('[data-part]')).map((e) => e.getAttribute('data-part'))).toEqual(['people', 'audits'])
    expect(container.querySelector('[data-testid="day-columns-key"]')!.textContent).toBe('●2from people this week■1from your team this week▲60from audits and agents this week')
    expect(container.querySelector('[data-testid="day-columns"]')!.getAttribute('aria-label')).toContain('62 (2 from people, 0 from your team, 60 from audits and agents)')
  })

  it('fills the column when the parts add up to less than 1, such as $0.63', () => {
    const cents: DayPart[] = [{ ...parts[0]!, values: [0.4] }, { ...parts[1]!, values: [0.23] }]
    act(() => root.render(createElement(DayColumns, { values: [0.63], label: 'AI spend', now: NOW, parts: cents, format: (n: number) => `$${n.toFixed(2)}` })))
    const grow = Array.from(container.querySelectorAll<HTMLElement>('[data-part]')).map((e) => Number(e.style.flexGrow))
    expect(grow.reduce((a, b) => a + b, 0)).toBeCloseTo(100)
  })

  it('without parts it draws one column per day, as before', () => {
    act(() => root.render(createElement(DayColumns, { values, label: 'Bug reports', now: NOW })))
    expect(container.querySelector('[data-stack]')).toBeNull()
    expect(container.querySelector('[data-testid="day-columns-key"]')).toBeNull()
  })
})
