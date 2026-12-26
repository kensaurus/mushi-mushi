/**
 * @vitest-environment jsdom
 */

/**
 * The known holes in hand (Full-stack audit): what ships comes first, dismissing goes to the server, the
 * reports a day are changed in a dialog, a viewer changes nothing, and no check is ever a pass.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ mutate: vi.fn(), toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), push: vi.fn(), warn: vi.fn() } }))
vi.mock('../../lib/supabase', () => ({ apiFetchMutate: mocks.mutate, apiFetch: vi.fn() }))
vi.mock('../../lib/toast', () => ({ useToast: () => mocks.toast }))

import { holesWord, KnownHolesPane, type KnownHoleGroup, type KnownHolesView } from './KnownHolesPane'

const hole = (name: string, over: Partial<KnownHoleGroup> = {}): KnownHoleGroup => ({
  groupKey: name, kind: 'package', ecosystem: 'npm', package: name, installed: ['1.0.0'], target: '1.0.1', direct: true, dev: false, severity: 'high', kev: false, epss: null,
  imported: true, sources: [{ path: 'package-lock.json', line: null }], status: 'open', dismissedReason: null, reportId: null, firstSeenAt: '2026-12-01T00:00:00Z',
  advisories: [{ id: `GHSA-${name}`, title: 'A hole', url: 'https://osv.dev/', cves: [], fixedVersion: '1.0.1', severity: 'high', kev: false }], ...over,
})
const view = (over: Partial<KnownHolesView> = {}): KnownHolesView => ({
  available: true, dailyLimit: 5, filedToday: 1, counts: null,
  lastRun: { checkedAt: '2026-12-24T05:25:00Z', status: 'fail', commitSha: null, lockfiles: ['package-lock.json'], runtimes: [], packages: 12, filed: 1, capped: 0, warnings: [], results: [{ ruleId: 'known_vulnerable_dependency', state: 'finding', reason: 'r' }], error: null },
  groups: [hole('next'), hole('esbuild', { severity: 'info', dev: true }), hole('left-chart', { status: 'dismissed' })], ...over,
})

let host: HTMLDivElement
let root: Root
const changed = vi.fn()
const check = vi.fn()
beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  mocks.mutate.mockResolvedValue({ ok: true, data: {} })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const render = (v: KnownHolesView, locked: string | null = null) =>
  act(async () => root.render(createElement(MemoryRouter, null, createElement(KnownHolesPane, { projectId: 'p1', view: v, locked, checking: false, onCheck: check, onChanged: changed }))))
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)
const press = (b: HTMLElement | undefined) => act(async () => b!.click())

describe('KnownHolesPane', () => {
  it('promises a report only where one can be filed', async () => {
    const said = () => [...host.querySelectorAll('[data-testid="known-hole"]')].map((r) => /No report[^.]*\./.exec(r.textContent ?? '')?.[0] ?? null)
    await render(view({ groups: [hole('next'), hole('tiny', { severity: 'info' })] }))
    expect(said()).toEqual(['No report yet.', null])
    await render(view({ dailyLimit: 0, groups: [hole('next')] }))
    expect(said()).toEqual(['No report: filing reports is off for this app.'])
  })

  it('leads with what ships, and one prompt covers every upgrade', async () => {
    await render(view())
    expect(host.textContent).toContain('2 packages have known holes. 1 ships to your users, 1 is development-only.')
    expect(host.querySelector('section[aria-label="Ships to your users"]')!.textContent).toContain('next')
    expect(host.querySelector('section[aria-label="Ships to your users"]')!.textContent).not.toContain('esbuild')
    expect([...host.querySelectorAll('summary')].map((s) => s.textContent)).toEqual(expect.arrayContaining(['Only used in development, no report (1)', 'Dismissed (1)']))
    expect(button('Fix all: copy prompt')).toBeDefined()
  })

  it('dismisses and restores through the server, then reads the list again', async () => {
    await render(view())
    await press(button('Dismiss'))
    expect(mocks.mutate).toHaveBeenCalledWith('/v1/admin/projects/p1/vulnerabilities/groups', { method: 'PATCH', body: JSON.stringify({ groupKey: 'next', status: 'dismissed' }) })
    await press(button('Undo dismiss'))
    expect(mocks.mutate).toHaveBeenLastCalledWith('/v1/admin/projects/p1/vulnerabilities/groups', { method: 'PATCH', body: JSON.stringify({ groupKey: 'left-chart', status: 'open' }) })
    expect(changed).toHaveBeenCalledTimes(2)
  })

  it('changes the reports a day in a dialog, and saves nothing before Save', async () => {
    await render(view())
    await press(button('Change'))
    const select = document.querySelector('select')!
    await act(async () => {
      select.value = '0'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(mocks.mutate).not.toHaveBeenCalled()
    await press(button('Save'))
    expect(mocks.mutate).toHaveBeenCalledWith('/v1/admin/projects/p1/vulnerabilities/settings', { method: 'PUT', body: JSON.stringify({ dailyLimit: 0 }) })
    expect(document.querySelector('select')).toBeNull()
  })

  it('gives a viewer nothing that changes something', async () => {
    await render(view(), 'Viewers have read-only access.')
    expect(button('Dismiss')).toBeUndefined()
    expect(button('Undo dismiss')).toBeUndefined()
    expect(button('Change')).toBeUndefined()
    expect(button('Check now')!.hasAttribute('disabled')).toBe(true)
  })

  it('is no pass before the first check, nor after one that could not say', async () => {
    const never = view({ lastRun: null, groups: [] })
    expect(holesWord(never)).toBe('not_checked')
    await render(never)
    expect(host.textContent).toContain('Not checked yet.')
    await press(button('Check now'))
    expect(check).toHaveBeenCalled()
    const run = view().lastRun!
    expect(holesWord(view({ groups: [], lastRun: { ...run, results: [{ ruleId: 'known_vulnerable_dependency', state: 'unknown', reason: 'OSV did not answer' }] } }))).toBe('not_checked')
    expect(holesWord(view({ groups: [], lastRun: { ...run, results: [{ ruleId: 'known_vulnerable_dependency', state: 'ok', reason: '' }] } }))).toBe('ok')
  })
})
