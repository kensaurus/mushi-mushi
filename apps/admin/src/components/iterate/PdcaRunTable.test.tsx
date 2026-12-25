/**
 * @vitest-environment jsdom
 *
 * On a phone the run list is one row a run: the row opens the run, whose panel has Trigger and Abort.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ phone: true }))
vi.mock('../../lib/useMediaQuery', () => ({ useMediaQuery: () => state.phone }))

import { PdcaRunTable } from './PdcaRunTable'
import type { PdcaRun } from './types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const run = { id: 'r1', target_url: 'https://shop.example.test/basket', status: 'queued', persona: 'accessibility', current_iteration: 0, iterations_target: 4, final_score: null, created_at: '2026-12-20T00:00:00Z' } as unknown as PdcaRun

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

it('the whole row opens the run on a phone, with its state in words', () => {
  state.phone = true
  const onOpen = vi.fn()
  act(() => root.render(<PdcaRunTable runs={[run]} projectName={null} onOpen={onOpen} onAbort={vi.fn()} onTrigger={vi.fn()} />))
  expect(host.querySelector('table')).toBeNull()
  const row = host.querySelector('li button') as HTMLButtonElement
  expect(row.textContent).toContain('shop.example.test/basket')
  expect(row.textContent).toContain('Queued')
  act(() => row.click())
  expect(onOpen).toHaveBeenCalledWith(run)
})

it('a wide screen keeps the table with its buttons', () => {
  state.phone = false
  act(() => root.render(<PdcaRunTable runs={[run]} projectName={null} onOpen={vi.fn()} onAbort={vi.fn()} onTrigger={vi.fn()} />))
  expect(host.querySelector('table')).not.toBeNull()
  expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(expect.arrayContaining(['Trigger', 'Abort']))
})
