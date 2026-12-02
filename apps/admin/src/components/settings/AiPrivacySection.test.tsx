/**
 * @vitest-environment jsdom
 */

/**
 * Settings → AI keys → AI privacy (ADR 0096): the console reads the
 * project's OpenRouter data policy, saves a new level with one tap, and puts
 * the old level back when the save fails.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), invalidateApiCache: vi.fn() }))
vi.mock('../../lib/supabase', () => api)

import { AiPrivacySection, privacyLine } from './AiPrivacySection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve() })
}

const radio = (c: HTMLElement, label: string) =>
  Array.from(c.querySelectorAll('[role="radio"]')).find((b) => b.textContent === label) as HTMLButtonElement

describe('AiPrivacySection', () => {
  let container: HTMLDivElement
  let root: Root
  let saveOk = true

  beforeEach(() => {
    saveOk = true
    api.apiFetch.mockReset()
    api.apiFetch.mockImplementation(async (_path: string, init?: RequestInit) =>
      init?.method === 'PUT'
        ? saveOk
          ? { ok: true, data: JSON.parse(String(init.body)) }
          : { ok: false, error: { code: 'FORBIDDEN', message: 'Viewers have read-only access.' } }
        : { ok: true, data: { openRouterPrivacy: 'no_training' } },
    )
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('shows the saved level and saves a new one', async () => {
    act(() => root.render(createElement(AiPrivacySection)))
    await flush()
    expect(radio(container, "Don't train").getAttribute('aria-checked')).toBe('true')
    expect(container.textContent).toContain(privacyLine('no_training'))
    expect(container.textContent).not.toContain('Mushi Mushi’s own AI keys are not used')

    act(() => radio(container, 'Keep nothing').click())
    await flush()
    const put = api.apiFetch.mock.calls.find(([, init]) => init?.method === 'PUT')!
    expect(put[0]).toBe('/v1/admin/byok/ai-privacy')
    expect(JSON.parse(put[1].body)).toEqual({ openRouterPrivacy: 'zero_retention' })
    expect(container.textContent).toContain(privacyLine('zero_retention'))
    expect(container.textContent).toContain('Mushi Mushi’s own AI keys are not used')
  })

  it('a failed save puts the old level back and says why', async () => {
    saveOk = false
    act(() => root.render(createElement(AiPrivacySection)))
    await flush()
    act(() => radio(container, 'Any provider').click())
    await flush()
    expect(radio(container, "Don't train").getAttribute('aria-checked')).toBe('true')
    expect(container.textContent).toContain('Viewers have read-only access')
  })
})
