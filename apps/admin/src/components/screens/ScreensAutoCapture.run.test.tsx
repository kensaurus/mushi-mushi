/**
 * @vitest-environment jsdom
 *
 * A capture that runs on GitHub alone never reached the card's own "running" state, so its note stood
 * there until a reload. The card now asks by itself, drops the note when a capture ends, and says when
 * none came.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ data: null as unknown, reload: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: async () => ({ ok: true, data: { actionsUrl: 'https://github.com/acme/shop/actions' } }) }))
vi.mock('../../lib/usePageData', () => ({ usePageData: () => ({ data: state.data, loading: false, error: null, reload: state.reload }) }))
vi.mock('../../lib/useRecheckOnFocus', () => ({ useRecheckOnFocus: () => {} }))

import { ScreensAutoCapture } from './ScreensAutoCapture'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const READY = { repo: 'acme/shop', connected: true, installed: true, workflowPath: '.github/workflows/mushi-screens.yml', actionsUrl: null, pr: null, keyState: 'set', variableState: 'set' }
const run = (status: string, startedAt: string) => ({ status, url: 'https://github.com/acme/shop/actions/runs/1', startedAt })
let host: HTMLDivElement
let root: Root
beforeEach(() => {
  vi.useFakeTimers()
  state.reload.mockReset()
  state.data = { ...READY, lastRun: run('succeeded', '2026-12-20T00:00:00Z') }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})
const render = () => act(async () => root.render(createElement(MemoryRouter, null, createElement(ScreensAutoCapture, { projectId: 'p1' }))))
const capture = () => act(async () => [...host.querySelectorAll('button')].find((b) => /^Capture (now|again)/.test(b.textContent ?? ''))!.click())

it('asks by itself until the capture on GitHub has ended', async () => {
  await render()
  await capture()
  expect(host.textContent).toContain('Capture started on GitHub.')
  await act(async () => void vi.advanceTimersByTime(60_000))
  expect(state.reload.mock.calls.length).toBeGreaterThan(1)
  state.data = { ...READY, lastRun: run('running', '2026-12-26T00:00:00Z') }
  await render()
  expect(host.textContent).toContain('Capture started on GitHub.')
  state.data = { ...READY, lastRun: run('failed', '2026-12-26T00:00:00Z') }
  await render()
  expect(host.textContent).not.toContain('Capture started on GitHub.')
})

it('says so when no capture came', async () => {
  await render()
  await capture()
  await act(async () => void vi.advanceTimersByTime(90 * 60_000))
  expect(host.textContent).toContain('No screens after 90 minutes.')
})
