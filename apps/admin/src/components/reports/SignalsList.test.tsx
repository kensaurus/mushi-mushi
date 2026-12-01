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
  pageData: { path: null as string | null, reload: vi.fn() },
}))
vi.mock('../../lib/supabase', () => ({ apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    // The trail (bug-trail/signals) is its own read; the list's path is the one under test.
    if (!path?.includes('/bug-trail/')) pageData.path = path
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

import { SignalsList, groupSignals, leavesIn, signalEvidence, signalOrigin } from './SignalsList'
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
    expect(rows[0]!.textContent).toContain('Code audit')
    expect(rows[0]!.textContent).toContain('Leaves in 3 days')
    expect(rows[1]!.textContent).toContain('Rage clicks (Sentry)')
    expect(rows[1]!.textContent).toContain('Leaves tomorrow')
    expect(container.textContent).not.toMatch(/\bFix\b/)
    expect(buttons('Promote to bug')).toHaveLength(2)
    expect(buttons('Dismiss')).toHaveLength(2)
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

  it('reads the clicks, the element and the page from the stored description', () => {
    const ev = signalEvidence([row({ description: 'Rage click: 3x on button[Play] at /practice in /practice/ (captured by Sentry)', environment: { platform: 'javascript' } })])
    expect(ev).toEqual(['3 clicks on button[Play]', 'page /practice', 'Web'])
  })

  it('adds up a group, counts its sessions and says signed in only when a person is stored', () => {
    const ev = signalEvidence([
      row({ id: 'a', description: 'Rage click: 3x on button[Play] at /practice', session_id: 's1', end_user_id: 'u1' }),
      row({ id: 'b', description: 'Rage click: 4x on button[Play] at /practice', session_id: 's2' }),
    ])
    expect(ev).toEqual(['7 clicks on button[Play]', 'page /practice', '2 sessions', 'signed in'])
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
    expect(signalOrigin({ source: 'code_audit', description: '' })).toBe('Code audit')
    expect(signalOrigin({ source: 'sentry', description: 'Dead click on a' })).toBe('Dead clicks (Sentry)')
  })

  // ADR 0076: Sentry intake files these here by the project's Sentry settings.
  it("names a Sentry signal by the setting that filed it, with the Sentry card's words", () => {
    expect(signalOrigin({ source: 'sentry', description: 'Poor INP: 624.0 on /x', signal_kind: 'web_vital' })).toBe('Slow-page web vital (Sentry)')
    expect(signalOrigin({ source: 'sentry', description: 'Gateway Timeout', signal_kind: 'title_pattern' })).toBe('Matched your noise titles (Sentry)')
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
