/**
 * @vitest-environment jsdom
 *
 * G1 (2026-12-06): the API took reopenWindowMin (ADR 0120 pt 2: a resolved alert that happens again
 * within the window reopens its own Slack message) but Alert rules had no field, so a team could not
 * stop flapping alerts from re-posting. The field saves the window with the rest of the rules.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ calls: [] as Array<{ path: string; body: unknown }> }))
vi.mock('../../lib/supabase', () => ({
  apiFetchMutate: vi.fn(async (path: string, init?: { body?: string }) => {
    api.calls.push({ path, body: init?.body ? JSON.parse(init.body) : null })
    return { ok: true, data: {} }
  }),
}))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { OpsAlertRules } from './OpsAlertRules'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const RULES = {
  available: true,
  releaseMode: 'daily' as const,
  warnDelivery: 'digest' as const,
  digestHour: 9,
  timezone: 'Asia/Tokyo',
  quietStartHour: null,
  quietEndHour: null,
  escalateAfterMin: null,
  escalateTo: null,
  reopenWindowMin: 0,
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  api.calls = []
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Alert rules: a resolved alert that happens again (G1)', () => {
  it('offers the window and saves it with the rules', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(OpsAlertRules, { rules: RULES, orgId: 'o1', canEdit: true, onSaved: () => {} })))
    })
    const select = host.querySelector<HTMLSelectElement>('[data-testid="ops-reopen-window"]')!
    expect(select).not.toBeNull()
    expect([...select.options].map((o) => o.textContent)).toEqual([
      'Post a new message',
      'Reopen its message within 1 hour',
      'Reopen its message within 6 hours',
      'Reopen its message within 1 day',
    ])
    expect(select.value).toBe('0')
    const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(select, '360')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const save = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Save rules')!
    await act(async () => {
      save.click()
    })
    expect(api.calls).toHaveLength(1)
    expect((api.calls[0]!.body as { rules: { reopenWindowMin: number } }).rules.reopenWindowMin).toBe(360)
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('keeps a window set outside the console as its own choice', async () => {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(OpsAlertRules, { rules: { ...RULES, reopenWindowMin: 90 }, orgId: 'o1', canEdit: true, onSaved: () => {} })))
    })
    const select = host.querySelector<HTMLSelectElement>('[data-testid="ops-reopen-window"]')!
    expect(select.value).toBe('90')
  })
})
