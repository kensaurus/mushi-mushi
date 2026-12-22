/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/releases/ReleaseDrawer.test.tsx
 * PURPOSE: A release's panel protects what cannot be undone: nothing is saved
 *          or published before the notes have loaded, or published with no
 *          text; a tab change keeps what was typed; and each person is listed
 *          once.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), apiFetchMutate: vi.fn() }))
const page = vi.hoisted(() => ({ detail: undefined as unknown, error: null as string | null }))
vi.mock('../../lib/supabase', () => api)
vi.mock('../../lib/toast', () => ({ useToast: () => ({ error: vi.fn(), success: vi.fn(), push: vi.fn() }) }))
vi.mock('../../lib/releasePublish', () => ({ publishReleaseRequest: vi.fn() }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string) => ({ data: path.includes('/support-tickets/') ? { tickets: [] } : page.detail, error: path.includes('/support-tickets/') ? null : page.error, loading: page.detail === undefined && !page.error, reload: vi.fn() }),
}))
vi.mock('../support/FulfilledTicketsPicker', () => ({ FulfilledTicketsPicker: () => null }))

import { groupPeople, publishBlock, releaseHeading, severityMix } from '../../lib/releaseDrawerView'
import { ReleaseDrawer, type Release } from './ReleaseDrawer'

const RELEASE: Release = {
  id: '22222222-2222-4222-8222-222222222222',
  project_id: '11111111-1111-4111-8111-111111111111',
  version: '1.35.0',
  title: 'v1.35.0',
  body_md: '',
  status: 'draft',
  published_at: null,
  fixed_report_ids: ['r1', 'r2'],
  credited_reporter_ids: ['u1', 'u2'],
  created_at: '2026-12-22T01:35:00Z',
  updated_at: '2026-12-22T01:35:00Z',
}
const CREDITS = [
  { id: 'c1', end_user_id: 'u1', contribution_type: 'reporter', display_name_at_time: 'Ana', notified_at: null },
  { id: 'c2', end_user_id: 'u1', contribution_type: 'reporter', display_name_at_time: 'Ana', notified_at: null },
  { id: 'c3', end_user_id: 'u2', contribution_type: 'reporter', display_name_at_time: null, notified_at: null },
]

describe('ReleaseDrawer', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    api.apiFetch.mockReset().mockResolvedValue({ ok: false, error: { code: 'MIGRATION_PENDING', message: 'not applied' } })
    api.apiFetchMutate.mockReset()
    page.detail = undefined
    page.error = null
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function render(canEdit = true) {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(ReleaseDrawer, { release: RELEASE, onClose: vi.fn(), onPublished: vi.fn(), canEdit })))
      for (let i = 0; i < 6; i += 1) await Promise.resolve()
    })
  }
  const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!
  const notes = () => document.querySelector<HTMLTextAreaElement>('textarea[aria-label^="Release notes"]')!

  it('saves and publishes nothing until the notes have loaded', async () => {
    await render()
    expect(button('Publish and tell 2 people').disabled).toBe(true)
    expect(button('Save draft').disabled).toBe(true)
  })

  it('a failed read offers no editor to type over the unread notes, and Retry brings them back', async () => {
    page.error = 'timeout'
    await render()
    expect(notes()).toBeNull()
    expect(document.body.textContent).not.toContain('No text yet')
    expect(button('Save draft').disabled).toBe(true)
    expect(button('Publish').disabled).toBe(true)
    page.error = null
    page.detail = { ...RELEASE, body_md: 'The real notes', credits: CREDITS, fixed_reports: [] }
    await render()
    expect(notes().value).toBe('The real notes')
    expect(button('Save draft').disabled).toBe(false)
  })

  it('cannot publish without text, and starts the notes from the fixes in one click', async () => {
    page.detail = { ...RELEASE, ai_generated: true, ai_model: 'gpt-6-luna', credits: CREDITS, fixed_reports: [], plain_body: '## Bug fixes\n\n- Fixed: Login' }
    await render()
    expect(button('Publish').disabled).toBe(true)
    expect(document.body.textContent).toContain('Write the notes first')
    act(() => button('Start from the 2 fixes').click())
    expect(notes().value).toContain('Fixed: Login')
    // The AI saved no text, so this list is not its work.
    expect(document.querySelector('[data-testid="release-ai-drafted"]')).toBeNull()
    expect(button('Publish').disabled).toBe(false)
  })

  it('keeps unsaved text across a tab change', async () => {
    page.detail = { ...RELEASE, credits: CREDITS, fixed_reports: [], plain_body: 'typed' }
    await render()
    act(() => button('Start from the 2 fixes').click())
    const tab = (name: string) => [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) => t.textContent?.includes(name))!
    act(() => tab('People').click())
    expect(tab('People').getAttribute('aria-selected')).toBe('true')
    act(() => tab('Notes').click())
    expect(notes().value).toBe('typed')
  })

  it('lists each person once with how many fixes', async () => {
    page.detail = { ...RELEASE, body_md: 'x', credits: CREDITS, fixed_reports: [] }
    await render()
    const rows = document.querySelectorAll('[data-testid="release-people"] > li')
    expect(rows).toHaveLength(2)
    expect(rows[0].textContent).toContain('2 fixes')
  })
})

describe('releaseDrawerView', () => {
  it('says the version once', () => {
    expect(releaseHeading('1.35.0', 'v1.35.0')).toEqual({ version: 'v1.35.0', title: null })
    expect(releaseHeading('1.35.0', 'Faster checkout')).toEqual({ version: 'v1.35.0', title: 'Faster checkout' })
  })
  it('counts severities worst first and never drops an unknown one', () => {
    const f = (severity: string | null) => ({ id: String(severity), title: '', severity })
    expect(severityMix([f('low'), f('critical'), f(null), f('odd')])).toEqual([
      { severity: 'critical', count: 1 }, { severity: 'low', count: 1 }, { severity: 'unscored', count: 2 },
    ])
  })
  it('a person is told only when every credit was sent', () => {
    expect(groupPeople([{ ...CREDITS[0], notified_at: '2026-12-22T00:00:00Z' }, CREDITS[1]])[0].told).toBe(false)
  })
  it('viewers cannot publish', () => {
    expect(publishBlock({ canEdit: false, loading: false, body: 'x' })).toContain('Viewers')
  })
})
