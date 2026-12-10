/**
 * @vitest-environment jsdom
 *
 * ADR 0131 N3/N4, live walk 2026-12-08 (yen-yen): seven "Fix failed" rows on the Fixes queue, each
 * with Try again, for one knip-all failing in the repo's own pre-push hook. The page now says the
 * cause once above the rows, and each row's line carries the reason.
 */
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FixQueueData, FixQueueRow } from '../lib/fixQueue'

const mocks = vi.hoisted(() => ({ data: null as unknown }))

vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: mocks.data, loading: false, error: null, reload: vi.fn(), lastFetchedAt: null, isValidating: false }),
}))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ activeProject: { project_name: 'yen-yen' } }) }))
vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))

import { FixesQueuePage } from './FixesQueuePage'
import { comprehensionProblems } from '../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  window.matchMedia ??= ((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const blocked = (id: string, title: string): FixQueueRow => ({
  report_id: id,
  title,
  bug_state: {
    state: 'fix_failed',
    label: 'Fix failed',
    line: "Your repo's own push check (knip-all) stopped this fix, and the fixes of 6 other bugs. Trying again stops the same way until that check passes in your repo: fix it there first.",
    action: { kind: 'triage', label: 'See the failing check' },
    fix_offered: true,
    repo_check: { checks: ['knip-all'], others: 6, since: '2026-11-30T12:00:00Z' },
  },
  attempt: null,
  at: '2026-12-05T09:48:27Z',
})

describe('FixesQueuePage: one cause said once', () => {
  it('groups the rows a repo check stopped and shows each row\'s reason', () => {
    const data: FixQueueData = {
      projectId: 'p1',
      needs_you: [blocked('r1', 'Wallet total is wrong after a refund'), blocked('r2', 'Settings toggle does nothing')],
      working: [],
      done: [],
      counts: { needs_you: 2, working: 0, done: 0 } as FixQueueData['counts'],
    }
    mocks.data = data
    act(() => root.render(createElement(MemoryRouter, null, createElement(FixesQueuePage))))
    const note = host.querySelector('[data-testid="repo-check-block"]')
    expect(note).not.toBeNull()
    expect(note!.querySelectorAll('[data-testid="repo-check-block-row"]')).toHaveLength(1)
    expect(note!.textContent).toContain('7 fixes stopped')
    // Each row points at the note instead of repeating its whole explanation.
    const lines = [...host.querySelectorAll('[data-testid="fixes-queue-row"] p')].map((p) => p.textContent)
    expect(lines).toEqual(["Stopped by your repo's own check: knip-all (see above)", "Stopped by your repo's own check: knip-all (see above)"])
    const actions = [...host.querySelectorAll('[data-testid="fixes-queue-action"]')].map((b) => b.textContent)
    expect(actions).toEqual(['See the failing check', 'See the failing check'])
    expect(host.textContent).not.toMatch(/details are below/)
  })

  it('no repo check, no note', () => {
    const row = blocked('r1', 'x')
    delete row.bug_state.repo_check
    mocks.data = { projectId: 'p1', needs_you: [row], working: [], done: [], counts: { needs_you: 1, working: 0, done: 0 } } as unknown as FixQueueData
    act(() => root.render(createElement(MemoryRouter, null, createElement(FixesQueuePage))))
    expect(host.querySelector('[data-testid="repo-check-block"]')).toBeNull()
    // No supervision read: the aside keeps its place and says Not checked yet (2026-12-10), never 0s or a jump.
    expect(host.querySelector('[data-testid="fix-supervision-unread"]')!.textContent).toContain('Not checked yet')
    expect(host.querySelector('aside[aria-label="Fixes: supervision"]')).not.toBeNull()
  })

  it('reads: no repeated sentence, no raw id, only shared status words, with several stopped rows', () => {
    mocks.data = { projectId: 'p1', needs_you: [blocked('r1', 'a'), blocked('r2', 'b'), blocked('r3', 'c')], working: [], done: [], counts: { needs_you: 3, working: 0, done: 0 } } as unknown as FixQueueData
    act(() => root.render(createElement(MemoryRouter, null, createElement(FixesQueuePage))))
    expect(comprehensionProblems(host)).toEqual([])
  })
})
