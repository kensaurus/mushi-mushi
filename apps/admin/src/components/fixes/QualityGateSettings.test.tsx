/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/fixes/QualityGateSettings.test.tsx
 * PURPOSE: The app's quality gate settings (ADR 0102): the mode is Block /
 *          Warn / Off and a change asks why before it saves (the reason goes
 *          to the audit log); a release freeze shows as "Frozen" with "Lift",
 *          which also asks why; each model's record is one line, and a model
 *          that lost trust says so.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true }) }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))

import { QualityGateSettings } from './QualityGateSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const POLICY = { mode: 'block', uiModels: ['claude-opus-*', 'grok-4.7-*'], scoreDrop: 1, requireScreens: false, bannedPatterns: [] }

function loaded(over: Record<string, unknown> = {}) {
  return {
    ok: true,
    data: { projectId: 'p1', installed: true, policy: POLICY, rollbackWorkflow: null, freezes: [], models: [], recordDays: 30, ...over },
  }
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  mocks.apiFetch.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render() {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(QualityGateSettings, { projectId: 'p1' })))
  })
}

function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

const button = (text: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) as HTMLButtonElement

describe('QualityGateSettings', () => {
  it('a gate that could not be read says so', async () => {
    mocks.apiFetch.mockResolvedValueOnce({ ok: false, error: { code: 'INTERNAL', message: 'down' } })
    await render()
    expect(host.textContent).toBe('Could not read the quality gate. Reload the page to try again.')
  })

  it('a mode change asks why, sends the reason, and says what the new mode does', async () => {
    mocks.apiFetch.mockResolvedValueOnce(loaded())
    await render()
    expect(host.querySelector('[role="radio"][aria-checked="true"]')?.textContent).toBe('Block')
    await act(async () => button('Warn').click())
    const confirm = button('Change to Warn')
    expect(confirm.disabled).toBe(true)
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1)
    const reason = host.querySelector('[data-testid="quality-gate-mode-reason"] input') as HTMLInputElement
    await act(async () => typeInto(reason, 'one trial week'))
    mocks.apiFetch.mockResolvedValueOnce({ ok: true, data: { projectId: 'p1', policy: { ...POLICY, mode: 'warn' } } })
    await act(async () => button('Change to Warn').click())
    const [url, init] = mocks.apiFetch.mock.calls[1]!
    expect(url).toBe('/v1/admin/projects/p1/quality-policy')
    expect(JSON.parse((init as { body: string }).body)).toEqual({ mode: 'warn', reason: 'one trial week' })
    expect(host.querySelector('[data-testid="quality-gate-notice"]')?.textContent).toContain('stops nothing')
    expect(host.querySelector('[data-testid="quality-gate-summary"]')?.textContent).toContain('Warn only')
  })

  it('a freeze reads as Frozen with the reason, and Lift asks why before it lifts', async () => {
    const freeze = { id: 'fr1', repo: 'acme/app', mergeSha: 'abc1234', revertPrUrl: 'https://github.com/acme/app/pull/9', createdAt: '2026-12-04T02:00:00Z', message: 'A release of acme/app was rolled back, so Mushi merges no fix there until its revert pull request merges.' }
    mocks.apiFetch.mockResolvedValueOnce(loaded({ freezes: [freeze] }))
    await render()
    expect(host.querySelector('[data-testid="release-freeze"]')?.textContent).toContain('Frozen:')
    expect(host.querySelector('[data-testid="release-freeze"]')?.textContent).toContain('acme/app was rolled back')
    await act(async () => (host.querySelector('[data-testid="release-freeze-lift"]') as HTMLButtonElement).click())
    await act(async () => typeInto(host.querySelector('[data-testid="release-freeze-reason"] input') as HTMLInputElement, 'revert merged by hand'))
    mocks.apiFetch.mockResolvedValueOnce({ ok: true, data: { lifted: true } })
    await act(async () => button('Lift the freeze').click())
    const [url, init] = mocks.apiFetch.mock.calls[1]!
    expect(url).toBe('/v1/admin/projects/p1/release-freezes/fr1/lift')
    expect(JSON.parse((init as { body: string }).body)).toEqual({ reason: 'revert merged by hand' })
    expect(host.querySelector('[data-testid="release-freeze"]')).toBeNull()
  })

  it('shows each model\'s record, and one that lost trust says so', async () => {
    mocks.apiFetch.mockResolvedValueOnce(
      loaded({
        models: [
          { model: 'composer-2.5', fixes: 8, holds: 3, reverts: 0, demoted: true, why: '3 of its 8 fixes here were held or reverted in the last 30 days' },
          { model: 'grok-4.7-xhigh', fixes: 12, holds: 1, reverts: 0, demoted: false, why: null },
        ],
      }),
    )
    await render()
    const line = host.querySelector('[data-testid="quality-model-records"]')?.textContent ?? ''
    expect(line).toContain('composer-2.5: 8 fixes, 3 held · lost trust')
    expect(line).toContain('grok-4.7-xhigh: 12 fixes, 1 held')
  })
})

// ADR 0112: how a worker serves the app for a fix's screens, and the owner's standing sign-in grant.
describe('QualityGateSettings fix screens', () => {
  const screens = (over: Record<string, unknown> = {}) => ({ serveCommand: null, signInGrant: null, grantMaxDays: 30, ...over })
  const tick = async () => {
    for (let i = 0; i < 4; i++) await act(async () => { await Promise.resolve() })
  }

  it('says a screen change waits without a serve command, and saves one', async () => {
    mocks.apiFetch.mockImplementation(async (_path: string, opts?: { method?: string; body?: string }) => {
      if (opts?.method === 'PUT') return { ok: true, data: {} }
      return loaded({ screens: screens() })
    })
    await render()
    await tick()
    expect(host.querySelector('[data-testid="screens-scoring"]')!.textContent).toContain('no serve command yet: screen changes wait for you')
    await act(async () => typeInto(host.querySelector('[data-testid="screens-serve-command"]') as HTMLInputElement, 'npm run dev -- --port {port}'))
    await act(async () => (host.querySelector('[data-testid="screens-serve-save"]') as HTMLButtonElement).click())
    await tick()
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p1/screens-scoring', { method: 'PUT', body: JSON.stringify({ serveCommand: 'npm run dev -- --port {port}' }) })
  })

  it('turns the standing grant on with a reason and days, and an active grant offers Revoke', async () => {
    // The console adds the year to a day in another year.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-04T09:00:00Z') })
    onTestFinished(() => { vi.useRealTimers() })
    mocks.apiFetch.mockImplementation(async (_path: string, opts?: { method?: string; body?: string }) => {
      if (opts?.method === 'PUT') return { ok: true, data: {} }
      return loaded({ screens: screens({ serveCommand: 'pnpm dev' }) })
    })
    await render()
    await tick()
    expect(host.textContent).toContain('Automatic captures run signed out: pages behind a sign-in are Not checked.')
    await act(async () => (host.querySelector('[data-testid="screens-signin-open"]') as HTMLButtonElement).click())
    const save = host.querySelector('[data-testid="screens-signin-grant-save"]') as HTMLButtonElement
    expect(save.disabled).toBe(true)
    await act(async () => typeInto(host.querySelector('[data-testid="screens-signin-form"] input') as HTMLInputElement, 'owner 2026-12-04: hold AI fixes that make design worse'))
    await act(async () => (host.querySelector('[data-testid="screens-signin-grant-save"]') as HTMLButtonElement).click())
    await tick()
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p1/screens-scoring', {
      method: 'PUT',
      body: JSON.stringify({ signInGrant: { days: 30, reason: 'owner 2026-12-04: hold AI fixes that make design worse' } }),
    })

    mocks.apiFetch.mockImplementation(async (_path: string, opts?: { method?: string }) =>
      opts?.method === 'PUT' ? { ok: true, data: {} } : loaded({ screens: screens({ serveCommand: 'pnpm dev', signInGrant: { until: '2027-01-03T00:00:00Z', by: 'u1', reason: 'hold design regressions', at: null } }) }),
    )
    act(() => root.unmount())
    root = createRoot(host)
    await render()
    await tick()
    expect(host.querySelector('[data-testid="screens-signin-grant"]')!.textContent).toContain('hold design regressions')
    // The end date names its month: "1/3/2027" reads as March in half the world.
    expect(host.querySelector('[data-testid="screens-signin-grant"]')!.textContent).toMatch(/Jan[a-z]* 3, 2027|3 Jan[a-z]* 2027/)
    await act(async () => (host.querySelector('[data-testid="screens-signin-revoke"]') as HTMLButtonElement).click())
    await tick()
    expect(mocks.apiFetch).toHaveBeenCalledWith('/v1/admin/projects/p1/screens-scoring', { method: 'PUT', body: JSON.stringify({ signInGrant: null }) })
  })
  it('an app without test accounts is not offered a grant that would change nothing, and is sent to set them up', async () => {
    mocks.apiFetch.mockImplementation(async () => loaded({ screens: screens({ serveCommand: 'pnpm dev', testAccounts: false }) }))
    await render()
    await tick()
    expect(host.querySelector('[data-testid="screens-signin-open"]')).toBeNull()
    const line = host.querySelector('[data-testid="screens-signin-no-accounts"]')!
    expect(line.textContent).toContain('needs test accounts first')
    expect(line.querySelector('a')!.getAttribute('href')).toBe('/personas?project=p1')

    // A grant given earlier says plainly that it changes nothing yet; Revoke stays.
    mocks.apiFetch.mockImplementation(async () =>
      loaded({ screens: screens({ serveCommand: 'pnpm dev', testAccounts: false, signInGrant: { until: '2027-01-03T00:00:00Z', by: 'u1', reason: 'hold design regressions', at: null } }) }),
    )
    act(() => root.unmount())
    root = createRoot(host)
    await render()
    await tick()
    expect(host.querySelector('[data-testid="screens-signin-grant"]')!.textContent).toContain('no test accounts yet, so they still run signed out')
    expect(host.querySelector('[data-testid="screens-signin-revoke"]')).not.toBeNull()
  })
})
