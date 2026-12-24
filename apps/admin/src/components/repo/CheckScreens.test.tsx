/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/repo/CheckScreens.test.tsx
 * PURPOSE: "See the screens" on a pull request's Mushi check: offered only
 *          when pictures are stored, a visible link when the check asks a
 *          person to look, the pages that need a look first, and a plain word
 *          where one side has no picture.
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), usePageData: vi.fn() }))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null }) }))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch, apiFetchMutate: vi.fn() }))
vi.mock('../../lib/usePageData', () => ({ usePageData: mocks.usePageData }))

import { MushiCheckLine } from './MushiCheckLine'
import { OpenPullRequests } from './OpenPullRequests'
import { screensNeedLook, type CheckScreen, type MushiCheckView } from '../../lib/mushiCheck'

const P = '1000000f-0000-4000-8000-000000000000'
const detail = 'Side by side, the old screen of /auth did not win.'
const view = (o: Partial<MushiCheckView> = {}): MushiCheckView => ({
  id: 'c1',
  headSha: 'a'.repeat(40),
  stale: false,
  status: 'done',
  outcome: 'not_checked',
  reasons: [detail],
  checks: [{ id: 'screens', status: 'not_checked', label: 'Screens: not conclusive', detail }],
  postError: null,
  override: null,
  checkedAt: '2026-12-22T08:00:00Z',
  hasScreens: true,
  ...o,
})
const held = view({ outcome: 'hold', checks: [{ id: 'screens', status: 'fail', label: 'Screens: worse', detail }] })
const page = (path: string, o: Partial<CheckScreen> = {}): CheckScreen => ({ path, before: { url: `https://x.test/b${path}` }, after: { url: `https://x.test/a${path}` }, worse: false, notCompared: null, ...o })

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

const render = (el: ReactElement) => act(async () => root.render(el))
const find = (id: string) => document.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const line = (check: MushiCheckView) => render(createElement(MushiCheckLine, { projectId: P, repo: 'acme/shop', number: 7, check, mode: 'block', onChanged: vi.fn() }))
const list = (check: MushiCheckView) => {
  const pr = { repo: 'acme/shop', number: 7, title: 'Sign-in', url: 'https://x.test/7', draft: false, author: 'kit', headRef: 'f', baseRef: 'main', updatedAt: '2026-12-22T01:00:00Z', checks: { required: [], items: [], passing: true, pending: 0, failing: 0 }, mushiCheck: check }
  mocks.usePageData.mockReturnValue({ data: { pullRequests: [pr], repos: ['acme/shop'], mushiCheckMode: 'block' }, loading: false, error: null, reload: vi.fn() })
  return render(createElement(MemoryRouter, null, createElement(OpenPullRequests, { projectId: P })))
}
async function open(pages: CheckScreen[] | null) {
  mocks.apiFetch.mockResolvedValue(pages ? { ok: true, data: { headSha: 'a', pages } } : { ok: false, error: { message: 'Could not read the pictures of this check.' } })
  await line(view())
  await act(async () => find('mushi-check-more')!.click())
  // As from the keyboard: the button has the focus when it is pressed.
  find('see-screens')!.focus()
  await act(async () => find('see-screens')!.click())
  return document.querySelector('[role="dialog"]')!
}

describe('where it is offered', () => {
  it('sits in the menu only when the check has stored pictures', async () => {
    await line(held)
    expect(find('see-screens')).toBeNull()
    await act(async () => find('mushi-check-more')!.click())
    expect(find('see-screens')?.textContent).toBe('See the screens')
    for (const hasScreens of [false, undefined]) {
      await line(view({ hasScreens }))
      expect(find('see-screens')).toBeNull()
    }
  })

  it('is a visible link in the row when a screen got worse or a person has to look, and only then', async () => {
    await list(view())
    expect(find('see-screens-link')?.textContent).toBe('See the screens')
    // 2026-12-23: "Screen got worse" is when a person most wants to look.
    await list(held)
    expect(find('see-screens-link')?.textContent).toBe('See the screens')
    await list(view({ outcome: 'hold', checks: [{ id: 'screens', status: 'pass', label: 'Screens: none worse', detail: 'x' }, { id: 'design_rules', status: 'fail', label: 'Design rules', detail }] }))
    expect(find('see-screens-link')).toBeNull()
    await list(view({ hasScreens: false }))
    expect(find('see-screens-link')).toBeNull()
  })

  it('looking is not the next step while the check runs, on an older commit, or once let through', () => {
    expect(screensNeedLook(view())).toBe(true)
    expect(screensNeedLook(view({ status: 'waiting' }))).toBe(false)
    expect(screensNeedLook(view({ stale: true }))).toBe(false)
    expect(screensNeedLook(view({ override: { reason: 'looked', at: 'x' } }))).toBe(false)
    expect(screensNeedLook(view({ checks: [{ id: 'screens', status: 'not_checked', advisory: true, label: 'x', detail }] }))).toBe(false)
  })
})

describe('the pages', () => {
  it('asks for them only when opened, and lists the ones that need a look first', async () => {
    const dialog = await open([page('/privacy', { worse: true }), page('/auth', { notCompared: 'side_by_side_disagrees' }), page('/')])
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1)
    expect(mocks.apiFetch).toHaveBeenCalledWith(`/v1/admin/projects/${P}/pr-checks/c1/screens`)
    const groups = [...dialog.querySelectorAll('section')].map((s) => [s.getAttribute('aria-label'), [...s.querySelectorAll('h4')].map((h) => h.textContent)])
    expect(groups).toEqual([['Look at these first', ['/privacy', '/auth']], ['The other pages', ['Start page']]])
    expect(dialog.textContent).toContain('Mushi Mushi could not tell which one is better. Compare them yourself.')
    expect(dialog.textContent).not.toContain('conclusive')
    expect([...dialog.querySelectorAll('img')].slice(0, 2).map((i) => i.alt)).toEqual(['/privacy before the change', '/privacy with the change'])
  })

  it('says why a side has no picture instead of leaving a gap', async () => {
    const dialog = await open([page('/new', { before: { missing: 'not_captured' }, notCompared: 'no_base' }), page('/old', { after: { missing: 'not_stored' } })])
    expect(dialog.textContent).toContain('No picture: this page was not captured before the change.')
    expect(dialog.textContent).toContain('No picture: the one taken with the change is no longer stored.')
    expect(dialog.querySelectorAll('img')).toHaveLength(2)
  })

  it('says why a page got worse, under its name', async () => {
    const dialog = await open([page('/', { worse: true, worseWhy: '2 more console errors' }), page('/faq', { worse: true })])
    const items = [...dialog.querySelectorAll('[data-testid="check-screen"]')]
    expect(items[0]!.querySelector('[data-testid="check-screen-worse-why"]')!.textContent).toBe('2 more console errors.')
    // An older check kept no reason for this page: no empty line, and no guess.
    expect(items[1]!.querySelector('[data-testid="check-screen-worse-why"]')).toBeNull()
  })

  it('a page that could not be compared is neither worse nor fine, and says what to do', async () => {
    const dialog = await open([page('/words', { notCompared: 'loads_differ' })])
    expect(dialog.textContent).toContain('Could not be compared')
    expect(dialog.textContent).toContain('This page looked different from one load to the next, so Mushi Mushi cannot say whether the change made it worse. Look at the two pictures, or press Check again.')
    expect(dialog.textContent).not.toContain('Got worse')
  })

  it('a page that never held still says so in one sentence', async () => {
    const dialog = await open([page('/clock', { notCompared: 'still_loading' })])
    expect(dialog.textContent).toContain('This page was still loading after 15 s, so Mushi Mushi cannot say whether the change made it worse. Look at the two pictures, or press Check again.')
  })

  it('an address the web app does not have is not called worse, better or the same, and asks for nothing', async () => {
    const dialog = await open([page('/bills', { notCompared: 'not_found' })])
    expect(dialog.textContent).toContain('Could not be compared')
    expect(dialog.textContent).toContain("This page doesn't exist in the web app, so there was nothing to compare.")
    expect(dialog.textContent).not.toMatch(/Got worse|Compared|press Check again/)
  })

  it('says once that a page was never captured', async () => {
    const dialog = await open([page('/new', { before: { missing: 'not_captured' }, notCompared: 'no_base' }), page('/gone', { after: { missing: 'not_captured' }, notCompared: 'no_head' })])
    expect(dialog.textContent!.match(/not captured before the change/g)).toHaveLength(1)
    expect(dialog.textContent!.match(/not captured with the change/g)).toHaveLength(1)
  })

  it('a picture that does not load says so', async () => {
    const dialog = await open([page('/')])
    await act(async () => dialog.querySelector('img')!.dispatchEvent(new Event('error')))
    expect(dialog.textContent).toContain('The picture did not load.')
  })

  it('names a failed read and an empty check, never a blank dialog', async () => {
    expect((await open(null)).textContent).toContain('Could not read the pictures of this check.')
    act(() => root.unmount())
    root = createRoot(host)
    expect((await open([])).textContent).toContain('no stored pictures any more')
  })

  it('works with the keyboard: each picture is a link, Escape closes, and focus goes back to the button', async () => {
    const dialog = await open([page('/')])
    expect([...dialog.querySelectorAll('figure a')].map((a) => a.getAttribute('aria-label'))).toEqual(['/ before the change, full size in a new tab', '/ with the change, full size in a new tab'])
    expect(dialog.contains(document.activeElement)).toBe(true)
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(document.activeElement).toBe(find('see-screens'))
  })
})
