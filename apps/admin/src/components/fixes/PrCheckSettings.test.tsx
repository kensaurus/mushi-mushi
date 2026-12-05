/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/fixes/PrCheckSettings.test.tsx
 * PURPOSE: "Mushi check on pull requests" in Fixes → Automation (ADR 0116):
 *          a mode change asks why before it saves; what the check still needs
 *          on each repo is said in words with the place to fix it (the App's
 *          Checks permission, GitHub not requiring it, no serve command, no
 *          branch worker); the last checks show every outcome and override.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch, apiFetchMutate: vi.fn() }))

import { PrCheckSettings } from './PrCheckSettings'
import type { MushiCheckList } from '../../lib/mushiCheck'

const P = '1000000f-0000-4000-8000-000000000000'
const list = (o: Partial<MushiCheckList> = {}): MushiCheckList => ({
  mode: 'block',
  floor: 6,
  scoreDrop: 2,
  checkName: 'Mushi check',
  checks: [],
  setup: { repos: [{ repo: 'kensaurus/mushi-mushi', app: true, canPostChecks: true, required: true, rulesUrl: 'https://github.com/kensaurus/mushi-mushi/settings/rules', branch: 'master' }], serveCommand: true, branchWorker: true },
  ...o,
})

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  mocks.apiFetch.mockReset()
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render(data: MushiCheckList) {
  mocks.apiFetch.mockResolvedValue({ ok: true, data })
  await act(async () => root.render(createElement(MemoryRouter, null, createElement(PrCheckSettings, { projectId: P }))))
}
const button = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
const radio = (label: string) => [...host.querySelectorAll('[role="radio"], button')].find((b) => b.textContent?.trim() === label) as HTMLElement | undefined

describe('PrCheckSettings', () => {
  it('a mode change asks why, then saves it with the reason', async () => {
    await render(list({ mode: 'off', setup: null }))
    expect(host.querySelector('[data-testid="pr-check-summary"]')!.textContent).toBe('Off: pull requests are not checked.')
    await act(async () => radio('Block')!.click())
    const change = button('Change to Block')!
    expect(change.disabled).toBe(true)
    const input = host.querySelector('[data-testid="pr-check-mode-reason"]') as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    await act(async () => {
      setter.call(input, 'dogfood on our own pull requests')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    mocks.apiFetch.mockResolvedValueOnce({ ok: true, data: { policy: { prCheckMode: 'block' } } })
    await act(async () => button('Change to Block')!.click())
    expect(mocks.apiFetch).toHaveBeenCalledWith(`/v1/admin/projects/${P}/quality-policy`, { method: 'PUT', body: JSON.stringify({ prCheckMode: 'block', reason: 'dogfood on our own pull requests' }) })
    expect(host.querySelector('[data-testid="pr-check-notice"]')!.textContent).toContain('Mushi check: Block.')
  })

  it('says what the check still needs, with the place to fix each', async () => {
    await render(list({
      setup: {
        repos: [
          { repo: 'kensaurus/mushi-mushi', app: true, canPostChecks: false, required: null, rulesUrl: 'https://github.com/kensaurus/mushi-mushi/settings/rules', branch: 'master' },
          { repo: 'kensaurus/glot.it', app: true, canPostChecks: true, required: false, rulesUrl: 'https://github.com/kensaurus/glot.it/settings/rules', branch: 'main' },
        ],
        serveCommand: false,
        branchWorker: false,
      },
    }))
    const needs = host.querySelector('[data-testid="pr-check-needs"]')!.textContent!
    expect(needs).toContain('the Mushi GitHub App needs “Checks: Read and write”')
    expect(needs).toContain('GitHub does not require “Mushi check” on kensaurus/glot.it (main)')
    expect(needs).toContain('set how your app is served locally')
    expect(host.querySelector('a[href="https://github.com/kensaurus/glot.it/settings/rules"]')).not.toBeNull()
  })

  it('needs nothing when every repo posts and requires it, a serve command is set and a worker serves branches', async () => {
    await render(list())
    expect(host.querySelector('[data-testid="pr-check-needs"]')).toBeNull()
  })

  it('lists the last checks with every outcome and who let a commit through', async () => {
    await render(list({
      checks: [
        { id: 'a', headSha: 'a', stale: false, status: 'done', outcome: 'hold', reasons: ['A framed box inside another framed box.'], checks: [], postError: null, override: { reason: 'a code well', at: 'x' }, checkedAt: 'x', repo: 'kensaurus/mushi-mushi', prNumber: 1390, title: 'release 5', author: 'kenji', overrideBy: 'kenji' },
        { id: 'b', headSha: 'b', stale: false, status: 'done', outcome: 'pass', reasons: [], checks: [], postError: null, override: null, checkedAt: 'x', repo: 'kensaurus/mushi-mushi', prNumber: 1391, title: 'docs', author: 'kenji', overrideBy: null },
      ],
    }))
    const recent = host.querySelector('[data-testid="pr-check-recent"]')!.textContent!
    expect(recent).toContain('Overridden#1390 release 5 · let through by kenji: a code well')
    expect(recent).toContain('Pass#1391 docs')
  })
})
