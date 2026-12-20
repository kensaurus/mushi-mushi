/**
 * @vitest-environment jsdom
 *
 * Review changes (ADR 0032): the status and scoreboard lines, the latest
 * follow-ups, the settings form (key, model from that key's list, daily
 * limit, on/off) for an organization owner or admin, read-only for others.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ReviewFollowupsResponse } from './reviewFollowups'
import { cursorModelName, followupKeyLabel, followupRecentLine, followupRecentMark, followupScoreLine } from './reviewFollowups'

const HIROSE = '2000000b-0000-4000-8000-000000000000'
const SHARED = '2000000a-0000-4000-8000-000000000000'

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  reload: vi.fn(),
  data: null as unknown,
  error: null as string | null,
  paths: [] as string[],
}))
vi.mock('../../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string) => {
    mocks.paths.push(path)
    if (path.startsWith('/v1/admin/byok/cursor/models')) {
      return {
        data: {
          models: [
            {
              id: 'grok-4.7',
              displayName: 'Grok 4.7',
              parameters: [{ id: 'reasoning_effort', displayName: 'Reasoning effort', values: [{ value: 'high' }, { value: 'xhigh' }] }],
            },
            { id: 'composer-2.5' },
          ],
        },
        loading: false,
        error: null,
        reload: vi.fn(),
      }
    }
    return { data: mocks.data, loading: false, error: mocks.error, reload: mocks.reload }
  },
}))

import { ReviewFollowupsSection } from './ReviewFollowupsSection'
import { CURSOR_MODEL_OTHER } from './cursorModelSpec'

const BASE: ReviewFollowupsResponse = {
  available: true,
  organizationId: 'org',
  canManage: true,
  settings: { enabled: true, keyId: null, model: null, dailyLimit: 30 },
  keys: [
    { id: SHARED, label: 'ayako', keyHint: '…a1', scope: 'organization', appName: null, status: 'active' },
    { id: HIROSE, label: 'hirose', keyHint: '…h1', scope: 'project', appName: 'glot.it', status: 'active' },
  ],
  scoreboard: {
    days: 7,
    dispatched: 5,
    inFlight: 0,
    finished: 5,
    completed: 5,
    failed: 0,
    pushed: 4,
    noChange: 1,
    verdictsAfter: { merge: 3, fix_first: 1, hold: 0 },
    awaitingReview: 0,
    conversionRate: 0.75,
    skipped: 0,
  },
  recent: [
    {
      id: 'f1',
      appName: 'glot.it',
      pr_url: 'https://github.com/a/b/pull/1',
      status: 'completed',
      reason: null,
      model: 'grok-4.7',
      findings_count: 2,
      head_sha_before: 'aaaaaaa1',
      head_sha_after: 'bbbbbbb2',
      verdict_after: 'merge',
      created_at: '2026-10-21T00:00:00Z',
    },
    {
      id: 'f2',
      appName: 'yen-yen',
      pr_url: null,
      status: 'queued',
      reason: "The app's auto-fix limit is reached.",
      model: null,
      findings_count: null,
      head_sha_before: 'c',
      head_sha_after: null,
      verdict_after: null,
      created_at: '2026-10-21T00:00:00Z',
    },
  ],
}

const button = (text: string) => {
  const b = Array.from(document.body.querySelectorAll('button')).find((x) => x.textContent?.trim() === text)
  if (!b) throw new Error(`no button "${text}"`)
  return b as HTMLButtonElement
}
function selectByLabel(label: string): HTMLSelectElement {
  const lab = Array.from(document.body.querySelectorAll('label')).find((l) => l.textContent?.includes(label))
  const sel = lab?.querySelector('select') as HTMLSelectElement | null
  if (!sel) throw new Error(`no select "${label}"`)
  return sel
}
function change(el: HTMLSelectElement | HTMLInputElement, value: string) {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
  el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
}

describe('ReviewFollowupsSection', () => {
  let container: HTMLDivElement
  let root: Root
  const render = async () =>
    act(async () => root.render(createElement(ReviewFollowupsSection, { keysToken: 'key-1' })))
  beforeEach(() => {
    mocks.apiFetch.mockReset()
    mocks.apiFetch.mockResolvedValue({ ok: true, data: {} })
    mocks.paths = []
    mocks.error = null
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    document.body.innerHTML = ''
  })

  it('shows the state, the scoreboard and the latest follow-ups', async () => {
    mocks.data = BASE
    await render()
    const text = document.body.textContent ?? ''
    expect(text).toContain("On: up to 30 a day, on the key each app's fixes use.")
    expect(text).toContain('Review changes, last 7 days: 5 sent → 4 pushed, 1 no change → AI review after: 3 merge, 1 fix first, 0 hold (75% fix first → merge)')
    expect(text).toContain('glot.it: pushed bbbbbbb, AI review: merge')
    expect(text).toContain("yen-yen: queued, waiting: The app's auto-fix limit is reached.")
  })

  // Text walls round 5: the review status lives only in this section since round 3, so it never
  // vanishes: a read that failed is a Not checked mark, and a week with nothing sent says so.
  it('says it could not be read when the read failed, instead of rendering nothing', async () => {
    mocks.data = null
    mocks.error = 'Network error'
    await render()
    const unread = document.body.querySelector('[data-testid="review-followups-unread"]')
    expect(unread).not.toBeNull()
    expect(unread!.textContent).toContain('Review changes')
    expect(unread!.querySelector('[data-status-word="not_checked"]')).not.toBeNull()
    expect(unread!.textContent).toContain('could not be read')
  })

  it('shows "None sent" when follow-ups are on and nothing went out in the window', async () => {
    mocks.data = { ...BASE, scoreboard: { ...BASE.scoreboard!, dispatched: 0, pushed: 0, noChange: 0 }, recent: [] }
    await render()
    expect(document.body.querySelector('[data-testid="review-followups-none"]')!.textContent).toBe('None sent in 7 days')
    expect(document.body.textContent).not.toContain('Review changes, last 7 days')
  })

  it('an admin picks the hirose key, a model from its list and a limit', async () => {
    mocks.data = BASE
    await render()
    await act(async () => button('Change').click())
    await act(async () => change(selectByLabel('Cursor key'), HIROSE))
    // The model list is read for the chosen key.
    expect(mocks.paths).toContain(`/v1/admin/byok/cursor/models?keyId=${HIROSE}`)
    await act(async () => change(selectByLabel('Model'), 'grok-4.7'))
    await act(async () => change(selectByLabel('Reasoning effort'), 'xhigh'))
    // The last of a PR's two rounds can run on a stronger model (ADR 0032 amendment).
    await act(async () => change(selectByLabel('Last round model'), 'composer-2.5'))
    const limit = Array.from(document.body.querySelectorAll('label'))
      .find((l) => l.textContent?.includes('Review changes per day'))
    const input = (limit?.htmlFor ? document.getElementById(limit.htmlFor) : limit?.querySelector('input')) as HTMLInputElement
    await act(async () => change(input, '40'))
    await act(async () => button('Save').click())
    const call = mocks.apiFetch.mock.calls.find(([url]) => url === '/v1/admin/byok/review-followups')!
    expect((call[1] as RequestInit).method).toBe('PATCH')
    expect(JSON.parse(String((call[1] as RequestInit).body))).toEqual({
      enabled: true,
      keyId: HIROSE,
      model: 'grok-4.7?reasoning_effort=xhigh',
      escalationModel: 'composer-2.5',
      dailyLimit: 40,
    })
    expect(mocks.reload).toHaveBeenCalled()
    expect(document.body.textContent).toContain('Review changes saved and on.')
  })

  it('switching the key keeps the chosen models (2026-10-31: they were cleared without a word)', async () => {
    mocks.data = { ...BASE, settings: { ...BASE.settings, model: 'grok-4.7?reasoning_effort=xhigh', escalationModel: 'claude-opus-5-5' } }
    await render()
    await act(async () => button('Change').click())
    await act(async () => change(selectByLabel('Cursor key'), HIROSE))
    await act(async () => button('Save').click())
    const call = mocks.apiFetch.mock.calls.find(([url]) => url === '/v1/admin/byok/review-followups')!
    expect(JSON.parse(String((call[1] as RequestInit).body))).toMatchObject({
      keyId: HIROSE,
      model: 'grok-4.7?reasoning_effort=xhigh',
      escalationModel: 'claude-opus-5-5',
    })
  })

  // Review of PR #1140: Other used to clear the model, so saving right after
  // it reset follow-ups to each app's model without a word.
  it('choosing Other keeps the saved model until an id is typed', async () => {
    mocks.data = { ...BASE, settings: { ...BASE.settings, model: 'grok-4.7?reasoning_effort=xhigh' } }
    await render()
    await act(async () => button('Change').click())
    await act(async () => change(selectByLabel('Model'), CURSOR_MODEL_OTHER))
    const typed = Array.from(document.body.querySelectorAll('label'))
      .find((l) => l.textContent?.includes('Model id'))
      ?.querySelector('input') as HTMLInputElement
    expect(typed.value).toBe('grok-4.7?reasoning_effort=xhigh')
    await act(async () => button('Save').click())
    const call = mocks.apiFetch.mock.calls.find(([url]) => url === '/v1/admin/byok/review-followups')!
    expect(JSON.parse(String((call[1] as RequestInit).body))).toMatchObject({
      model: 'grok-4.7?reasoning_effort=xhigh',
    })
  })

  it('choosing Other and typing an id saves that id', async () => {
    mocks.data = { ...BASE, settings: { ...BASE.settings, model: 'grok-4.7' } }
    await render()
    await act(async () => button('Change').click())
    await act(async () => change(selectByLabel('Model'), CURSOR_MODEL_OTHER))
    const typed = Array.from(document.body.querySelectorAll('label'))
      .find((l) => l.textContent?.includes('Model id'))
      ?.querySelector('input') as HTMLInputElement
    await act(async () => change(typed, 'custom-1?effort=high'))
    await act(async () => button('Save').click())
    const call = mocks.apiFetch.mock.calls.find(([url]) => url === '/v1/admin/byok/review-followups')!
    expect(JSON.parse(String((call[1] as RequestInit).body))).toMatchObject({ model: 'custom-1?effort=high' })
  })

  it('says why Mushi turned it off, and shows a refused Cursor request', async () => {
    mocks.data = {
      ...BASE,
      settings: { ...BASE.settings!, enabled: false, offReason: 'The Cursor key chosen for review follow-ups was deleted. Pick a key and turn them on again.' },
      recent: [{ ...BASE.recent![1], status: 'skipped', reason: 'Cursor refused to start the agent.', error: 'Cursor API 422 validation_error: Repository not accessible' }],
    }
    await render()
    const text = document.body.textContent ?? ''
    expect(text).toContain('Off.')
    expect(text).toContain('The Cursor key chosen for review follow-ups was deleted.')
    expect(text).toContain('yen-yen: skipped: Cursor refused to start the agent. (Cursor API 422 validation_error: Repository not accessible)')
  })

  it('a member sees it read-only', async () => {
    mocks.data = { ...BASE, canManage: false }
    await render()
    expect(document.body.textContent).toContain('An organization owner or admin can change these settings.')
    // No action buttons; the only button left is the (i) beside the one-line intro.
    const actions = Array.from(document.body.querySelectorAll('button')).filter(
      (b) => !(b.getAttribute('aria-label') ?? '').startsWith('A fix-first pull request goes back'),
    )
    expect(actions.length).toBe(0)
  })

  it('renders nothing before the migration or without data', async () => {
    mocks.data = { available: false }
    await render()
    expect(container.textContent).toBe('')
    mocks.data = null
    await render()
    expect(container.textContent).toBe('')
  })
})

describe('reviewFollowups words', () => {
  it('no scoreboard line before anything was sent', () => {
    expect(followupScoreLine(null)).toBeNull()
    expect(followupScoreLine({ ...BASE.scoreboard!, dispatched: 0 })).toBeNull()
  })
  it('labels keys and recent rows', () => {
    expect(followupKeyLabel(BASE.keys![0])).toBe('ayako (shared)')
    expect(followupKeyLabel(BASE.keys![1])).toBe("hirose (glot.it's key)")
    expect(followupKeyLabel({ id: 'u', label: 'kenji', keyHint: null, scope: 'universal', mine: true, appName: null, status: 'active' })).toBe(
      'kenji (your universal key)',
    )
    expect(followupKeyLabel({ id: 'u2', label: 'ayako', keyHint: null, scope: 'universal', appName: null, status: 'active' })).toBe(
      "ayako (an owner's universal key)",
    )
    expect(followupRecentLine({ ...BASE.recent![0], status: 'completed', head_sha_after: 'aaaaaaa1' })).toBe('glot.it: agent finished, no change pushed')
    expect(followupRecentLine({ ...BASE.recent![0], status: 'running', findings_count: 3 })).toBe('glot.it: agent working on 3 findings')
    expect(followupRecentLine({ ...BASE.recent![1], status: 'skipped', reason: 'The pull request is closed or merged.' })).toBe(
      'yen-yen: skipped: The pull request is closed or merged.',
    )
  })
})

describe('review follow-up display names and marks', () => {
  it('reads a Cursor model spec as a name, not a query string', () => {
    expect(cursorModelName('grok-4.7?context=500k&reasoning_effort=xhigh')).toBe('Grok 4.7 (500k context, xhigh effort)')
    expect(cursorModelName('gpt-5.6-sol')).toBe('GPT 5.6 Sol')
    expect(cursorModelName('claude-opus-5-5?effort=medium')).toBe('Claude Opus 5.5 (medium effort)')
    expect(cursorModelName('grok-4.7?reasoning_effort=high&fast=true')).toBe('Grok 4.7 (high effort, fast)')
    expect(cursorModelName('gpt-6.3-astra?fast=false')).toBe('GPT 6.3 Astra')
    expect(cursorModelName('')).toBe('')
  })

  it('marks a failed follow-up as failed and a push as passed', () => {
    const r = BASE.recent![0]
    expect(followupRecentMark({ ...r, status: 'failed', head_sha_after: null })).toBe('failed')
    expect(followupRecentMark({ ...r, status: 'completed', head_sha_after: r.head_sha_before })).toBe('idle')
    expect(followupRecentMark({ ...r, status: 'completed', head_sha_after: 'fffffff1', verdict_after: 'merge' })).toBe('passed')
    expect(followupRecentMark({ ...r, status: 'running' })).toBe('running')
  })
})
