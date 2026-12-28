// @vitest-environment jsdom
/**
 * FILE: apps/admin/src/components/fixes/TriedIt.test.tsx
 * PURPOSE: The answer to "does it work now?" is saved before it is said, and a refusal shows its reason.
 */
import type React from 'react'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const apiFetch = vi.fn()
let gate = 'can'
vi.mock('../../lib/supabase', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }))
const success = vi.fn()
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success }) }))
vi.mock('../../lib/fixGate', () => ({ useFixGate: () => gate }))
const { TriedIt, canSayIfItWorks } = await import('./TriedIt')
const { MemoryRouter, useLocation } = await import('react-router-dom')
const Where = () => <p data-testid="where">{useLocation().pathname}</p>
const show = (el: React.ReactNode) => act(() => root.render(<MemoryRouter><Where />{el}</MemoryRouter>))

let root: Root
let host: HTMLDivElement
const onChanged = vi.fn()
const press = async (id: string) => { await act(async () => { host.querySelector<HTMLButtonElement>(`[data-testid="${id}"]`)!.click() }) }

const settle = () => act(() => vi.advanceTimersByTime(1000))

beforeEach(() => {
  vi.useFakeTimers()
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  gate = 'can'
  apiFetch.mockReset()
  onChanged.mockReset()
  success.mockReset()
  host = document.body.appendChild(document.createElement('div'))
  root = createRoot(host)
  show(<TriedIt stands="live" reportId="r1" projectId="p1" bugPath="/reports/r1" onChanged={onChanged} />)
  settle()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

describe('TriedIt', () => {
  it.each([['tried-it-works', 'verified', 'Confirmed: it works.'], ['tried-it-back', 'reopened', 'It is open again']])('%s saves %s, then says so', async (id, status, words) => {
    apiFetch.mockResolvedValue({ ok: true, data: null })
    await press(id)
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/reports/r1?project_id=p1', { method: 'PATCH', body: JSON.stringify({ status }) })
    expect(success.mock.calls[0]![0]).toContain(words)
    expect(onChanged).toHaveBeenCalledOnce()
    // One answer: the buttons wait for the list that no longer asks.
    await press(id)
    expect(apiFetch).toHaveBeenCalledOnce()
    // The question leaves the page with the next read; the way back stays in the message.
    show(null)
    act(() => success.mock.calls[0]![2].onClick())
    expect(host.querySelector('[data-testid="where"]')!.textContent).toBe('/reports/r1')
  })

  it('does not take a second press for the next bug, which stands where this one was', async () => {
    apiFetch.mockResolvedValue({ ok: true, data: null })
    await press('tried-it-works')
    // The list took its time: what counts is when the next buttons appeared, and they show that they wait.
    settle()
    show(<TriedIt stands="live" key="r2" reportId="r2" projectId="p2" bugPath="/reports/r2" onChanged={onChanged} />)
    expect(host.querySelectorAll('button:not(:disabled)')).toHaveLength(0)
    await press('tried-it-works')
    expect(apiFetch).toHaveBeenCalledOnce()
    settle()
    await press('tried-it-works')
    expect(apiFetch).toHaveBeenLastCalledWith('/v1/admin/reports/r2?project_id=p2', expect.anything())
  })

  it('shows why the server refused, and leaves both answers open', async () => {
    apiFetch.mockResolvedValue({ ok: false, error: { code: 'PERSON_ONLY', message: 'Only a person can confirm this.' } })
    await press('tried-it-works')
    expect(host.querySelector('[role=alert]')?.textContent).toBe('Only a person can confirm this.')
    expect(host.querySelectorAll('button:not(:disabled)')).toHaveLength(2)
    expect(onChanged).not.toHaveBeenCalled()
  })

  it('on the bug itself asks for the one answer its page has no button for', () => {
    show(<TriedIt stands="live" key="bug" reportId="r1" projectId="p1" onChanged={onChanged} />)
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).toEqual(['It works now'])
  })

  it('offers nothing to someone who may only look', () => {
    gate = 'viewer'
    show(<TriedIt stands="live" key="viewer" reportId="r1" projectId="p1" bugPath="/reports/r1" onChanged={onChanged} />)
    expect(host.querySelector('[data-testid="tried-it"]')).toBeNull()
  })

  it('asks only about a live fix that nobody confirmed', () => {
    const row = (state: string, label: string) => ({ bug_state: { state, label } }) as Parameters<typeof canSayIfItWorks>[0]
    expect(canSayIfItWorks(row('live', 'Live'))).toBe(true)
    expect(canSayIfItWorks(row('live', 'Confirmed'))).toBe(false)
    expect(canSayIfItWorks(row('merged', 'Merged'))).toBe(false)
  })
})
