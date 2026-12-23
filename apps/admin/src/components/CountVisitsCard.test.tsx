/**
 * @vitest-environment jsdom
 */

/** The "Count visits" switch saves on its own, only `visits`, and never shows a state it has not read. */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), invalidateApiCache: vi.fn() }))
const page = vi.hoisted(() => ({ state: {} as Record<string, unknown>, reload: vi.fn() }))
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }))
vi.mock('../lib/supabase', () => api)
vi.mock('../lib/toast', () => ({ useToast: () => toast }))
vi.mock('../lib/usePageData', () => ({ usePageData: () => ({ data: null, loading: false, error: null, reload: page.reload, ...page.state }) }))

import { CountVisitsCard } from './CountVisitsCard'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.clearAllMocks()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})
const render = async (state: Record<string, unknown>) => {
  page.state = state
  await act(async () => root.render(createElement(CountVisitsCard, { projectId: 'p1' })))
  return container.querySelector('[role="switch"]') as HTMLButtonElement | null
}

describe('CountVisitsCard', () => {
  it('turning it off sends visits: false, reads again and says how long it takes', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: { visits: false } })
    const toggle = await render({ data: { visits: true, productEvents: true, canEdit: true } })
    expect(toggle?.getAttribute('aria-checked')).toBe('true')
    await act(async () => toggle!.click())
    expect(api.apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p1/count-visits', { method: 'PUT', body: JSON.stringify({ visits: false }) })
    expect(page.reload).toHaveBeenCalled()
    expect(toast.success).toHaveBeenCalledWith('Visits are no longer counted', expect.stringContaining('up to a minute'))
  })

  it('a refused save says so and claims nothing', async () => {
    api.apiFetch.mockResolvedValue({ ok: false, error: { code: 'MIGRATION_PENDING', message: 'not yet' } })
    const toggle = await render({ data: { visits: true, productEvents: true, canEdit: true } })
    await act(async () => toggle!.click())
    expect(toast.error).toHaveBeenCalled()
    expect(toast.success).not.toHaveBeenCalled()
    expect(page.reload).not.toHaveBeenCalled()
  })

  it('shows no switch before the setting is read, and a retry when the read failed', async () => {
    expect(await render({ loading: true })).toBeNull()
    expect(await render({ error: 'The API did not answer.' })).toBeNull()
    expect(container.textContent).toContain('Could not read this setting')
    expect(container.textContent).toContain('Retry')
  })

  it.each([[true, 'On'], [false, 'Off']])('a member who may not change it still reads the state (%s)', async (visits, word) => {
    expect((await render({ data: { visits, productEvents: visits, canEdit: false } }))?.disabled).toBe(true)
    expect(container.querySelector('[data-testid="count-visits-state"]')?.textContent).toBe(word)
    expect(container.textContent).toContain('Only owners and admins')
  })
})
