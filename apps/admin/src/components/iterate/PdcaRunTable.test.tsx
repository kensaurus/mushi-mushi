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

it('Trigger spins while its run is being started', () => {
  state.phone = false
  act(() => root.render(<PdcaRunTable runs={[run]} projectName={null} busyIds={new Set(['r1'])} onOpen={vi.fn()} onAbort={vi.fn()} onTrigger={vi.fn()} />))
  expect(host.querySelector('tbody button[aria-busy="true"]')?.textContent).toContain('Trigger')
})

it('a run that has a score shows it beside its target; one that ended without says so, never zero', () => {
  state.phone = false
  const runs = [{ ...run, id: 'a', status: 'succeeded', final_score: 0.86, target_score: 0.8 }, { ...run, id: 'b', status: 'failed', target_score: 0.8 }, { ...run, id: 'c', target_score: 0.8 }] as PdcaRun[]
  act(() => root.render(<PdcaRunTable runs={runs} projectName={null} onOpen={vi.fn()} onAbort={vi.fn()} onTrigger={vi.fn()} />))
  const score = [...host.querySelectorAll('tbody tr')].map((r) => r.querySelectorAll('td')[3]!)
  expect(score[0]!.querySelector('[role="img"]')!.getAttribute('aria-label')).toBe('86%, target 80%')
  expect(score[1]!.textContent).toBe('Not scored')
  expect(score[2]!.textContent).toBe('')
})
