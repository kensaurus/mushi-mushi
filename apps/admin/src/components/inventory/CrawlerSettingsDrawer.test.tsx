/**
 * @vitest-environment jsdom
 *
 * Saving the crawler's address used to ask for a stored cookie again, and removed a scripted login the
 * form could not show (2026-12-24). A stored sign-in now stays unless a person picks another.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch } = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))

import { CrawlerSettingsDrawer, type CrawlerSettings } from './CrawlerSettingsDrawer'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const SETTINGS: CrawlerSettings = {
  crawler_base_url: 'https://staging.example.com',
  crawler_auth: { type: 'scripted', config: { login_path: '/login' } },
  synthetic_monitor_enabled: false,
  synthetic_monitor_allow_mutations: false,
  synthetic_monitor_target_url: null,
  synthetic_monitor_cadence_minutes: 15,
}

let host: HTMLDivElement
let root: Root
const onSaved = vi.fn()

beforeEach(async () => {
  apiFetch.mockReset().mockResolvedValue({ ok: true, data: {} })
  onSaved.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () => root.render(createElement(CrawlerSettingsDrawer, { path: '/settings', settings: SETTINGS, onSaved, onClose: vi.fn() })))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const submit = () => act(async () => (document.querySelector('form') as HTMLFormElement).requestSubmit())
const pick = (value: string) =>
  act(async () => {
    const select = document.querySelector('select') as HTMLSelectElement
    select.value = value
    select.dispatchEvent(new Event('change', { bubbles: true }))
  })
const sent = () => JSON.parse(String((apiFetch.mock.calls[0]![1] as RequestInit).body)) as Record<string, unknown>

describe('CrawlerSettingsDrawer', () => {
  it('leaves the stored sign-in alone when only other things change', async () => {
    expect(document.querySelector('select')?.textContent).toContain('Keep the stored one: Scripted login at /login')
    await submit()
    expect(sent()).toEqual({
      crawler_base_url: 'https://staging.example.com',
      synthetic_monitor_enabled: false,
      synthetic_monitor_allow_mutations: false,
      synthetic_monitor_target_url: null,
    })
    expect(onSaved).toHaveBeenCalled()
  })

  it('removes it only when a person picks None', async () => {
    await pick('none')
    await submit()
    expect(sent()).toMatchObject({ crawler_auth_config: null })
  })

  it('does not save a cookie or a token with nothing in it', async () => {
    await pick('bearer')
    await submit()
    expect(apiFetch).not.toHaveBeenCalled()
    expect(document.body.textContent).toContain('Paste the bearer token.')
  })
})
