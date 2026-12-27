/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/reports/SignalsList.test.tsx
 * PURPOSE: The Bugs page's Signals tab (ADR 0075 §7): a machine guess shows
 *          "Promote to bug" and "Dismiss", never a Fix button, and says when
 *          it leaves. Regression: rage-click guesses each carried a red Fix.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { apiFetch, toast, pageData } = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warn: vi.fn(), push: vi.fn() },
  pageData: {
    path: null as string | null,
    reload: vi.fn(),
    /** The trail read (bug-trail/signals): what is collected and what keeps coming back. */
    trail: null as unknown,
    /** The list's rows; null keeps the default two. */
    reports: null as unknown[] | null,
    /** The 30-day strip per screen (signals/heat); null = could not be read. */
    heat: null as unknown,
  },
}))
vi.mock('../../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: 'owner', canEditProject: true, loading: false, error: null }) }))
vi.mock('../../lib/supabase', () => ({ apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    // The trail (bug-trail/signals) is its own read; the list's path is the one under test.
    if (path?.includes('/bug-trail/')) return { loading: false, error: null, reload: pageData.reload, data: pageData.trail }
    // The 30-day strip per screen (signals/heat) is its own read too.
    if (path?.includes('/signals/heat')) return { loading: false, error: null, reload: pageData.reload, data: { heat: pageData.heat } }
    pageData.path = path
    if (pageData.reports) return { loading: false, error: null, reload: pageData.reload, data: { total: pageData.reports.length, reports: pageData.reports } }
    return {
      loading: false,
      error: null,
      reload: pageData.reload,
      data: {
        total: 2,
        reports: [
          {
            id: 'audit1',
            project_id: 'a0000000-0000-4000-8000-0000000000aa',
            source: 'code_audit',
            title: 'Study hub loading has no name a screen reader can speak',
            summary: null,
            description: 'x',
            signal_expires_at: new Date(Date.now() + 3 * 86_400_000 - 60_000).toISOString(),
          },
          {
            id: 'rage1',
            project_id: 'a0000000-0000-4000-8000-0000000000aa',
            source: 'sentry',
            title: null,
            summary: null,
            description: 'Rage click: 3x on button[Play] at /practice',
            signal_expires_at: new Date(Date.now() + 86_400_000 - 60_000).toISOString(),
          },
        ],
      },
    }
  },
}))

import { SignalsList, groupSignals, signalEvidence, signalOrigin, signalTitle } from './SignalsList'
import { leavesIn } from '../../lib/signalLeaves'
import type { ReportRow } from './types'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  apiFetch.mockReset()
  apiFetch.mockResolvedValue({ ok: true, data: { outcome: 'promoted', message: 'Promoted to a bug.' } })
  toast.success.mockReset()
  toast.error.mockReset()
  pageData.reload.mockReset()
  pageData.trail = null
  pageData.reports = null
  pageData.heat = null
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

async function render(onChanged = vi.fn()) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(SignalsList, { scope: 'project', enabled: true, onChanged })))
  })
  return onChanged
}

function buttons(text: string): HTMLButtonElement[] {
  return Array.from(container.querySelectorAll('button')).filter((b) => b.textContent?.trim() === text)
}

describe('SignalsList', () => {
  it('asks the server for open signals only', async () => {
    await render()
    expect(pageData.path).toContain('kind=signals')
    expect(pageData.path).toContain('status=open')
  })

  it('shows where each guess came from and when it leaves, and never a Fix button', async () => {
    await render()
    const rows = container.querySelectorAll('[data-testid="mushi-signal-row"]')
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain('Study hub loading has no name a screen reader can speak')
    expect(rows[0]!.textContent).toContain("Mushi Mushi's code audit")
    expect(rows[0]!.textContent).toContain('Leaves in 3 days')
    expect(rows[1]!.textContent).toContain('Rage clicks (Sentry)')
    expect(rows[1]!.textContent).toContain('Leaves tomorrow')
    expect(container.textContent).not.toMatch(/\bFix\b/)
    expect(buttons('Promote to bug')).toHaveLength(2)
    expect(buttons('Dismiss')).toHaveLength(2)
  })

  it('counts its rows for the tab, and says beside the count how many guesses they hold', async () => {
    const guess = (id: string, title: string) => ({ id, project_id: 'a0000000-0000-4000-8000-0000000000aa', source: 'code_audit', title, summary: null, description: 'x', signal_expires_at: null })
    pageData.reports = [guess('a', 'One cause'), guess('b', 'One cause'), guess('c', 'Another')]
    const onListed = vi.fn()
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(SignalsList, { scope: 'project', enabled: true, onChanged: vi.fn(), onListed })))
    })
    expect(container.querySelectorAll('[data-testid="mushi-signal-row"]')).toHaveLength(2)
    expect(onListed).toHaveBeenLastCalledWith(2)
    expect(container.querySelector('[data-testid="mushi-signals-guesses"]')!.textContent).toBe('from 3 guesses, one row per cause')
    // On a phone the heading is one line: the count stays, the explanation goes.
    expect(container.querySelector('[data-testid="mushi-signals-guesses"] .phone\\:hidden')!.textContent).toBe(', one row per cause')
  })

  it('Promote posts to the promote route and refreshes the list and the tab count', async () => {
    const onChanged = await render()
    await act(async () => {
      buttons('Promote to bug')[0]!.click()
    })
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/reports/audit1/promote', { method: 'POST' })
    // Live walk 2026-12-01 (W7): the toast says where it went.
    expect(toast.success).toHaveBeenCalledWith('Now in Bugs', 'Promoted to a bug.')
    expect(pageData.reload).toHaveBeenCalled()
    expect(onChanged).toHaveBeenCalled()
  })

  it('Dismiss closes a code-audit guess as a false alarm (nobody to tell) and a Sentry guess with no reason', async () => {
    await render()
    await act(async () => {
      buttons('Dismiss')[0]!.click()
    })
    expect(apiFetch).toHaveBeenLastCalledWith('/v1/admin/reports/audit1', {
      method: 'PATCH',
      body: JSON.stringify({ status: 'dismissed', closed_reason: 'false_alarm' }),
    })
    await act(async () => {
      buttons('Dismiss')[1]!.click()
    })
    expect(apiFetch).toHaveBeenLastCalledWith('/v1/admin/reports/rage1', {
      method: 'PATCH',
      body: JSON.stringify({ status: 'dismissed' }),
    })
  })
})

// Live walk 2026-12-01 (B7): a row gave nothing to decide with, and one cause showed twice.
describe('signal evidence and grouping', () => {
  const row = (over: Partial<ReportRow>): ReportRow =>
    ({ id: 'x', project_id: 'p1', status: 'classified', severity: null, created_at: '2026-11-30T00:00:00Z', ...over }) as ReportRow

  it('says the clicks once: in the title, or in the evidence under a title that does not', () => {
    const clicks = [row({ description: 'Rage click: 3x on button[Play] at /practice in /practice/ (captured by Sentry)', environment: { platform: 'javascript' } })]
    expect(signalTitle(clicks)).toBe('3 rage clicks on "Play" at /practice')
    expect(signalEvidence(clicks)).toEqual(['Web'])
    const ev = signalEvidence([row({ title: 'Play does nothing', description: 'Rage click: 3x on button[Play] at /practice in /practice/ (captured by Sentry)', environment: { platform: 'javascript' } })])
    expect(ev).toEqual(['3 rage clicks on "Play"', 'page /practice', 'Web'])
  })

  it('adds up a group, counts its sessions and says signed in only when a person is stored', () => {
    const cause = [
      row({ id: 'a', description: 'Rage click: 3x on button[Play] at /practice', session_id: 's1', end_user_id: 'u1' }),
      row({ id: 'b', description: 'Rage click: 4x on button[Play] at /practice', session_id: 's2' }),
    ]
    expect(signalTitle(cause)).toBe('7 rage clicks on "Play" at /practice')
    expect(signalEvidence(cause)).toEqual(['2 sessions', 'signed in'])
    expect(signalEvidence([row({ description: 'Rage click: 3x on a at /x' })])).not.toContain('signed in')
  })

  it('makes one row per cause: a shared fingerprint, or the same headline in the same app', () => {
    const groups = groupSignals([
      row({ id: 'a', title: 'Play button may not respond during practice' }),
      row({ id: 'b', title: 'Play  button may not respond during practice' }),
      row({ id: 'c', title: 'Other', report_group_id: 'g1' }),
      row({ id: 'd', title: 'Different words', report_group_id: 'g1' }),
      row({ id: 'e', project_id: 'p2', title: 'Play button may not respond during practice' }),
    ])
    expect(groups.map((g) => [g.lead.id, g.members.length])).toEqual([
      ['a', 2],
      ['c', 2],
      ['e', 1],
    ])
  })
})

describe('signal helpers', () => {
  it('names the origin', () => {
    expect(signalOrigin({ source: 'code_audit', description: '' })).toBe("Mushi Mushi's code audit")
    expect(signalOrigin({ source: 'sentry', description: 'Dead click on a' })).toBe('Dead clicks (Sentry)')
  })

  // ADR 0076: Sentry intake files these here by the project's Sentry settings.
  it("names a Sentry signal by the setting that filed it, with the Sentry card's words", () => {
    expect(signalOrigin({ source: 'sentry', description: 'Poor INP: 624.0 on /x', signal_kind: 'web_vital' })).toBe('Slow page (Sentry)')
    expect(signalOrigin({ source: 'sentry', description: 'Gateway Timeout', signal_kind: 'title_pattern' })).toBe('A title you called noise (Sentry)')
    expect(signalOrigin({ source: 'sentry', description: 'TypeError: a', signal_kind: 'below_threshold' })).toBe('Under your event or user minimum (Sentry)')
    // A behaviour kind reads its title, as before.
    expect(signalOrigin({ source: 'sentry', description: 'Rage click: 3x on a', signal_kind: 'behaviour' })).toBe('Rage clicks (Sentry)')
  })

  it('says when a signal leaves', () => {
    const now = Date.parse('2026-11-30T00:00:00Z')
    expect(leavesIn('2026-12-04T00:00:00Z', now)).toBe('Leaves in 4 days')
    expect(leavesIn('2026-11-29T00:00:00Z', now)).toBe('Leaves today')
    expect(leavesIn(null, now)).toBeNull()
  })
})

// Review r7 S3 (2026-12-10): "No signals." did not say whether anything was collected,
// and a guess that left after 14 days was forgotten.
describe('what is collected and what keeps coming back', () => {
  const sources = [
    { id: 'sdk_rage', state: 'not_collected', reason: 'needs_sdk', windowDays: 7, sessions: 929, counted: 0 },
    { id: 'sentry_behaviour', state: 'collecting', windowDays: 30, found: 0 },
    { id: 'sentry_kinds', state: 'error', windowDays: 30 },
    { id: 'code_audit', state: 'not_collected', reason: 'not_run', windowDays: 30 },
  ]
  const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString()

  it('a card per source with its own state, and the empty list does not claim none were found when a source failed', async () => {
    pageData.reports = []
    pageData.trail = { hours: [], collection: sources, persistence: { windowDays: 30, groups: [], truncated: false } }
    await render()
    const cards = Array.from(container.querySelectorAll('[data-testid="mushi-signal-source"]'))
    expect(cards.map((l) => l.getAttribute('data-state'))).toEqual(['off', 'on', 'error', 'off'])
    // North Star spec 2026-12-14, §3.5, G5: Collecting or did not run, never Failed.
    expect(cards.map((l) => l.getAttribute('data-outcome'))).toEqual(['did_not_run', 'collecting', 'did_not_run', 'did_not_run'])
    expect(cards.map((l) => l.querySelector('[data-testid="mushi-signal-source-state"]')!.textContent)).toEqual(['○ Not run yet', '◐ Collecting', '! Could not read', '○ Not run yet'])
    expect(cards[0]!.textContent).toContain('Needs Mushi Mushi web SDK 1.47 or later. 0 of 929 sessions seen this week.')
    expect(cards[1]!.textContent).toContain('None in the last 30 days.')
    expect(cards[3]!.textContent).toContain('A worker set to “Audit the code, screen by screen” does this check.')
    // It names the place, and leads there.
    expect(cards[3]!.querySelector('a')!.getAttribute('href')).toBe('/pipeline?tab=workers')
    expect(container.querySelector('[data-testid="mushi-signals-sources"]')!.textContent).not.toMatch(/fail/i)
    expect(container.textContent).toContain('No signals listed')
    expect(container.textContent).not.toContain('No signals.')
  })

  it('nothing collected anywhere: says so instead of "No signals."', async () => {
    pageData.reports = []
    pageData.trail = {
      hours: [],
      collection: [sources[0], { id: 'sentry_behaviour', state: 'not_collected', reason: 'needs_sentry', windowDays: 30 }, { id: 'sentry_kinds', state: 'not_collected', reason: 'needs_sentry', windowDays: 30 }, sources[3]],
      persistence: { windowDays: 30, groups: [], truncated: false },
    }
    await render()
    expect(container.textContent).toContain('Nothing is collected yet')
  })

  it('a trail read that failed is not an empty result', async () => {
    pageData.reports = []
    pageData.trail = { hours: [], persistence: null }
    await render()
    expect(container.textContent).toContain('Could not check what is collected')
    expect(container.querySelector('[data-testid="mushi-signals-coming-back-unread"]')).not.toBeNull()
  })

  it('lists a guess that keeps coming back, even after its rows left the list, most days first', async () => {
    pageData.reports = []
    const g = (over: Record<string, unknown>) => ({
      projectId: 'p1', projectName: 'glot.it', kind: 'behaviour', leadId: 'r1', headline: 'Play button may not respond', hours: [day(20), day(9), day(2)],
      arrivals: 5, onList: 0, expired: 1, dismissed: 2, cleared: 2, promoted: 0, firstAt: day(20), lastAt: day(2), ...over,
    })
    pageData.trail = {
      hours: [],
      collection: [{ id: 'sentry_behaviour', state: 'found', windowDays: 30, found: 7 }],
      persistence: {
        windowDays: 30,
        truncated: false,
        groups: [
          g({ leadId: 'r2', headline: 'Twice', hours: [day(5), day(3)], firstAt: day(5), lastAt: day(3) }),
          g({}),
          g({ leadId: 'r3', headline: 'Once only', hours: [day(4)], firstAt: day(4), lastAt: day(4) }),
        ],
      },
    }
    await render()
    const rows = Array.from(container.querySelectorAll('[data-testid="mushi-signal-coming-back-row"]'))
    expect(rows.map((r) => r.querySelector('a')!.textContent)).toEqual(['Play button may not respond', 'Twice'])
    expect(rows[0]!.textContent).toContain('Arrived on 3 of the last 30 days, first 20 days ago, most recently 2 days ago')
    expect(rows[0]!.textContent).toContain('left the list, dismissed 2 times')
    expect(rows[0]!.textContent).toContain('Rage or dead clicks (Sentry) · glot.it')
    expect(container.textContent).toContain('1 came on one day only.')
    // Something arrived in 30 days, so the empty list says where it went.
    expect(container.textContent).toContain('No signals on the list now')
    // Counts and words only (ADR 0133): no probability.
    expect(container.textContent).not.toMatch(/%|likely|probab/i)
  })

  it('says the trail could not be read instead of showing no lines (review r7)', async () => {
    pageData.reports = []
    pageData.trail = { hours: [], trailError: true, collection: [], persistence: null }
    await render()
    expect(container.querySelector('[data-testid="mushi-signals-trail-unread"]')!.textContent).toContain('Could not read which signals left the list')
    expect(container.querySelector('[data-testid="mushi-signals-trail"]')).toBeNull()
  })
})

describe('the 30-day strip per screen', () => {
  it('draws the strip under the list, and says so when it could not be read', async () => {
    pageData.reports = []
    pageData.trail = { hours: [], collection: [], persistence: { windowDays: 30, groups: [], truncated: false } }
    pageData.heat = null
    await render()
    expect(container.querySelector('[data-testid="mushi-signal-heat-unread"]')).not.toBeNull()
    pageData.heat = { windowDays: 30, moreScreens: 0, capped: false, rows: [{ kind: 'screen', route: '/practice', measured: [], signals: [[new Date().toISOString(), 1]] }] }
    await render()
    const row = container.querySelector<HTMLElement>('[data-testid="mushi-signal-heat-row"]')!
    expect(row.dataset.daysSeen).toBe('1')
    expect(row.textContent).toContain('1 of 1 watched day')
  })
})
