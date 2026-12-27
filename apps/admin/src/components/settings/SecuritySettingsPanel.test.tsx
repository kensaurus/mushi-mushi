/**
 * @vitest-environment jsdom
 *
 * Endpoint probes started in Settings: this page read their result only on a reload. It now follows a
 * run, started here or found running, to its end, and links to what it found.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ probes: null as unknown, reload: vi.fn(), started: undefined as undefined | (() => void) }))
vi.mock('../ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: true }) }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: path?.endsWith('/ai-probes') ? state.probes : { available: false }, loading: false, error: null, reload: state.reload }),
}))
vi.mock('../security/YourPasskeys', () => ({ YourPasskeys: () => null }))
vi.mock('../security/AiProbesSection', () => ({ AiProbesSection: ({ onRunStarted }: { onRunStarted?: () => void }) => { state.started = onRunStarted; return null } }))

import { SecuritySettingsPanel } from './SecuritySettingsPanel'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const probes = (id: string, running = false) => ({ available: true, running, lastRun: { id, trigger: 'manual', startedAt: '2026-12-26T00:00:00Z', finishedAt: '2026-12-26T00:01:00Z', summary: null } })
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers()
  state.reload.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})
const render = () => act(async () => root.render(createElement(MemoryRouter, null, createElement(SecuritySettingsPanel))))
const line = () => host.querySelector('[data-testid="settings-probes-run"]')!

describe('endpoint probes started in Settings', () => {
  it('are followed to their end', async () => {
    state.probes = probes('a')
    await render()
    expect(line().textContent).toBe('')
    await act(async () => state.started!())
    expect(line().textContent).toContain('The probes run now.')
    await act(async () => void vi.advanceTimersByTime(10_000))
    expect(state.reload).toHaveBeenCalled()
    state.probes = probes('b')
    await render()
    expect(line().querySelector('a')!.getAttribute('href')).toBe('/security?view=probes')
  })

  it('found running are followed too, and say when no result came', async () => {
    state.probes = probes('a', true)
    await render()
    expect(line().getAttribute('data-state')).toBe('running')
    await act(async () => void vi.advanceTimersByTime(15 * 60_000))
    expect(line().textContent).toContain('No result after 15 minutes.')
  })
})
