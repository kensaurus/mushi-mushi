/**
 * @vitest-environment jsdom
 *
 * /ops (docs/execplans/ops-hub-slack.md §5): the page renders today's counts,
 * the coverage matrix (a silent app first, hatched, with "How to connect"),
 * the feed with replies nested under their parent, each event's Slack state
 * as a glyph and words (the error on hover), Acknowledge for open events,
 * the filters in the URL, the "Slack bot is off" callout and the
 * migration-pending state.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { OpsCoverageResponse, OpsEvent, OpsFeedResponse } from '../lib/opsTypes'

const state = vi.hoisted(() => ({
  coverage: null as unknown,
  feed: null as unknown,
  errorCode: null as string | null,
  paths: [] as Array<string | null>,
  mutations: [] as string[],
  /** Events whose acknowledge the server refuses. */
  refuse: new Set<string>(),
}))

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async () => ({ ok: true, data: { events: [], apps: [], nextBefore: null, canAck: true } }),
  apiFetchMutate: async (path: string) => {
    state.mutations.push(path)
    if ([...state.refuse].some((id) => path.includes(`/${id}/`))) return { ok: false, error: { code: 'X', message: 'The event is locked.' } }
    return { ok: true, data: { id: 'x' } }
  },
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    state.paths.push(path)
    const data = path?.startsWith('/v1/admin/ops/coverage') ? state.coverage : path?.startsWith('/v1/admin/ops/events') ? state.feed : null
    return { data, loading: false, error: state.errorCode ? 'pending' : null, errorCode: state.errorCode, isValidating: false, reload: () => {}, lastFetchedAt: null }
  },
}))
vi.mock('../components/OrgSwitcher', () => ({ useActiveOrgId: () => 'org-1' }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: h } = await import('react')
  return {
    PageHeaderBar: ({ title, children }: { title: string; children?: unknown }) => h('header', null, h('h1', null, title), children as never),
  }
})

import { OpsPage, opsFeedPath } from './OpsPage'
import { ToastProvider } from '../lib/toast'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ev = (over: Partial<OpsEvent>): OpsEvent => ({
  id: 'e',
  organization_id: 'org-1',
  project_id: 'p1',
  category: 'alerts',
  severity: 'urgent',
  kind: 'deploy.failed',
  title: 'Production deploy failed',
  body: null,
  facts: [],
  url: null,
  amount_minor: null,
  currency: null,
  thread_key: 'deploy:o/r:production',
  parent_id: null,
  occurred_at: '2026-11-17T04:00:00Z',
  source: 'github',
  slack_channel: 'C1',
  slack_ts: '1.1',
  slack_error: null,
  acked_by: null,
  acked_at: null,
  ...over,
})

function coverage(over: Partial<OpsCoverageResponse> = {}): OpsCoverageResponse {
  return {
    apps: [
      { id: 'p1', name: 'Glot.it', slug: 'glot-it', icon_url: null },
      { id: 'p2', name: 'yen-yen', slug: 'yen-yen', icon_url: null },
    ],
    coverage: [{ project_id: 'p1', category: 'releases', last_at: '2026-11-17T04:00:00Z', count_7d: 2 }],
    today: { payments: { JPY: 12000 }, releases: 2, openAlerts: 1, since: '2026-11-17T00:00:00Z' },
    mutes: [],
    slack: { enabled: true },
    ...over,
  }
}

function feed(): OpsFeedResponse {
  return {
    apps: coverage().apps,
    canAck: true,
    nextBefore: null,
    events: [
      ev({ id: 'fix', parent_id: 'fail', severity: 'resolved', title: 'Fixed by the next deploy', occurred_at: '2026-11-17T04:30:00Z' }),
      ev({ id: 'pay', category: 'payments', severity: 'info', kind: 'payment.succeeded', title: 'New subscription', amount_minor: 1200, currency: 'JPY', facts: [{ label: 'Plan', value: 'Pro' }], thread_key: null, slack_ts: null, slack_error: 'channel_not_found', occurred_at: '2026-11-17T04:10:00Z' }),
      ev({ id: 'fail' }),
    ],
  }
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-11-17T05:00:00Z'))
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.coverage = coverage()
  state.feed = feed()
  state.errorCode = null
  state.paths = []
  state.mutations = []
  state.refuse = new Set()
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

function render(url = '/ops') {
  act(() => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(ToastProvider, null, createElement(OpsPage))))
  })
}

describe('OpsPage', () => {
  it('shows today, then which app is silent, then the feed', () => {
    render()
    expect(host.querySelector('h1')?.textContent).toBe('Alarms')
    // Account-wide, said beside the heading (the breadcrumb names the selected app; live walk 2026-12-01).
    expect(host.textContent).toContain('All apps')
    const today = host.querySelector('[data-testid="ops-today"]')!.textContent!
    expect(today).toContain('¥12,000')
    // The deploy failure was fixed by the next deploy (a resolve in its thread): nothing is open,
    // whatever the server's 7-day alert tally says (openAlerts: 1 here).
    expect(today).toContain('nothing open')
    expect(host.querySelector('[data-testid="ops-needs-look"]')).toBeNull()
    const rows = [...host.querySelectorAll('[data-testid^="ops-coverage-row-"]')].map((r) => r.getAttribute('data-testid'))
    expect(rows).toEqual(['ops-coverage-row-p2', 'ops-coverage-row-p1'])
    expect(host.querySelector('[data-testid="ops-coverage-row-p2"]')!.textContent).toContain('How to connect')
    expect(host.querySelector('[data-testid="ops-coverage-row-p2"] td')!.className).toContain('ci-nodata')
  })

  it('nests a reply under its parent and shows each Slack state with a shape', () => {
    render()
    const feedEl = host.querySelector('[data-testid="ops-feed"]')!
    const parent = feedEl.querySelector('[data-testid="ops-event-fail"]')!.closest('li')!
    expect(parent.querySelector('[data-testid="ops-event-fix"]')).not.toBeNull()
    // "✓ In Slack" is the normal case: not drawn on every row. A failed post is.
    expect(host.querySelector('[data-testid="ops-slack-fail"]')).toBeNull()
    const failed = host.querySelector('[data-testid="ops-slack-pay"]')!
    expect(failed.textContent).toContain('✕ Not posted')
    expect(failed.getAttribute('title')).toBe('channel_not_found')
    const facts = [...host.querySelectorAll('[data-testid="ops-facts-pay"] li')].map((li) => li.textContent)
    expect(facts).toEqual(['Amount: ¥1,200', 'Plan: Pro'])
  })

  it('acknowledges an open event', async () => {
    render()
    const btn = host.querySelector('[aria-label="Acknowledge: Production deploy failed"]') as HTMLButtonElement
    expect(btn).not.toBeNull()
    expect(host.querySelector('[aria-label="Acknowledge: Fixed by the next deploy"]')).toBeNull()
    await act(async () => {
      btn.click()
    })
    expect(state.mutations).toEqual(['/v1/admin/ops/events/fail/ack'])
  })

  it('pins unacknowledged urgent and warning rows on top, worst first', () => {
    state.feed = {
      ...feed(),
      events: [
        ev({ id: 'dep1', category: 'releases', severity: 'info', kind: 'deploy.succeeded', title: 'Deployed 81243e7', occurred_at: '2026-11-17T04:50:00Z' }),
        ev({ id: 'warn', severity: 'warn', kind: 'error.new', title: 'Error: Word not found', thread_key: null, occurred_at: '2026-11-17T04:40:00Z' }),
        ev({ id: 'dep2', category: 'releases', severity: 'info', kind: 'deploy.succeeded', title: 'Deployed 556b6c3', occurred_at: '2026-11-17T04:30:00Z' }),
        ev({ id: 'urg', title: 'Release failed (v0.23.1)', thread_key: null, occurred_at: '2026-11-17T01:00:00Z' }),
      ],
    }
    render()
    const pinned = [...host.querySelectorAll('[data-testid="ops-needs-look"] [data-testid^="ops-event-"]')].map((r) => r.getAttribute('data-testid'))
    expect(pinned).toEqual(['ops-event-urg', 'ops-event-warn'])
    expect(host.querySelector('[data-testid="ops-feed"] [data-testid="ops-event-urg"]')).toBeNull()
    // The warning is its own group, not inside the red failures box.
    expect(host.querySelector('[data-testid="ops-needs-look-danger"] [data-testid="ops-event-warn"]')).toBeNull()
    expect(host.querySelector('[data-testid="ops-needs-look-warn"] [data-testid="ops-event-warn"]')).not.toBeNull()
    // Each count is its list's length, and the Today strip does not repeat it.
    for (const tone of ['danger', 'warn']) {
      const n = Number(host.querySelector(`[data-testid="ops-needs-look-${tone}-count"]`)!.textContent)
      expect(n).toBe(host.querySelectorAll(`[data-testid="ops-needs-look-${tone}"] li`).length)
    }
    expect(host.querySelector('[data-testid="ops-today"]')!.textContent).not.toContain('need')
    // Problems first: the list sits above Today and the coverage grid.
    const order = [...host.querySelectorAll('[data-testid="ops-needs-look"], [data-testid="ops-today"], [data-testid="ops-coverage"]')].map((el) => el.getAttribute('data-testid'))
    expect(order).toEqual(['ops-needs-look', 'ops-today', 'ops-coverage'])
  })

  it('fills only the Acknowledge of the worst one, and keeps a long list short without losing its count', () => {
    state.feed = { ...feed(), events: Array.from({ length: 9 }, (_, i) => ev({ id: `f${i}`, title: `Deploy ${i} failed`, thread_key: null, severity: i < 7 ? 'urgent' : 'warn', occurred_at: `2026-11-17T04:0${i}:00Z` })) }
    render('/ops?event=f0')
    const box = host.querySelector('[data-testid="ops-needs-look"]')!
    expect([...host.querySelectorAll('button.bg-brand')].map((b) => b.getAttribute('aria-label'))).toEqual(['Acknowledge: Deploy 6 failed'])
    expect(box.querySelector('[data-testid="ops-needs-look-danger-count"]')!.textContent).toBe('7')
    // The five newest, and the one the Slack link points to.
    expect([...box.querySelectorAll('[data-testid="ops-needs-look-danger"] li')]).toHaveLength(6)
    const more = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Show 2 more')!
    act(() => more.click())
    expect([...box.querySelectorAll('li')]).toHaveLength(9)
  })

  // Scorecard 2026-12-02: an open "A live call was rejected" above a resolved one with the same
  // title read as one incident shown both failing and resolved.
  it('says an open problem is a new incident when the last one like it ended, and what Acknowledge does', () => {
    const title = 'A live call was rejected: bad key'
    state.feed = {
      ...feed(),
      events: [
        ev({ id: 'open', kind: 'provider.incident', title, thread_key: 'provider:14', occurred_at: '2026-11-17T03:00:00Z' }),
        ev({ id: 'end', kind: 'provider.recovered', parent_id: 'old', severity: 'resolved', title: 'No more failed calls', occurred_at: '2026-11-16T22:00:00Z' }),
        ev({ id: 'old', kind: 'provider.incident', title, thread_key: 'provider:13', occurred_at: '2026-11-16T16:00:00Z' }),
      ],
    }
    render()
    const facts = [...host.querySelectorAll('[data-testid="ops-needs-look"] [data-testid="ops-facts-open"] li')].map((li) => li.textContent)
    expect(facts).toEqual(['A new incident: the last one ended 7h ago'])
    expect(host.querySelector('[data-testid="ops-needs-look-note"]')!.textContent).toBe('What Acknowledge doesAcknowledge marks a row as seen, here and in Slack, and takes it off this list.')
  })

  it('says two failures when one thread lists two failed App Store builds', () => {
    state.feed = {
      ...feed(),
      events: [
        ev({ id: 'b1', kind: 'app_store.submission_failed', title: 'App Store submission failed (100)', facts: [{ label: 'Build', value: '100' }], thread_key: 'appstore:bundle', occurred_at: '2026-11-17T03:00:00Z' }),
        ev({ id: 'b2', parent_id: 'b1', kind: 'app_store.submission_failed', title: 'App Store submission failed (101)', facts: [{ label: 'Build', value: '101' }], thread_key: 'appstore:bundle', occurred_at: '2026-11-17T04:00:00Z' }),
      ],
    }
    render()
    const box = host.querySelector('[data-testid="ops-needs-look-danger"]')!
    expect(box.querySelector('[data-testid="ops-needs-look-danger-count"]')!.textContent).toBe('2')
    expect(box.textContent).toContain('failures')
    expect(box.querySelector('[data-testid="ops-event-b1"]')).not.toBeNull()
    expect(box.querySelector('[data-testid="ops-event-b2"]')).not.toBeNull()
    expect(box.querySelector('[aria-label="Acknowledge: App Store submission failed (100)"]')).not.toBeNull()
    expect(box.querySelector('[aria-label="Acknowledge: App Store submission failed (101)"]')).not.toBeNull()
  })

  it('keeps a recovery and an acknowledged reply in the thread without counting them as failures', () => {
    state.feed = {
      ...feed(),
      events: [
        ev({ id: 'b1', kind: 'app_store.submission_failed', title: 'App Store submission failed (100)', facts: [{ label: 'Build', value: '100' }], thread_key: 'appstore:bundle', occurred_at: '2026-11-17T02:00:00Z' }),
        ev({ id: 'b2', parent_id: 'b1', kind: 'app_store.submission_failed', title: 'App Store submission failed (101)', facts: [{ label: 'Build', value: '101' }], thread_key: 'appstore:bundle', occurred_at: '2026-11-17T03:00:00Z' }),
        ev({ id: 'seen', parent_id: 'b1', kind: 'app_store.submission_failed', title: 'App Store submission failed (99)', acked_at: '2026-11-17T03:40:00Z', thread_key: 'appstore:bundle', occurred_at: '2026-11-17T03:20:00Z' }),
        ev({ id: 'up', parent_id: 'b1', severity: 'info', kind: 'app_store.submission_recovered', title: 'App Store submission recovered', thread_key: 'appstore:bundle', occurred_at: '2026-11-17T04:00:00Z' }),
      ],
    }
    render()
    const box = host.querySelector('[data-testid="ops-needs-look-danger"]')!
    expect(box.querySelector('[data-testid="ops-needs-look-danger-count"]')!.textContent).toBe('2')
    expect(box.textContent).toContain('failures')
    expect(host.querySelector('[data-testid="ops-needs-look"]')!.getAttribute('aria-label')).toBe('Needs a look: 2')
    expect(box.querySelector('[data-testid="ops-event-b2"]')).not.toBeNull()
    expect(box.querySelector('[data-testid="ops-event-seen"]')).not.toBeNull()
    expect(box.querySelector('[data-testid="ops-event-up"]')).not.toBeNull()
    expect(box.querySelector('[aria-label="Acknowledge: App Store submission failed (101)"]')).not.toBeNull()
    expect(box.querySelector('[aria-label="Acknowledge: App Store submission failed (99)"]')).toBeNull()
  })

  it('groups an app\'s info rows with a bulk Acknowledge, and shows a repeated event once', async () => {
    state.feed = {
      ...feed(),
      events: [
        ev({ id: 'd1', category: 'releases', severity: 'info', kind: 'deploy.succeeded', title: 'Deployed 81243e7', occurred_at: '2026-11-17T04:50:00Z' }),
        ev({ id: 'd2', category: 'releases', severity: 'info', kind: 'deploy.succeeded', title: 'Deployed 556b6c3', occurred_at: '2026-11-17T04:30:00Z' }),
        ev({ id: 'd3', category: 'releases', severity: 'info', kind: 'deploy.succeeded', title: 'Deployed 556b6c3', occurred_at: '2026-11-17T04:29:00Z' }),
      ],
    }
    render()
    const group = host.querySelector('[data-testid="ops-group-p1|releases"]')!
    expect(group.textContent).toContain('Glot.it · 3 releases')
    // Collapsed: the repeated Info / In Slack / Acknowledge row is not drawn per event, nor the
    // group's own Info chip and bulk button.
    expect(group.querySelector('[data-testid="ops-event-d1"]')).toBeNull()
    expect(group.textContent).not.toContain('Info')
    expect(group.querySelector('[aria-label^="Acknowledge all"]')).toBeNull()
    act(() => (host.querySelector('[data-testid="ops-group-toggle-p1|releases"]') as HTMLButtonElement).click())
    expect(group.querySelector('[data-testid="ops-event-d1"]')).not.toBeNull()
    expect(group.querySelector('[data-testid="ops-event-d3"]')).toBeNull()
    expect(group.querySelector('[data-testid="ops-copies-d2"]')!.textContent).toBe('×2')
    await act(async () => {
      ;(host.querySelector('[aria-label="Acknowledge all: Glot.it · 3 releases"]') as HTMLButtonElement).click()
    })
    expect([...state.mutations].sort()).toEqual(['/v1/admin/ops/events/d1/ack', '/v1/admin/ops/events/d2/ack', '/v1/admin/ops/events/d3/ack'])
  })

  it('says how many were not acknowledged, with the first reason, and tries only those again', async () => {
    const release = (id: string, title: string, occurred_at: string) => ev({ id, category: 'releases', severity: 'info', kind: 'deploy.succeeded', title, occurred_at })
    state.feed = { apps: [{ id: 'p1', name: 'Glot.it' }], nextBefore: null, canAck: true, events: [release('d1', 'Deployed 1', '2026-11-17T05:00:00Z'), release('d2', 'Deployed 2', '2026-11-17T04:30:00Z'), release('d3', 'Deployed 3', '2026-11-17T04:29:00Z')] }
    state.refuse = new Set(['d2'])
    render()
    act(() => (host.querySelector('[data-testid="ops-group-toggle-p1|releases"]') as HTMLButtonElement).click())
    await act(async () => (host.querySelector('[aria-label^="Acknowledge all"]') as HTMLButtonElement).click())
    expect(document.body.textContent).toContain('Acknowledged 2 of 3')
    expect(document.body.textContent).toContain('1 could not be acknowledged and is still on the list. The event is locked.')
    state.mutations.length = 0
    const again = [...document.body.querySelectorAll('button')].find((b) => b.textContent?.startsWith('Try again')) as HTMLButtonElement
    await act(async () => again.click())
    expect(state.mutations).toEqual(['/v1/admin/ops/events/d2/ack'])
    expect(document.body.textContent).toContain('Could not acknowledge it')
  })

  it('puts the columns that have data first, and stacks each app on a phone', () => {
    render()
    const heads = [...host.querySelectorAll('[data-testid="ops-coverage"] thead th')].map((th) => th.textContent!.trim())
    expect(heads[1]).toContain('Releases')
    expect(host.querySelector('[data-testid="ops-coverage-stacked"] [data-testid="ops-coverage-card-p1"]')!.textContent).toContain('×2')
    // Only releases has data: the other columns are named once instead of "– never" on every row.
    expect(heads).toHaveLength(2)
    expect(host.querySelector('[data-testid="ops-coverage"] [data-testid="ops-coverage-empty-columns"]')!.textContent).toContain('No app has sent payments, alerts or bugs yet')
  })

  it('reads its filters from the URL', () => {
    render('/ops?app=p1&category=alerts&unacked=1')
    expect(state.paths).toContain('/v1/admin/ops/events?org=org-1&limit=50&project=p1&category=alerts&unacked=1')
    // "Needs a look" reads the unfiltered page, so a filter never hides a failure from the top.
    expect(state.paths).toContain('/v1/admin/ops/events?org=org-1&limit=50')
    expect(opsFeedPath('o', new URLSearchParams('category=nope&severity=urgent'))).toBe('/v1/admin/ops/events?org=o&limit=50&severity=urgent')
  })

  it('says when the Slack bot is off, and when the database update is missing', () => {
    state.coverage = coverage({ slack: { enabled: false } })
    render()
    expect(host.textContent).toContain('Slack bot is off')
    act(() => root.unmount())
    root = createRoot(host)
    state.errorCode = 'MIGRATION_PENDING'
    state.coverage = null
    state.feed = null
    render()
    // In words, never a database file's name.
    expect(host.textContent).toContain('Alarms is not ready on this server yet')
    expect(host.textContent).toContain('The server needs its newest update first.')
    expect(host.textContent).not.toContain('20261117120000')
  })
})
