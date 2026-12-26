/**
 * @vitest-environment jsdom
 *
 * One column per round against the run's target: a round nobody scored stays empty, never a zero.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { RoundColumns } from './RoundColumns'
import type { PdcaIteration } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const round = (n: number, score: number | null) => ({ id: `i${n}`, iteration_n: n, score }) as unknown as PdcaIteration
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it('draws what was scored, leaves the rest empty, and opens the round that is pressed', () => {
  const onPick = vi.fn()
  act(() => root.render(<RoundColumns rounds={[round(1, 0.4), round(2, null), round(3, 0.86)]} planned={5} target={0.8} current="i3" onPick={onPick} />))
  const columns = [...host.querySelectorAll('button')]
  expect(columns.map((b) => b.getAttribute('aria-label'))).toEqual(['Round 1: 40%', 'Round 2: not scored', 'Round 3: 86%'])
  expect(columns.map((b) => b.querySelector<HTMLElement>('[data-testid="round-fill"]')?.style.height ?? null)).toEqual(['40%', null, '86%'])
  expect(columns[2]!.getAttribute('aria-pressed')).toBe('true')
  act(() => columns[1]!.click())
  expect(onPick).toHaveBeenCalledWith(expect.objectContaining({ id: 'i2' }))
})

it('draws nothing before the first round', () => {
  act(() => root.render(<RoundColumns rounds={[]} planned={5} target={0.8} current={null} onPick={vi.fn()} />))
  expect(host.textContent).toBe('')
})
