/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/settings/AcceptanceCheckSettingsCard.test.tsx
 * PURPOSE: D20's triage setting lives in Settings → Web tools: off by default, three choices in
 *          plain words, each saying a check counts only once a person approves it; an owner or
 *          admin changes it, everyone else reads it; a pending server says so instead of a dead
 *          switch.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiFetchMutate: vi.fn() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('../../lib/supabase', () => api)
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))

import { AcceptanceCheckSettingsCard } from './AcceptanceCheckSettingsCard'

const PROJECT = '11111111-1111-4111-8111-111111111111'
const PATH = `/v1/admin/projects/${PROJECT}/acceptance-checks/settings`

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  api.apiFetch.mockReset()
  api.apiFetchMutate.mockReset().mockResolvedValue({ ok: true, data: { mode: 'review' } })
  toast.success.mockReset()
  toast.error.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function render(data: { ready: boolean; mode: string; canChange: boolean }) {
  api.apiFetch.mockResolvedValue({ ok: true, data })
  await act(async () => {
    root.render(createElement(AcceptanceCheckSettingsCard, { projectId: PROJECT }))
    await flush()
  })
}
const segment = (name: string) => [...container.querySelectorAll<HTMLButtonElement>('[role="radiogroup"] button')].find((b) => b.textContent === name)

describe('AcceptanceCheckSettingsCard', () => {
  it('reads the app\'s setting and says, in plain words, that a person must approve a check', async () => {
    await render({ ready: true, mode: 'off', canChange: true })
    expect(api.apiFetch).toHaveBeenCalledWith(PATH)
    const text = container.textContent ?? ''
    // Text walls round 3: the short name keeps "a person approves" on screen; the sentence is the (i)'s.
    expect(text).toContain('Counts once a person approves')
    const hint = Array.from(container.querySelectorAll('[aria-label]')).map((el) => el.getAttribute('aria-label') ?? '')
    expect(hint.some((l) => l.includes('It counts as proof of a fix only after a person approves it.'))).toBe(true)
    expect(text).toContain('Only when someone asks on the bug page.')
    expect(segment('Off')?.getAttribute('aria-checked')).toBe('true')
  })

  it('an owner or admin changes it; only the mode is sent', async () => {
    await render({ ready: true, mode: 'off', canChange: true })
    await act(async () => {
      segment('Review')!.click()
      await flush()
    })
    expect(api.apiFetchMutate).toHaveBeenCalledWith(PATH, { method: 'PUT', body: JSON.stringify({ mode: 'review' }) })
    expect(toast.success).toHaveBeenCalledWith('Acceptance checks at triage: Review')
    expect(container.textContent).toContain('Runs once a person approves it.')
  })

  it('everyone else reads it and is told who can change it', async () => {
    await render({ ready: true, mode: 'auto', canChange: false })
    expect(container.textContent).toContain('Only an owner or admin can change this.')
    expect(container.textContent).toContain('Counts once a person approves it.')
    // The choice in words, and nothing to press (ADR 0147: no dead buttons).
    expect(container.querySelector('[data-testid="setting-value"]')).not.toBeNull()
    expect(container.querySelector('[role="radiogroup"]')).toBeNull()
    expect(api.apiFetchMutate).not.toHaveBeenCalled()
  })

  it('says when the server does not have the setting yet', async () => {
    await render({ ready: false, mode: 'off', canChange: true })
    expect(container.textContent).toContain('This setting becomes available after the next server update.')
    expect(container.querySelector('[role="radiogroup"]')).toBeNull()
  })
})
