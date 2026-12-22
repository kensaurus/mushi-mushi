/**
 * @vitest-environment jsdom
 *
 * Report c87a84a3: the bug page had no Stop while a fix was drafting. It names
 * one run when pressed and stops that one only.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ calls: [] as string[], answer: { ok: true, data: { message: 'Stopped. The bug stays open.' } } as unknown }))
vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, o: { method?: string } = {}) => {
    state.calls.push(`${o.method ?? 'GET'} ${path}`)
    return state.answer
  },
}))

import { BugStateBar } from './BugStateBar'
import { stopTargetOf, type StopTarget } from './StopFixButton'
import type { BugState } from '../../lib/bugState'
import type { FixGate } from '../../lib/fixGate'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  state.calls = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const drafting = { state: 'drafting', label: 'Drafting', line: 'A coding agent is writing a fix.', action: { kind: 'none', label: '' }, fix_offered: false } as unknown as BugState
const onDone = vi.fn()
const draw = (target: StopTarget | null, fixGate: FixGate = 'can') =>
  act(() =>
    root.render(
      createElement(MemoryRouter, null, createElement(BugStateBar, {
        bugState: drafting, onDispatch: () => {}, onCopyPrompt: () => {}, dispatchBusy: false, githubConnected: true, fixGate, stop: target ? { target, onDone } : null,
      })),
    ),
  )
const button = () => host.querySelector<HTMLButtonElement>('[data-testid="bug-state-stop"]')
const confirm = () => [...document.querySelectorAll('button')].filter((b) => b.textContent === 'Stop this fix').at(-1)!

describe('Stop this fix', () => {
  it('while a fix is drafting, asks first and stops the run it was pressed for', async () => {
    draw({ kind: 'dispatch', id: 'job-1' })
    act(() => button()!.click())
    expect(state.calls).toEqual([])
    // Another fix starts while the question is open: the answer is still about the first one.
    draw({ kind: 'dispatch', id: 'job-2' })
    await act(async () => confirm().click())
    expect(state.calls).toEqual(['POST /v1/admin/fixes/dispatches/job-1/cancel'])
    expect(onDone).toHaveBeenCalled()
  })

  it("stops a worker's run through the claim route, which checks whose machine it is", async () => {
    draw({ kind: 'run', id: 'claim-1' })
    act(() => button()!.click())
    await act(async () => confirm().click())
    expect(state.calls).toEqual(['POST /v1/admin/work/claims/claim-1/stop'])
  })

  it('is absent for a viewer, and when nothing runs', () => {
    draw({ kind: 'run', id: 'claim-1' }, 'viewer')
    expect(button()).toBeNull()
    draw(null)
    expect(button()).toBeNull()
  })

  it("names this page's own dispatch first, then a worker's run, then the job the server names", () => {
    const report = { active_run: { id: 'c', lane: null, started_at: '' }, active_dispatch: { id: 'd' } }
    expect(stopTargetOf(report, { status: 'running', dispatchId: 'own' })).toEqual({ kind: 'dispatch', id: 'own' })
    expect(stopTargetOf(report, { status: 'failed', dispatchId: 'own' })).toEqual({ kind: 'run', id: 'c' })
    expect(stopTargetOf({ active_run: null, active_dispatch: { id: 'd' } }, { status: 'idle' })).toEqual({ kind: 'dispatch', id: 'd' })
    // An API older than the console sends no id.
    expect(stopTargetOf({ active_run: { lane: null, started_at: '' } }, { status: 'idle' })).toBeNull()
  })
})
