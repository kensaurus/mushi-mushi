/**
 * @vitest-environment jsdom
 */

/**
 * The Bugs list's "How it broke" chips (ADR 0131): plain family names, each a toggle on the
 * `breakdown` URL param; a code from Home shows as its own active chip.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BreakdownFilterChips } from './BreakdownFilterChips'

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

const chips = () => Array.from(container.querySelectorAll('button'))
const chip = (label: string) => chips().find((b) => b.textContent === label)!

describe('BreakdownFilterChips', () => {
  it('sets and clears the breakdown param by family', () => {
    const onSetFilter = vi.fn()
    act(() => root.render(createElement(BreakdownFilterChips, { value: '', onSetFilter })))
    expect(chips().map((b) => b.textContent)).toEqual(['Time', 'Reality', 'Failure', 'Words', 'Body and habit', 'Others'])
    act(() => chip('Reality').click())
    expect(onSetFilter).toHaveBeenLastCalledWith('breakdown', 'R')

    act(() => root.render(createElement(BreakdownFilterChips, { value: 'R', onSetFilter })))
    expect(chip('Reality').getAttribute('aria-pressed')).toBe('true')
    act(() => chip('Reality').click())
    expect(onSetFilter).toHaveBeenLastCalledWith('breakdown', '')
  })

  it('shows a code from a deep link as its own active chip, in words', () => {
    const onSetFilter = vi.fn()
    act(() => root.render(createElement(BreakdownFilterChips, { value: 'ack', onSetFilter })))
    const active = chip('Nothing happened')
    expect(active.getAttribute('aria-pressed')).toBe('true')
    act(() => active.click())
    expect(onSetFilter).toHaveBeenLastCalledWith('breakdown', '')
  })
})
