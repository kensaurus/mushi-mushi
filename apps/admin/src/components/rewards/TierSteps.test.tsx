/**
 * @vitest-environment jsdom
 *
 * The tier ladder as steps: dots are people, and past twenty on a step one dot stands for several.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { TierSteps } from './TierSteps'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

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
const draw = (people: number[]) => {
  act(() => root.render(<TierSteps steps={people.map((n, i) => ({ slug: `t${i}`, name: `Step ${i}`, points: i * 100, people: n }))} />))
  return [...host.querySelectorAll('[data-testid="rewards-tier-step"]')]
}

it('draws one dot per person and says the number and the points in words', () => {
  const steps = draw([3, 0, 1])
  expect(steps.map((s) => s.querySelectorAll('[data-dot]').length)).toEqual([3, 0, 1])
  expect(steps.map((s) => s.getAttribute('aria-label'))).toEqual(['Step 0: 3 people, from 0 points', 'Step 1: 0 people, from 100 points', 'Step 2: 1 person, from 200 points'])
  expect(host.textContent).not.toContain('One dot')
})

it('lets one dot stand for several people on a full step, and says how many', () => {
  const steps = draw([311, 6])
  expect(steps.map((s) => s.querySelectorAll('[data-dot]').length)).toEqual([20, 1])
  expect(host.textContent).toContain('One dot is up to 16 people.')
})
