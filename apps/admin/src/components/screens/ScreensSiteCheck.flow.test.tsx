/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/screens/ScreensSiteCheck.flow.test.tsx
 * PURPOSE: "Check my website" for an app with no address saved (live walk
 *          2026-12-01: 6 of 8 apps were refused, and no Settings tab could
 *          store one): the field is filled with the best known address, an
 *          owner saves it and checks in one click, a viewer is told who can,
 *          and "Try again" on a failed site check really runs it again.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const P = '1000000f-0000-4000-8000-000000000000'
const mocks = vi.hoisted(() => ({ usePageData: vi.fn(), apiFetchMutate: vi.fn() }))
vi.mock('../../lib/usePageData', () => ({ usePageData: mocks.usePageData }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: mocks.apiFetchMutate }))

import { ScreensSiteCheck } from './ScreensSiteCheck'

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.apiFetchMutate.mockReset()
  // The start is refused, so the test never drives a run.
  mocks.apiFetchMutate.mockResolvedValue({ ok: false, error: { message: 'stop here' } })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const info = (over: Record<string, unknown> = {}) => ({ url: null, suggested: 'https://kensaur.us/yen-yen', canSave: true, firecrawl: true, maxPages: 25, perPageUsd: 0.05, groupUsd: 0.08, active: null, ...over })

function mount(data: unknown, props: Record<string, unknown> = {}, state: { loading?: boolean; error?: string | null } = {}) {
  mocks.usePageData.mockReturnValue({ data, loading: state.loading ?? false, error: state.error ?? null, reload: vi.fn() })
  act(() => root.render(createElement(ScreensSiteCheck, { projectId: P, onDone: vi.fn(), onFailed: vi.fn(), ...props })))
}

const startButton = () => host.querySelector<HTMLButtonElement>('[data-testid="screens-site-check-start"]')!

describe('Check my website with no address saved', () => {
  it('fills in the best known address and lets an owner save it and check in one click', async () => {
    mount(info())
    expect(host.querySelector<HTMLInputElement>('input[type="url"]')!.value).toBe('https://kensaur.us/yen-yen')
    expect(startButton().textContent).toBe("Use https://kensaur.us/yen-yen as this app's address")
    await act(async () => startButton().click())
    const [url, init] = mocks.apiFetchMutate.mock.calls[0]
    expect(url).toBe(`/v1/admin/projects/${P}/ux-site-check`)
    expect(JSON.parse(init.body)).toEqual({ url: 'https://kensaur.us/yen-yen', viewport: 'phone', save: true })
    expect(host.textContent).toContain('stop here')
  })

  it('tells someone who cannot save it who can, and only checks', async () => {
    mount(info({ canSave: false }))
    expect(startButton().textContent).toBe('Check my site')
    expect(host.querySelector('[data-testid="screens-site-check-address"]')?.textContent).toMatch(/An owner or admin can save it in Settings, General/)
    await act(async () => startButton().click())
    expect(JSON.parse(mocks.apiFetchMutate.mock.calls[0][1].body)).toEqual({ url: 'https://kensaur.us/yen-yen', viewport: 'phone' })
  })

  it('never drives a folder of screenshots the server is reviewing as if it were a website check', async () => {
    await act(async () => mount(info({ url: 'https://glot.example', suggested: null, active: { runId: '20261213-100000-ab12', status: 'running', kind: 'upload_review' } })))
    expect(mocks.apiFetchMutate).not.toHaveBeenCalled()
    await act(async () => mount(info({ url: 'https://glot.example', suggested: null, active: { runId: '20261213-100000-cd34', status: 'running', kind: 'site_check' } })))
    expect(mocks.apiFetchMutate.mock.calls[0]?.[0]).toBe(`/v1/admin/projects/${P}/ux-site-check/20261213-100000-cd34/advance`)
  })

  it('with an address saved, it is a plain check', () => {
    mount(info({ url: 'https://glot.example', suggested: null }))
    expect(startButton().textContent).toBe('Check my site')
    expect(host.querySelector('[data-testid="screens-site-check-address"]')).toBeNull()
    // The checks run against the address saved in Settings, not Home's live site: the field says so (r8 walk #22).
    expect(host.querySelector('input[type="url"]')!.closest('label')!.textContent).toContain("Your app's web address (Settings › General)")
  })

  // Live walk 2026-12-01: "Try again" on a failed check only switched tabs.
  it('"Try again" on a failed site check starts it again with its address and size', async () => {
    mount(info({ url: 'https://glot.example', suggested: null }), { retry: { url: 'https://glot.example/app', viewport: 'desktop', at: 1 } })
    await act(async () => { await Promise.resolve() })
    expect(mocks.apiFetchMutate).toHaveBeenCalledTimes(1)
    expect(JSON.parse(mocks.apiFetchMutate.mock.calls[0][1].body)).toEqual({ url: 'https://glot.example/app', viewport: 'desktop' })
  })

  it('is the dark button only when nothing else on the view leads', () => {
    mount(info(), { primary: false })
    expect(startButton().getAttribute('data-button-strength')).not.toBe('main')
  })

  // R12 (owner's re-check 2026-12-01): a finished check waits for a click instead of swapping the page.
  it('a check that finishes says "New check ready" and opens only when asked', async () => {
    const onDone = vi.fn()
    mocks.apiFetchMutate.mockReset()
    mocks.apiFetchMutate
      .mockResolvedValueOnce({ ok: true, data: { runId: '20261201-142040-q6jr', pages: 2 } })
      .mockResolvedValueOnce({ ok: true, data: { status: 'done', total: 2, captured: 2, scored: 2, failed: [], step: 'done' } })
    mount(info({ url: 'https://glot.example', suggested: null }), { onDone })
    await act(async () => startButton().click())
    await act(async () => { await Promise.resolve() })
    expect(host.querySelector('[data-testid="screens-site-check-ready"]')?.textContent).toContain('New check ready')
    expect(onDone).not.toHaveBeenCalled()
    await act(async () => host.querySelector<HTMLButtonElement>('[data-testid="screens-site-check-open"]')!.click())
    expect(onDone).toHaveBeenCalledWith('20261201-142040-q6jr')
  })

  // Live walk 2026-12-01: the field sat empty and the button disabled, with no reason given.
  it('while the address loads, or when it fails to load, says why beside the button', () => {
    mount(null, {}, { loading: true })
    expect(startButton().disabled).toBe(true)
    expect(host.querySelector('[data-testid="screens-site-check-why"]')?.textContent).toBe("Looking up your app's address…")
    expect(host.querySelector<HTMLInputElement>('input[type="url"]')!.placeholder).toBe("Looking up your app's address…")
    mount(null, {}, { error: 'The server took too long to answer. (TIMEOUT)' })
    expect(startButton().disabled).toBe(true)
    expect(host.querySelector('[data-testid="screens-site-check-why"]')?.textContent).toMatch(/could not load your app's address/)
    expect(host.querySelector('[data-testid="screens-site-check-retry"]')?.textContent).toBe('Try again')
  })
})

// Completion review 2026-12-14 (T4/M3): a check Firecrawl stopped (no credits) read "The check did not finish" in red.
describe('a check that did not run', () => {
  it('says "Did not run" with the reason, as a status, never failed', async () => {
    mocks.apiFetchMutate.mockImplementation(async (url: string) =>
      url.endsWith('/advance')
        ? { ok: true, data: { status: 'stopped', total: 2, captured: 0, scored: 0, failed: [], step: 'probe', didNotRun: 'The Firecrawl account is out of credits.' } }
        : { ok: true, data: { runId: 'r1', pages: 2 } },
    )
    const onFailed = vi.fn()
    mount(info({ url: 'https://glot.example', suggested: null }), { onFailed })
    await act(async () => startButton().click())
    const line = host.querySelector('[data-testid="screens-site-check-not-run"]')
    expect(line?.textContent).toBe('Did not run: The Firecrawl account is out of credits.')
    expect(line?.getAttribute('role')).toBe('status')
    expect(host.querySelector('[role="alert"]')).toBeNull()
    expect(host.textContent).not.toMatch(/did not finish|failed/i)
    expect(onFailed).toHaveBeenCalled()
  })
})
