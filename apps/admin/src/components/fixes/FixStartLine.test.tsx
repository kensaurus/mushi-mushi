/** @vitest-environment jsdom */
/**
 * REGRESSION (2027-01-01): every app waited for somebody to press Fix, and only Settings said so. Fixes read
 * "Fixes are not paused" and Home "0 being fixed" beside open bugs.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ data: null as Record<string, unknown> | null, asked: [] as Array<string | null> }))
vi.mock('../../lib/usePageData', () => ({ usePageData: (path: string | null) => { h.asked.push(path); return { data: h.data } } }))

import { FixStartLine } from './FixStartLine'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement
const draw = () => act(() => root.render(<MemoryRouter><FixStartLine projectId="p1" /></MemoryRouter>))

beforeEach(() => {
  h.data = null
  h.asked = []
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

it.each([
  ['on_request', 'A fix starts when you press Fix.'],
  ['diagnose_only', 'Mushi Mushi explains bugs and writes no fixes.'],
  ['confident', 'A fix starts when you press Fix, or on its own for kinds of report whose fixes usually ship.'],
])('says what starts a fix (%s), with the way to change it', (autofix_mode, words) => {
  h.data = { autofix_mode, can_toggle: true }
  draw()
  expect(host.textContent).toBe(`${words} Change`)
  expect(host.querySelector('a')?.getAttribute('href')).toBe('/settings?tab=general#autofix-mode')
  expect(h.asked).toEqual(['/v1/admin/projects/p1/autofix'])
  // REGRESSION (2027-01-01): its own text colours were dark on the brown ground of Home.
  expect(host.innerHTML).not.toMatch(/\btext-(fg|link)/)
})

it('has no link for a person who may only look', () => {
  h.data = { autofix_mode: 'on_request', can_toggle: false }
  draw()
  expect(host.textContent).toBe('A fix starts when you press Fix.')
  expect(host.querySelector('a')).toBeNull()
})

it.each([null, {}, { autofix_mode: 'auto' }])('says nothing when the setting was not read (%j)', (data) => {
  h.data = data
  draw()
  expect(host.textContent).toBe('')
})
