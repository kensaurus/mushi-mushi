/**
 * @vitest-environment jsdom
 *
 * One bug after the other on a phone (docs/execplans/console-on-the-phone.md item 7): the bug's own line
 * says where it stands, a decision brings the next bug, and what was decided stands above it. The bug's own
 * page is a stand-in; the frame round it is real.
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_REPORTS_STATS } from '../components/reports/ReportsStatsTypes'
import { useBugPane, type BugDecision, type BugPane } from '../lib/bugPane'
import { PHONE_QUERY } from '../lib/phone'
import { peekLastGood, registerLastGoodKey, rememberLastGood } from '../lib/lastGoodCache'

const P1 = '450e6ba8-cf2b-4841-bb38-08141e1ebe77'
const P2 = '551f7cb9-d03c-4952-8c49-19252f2fcf88'

const server = vi.hoisted(() => ({ writes: [] as { path: string; body: string }[], scopes: [] as string[], refuse: false, notices: false }))
const answer = (path: string, init?: { method?: string; body?: string; scope?: string }) => {
  if (init?.method && init.method !== 'GET') {
    server.writes.push({ path, body: init.body ?? '' })
    server.scopes.push(init.scope ?? 'project')
    return server.refuse ? { ok: false, error: { code: 'X', message: 'Not now.' } } : { ok: true, data: { message: 'Stopped.' } }
  }
  if (path.startsWith('/v1/admin/reports?')) return { ok: true, data: { reports: [], total: 0, facets: { total: 0, openCount: 0 } } }
  if (path.startsWith('/v1/admin/reports/stats')) return { ok: true, data: { ...EMPTY_REPORTS_STATS, hasAnyProject: true, hasIngest: true } }
  if (path.startsWith('/v1/org')) return { ok: true, data: { organizations: [{ id: 'o1', role: 'owner' }] } }
  if (path.startsWith('/v1/admin/setup')) return { ok: true, data: { has_any_project: true, projects: [] } }
  return { ok: true, data: {} }
}
vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, init?: { method?: string; body?: string }) => answer(path, init),
  apiFetchMutate: async (path: string, init?: { method?: string; body?: string }) => answer(path, init),
}))
vi.mock('../lib/accountSessions', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getAccountsSnapshot: () => ({ accounts: [], activeUserId: 'u1' }),
}))
vi.mock('../lib/noticeSettings', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  fixNoticesComeHere: async () => server.notices,
}))
const said = vi.hoisted(() => ({ toasts: [] as string[] }))
vi.mock('../lib/toast', async (importOriginal) => {
  const say = (tone: string) => (title: string) => { said.toasts.push(`${tone}: ${title}`) }
  const toast = { success: say('success'), error: say('error'), info: say('info'), warn: say('warn'), push: () => {} }
  return { ...(await importOriginal<Record<string, unknown>>()), useToast: () => toast }
})
vi.mock('../lib/useDispatchPreflight', () => ({ useDispatchPreflight: () => ({ loading: false, ready: true, checks: [], failing: [], error: null, reload: () => {}, repoUrl: null }) }))
vi.mock('../lib/useStagedRealtime', () => ({ useStagedRealtime: () => ({ stagedCount: 0, apply: () => {}, discard: () => {}, channelState: 'idle' }) }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))

import { finishedRun, startRun } from '../lib/needsYouRun'
import { ReportsPage } from './ReportsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

let host: HTMLDivElement
let root: Root
let router: ReturnType<typeof createMemoryRouter>
let pane: BugPane | null = null
let phone = true
function TheBug() {
  pane = useBugPane()
  return <p>The whole report</p>
}

beforeEach(() => {
  server.writes = []
  server.scopes = []
  server.refuse = false
  server.notices = false
  said.toasts = []
  phone = true
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.matchMedia = ((q: string) => ({ matches: q === PHONE_QUERY ? phone : false, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
  Element.prototype.scrollIntoView = () => {}
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.restoreAllMocks()
})

const settle = async () => {
  for (let i = 0; i < 8; i++) await act(async () => { await Promise.resolve() })
}
async function open(id: string, { from = true, width = 390 } = {}) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width, height: 10, top: 0, left: 0, right: width, bottom: 10, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)
  router = createMemoryRouter(
    [
      { path: '/reports', element: <ReportsPage />, children: [{ path: ':id', element: <TheBug /> }] },
      { path: '/fixes', element: <p>The list</p> },
      { path: '/dashboard', element: <p>Home</p> },
    ],
    { initialEntries: ['/fixes', `/reports/${id}?${from ? 'from=fixes&' : ''}project=${P1}`] },
  )
  await act(async () => root.render(<RouterProvider router={router} />))
  await settle()
}
const run = () => startRun([{ reportId: 'a', projectId: P1 }, { reportId: 'b', projectId: P2 }, { reportId: 'c', projectId: P1 }])
const at = () => router.state.location.pathname
const q = () => new URLSearchParams(router.state.location.search)
const el = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`)
const label = (name: string) => host.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`)
const click = async (b: Element | null | undefined) => {
  await act(async () => { b!.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })) })
  await settle()
}
const press = async (key: string) => {
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })) })
  await settle()
}
const decide = async (d: BugDecision) => {
  let took: boolean | undefined
  await act(async () => { took = pane!.onDecided?.(d) })
  await settle()
  return took
}
const CLOSED: BugDecision = { reportId: 'a', app: 'Tally', kind: 'closed', line: 'Closed as not a code bug.' }

describe('the line above the bug', () => {
  it('says which bug of how many, and goes back to what needs you', async () => {
    run()
    await open('b')
    expect(el('open-bug-close')?.textContent).toContain('Needs you')
    expect(el('open-bug-place')?.textContent).toBe('2 of 3')
    await click(el('open-bug-close'))
    expect(at()).toBe('/fixes')
  })

  it('steps through the run, each bug with its own app, by button and by key', async () => {
    run()
    await open('a')
    expect(label('Previous bug')?.disabled).toBe(true)
    await click(label('Next bug'))
    expect(at()).toBe('/reports/b')
    expect(q().get('project')).toBe(P2)
    expect(q().get('from')).toBe('fixes')
    expect(el('open-bug-place')?.textContent).toBe('2 of 3')
    await press('j')
    expect(at()).toBe('/reports/c')
    await press('k')
    expect(at()).toBe('/reports/b')
    // Steps replace each other: the phone's own back is one tap to the list.
    await act(async () => { await router.navigate(-1) })
    expect(at()).toBe('/fixes')
    await act(async () => { await router.navigate(1) })
    await press('Escape')
    expect(at()).toBe('/fixes')
  })

  it('has no count and no steps when there is no run, or the bug is not in it', async () => {
    await open('a')
    expect(el('open-bug-close')?.textContent).toContain('Fixes')
    expect(el('open-bug-place')).toBeNull()
    expect(label('Next bug')).toBeNull()
    expect(await decide(CLOSED)).toBe(false)
    expect(at()).toBe('/reports/a')
  })

  it('leaves a bug opened from Bugs, and a wide screen, as they were', async () => {
    run()
    await open('a', { from: false })
    expect(el('open-bug-close')?.textContent).toContain('Back to bugs')
    expect(el('open-bug-place')).toBeNull()
    expect(await decide(CLOSED)).toBe(false)
    act(() => root.unmount())
    root = createRoot(host)
    phone = false
    await open('a', { width: 1140 })
    expect(el('open-bug-close')?.textContent).toBe('Close')
    expect(el('open-bug-place')).toBeNull()
    expect(await decide(CLOSED)).toBe(false)
  })
})

describe('after a decision', () => {
  it('a change that is no decision stays on the bug', async () => {
    run()
    await open('a')
    await act(async () => pane!.onChanged())
    await settle()
    expect(at()).toBe('/reports/a')
  })

  it('a close brings the next bug and can be taken back', async () => {
    run()
    await open('a')
    expect(await decide(CLOSED)).toBe(true)
    expect(at()).toBe('/reports/b')
    expect(el('run-band')?.textContent).toContain('Closed as not a code bug.')
    await click(el('bug-state-reopen'))
    const ask = [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === 'Reopen')
    await click(ask)
    expect(server.writes).toEqual([{ path: '/v1/admin/reports/a', body: JSON.stringify({ status: 'reopened' }) }])
    // Bug a may be in another app than the bug on the screen: a request that names the open app is "not found".
    expect(server.scopes).toEqual(['enumeration'])
    expect(el('run-band')).toBeNull()
    expect(at()).toBe('/reports/b')
  })

  it('keeps the way to take a close back when the server refuses to reopen', async () => {
    run()
    await open('a')
    await decide(CLOSED)
    server.refuse = true
    await click(el('bug-state-reopen'))
    await click([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === 'Reopen'))
    expect(el('run-band')).not.toBeNull()
    expect(said.toasts.at(-1)).toMatch(/^error: /)
  })

  it('a started fix names its app, and Stop ends that fix and no other', async () => {
    run()
    await open('a')
    await decide({ reportId: 'a', app: 'Tally', kind: 'fix', dispatchId: 'd-1' })
    expect(at()).toBe('/reports/b')
    expect(el('run-band')?.textContent).toContain('Fix started for Tally.')
    expect(el('run-band')?.textContent).not.toContain('notice')
    await click(el('bug-state-stop'))
    await click([...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent === 'Stop this fix'))
    expect(server.writes.map((w) => w.path)).toEqual(['/v1/admin/fixes/dispatches/d-1/cancel'])
    expect(el('run-band')).toBeNull()
  })

  it('promises a notice only where one comes', async () => {
    server.notices = true
    run()
    await open('a')
    await decide({ reportId: 'a', app: 'Tally', kind: 'fix', dispatchId: 'd-1' })
    expect(el('run-band')?.textContent).toContain('You get a notice when it is ready.')
  })

  it('a merge says so and offers no way back', async () => {
    run()
    await open('a')
    await decide({ reportId: 'a', app: 'Tally', kind: 'merged' })
    expect(el('run-band')?.textContent).toBe('Merged for Tally.')
  })

  it('an answer that comes after the person went on never moves them again', async () => {
    run()
    await open('a')
    const old = pane!
    await press('j')
    await press('j')
    expect(at()).toBe('/reports/c')
    let took: boolean | undefined
    await act(async () => { took = old.onDecided?.({ reportId: 'a', app: 'Tally', kind: 'fix', dispatchId: 'd-1' }) })
    await settle()
    expect(took).toBe(true)
    expect(at()).toBe('/reports/c')
    expect(el('run-band')?.textContent).toContain('Fix started for Tally.')
  })

  it('an answer that comes after the person left Bugs leaves them where they are', async () => {
    run()
    await open('a')
    const old = pane!
    await act(async () => { await router.navigate('/fixes') })
    expect(old.onDecided?.(CLOSED)).toBe(false)
    expect(at()).toBe('/fixes')
  })

  it('stepping on by hand puts the note away', async () => {
    run()
    await open('a')
    await decide(CLOSED)
    await press('j')
    expect(at()).toBe('/reports/c')
    expect(el('run-band')).toBeNull()
  })

  it('going back after one decision reads the list again, instead of first showing that bug', async () => {
    registerLastGoodKey((path) => path)
    run()
    await open('a')
    rememberLastGood('/v1/admin/fixes/queue', { counts: { needs_you: 3 } })
    await decide(CLOSED)
    expect(at()).toBe('/reports/b')
    expect(peekLastGood('/v1/admin/fixes/queue')).toBeNull()
  })

  it('the last one of a run with nothing left ends on Home and says how many', async () => {
    run()
    await open('a')
    await decide(CLOSED)
    await decide({ ...CLOSED, reportId: 'b' })
    await decide({ ...CLOSED, reportId: 'c' })
    expect(at()).toBe('/dashboard')
    expect(finishedRun()).toEqual({ decided: 3, minutes: 0 })
    expect(said.toasts).toEqual(['success: Closed as not a code bug.'])
  })

  it('the last one after a skipped bug ends in the list, where that bug still stands', async () => {
    run()
    await open('c')
    await decide({ ...CLOSED, reportId: 'c' })
    expect(at()).toBe('/fixes')
  })
})
