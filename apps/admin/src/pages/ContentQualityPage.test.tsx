/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/ContentQualityPage.test.tsx
 * PURPOSE: Content checks. The checks are a list by kind beside the one in hand; ?issue=<id> opens one, also one that
 *          another tab holds. With nothing open and nothing narrowed the page is its empty state
 *          (console journeys 2026-10-27); with nothing ever sent, its first step: the request to copy.
 *          In the pane: why it is here, and Regenerate, Resolve, Dismiss, Reopen, each with its answer.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  paths: [] as string[],
  answers: new Map<string, unknown>(),
  wide: true as boolean | null,
  canEdit: true,
  reload: vi.fn(),
  apiFetch: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
  interval: 0 as number | undefined,
}))

vi.mock('../lib/supabase', () => ({ apiFetch: mocks.apiFetch }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    if (path) mocks.paths.push(path)
    const base = { reload: mocks.reload, lastFetchedAt: null, isValidating: false, loading: false, error: null as string | null, data: null as unknown }
    if (!path) return base
    const found = mocks.answers.get(path) ?? [...mocks.answers].find(([key]) => key.endsWith('*') && path.startsWith(key.slice(0, -1)))?.[1]
    return found instanceof Error ? { ...base, error: found.message } : { ...base, data: found ?? null }
  },
}))
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [{ current: null }, mocks.wide] }))
vi.mock('../lib/useFocusRefresh', () => ({ useFocusRefresh: (_: unknown, o: { intervalMs?: number }) => { mocks.interval = o.intervalMs } }))
vi.mock('../lib/useNavCounts', () => ({ refreshNavCounts: vi.fn() }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: mocks.success, error: mocks.error }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: mocks.canEdit }) }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ strip }: { strip?: ReactNode }) => createElement('header', null, strip) }))

import { ContentQualityPage } from './ContentQualityPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const API = '/v1/admin/content-quality'
const issue = (id: string, o: Record<string, unknown> = {}) => ({
  id, project_id: 'p1', content_ref: `ref-${id}`, content_type: 'product_text', content_key: id, reason: 'low_judge_score', judge_score: 0.3, avg_star: null, downvote_ratio: null, flag_count: 0,
  langfuse_trace_id: null, source_deeplink: null, feedback_summary: null, source: 'shop', source_description: null, status: 'open', regen_status: null, regen_requested_at: null, regen_completed_at: null,
  regen_result: null, created_at: '2026-12-20T09:00:00Z', updated_at: '2026-12-20T09:00:00Z', ...o,
})
const MUG = issue('blue-mug', {
  reason: 'user_flag', flag_count: 3, judge_score: 0.42, source_deeplink: 'https://shop.example/mug', source_description: '**Text:** Dishwasher safe.',
  feedback_summary: { avg_star: 2.1, total_ratings: 14, upvotes: 3, downvotes: 9, flag_count: 3, flagged_for_review: true, judge_score: 0.42, ai_feedback: { positive: 1, negative: 4, neutral: 0 }, top_comments: [{ id: 'c', body: 'The handle came off.', vote_score: 6, created_at: '2026-12-20T09:00:00Z' }] },
})
const LAMP = issue('desk-lamp', { regen_status: 'failed', regen_result: { error: 'The app answered 500.' } })
const ANSWER = issue('answer-1', { content_type: 'help_answer' })
const list = (items: unknown[], total = items.length) => ({ items, total })
const stats = (o = {}) => ({ hasAnyProject: true, projectId: 'p1', openCount: 3, inReviewCount: 0, regeneratingCount: 0, userFlagOpenCount: 1, failedRegenCount: 1, needsAttentionCount: 3, topPriority: 'user_flags', ...o })

let host: HTMLDivElement
let root: Root
let where = ''
function Where() {
  const at = useLocation()
  where = decodeURIComponent(at.pathname + at.search)
  return null
}

beforeEach(() => {
  mocks.paths = []
  mocks.wide = true
  mocks.canEdit = true
  mocks.answers = new Map<string, unknown>([
    [`${API}/stats*`, stats()],
    [`${API}?project_id=p1&status=open*`, list([MUG, ANSWER, LAMP])],
    ...[MUG, ANSWER, LAMP].map((i) => [`${API}/${i.id}`, i] as const),
  ])
  for (const f of [mocks.reload, mocks.apiFetch, mocks.success, mocks.error]) f.mockReset()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render(url = '/content') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(ContentQualityPage), createElement(Where)))
  })
}
const button = (text: string, within: ParentNode = document) => [...within.querySelectorAll('button')].find((b) => b.textContent?.trim() === text)
const press = (el: HTMLElement | undefined) => act(async () => el!.click())
const rows = () => [...host.querySelectorAll('[data-testid="content-issue-row"]')]
const pane = () => host.querySelector('[data-testid="content-issue"]')
const nothing = (history: unknown) => {
  mocks.answers.set(`${API}/stats*`, stats({ openCount: 0, userFlagOpenCount: 0, failedRegenCount: 0 }))
  mocks.answers.set(`${API}?project_id=p1&status=open*`, list([]))
  mocks.answers.set(`${API}?project_id=p1&status=all&limit=1&page=0`, history)
}

describe('nothing to look at', () => {
  it('hides the filters when nothing is open, says what was ever sent, and offers the past ones', async () => {
    nothing(list([{ ...MUG, created_at: new Date(Date.now() - 3 * 86_400_000).toISOString() }], 3))
    await render()
    expect(host.querySelector('[role="toolbar"]')).toBeNull()
    const clear = host.querySelector('[data-testid="content-quality-all-clear"]')!
    expect(clear.querySelector('[data-status="passed"]')).not.toBeNull()
    expect(clear.textContent).toMatch(/3 pieces sent so far, the last 3 days ago/)
    // Nothing is scanned on a schedule, so nothing was "checked".
    expect(host.textContent).not.toMatch(/checked|every 15 minutes/)
    await press(button('Show past checks'))
    expect(where).toBe('/content?status=all')
    expect(mocks.paths.some((p) => p.includes('status=all') && p.includes('limit=50'))).toBe(true)
    expect(host.querySelector('[role="toolbar"]')).not.toBeNull()
  })

  it('shows the first step with the request to copy, without tabs or past checks, when nothing ever came in', async () => {
    nothing(list([]))
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await render()
    const step = host.querySelector('[data-testid="content-quality-first-step"]')!
    expect(step.textContent).toContain('No content checks yet')
    expect(host.querySelector('[data-testid="content-quality-all-clear"]')).toBeNull()
    expect(host.querySelector('[role="tablist"]')).toBeNull()
    await press(button('Copy the request', step))
    expect(writeText).toHaveBeenCalledTimes(1)
    expect(String(writeText.mock.calls[0]![0])).toContain('/v1/content-quality')
    expect(String(writeText.mock.calls[0]![0])).toContain('X-Mushi-Api-Key')
    expect(button('Copied', step)).not.toBeUndefined()
  })

  it('keeps the filters when a link already narrowed the list, with one press to clear them', async () => {
    mocks.answers.set(`${API}?project_id=p1&status=open&limit=50&page=0&reason=user_flag`, list([]))
    await render('/content?reason=user_flag')
    expect(host.querySelector('[role="toolbar"]')).not.toBeNull()
    await press(button('Clear the filters'))
    expect(where).toBe('/content')
  })

  it('says when the list could not be read', async () => {
    mocks.answers.set(`${API}?project_id=p1&status=open*`, new Error('The list could not be read.'))
    await render()
    expect(host.querySelector('[role="alert"]')!.textContent).toContain('The list could not be read.')
  })
})

describe('the list', () => {
  it('stands by kind, the biggest first, each with why it is here', async () => {
    await render()
    expect([...host.querySelectorAll('ul[aria-label]')].map((u) => u.getAttribute('aria-label')).filter((l) => l !== null).slice(0, 2)).toEqual(['Product text', 'Help answer'])
    expect(rows().map((r) => r.querySelector('a')!.textContent)).toEqual(['blue-mug', 'desk-lamp', 'answer-1'])
    expect(rows()[0]!.textContent).toContain('User flagged, 3 flags')
    // The tab says Open; only what is more than that is said on the row.
    expect(rows()[0]!.querySelector('[data-testid="status-pill"]')).toBeNull()
    expect(rows()[1]!.querySelector('[data-status="failed"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="content-quality-status"]')!.textContent).toContain('3 pieces of content need a look, 1 flagged by your users, 1 regeneration failed.')
    await press(button('Show what users flagged'))
    expect(where).toBe('/content?reason=user_flag')
  })

  it('narrows by name on this page, and by the filters on the server', async () => {
    await render('/content?type=product_text&source=__none__&score=unscored&page=2')
    const path = mocks.paths.find((p) => p.includes('limit=50'))!
    for (const part of ['content_type=product_text', 'source=__none__', 'score_band=unscored', 'page=1']) expect(path).toContain(part)
    const input = host.querySelector('input[type="search"]') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'lamp')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(rows().map((r) => r.querySelector('a')!.textContent)).toEqual(['desk-lamp'])
  })

  it('pages through more than 50', async () => {
    mocks.answers.set(`${API}?project_id=p1&status=open*`, list([MUG, LAMP], 214))
    await render()
    const pages = host.querySelector('[data-testid="content-quality-pages"]')!
    expect(pages.textContent).toContain('1–50 of 214')
    expect(button('Previous', pages)!.disabled).toBe(true)
    await press(button('Next', pages))
    expect(where).toBe('/content?page=2')
    await press(button('Previous', host.querySelector('[data-testid="content-quality-pages"]')!))
    expect(where).toBe('/content')
  })

  it('ticks rows to dismiss them together; a viewer, or a closed list, has no boxes', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true, data: { matched: 1, will_dismiss: 1, max_rows: 10_000 } })
    await render()
    await press(host.querySelector('input[aria-label="Select: desk-lamp"]') as HTMLElement)
    // Ticking a row does not open it.
    expect(where).toBe('/content')
    await press(button('Dismiss 1 selected'))
    expect(JSON.parse(mocks.apiFetch.mock.calls[0]![1].body)).toEqual({ ids: ['desk-lamp'], dry_run: true })
    mocks.canEdit = false
    await render()
    expect(host.querySelector('input[type="checkbox"]')).toBeNull()
  })
})

describe('the one in hand', () => {
  it('says why it is here, what users and the app say, and where it is', async () => {
    await render('/content?issue=blue-mug')
    const text = pane()!.textContent!
    expect(pane()!.querySelector('h3')!.textContent).toBe('blue-mug')
    for (const words of ['User flagged, 3 flags', '42%', '2.1 of 5', '14 ratings', '3 up, 9 down', 'AI feedback: 1 helpful, 4 not', 'The handle came off.', '+6 votes', 'Dishwasher safe.', 'ref-blue-mug']) expect(text).toContain(words)
    expect(pane()!.querySelector('a[href="https://shop.example/mug"]')).not.toBeNull()
  })

  it('asks the app for a new version and then looks more often', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true })
    await render('/content?issue=blue-mug')
    expect(mocks.interval).toBe(60_000)
    await press(button('Regenerate & push'))
    expect(mocks.apiFetch).toHaveBeenCalledWith(`${API}/blue-mug/regen`, { method: 'POST' })
    expect(mocks.success).toHaveBeenCalledWith('Regeneration started', expect.any(String))
    expect(mocks.reload).toHaveBeenCalled()
    mocks.answers.set(`${API}/blue-mug`, { ...MUG, status: 'regenerating', regen_status: 'running', regen_requested_at: new Date().toISOString() })
    await render('/content?issue=blue-mug')
    expect(host.querySelector('[data-testid="content-regenerating"]')!.textContent).toContain('The answer shows here by itself.')
    expect(button('Regenerate & push')).toBeUndefined()
    expect(mocks.interval).toBe(10_000)
    // No answer for a quarter of an hour: it can be asked again.
    mocks.answers.set(`${API}/blue-mug`, { ...MUG, status: 'regenerating', regen_status: 'running', regen_requested_at: new Date(Date.now() - 16 * 60_000).toISOString() })
    await render('/content?issue=blue-mug')
    expect(host.querySelector('[data-testid="content-regenerating"]')!.textContent).toContain('has not answered')
    expect(button('Regenerate & push')).not.toBeUndefined()
  })

  it('says why a regeneration did not start', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: false, error: { code: 'CONFLICT', message: 'Regeneration already in progress' } })
    await render('/content?issue=blue-mug')
    await press(button('Regenerate & push'))
    expect(mocks.error).toHaveBeenCalledWith('Regeneration not started', expect.any(String))
    expect(mocks.success).not.toHaveBeenCalled()
  })

  it('resolves at once, dismisses after a question, and goes on with the list', async () => {
    mocks.apiFetch.mockResolvedValue({ ok: true })
    await render('/content?issue=blue-mug')
    await press(button('Resolve'))
    expect(mocks.apiFetch.mock.calls[0]).toEqual([`${API}/blue-mug/resolve`, { method: 'POST', body: '{"status":"resolved"}' }])
    expect(where).toBe('/content')
    mocks.apiFetch.mockClear()
    await press(button('Dismiss', pane()!))
    expect(mocks.apiFetch).not.toHaveBeenCalled()
    await press(button('Dismiss', document.querySelector('[role="dialog"], [role="alertdialog"]')!))
    expect(mocks.apiFetch.mock.calls[0]![1]).toEqual({ method: 'POST', body: '{"status":"dismissed"}' })
  })

  it('shows what the new version scored, and offers Reopen on a closed one', async () => {
    const done = { ...MUG, status: 'resolved', regen_status: 'completed', regen_requested_at: '2026-12-20T09:00:00Z', regen_completed_at: '2026-12-20T09:00:41Z', regen_result: { old_score: 0.31, new_score: 0.86, action: 'promoted' } }
    mocks.answers.set(`${API}/blue-mug`, done)
    await render('/content?issue=blue-mug')
    expect(pane()!.textContent).toContain('The new version scored better and is live. It took 41\u00a0s.')
    expect(pane()!.textContent).toMatch(/31%.*86%/)
    expect(button('Resolve')).toBeUndefined()
    mocks.apiFetch.mockResolvedValue({ ok: true })
    await press(button('Reopen'))
    expect(mocks.apiFetch.mock.calls[0]![1].body).toBe('{"status":"open"}')
  })

  it('opens one that another tab holds, and says when it does not exist', async () => {
    mocks.answers.set(`${API}/tea-pot`, issue('tea-pot', { status: 'dismissed' }))
    await render('/content?issue=tea-pot')
    expect(pane()!.querySelector('h3')!.textContent).toBe('tea-pot')
    expect(host.querySelector('[aria-current]')).toBeNull()
    mocks.answers.set(`${API}/gone`, new Error('Issue not found'))
    act(() => root.unmount())
    root = createRoot(host)
    await render('/content?issue=gone')
    expect(pane()).toBeNull()
    expect(host.textContent).toContain('Issue not found')
  })

  it('a viewer reads it and sees why nothing can be pressed', async () => {
    mocks.canEdit = false
    await render('/content?issue=blue-mug')
    expect(pane()!.textContent).toContain('You can look at this app, not change it.')
    for (const name of ['Regenerate & push', 'Resolve', 'Dismiss']) expect(button(name)).toBeUndefined()
  })

  it('on a phone shows the list first, its filters behind one button', async () => {
    mocks.wide = false
    await render()
    expect(pane()).toBeNull()
    expect(host.querySelector('select')).toBeNull()
    await press(button('Filters'))
    expect(host.querySelectorAll('select')).toHaveLength(4)
    await press(rows()[0]!.querySelector('a') as HTMLElement)
    expect(where).toBe('/content?issue=blue-mug')
    expect(pane()).not.toBeNull()
  })
})
