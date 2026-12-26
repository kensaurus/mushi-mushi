/**
 * @vitest-environment jsdom
 *
 * FILE: apps/admin/src/components/onboarding/IsItLiveCard.test.tsx
 * PURPOSE: "Is it live?" (adoption-research P1.3). On 2026-12-06 none of the 7
 *          outside projects had ever been seen on a deployed site; the furthest
 *          any got was localhost, and the console never said so. The card names
 *          the state in the shared status words, says the one next step, and
 *          never polls on a timer (load freeze, 2026-12-05).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => api)

import { IsItLiveCard, liveCopy } from './IsItLiveCard'

let root: Root | null = null
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  api.apiFetch.mockReset()
})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  host.remove()
  vi.useRealTimers()
})

async function render(props: { quietUntilSeen?: boolean } = {}) {
  root = createRoot(host)
  await act(async () => {
    root!.render(createElement(IsItLiveCard, { projectId: 'p1', ...props }))
  })
  await act(async () => {
    await Promise.resolve()
  })
}

describe('IsItLiveCard', () => {
  it('says OK with where and when once the button is seen on a live site, with no button to press', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: { state: 'live', sample: 'https://shop.example', seenAt: new Date().toISOString() } })
    await render()
    expect(api.apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p1/sdk-live', { cache: 'no-store' })
    expect(host.textContent).toContain('OK')
    expect(host.querySelector('[data-testid="is-it-live-text"]')?.textContent).toContain('live on shop.example')
    expect(host.textContent).not.toContain('Check again')
  })

  it('says Needs you and what to do when it was seen only on a dev machine', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: { state: 'local_only', sample: 'http://localhost:5173', seenAt: new Date().toISOString() } })
    await render()
    expect(host.textContent).toContain('Needs you')
    expect(host.querySelector('[data-testid="is-it-live-text"]')?.textContent).toMatch(/only on your computer \(localhost:5173\)\. You can report from there now: .* deploy the change/)
    expect(host.textContent).toContain('Check again')
  })

  it('stays quiet on the first-run screen until a key has checked in', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: { state: 'not_seen' } })
    await render({ quietUntilSeen: true })
    expect(host.querySelector('[data-testid="is-it-live"]')).toBeNull()
  })

  it('never asks again on a timer', async () => {
    vi.useFakeTimers()
    api.apiFetch.mockResolvedValue({ ok: true, data: { state: 'not_seen' } })
    await render()
    await act(async () => {
      vi.advanceTimersByTime(30 * 60_000)
    })
    expect(api.apiFetch).toHaveBeenCalledTimes(1)
  })

  it('says Not checked, never OK, when the check itself fails', async () => {
    api.apiFetch.mockResolvedValue({ ok: false, error: { code: 'X', message: 'x' } })
    await render()
    expect(host.textContent).toContain('Not checked')
    expect(host.textContent).not.toContain('OK')
  })
})

describe('liveCopy', () => {
  it('uses only the shared status words', () => {
    const now = Date.parse('2026-12-06T12:00:00Z')
    const states = [
      liveCopy({ state: 'live', sample: null, seenAt: '2026-12-06T11:00:00Z' }, now).state,
      liveCopy({ state: 'local_only', sample: null, seenAt: '2026-12-06T11:00:00Z' }, now).state,
      liveCopy({ state: 'server_only', seenAt: '2026-12-06T11:00:00Z' }, now).state,
      liveCopy({ state: 'not_seen' }, now).state,
    ]
    expect(states).toEqual(['ok', 'needs_you', 'needs_you', 'not_checked'])
  })
})
