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
 *          The policy line follows the saved mode: Report only does not block
 *          a pull request. Block blocks a merge in the console, and on GitHub
 *          only where the check is required.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch, apiFetchMutate: vi.fn() }))

import { PrCheckLink, PrCheckSettings } from './PrCheckSettings'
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
  // mushi-report: 6bfcd64f-edce-459d-8ac9-76cf03215ee2
  it('in report only, a score drop is shown and does not block the pull request', async () => {
    await render(list({ mode: 'warn', floor: 6, scoreDrop: 2 }))
    expect(host.querySelector('[role="radio"][aria-checked="true"]')!.textContent).toBe('Report only')
    const warnSummary = host.querySelector('[data-testid="pr-check-summary"]')!.textContent!
    const warnFloor = host.querySelector('[data-testid="pr-check-floor-label"]')!.textContent!
    expect(warnSummary).toBe(
      'Every pull request: screens before and after (a 2-point drop or a page falling below 6), design rules, easy to understand, destructive actions. This check does not block the pull request.',
    )
    expect(warnFloor).toContain('A page falling below this score is shown. This check does not block the pull request')
    expect(warnSummary).not.toMatch(/holds/i)
    expect(warnFloor).not.toMatch(/holds/i)

    const select = host.querySelector('[data-testid="pr-check-floor"]') as HTMLSelectElement
    const setValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
    await act(async () => {
      setValue.call(select, '0')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const warnNotice = host.querySelector('[data-testid="pr-check-notice"]')!.textContent!
    expect(warnNotice).toBe('No floor: a score drop is shown. This check does not block the pull request.')
    expect(warnNotice).not.toMatch(/holds/i)
  })

  it('in block, a failure blocks the pull request in the console and on GitHub only where the check is required', async () => {
    await render(list({ mode: 'block', floor: 6, scoreDrop: 2 }))
    expect(host.querySelector('[role="radio"][aria-checked="true"]')!.textContent).toBe('Block')
    const blockSummary = host.querySelector('[data-testid="pr-check-summary"]')!.textContent!
    const blockFloor = host.querySelector('[data-testid="pr-check-floor-label"]')!.textContent!
    expect(blockSummary).toBe(
      'Every pull request: screens before and after (a 2-point drop or a page falling below 6), design rules, easy to understand, destructive actions. This check blocks the pull request in the console. On GitHub it blocks only where Mushi check is required.',
    )
    expect(blockFloor).toContain('A page falling below this score blocks the pull request in the console. On GitHub it blocks only where Mushi check is required')
    expect(blockSummary).not.toMatch(/does not block/)
    expect(blockFloor).not.toMatch(/does not block/)
    expect(blockSummary).not.toMatch(/holds/i)
    expect(blockFloor).not.toMatch(/holds/i)
  })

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

  // ADR 0116 promotion condition (lead 2026-12-06): the screens gap is on the panel, per app, never as OK.
  it('says how many screen-changing pull requests were compared, and links the serve command', async () => {
    await render(list({ screensCoverage: { touched: 20, compared: 12, unconfigured: 6, notCompared: 2 } }))
    const line = host.querySelector('[data-testid="pr-check-screens-coverage"]')!
    expect(line.textContent).toContain('Screens compared on 12 of 20 pull requests that changed a screen; 6 not compared because no serve command is set')
    expect(line.querySelector('a')!.getAttribute('href')).toBe('/fixes?view=attempts#quality-gate')
    expect(line.className).not.toMatch(/text-ok|bg-ok/)
  })

  it('says how often policies were checked, and links the Security scan when none ran', async () => {
    await render(list({ policiesCoverage: { touched: 14, compared: 9, unconfigured: 4, notCompared: 1 } }))
    const line = host.querySelector('[data-testid="pr-check-policies-coverage"]')!
    expect(line.textContent).toContain('Policies checked on 9 of 14 pull requests they apply to; 4 not checked because no Security scan has run')
    expect(line.querySelector('a')!.getAttribute('href')).toBe('/security')
    expect(line.className).not.toMatch(/text-ok|bg-ok/)
  })

  it('shows no coverage line for an older server or when no pull request changed a screen', async () => {
    await render(list())
    expect(host.querySelector('[data-testid="pr-check-screens-coverage"]')).toBeNull()
    expect(host.querySelector('[data-testid="pr-check-policies-coverage"]')).toBeNull()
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
    expect(needs).toContain('Accept the new permission on GitHub so Mushi Mushi can post checks')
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
    expect(recent).toContain('OK#1390 release 5 · let through by kenji: a code well')
    expect(recent).toContain('OK#1391 docs')
    // Folded: on Pull requests each open PR shows its own result (2026-12-05).
    const fold = host.querySelector('[data-testid="pr-check-recent"]') as HTMLDetailsElement
    expect(fold.tagName).toBe('DETAILS')
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')!.textContent).toBe('Last 2 pull requests checked')
  })

  // 2026-12-23: once merged, a pull request's screens could not be opened anywhere.
  it('opens the screens of a checked pull request, merged or not, when its pictures are stored', async () => {
    const row = (id: string, prNumber: number, hasScreens?: boolean) => ({ id, headSha: id, stale: false, status: 'done' as const, outcome: 'pass' as const, reasons: [], checks: [], postError: null, override: null, checkedAt: 'x', repo: 'acme/shop', prNumber, title: 't', author: 'kit', overrideBy: null, hasScreens })
    await render(list({ checks: [row('a', 795, true), row('b', 796, false), row('c', 797)] }))
    const links = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="see-screens-link"]')]
    expect(links).toHaveLength(1)
    expect(links[0]!.closest('li')!.textContent).toContain('795')
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { headSha: 'a', pages: [] } })
    await act(async () => links[0]!.click())
    expect(mocks.apiFetch).toHaveBeenLastCalledWith(`/v1/admin/projects/${P}/pr-checks/a/screens`)
  })

  // One switch, one place (2026-12-05): it lived only under the quality gate in All attempts,
  // while its results showed on Pull requests.
  it('is the place All attempts links to, and points at Fix screens by a link, not "above"', async () => {
    await render(list({ setup: { repos: [], serveCommand: false, branchWorker: false } }))
    expect(host.querySelector('#mushi-check')).toBe(host.querySelector('[data-testid="pr-check-settings"]'))
    const needs = host.querySelector('[data-testid="pr-check-needs"]')!
    expect(needs.textContent).not.toContain('above')
    expect(needs.querySelector('a')!.getAttribute('href')).toBe(`/fixes?view=attempts&project=${P}#fix-screens`)
  })
})

describe('PrCheckLink (All attempts)', () => {
  async function renderLink(data: MushiCheckList | null) {
    mocks.apiFetch.mockResolvedValue(data ? { ok: true, data } : { ok: false, error: { message: 'x' } })
    await act(async () => root.render(createElement(MemoryRouter, null, createElement(PrCheckLink, { projectId: P }))))
  }

  it('says the mode in words and links to the one switch on Pull requests', async () => {
    await renderLink(list({ mode: 'warn' }))
    const line = host.querySelector('[data-testid="pr-check-link"]')!
    expect(line.textContent).toBe('PR check: Report only Change')
    expect(line.querySelector('a')!.getAttribute('aria-label')).toBe('Change the Mushi check on pull requests on Pull requests')
    expect(line.querySelector('a')!.getAttribute('href')).toBe(`/fixes?view=prs&project=${P}#mushi-check`)
    // A line, never the switch itself.
    expect(host.querySelector('[data-testid="pr-check-settings"]')).toBeNull()
  })

  it('says nothing when the check data does not load', async () => {
    await renderLink(null)
    expect(host.querySelector('[data-testid="pr-check-link"]')).toBeNull()
  })
})
