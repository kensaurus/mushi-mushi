/**
 * @vitest-environment jsdom
 *
 * Fixes on a phone: a row is one target that opens its bug, and a tap on a bug that needs you starts the run
 * through all of them (lib/needsYouRun). A tap on any other row opens that bug alone.
 */
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FixQueueRow } from '../lib/fixQueue'

const P = '450e6ba8-cf2b-4841-bb38-08141e1ebe77'
const mocks = vi.hoisted(() => ({ data: null as unknown }))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: mocks.data, loading: false, error: null, reload: () => {}, lastFetchedAt: null, isValidating: false }),
}))
// Held sideways a phone is wide enough for two panes; it still gets the list.
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [{ current: null }, true] }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => P }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ activeProject: { project_name: 'Tally' } }) }))
vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))
vi.mock('../lib/accountSessions', () => ({ getAccountsSnapshot: () => ({ accounts: [], activeUserId: 'u1' }) }))

import { readRun, startRun } from '../lib/needsYouRun'
import { FixesQueuePage } from './FixesQueuePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const row = (id: string, state: string, extra: object = {}) => ({
  report_id: id,
  title: `Bug ${id}`,
  bug_state: { state, label: state, line: `What happened to ${id}.`, action: { kind: 'none', label: '' }, fix_offered: true, ...extra },
  attempt: null,
  at: '2026-12-05T09:48:27Z',
}) as unknown as FixQueueRow

let host: HTMLDivElement
let root: Root
let where = ''
const Where = () => { const l = useLocation(); where = l.pathname + l.search; return null }
beforeEach(() => {
  window.sessionStorage.clear()
  window.matchMedia = ((q: string) => ({ matches: q.includes('639.98'), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  const needs_you = [row('a', 'ready_to_review', { action: { kind: 'review_pr', label: 'Review', url: 'https://example.test/1' } }), row('b', 'needs_you', { agent_verdict: 'needs_human' }), row('c', 'diagnosed')]
  const done = [row('d', 'live')]
  mocks.data = { projectId: P, needs_you, working: [row('w', 'drafting')], done, counts: { needs_you: 3, working: 1, done: 1 } }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => root.render(<MemoryRouter initialEntries={['/fixes']}><Where /><FixesQueuePage /></MemoryRouter>))
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})
const rows = () => [...host.querySelectorAll('[data-testid="fixes-queue-row"]')]
const tap = (id: string) => act(() => { rows().find((r) => r.textContent!.includes(`Bug ${id}`))!.querySelector('a')!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })

describe('Fixes on a phone', () => {
  it('shows one list whose rows hold one link each, to the bug and never to GitHub', () => {
    expect(host.querySelector('[data-testid="fix-pane"]')).toBeNull()
    expect(rows()).toHaveLength(5)
    for (const r of rows()) {
      expect(r.querySelectorAll('a, button')).toHaveLength(1)
      expect(r.querySelector('a')!.getAttribute('href')).toMatch(/^\/reports\//)
    }
    expect(rows()[0]!.textContent).toContain('What happened to a.')
    // Everything else on the page is still there.
    expect(host.textContent).toContain('Supervision')
  })

  it('a tap on a bug that needs you starts the run in the order drawn', () => {
    tap('b')
    expect(where).toBe(`/reports/b?from=fixes&project=${P}`)
    expect(readRun()?.entries).toEqual(['a', 'b', 'c'].map((reportId) => ({ reportId, projectId: P })))
  })

  it('a tap on another row opens that bug alone', () => {
    startRun([{ reportId: 'd', projectId: P }, { reportId: 'x', projectId: P }])
    tap('d')
    expect(where).toBe(`/reports/d?from=fixes&project=${P}`)
    expect(readRun()).toBeNull()
  })
})
