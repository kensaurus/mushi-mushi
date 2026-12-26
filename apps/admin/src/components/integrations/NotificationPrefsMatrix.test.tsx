/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/integrations/NotificationPrefsMatrix.test.tsx
 * PURPOSE: The matrix renders the project's effective preferences, and hides
 *          itself only when they could not be loaded.
 *
 * Why (2026-09-23): the fix that stopped a failed load from rendering
 * all-ON defaults also treated a successful load with
 * `notification_prefs: null` (a project that never saved prefs) as a failure,
 * so those projects could not configure notifications at all. Null means
 * "server defaults", which are exactly DEFAULT_PREFS.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))

vi.mock('../../lib/supabase', () => api)

import { NotificationPrefsMatrix } from './NotificationPrefsMatrix'

const PROJECT = '11111111-1111-4111-8111-111111111111'

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

function switches(container: HTMLElement): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll<HTMLButtonElement>('button[role="switch"]'))
}

describe('NotificationPrefsMatrix', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    api.apiFetch.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function render(extra: { channelConnected?: boolean; canEdit?: boolean; onEventsOnChange?: (n: number | null) => void } = {}): Promise<void> {
    await act(async () => {
      root.render(createElement(NotificationPrefsMatrix, { projectId: PROJECT, ...extra }))
      await flush()
    })
  }

  it('shows someone who may only look what is on, with no switch to press and no Save', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: { notification_prefs: {} } })
    await render({ canEdit: false })
    expect(switches(container)).toHaveLength(0)
    expect(container.querySelector('select')).toBeNull()
    const values = [...container.querySelectorAll('[data-testid="notification-pref-value"]')].map((v) => v.textContent)
    expect(values.length).toBeGreaterThan(5)
    expect(values).toContain('On')
    expect(values).toContain('Off')
    expect(container.textContent).not.toContain('Save preferences')
  })

  // ADR 0120 (2026-12-05): "Findings from automated checks" is the one toggle off by default.
  it('renders every toggle ON when the project has never saved prefs, except automated findings', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: { notification_prefs: null } })
    await render()

    const toggles = switches(container)
    expect(toggles).toHaveLength(9)
    const automated = container.querySelector('button[aria-label="Findings from automated checks"]')
    expect(automated?.getAttribute('aria-checked')).toBe('false')
    expect(toggles.filter((t) => t !== automated).every((t) => t.getAttribute('aria-checked') === 'true')).toBe(true)
    expect(container.textContent).not.toContain("Couldn't load")
    // The Alert events panel is the card: the rows draw no second bordered box.
    expect(container.querySelector('[data-testid="notification-prefs-rows"]')!.className).not.toMatch(/\bborder\b|rounded/)
  })

  it('reflects saved prefs, defaulting the keys a project never set', async () => {
    api.apiFetch.mockResolvedValue({
      ok: true,
      data: { notification_prefs: { 'fix.failed': false } },
    })
    await render()

    const fixFailed = container.querySelector('button[aria-label="Fix attempt failed"]')
    const fixMerged = container.querySelector('button[aria-label="Fix merged"]')
    expect(fixFailed?.getAttribute('aria-checked')).toBe('false')
    expect(fixMerged?.getAttribute('aria-checked')).toBe('true')
  })

  it('hides the toggles and offers Retry when the request fails', async () => {
    api.apiFetch.mockResolvedValue({ ok: false, error: { code: 'INTERNAL' } })
    await render()

    expect(switches(container)).toHaveLength(0)
    expect(container.textContent).toContain("Couldn't load notification preferences")
    expect(container.textContent).toContain('Retry')
  })

  it('round-trips a saved suppression: it loads OFF and Save sends it back OFF', async () => {
    // GET /v1/admin/settings returns the raw project_settings row (snake_case).
    api.apiFetch.mockImplementation((_path: string, init?: { method?: string }) =>
      Promise.resolve(
        init?.method === 'PATCH'
          ? { ok: true }
          : { ok: true, data: { notification_prefs: { 'fix.merged': false, report_severity_min: 'high' } } },
      ),
    )
    await render()

    const fixMerged = container.querySelector('button[aria-label="Fix merged"]')
    expect(fixMerged?.getAttribute('aria-checked')).toBe('false')

    const save = Array.from(container.querySelectorAll('button')).find((b) => /Save preferences/.test(b.textContent ?? ''))
    expect(save).toBeTruthy()
    await act(async () => {
      save!.click()
      await flush()
    })
    const patch = api.apiFetch.mock.calls.find((c) => (c[1] as { method?: string } | undefined)?.method === 'PATCH')
    expect(patch).toBeTruthy()
    const body = JSON.parse((patch![1] as { body: string }).body) as { notification_prefs: Record<string, unknown> }
    expect(body.notification_prefs['fix.merged']).toBe(false)
    expect(body.notification_prefs.report_severity_min).toBe('high')
  })

  // Round-2 review 2026-11-18: eight toggles ON with no channel connected.
  it('disables the toggles and Save until a channel exists, and shows them unset', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: { notification_prefs: null } })
    await render({ channelConnected: false })
    expect(switches(container).every((t) => t.disabled)).toBe(true)
    // 2026-11-19: not eight dimmed ONs, and no second "connect a channel" sentence (the page's top row says it).
    expect(switches(container).every((t) => t.getAttribute('aria-checked') === 'false')).toBe(true)
    expect(container.querySelector('[data-testid="notification-prefs-no-channel"]')).toBeNull()
    const save = Array.from(container.querySelectorAll('button')).find((b) => /Save preferences/.test(b.textContent ?? ''))!
    expect(save.disabled).toBe(true)
  })

  it('reports how many events are on once loaded, and null when the load fails', async () => {
    const onEventsOnChange = vi.fn()
    api.apiFetch.mockResolvedValue({ ok: true, data: { notification_prefs: { 'fix.failed': false } } })
    await render({ onEventsOnChange })
    expect(onEventsOnChange).toHaveBeenLastCalledWith(7)
    expect(container.querySelector('[data-testid="notification-prefs-no-channel"]')).toBeNull()
    api.apiFetch.mockResolvedValue({ ok: false, error: { code: 'INTERNAL' } })
    act(() => root.unmount())
    root = createRoot(container)
    await render({ onEventsOnChange })
    expect(onEventsOnChange).toHaveBeenLastCalledWith(null)
  })
})
