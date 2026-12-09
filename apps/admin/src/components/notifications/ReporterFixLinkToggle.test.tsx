/**
 * @vitest-environment jsdom
 *
 * "Link reporters to the fix PR" (plan A2, §I.5): off by default, saved only
 * when the setting reads back changed, and the helper says what the PR page
 * shows before anyone turns it on.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))

import { ReporterFixLinkToggle } from './ReporterFixLinkToggle'

async function flush() {
  await act(async () => {
    for (let i = 0; i < 5; i += 1) await Promise.resolve()
  })
}

describe('ReporterFixLinkToggle', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    mocks.apiFetch.mockReset()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function mount() {
    act(() => root.render(createElement(ReporterFixLinkToggle)))
    await flush()
  }

  function toggle(): HTMLButtonElement {
    return container.querySelector('button[role="switch"]')!
  }

  it('shows the stored value (off by default) and warns what the PR page shows', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: {} })
    await mount()
    expect(toggle().getAttribute('aria-checked')).toBe('false')
    expect(container.textContent).toContain('Link reporters to the fix PR')
    expect(container.textContent).toContain('Off by default')
    expect(container.textContent).toContain("other reports' summaries")
    expect(container.textContent).toContain('only if your repository is public')
  })

  it('turns the link on and confirms it from the saved setting', async () => {
    let stored = false
    mocks.apiFetch.mockImplementation(async (_path: string, init?: RequestInit) => {
      if (init?.method === 'PATCH') {
        stored = JSON.parse(String(init.body)).reporter_fix_link
        return { ok: true }
      }
      return { ok: true, data: { reporter_fix_link: stored } }
    })
    await mount()
    await act(async () => toggle().click())
    await flush()
    const patch = mocks.apiFetch.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'PATCH')
    expect(JSON.parse(String((patch![1] as RequestInit).body))).toEqual({ reporter_fix_link: true })
    expect(toggle().getAttribute('aria-checked')).toBe('true')
    expect(container.textContent).toContain('Reporters now see a "See the fix" link on fixed reports.')
  })

  it('says "not saved" when the server answered ok but kept nothing', async () => {
    mocks.apiFetch.mockImplementation(async (_path: string, init?: RequestInit) =>
      init?.method === 'PATCH' ? { ok: true } : { ok: true, data: { reporter_fix_link: false } },
    )
    await mount()
    await act(async () => toggle().click())
    await flush()
    expect(container.textContent).toContain('Not saved')
    expect(toggle().getAttribute('aria-checked')).toBe('false')
  })

  it("shows the server's refusal for a non-admin", async () => {
    mocks.apiFetch.mockImplementation(async (_path: string, init?: RequestInit) =>
      init?.method === 'PATCH'
        ? { ok: false, error: { code: 'FORBIDDEN', message: 'Only organization owners and admins can turn the fix link for reporters on or off.' } }
        : { ok: true, data: { reporter_fix_link: false } },
    )
    await mount()
    await act(async () => toggle().click())
    await flush()
    expect(container.textContent).toContain('Only organization owners and admins')
  })
})
