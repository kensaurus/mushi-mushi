/**
 * @vitest-environment jsdom
 *
 * "All apps" on a phone: Fixes and Home show what needs you in every app as one list, a tap starts the run
 * from app to app, and neither page says "nothing" when it could not read. Wide screens keep one app.
 */
import { act, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AllAppsNeedYou, AllAppsRow } from '../lib/allAppsNeedYou'

const A = '450e6ba8-cf2b-4841-bb38-08141e1ebe77'
const B = '551f7cb9-d03c-4952-8c49-19252f2fcf88'
const mocks = vi.hoisted(() => ({ data: null as unknown, error: null as string | null, asked: [] as string[], apps: 2, role: 'owner', reload: () => {} }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null, opts?: { scope?: string }) => {
    if (path) mocks.asked.push(`${opts?.scope ?? 'project'} ${path}`)
    const mine = path === '/v1/admin/needs-you'
    return { data: mine ? mocks.data : null, loading: false, error: mine ? mocks.error : null, reload: mocks.reload, lastFetchedAt: null, isValidating: false }
  },
}))
vi.mock('../lib/useFocusRefresh', () => ({ useFocusRefresh: () => {} }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => A }))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => ({ resolved: true, loading: false, error: null, hasAnyProject: mocks.apps > 0, activeProject: null, data: { projects: Array.from({ length: mocks.apps }, (_, i) => ({ project_id: `p${i}`, project_name: `App ${i}` })) }, reload: () => {} }) }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ projectRole: mocks.role, canEditProject: mocks.role !== 'viewer' }) }))
vi.mock('../lib/useActiveOrgRole', () => ({ useActiveOrgRole: () => ({ role: mocks.role, canManage: mocks.role === 'owner' }) }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }))
vi.mock('../components/OrgSwitcher', () => ({ useActiveOrgId: () => 'team-a' }))
vi.mock('../components/home/NoticeOffer', () => ({ NoticeOffer: () => <p>Get a notice</p> }))
vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: {} })) }))
vi.mock('../lib/accountSessions', () => ({ getAccountsSnapshot: () => ({ accounts: [], activeUserId: 'u1' }) }))

import { AllAppsHome } from '../components/home/AllAppsHome'
import { shippedToday } from '../lib/allAppsNeedYou'
import { readRun } from '../lib/needsYouRun'
import { PHONE_QUERY } from '../lib/phone'
import { FixesQueuePage } from './FixesQueuePage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const row = (id: string, app: string, state = 'diagnosed', at = '2026-12-05T09:48:27Z'): AllAppsRow => ({
  report_id: id, project_id: app, project_name: app === A ? 'Tally' : 'Night Bus', title: `Bug ${id}`, at,
  bug_state: { state, label: state, line: `What happened to ${id}.`, action: { kind: 'none', label: '' }, fix_offered: true } as AllAppsRow['bug_state'],
})
const answer = (over: Partial<AllAppsNeedYou> = {}): AllAppsNeedYou => ({
  needs_you: [row('b1', B), row('a1', A), row('b2', B)], look_only: [], working: [row('w', A, 'drafting')], done: [row('d', B, 'live', new Date().toISOString()), row('old', A, 'live')],
  counts: { needs_you: 3, look_only: 0, working: 1, done: 2 }, incomplete: false, ...over,
})

let host: HTMLDivElement
let root: Root
let where = ''
const Where = () => { const l = useLocation(); where = l.pathname + l.search; return null }
let phone = true
const show = (page: ReactElement, at = '/fixes?apps=all') => act(() => root.render(<MemoryRouter initialEntries={[at]}><Where />{page}</MemoryRouter>))
const rows = () => [...host.querySelectorAll<HTMLElement>('[data-testid="fixes-queue-row"]')]
const tap = (id: string) => act(() => { rows().find((r) => r.textContent!.includes(`Bug ${id}`))!.querySelector('a')!.click() })

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  window.localStorage.setItem('mushi:project_scope', 'all')
  phone = true
  Object.assign(mocks, { data: answer(), error: null, asked: [], apps: 2, role: 'owner' })
  window.matchMedia = ((q: string) => ({ matches: q === PHONE_QUERY && phone, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as never
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

describe('Fixes, all apps', () => {
  it('one list whose rows name their app, asked without naming one app', () => {
    show(<FixesQueuePage />)
    expect(mocks.asked).toContain('enumeration /v1/admin/needs-you')
    expect(mocks.asked.join()).not.toContain('/v1/admin/fixes/queue')
    expect(rows().map((r) => r.querySelector('[data-testid="fixes-queue-app"]')!.textContent)).toEqual(['Night Bus', 'Tally', 'Night Bus', 'Tally', 'Night Bus', 'Tally'])
    for (const r of rows()) expect(r.querySelectorAll('a, button')).toHaveLength(1)
  })

  it('a tap starts the run from app to app; a bug being worked on opens alone', () => {
    show(<FixesQueuePage />)
    tap('a1')
    expect(where).toBe(`/reports/a1?from=fixes&project=${A}`)
    expect(readRun()?.entries).toEqual([{ reportId: 'b1', projectId: B }, { reportId: 'a1', projectId: A }, { reportId: 'b2', projectId: B }])
    tap('w')
    expect(readRun()).toBeNull()
  })

  it('bugs of an app where the person may only look stand apart, and are not in the run', () => {
    mocks.data = answer({ needs_you: [row('a1', A)], look_only: [row('b1', B)], counts: { needs_you: 1, look_only: 1, working: 1, done: 2 } })
    show(<FixesQueuePage />)
    expect(host.querySelector('[data-testid="fixes-queue-look-only"]')!.textContent).toContain('For an owner or member to decide1Night Bus')
    tap('a1')
    expect(readRun()?.entries).toEqual([{ reportId: 'a1', projectId: A }])
    tap('b1')
    expect(readRun()).toBeNull()
  })

  it.each([['Fixes', <FixesQueuePage key="f" />, '/fixes?apps=all'], ['Home', <AllAppsHome key="h" />, '/dashboard?apps=all']])('%s: who may only look in every app sees the bugs under who decides them, not under "Needs you"', (_name, page, at) => {
    mocks.data = answer({ needs_you: [], look_only: [row('b1', B)], working: [], done: [], counts: { needs_you: 0, look_only: 1, working: 0, done: 0 } })
    show(page, at)
    expect(host.textContent).toContain('No bug needs you right now.')
    expect(host.querySelector('[data-testid$="look-only"]')!.textContent).toContain('Bug b1')
  })

  it('a wide screen keeps one app there', () => {
    phone = false
    show(<FixesQueuePage />)
    expect(mocks.asked.join()).not.toContain('/v1/admin/needs-you')
  })

  it('nothing waits: it says so, but not when a read failed', () => {
    const nothing = { needs_you: [], look_only: [], working: [], done: [], counts: { needs_you: 0, look_only: 0, working: 0, done: 0 } }
    mocks.data = answer(nothing)
    show(<FixesQueuePage />)
    expect(host.textContent).toContain('No bug needs you right now.')
    mocks.data = answer({ ...nothing, incomplete: true })
    show(<FixesQueuePage />)
    expect(host.textContent).not.toContain('No bug needs you')
    expect(host.querySelector('[data-testid="all-apps-incomplete"]')?.textContent).toContain('bugs can be missing')
  })

  it('no answer is an error with a way to try again, never an empty list', () => {
    Object.assign(mocks, { data: null, error: 'down' })
    show(<FixesQueuePage />)
    expect(host.textContent).not.toContain('No bug needs you')
    expect([...host.querySelectorAll('button')].some((b) => /again|retry/i.test(b.textContent ?? ''))).toBe(true)
  })

  it.each([0, 1])('with %i apps the page of the app itself says more, so that one stands there', (apps) => {
    mocks.apps = apps
    show(<FixesQueuePage />)
    expect(host.querySelector('[data-testid="mushi-page-fixes-all-apps"]')).toBeNull()
  })
})

describe('Home, all apps', () => {
  it('shows the first five, the way to the rest, and only what shipped today; the run holds every one', () => {
    const many = Array.from({ length: 12 }, (_, i) => row(`n${i}`, i % 2 ? A : B))
    mocks.data = answer({ needs_you: many, counts: { needs_you: 140, look_only: 0, working: 1, done: 2 } })
    show(<AllAppsHome />, '/dashboard?apps=all')
    const needs = host.querySelector('[data-testid="home-all-needs-you"]')!
    expect(needs.querySelectorAll('li')).toHaveLength(5)
    const all = [...needs.querySelectorAll('a')].at(-1)!
    expect([all.textContent, all.getAttribute('href')]).toEqual(['Show the first 12 of 140', '/fixes'])
    expect(host.querySelector('[data-testid="home-all-shipped"]')!.textContent).toContain('Bug d')
    expect(host.textContent).not.toContain('Bug old')
    tap('n1')
    expect(readRun()?.entries).toHaveLength(12)
  })

  it('a viewer gets the list and no offer of notices', () => {
    show(<AllAppsHome />, '/dashboard')
    expect(host.textContent).toContain('Get a notice')
    mocks.role = 'viewer'
    show(<AllAppsHome />, '/dashboard')
    expect(rows().length).toBeGreaterThan(0)
    expect(host.textContent).not.toContain('Get a notice')
  })

  it('today is the day on this phone', () => {
    const at = (h: number) => new Date(2026, 11, 25, h).toISOString()
    const x = row('x', A, 'live', at(1))
    const now = new Date(2026, 11, 25, 9)
    const counts = { needs_you: 0, look_only: 0, working: 0, done: 30 }
    const both = shippedToday({ done: [x, row('y', A, 'live', new Date(2026, 11, 24, 23).toISOString())], counts }, now)
    expect([both.rows.map((r) => r.report_id), both.more]).toEqual([['x'], false])
    // Cut inside today: how many more there are, nobody counted.
    expect(shippedToday({ done: [x], counts }, now).more).toBe(true)
  })

  it('says "+" beside a number that was cut', () => {
    mocks.data = answer({ done: [row('d', B, 'live', new Date().toISOString())], counts: { needs_you: 3, look_only: 0, working: 1, done: 24 } })
    show(<AllAppsHome />, '/dashboard')
    expect(host.querySelector('[data-testid="home-all-shipped"] h3')!.textContent).toBe('Shipped today1+')
  })
})
