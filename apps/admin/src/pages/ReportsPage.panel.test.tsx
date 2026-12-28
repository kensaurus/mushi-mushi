/**
 * @vitest-environment jsdom
 *
 * Bugs with the panel beside the list (ADR 0147): what a wide page reads, what the keyboard and a click
 * move, and what stays out of a viewer's hands. The body's width is faked: jsdom lays nothing out.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EMPTY_REPORTS_STATS } from '../components/reports/ReportsStatsTypes'

const APP = '450e6ba8-cf2b-4841-bb38-08141e1ebe77'
const bug = (id: string, title: string, over: Record<string, unknown> = {}) => ({
  id, project_id: APP, project_name: 'solo', title, summary: `${title}, at length.`, description: title, category: 'bug', severity: 'high', status: 'classified',
  source: 'widget', created_at: '2026-10-02T10:00:00Z', user_category: 'bug', confidence: 0.9, component: null, ...over,
})
// b repeats a, so it folds behind it: the second drawn row is c.
const ROWS = [bug('a', 'Alpha', { report_group_id: 'g' }), bug('b', 'Beta', { report_group_id: 'g' }), bug('c', 'Gamma')]

const server = vi.hoisted(() => ({ calls: [] as string[], role: 'owner', stats: {} as Record<string, unknown>, list: null as unknown, patch: null as Promise<void> | null, whole: {} as Record<string, unknown> }))
vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, init?: { method?: string }) => {
    server.calls.push(path)
    if (init?.method === 'PATCH') await server.patch
    // Fix first reads the newest 200 open bugs; the list reads its own page.
    if (path.startsWith('/v1/admin/reports?') && path.endsWith('limit=200')) return { ok: true, data: { reports: [], total: 0 } }
    if (path.startsWith('/v1/admin/reports?')) return server.list ?? { ok: true, data: { reports: ROWS, total: 3, facets: { total: 3, openCount: 3 } } }
    if (path.startsWith('/v1/admin/reports/stats')) return { ok: true, data: { ...EMPTY_REPORTS_STATS, hasAnyProject: true, hasIngest: true, topPriority: 'clear', totalAllTime: 3, ...server.stats } }
    if (/^\/v1\/admin\/reports\/[abc]\?seen=0$/.test(path)) return { ok: true, data: { ...ROWS.find((r) => path.endsWith(`/${r.id}?seen=0`)), fix_packet: 'Fix this', ...server.whole } }
    if (path.startsWith('/v1/org')) return { ok: true, data: { organizations: [{ id: 'o1', role: server.role }] } }
    if (path.startsWith('/v1/admin/setup')) return { ok: true, data: { has_any_project: true, projects: [] } }
    return { ok: true, data: {} }
  },
}))
vi.mock('../lib/useDispatchPreflight', () => ({ useDispatchPreflight: () => ({ loading: false, ready: true, checks: [], failing: [], error: null, reload: () => {}, repoUrl: null }) }))
vi.mock('../lib/useStagedRealtime', () => ({ useStagedRealtime: () => ({ stagedCount: 0, apply: () => {}, discard: () => {}, channelState: 'idle' }) }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))

import { ReportsPage } from './ReportsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
} as unknown as typeof ResizeObserver

let host: HTMLDivElement
let root: Root
let at = ''
const Where = () => {
  const l = useLocation()
  at = l.pathname + l.search
  return null
}

beforeEach(() => {
  Object.assign(server, { calls: [], role: 'owner', stats: {}, list: null, patch: null, whole: {} })
  window.localStorage.clear()
  window.matchMedia = ((q: string) => ({ matches: true, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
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
async function open(width: number, url = `/reports?project=${APP}`) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ width, height: 10, top: 0, left: 0, right: width, bottom: 10, x: 0, y: 0, toJSON: () => ({}) } as DOMRect)
  await act(async () => root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(Where), createElement(ReportsPage))))
  await settle()
}
const key = async (k: string, target: Element = document.body) => {
  const e = new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true })
  await act(async () => { target.dispatchEvent(e) })
  await settle()
  return e
}
const panel = () => host.querySelector('[data-testid="bug-side-panel"]')
const inPanel = () => panel()?.querySelector('h3')?.textContent
const current = () => host.querySelector('tr[aria-current="true"] [data-testid="report-row-title"]')?.textContent
const wholeReads = () => server.calls.filter((p) => /^\/v1\/admin\/reports\/[abc](\?seen=0)?$/.test(p))
const WIDE = 1140
const NARROW = 900

describe('the panel beside the list', () => {
  it('shows the first bug from the list itself, reads it whole once somebody stays on it, and takes no focus', async () => {
    await open(WIDE)
    expect([inPanel(), current()]).toEqual(['Alpha', 'Alpha'])
    expect(wholeReads()).toEqual([])
    // Whether an agent has anything to change is only in the whole report: no button turns into another.
    expect(panel()!.querySelector('[data-button-strength="main"]')).toBeNull()
    await act(async () => { await new Promise((r) => setTimeout(r, 400)) })
    await settle()
    expect(wholeReads()).toEqual(['/v1/admin/reports/a?seen=0'])
    expect(panel()!.querySelectorAll('[data-button-strength="main"]')).toHaveLength(1)
    expect(document.activeElement).toBe(document.body)
  })

  it('j and k move it over the rows as drawn, with no read on the way, and Enter opens that bug', async () => {
    await open(WIDE)
    await key('j')
    // The folded twin is not a row: the keys used to land on it and act on a bug nobody saw.
    expect([inPanel(), current()]).toEqual(['Gamma', 'Gamma'])
    expect(wholeReads()).toEqual([])
    await key('Enter')
    expect(at).toContain('/reports/c')
  })

  it('a click opens the bug in the panel and reads it once; moving on lets it go', async () => {
    await open(WIDE)
    await act(async () => host.querySelectorAll<HTMLElement>('tbody td:nth-child(4)')[1]!.click())
    await settle()
    expect(at).toContain('preview=c')
    expect(inPanel()).toBe('Gamma')
    expect(wholeReads()).toEqual(['/v1/admin/reports/c?seen=0'])
    expect(panel()!.textContent).toContain('What now')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    await key('k')
    expect(inPanel()).toBe('Alpha')
    expect(at).not.toContain('preview')
  })

  // Review 2026-12-28: "Fix it" moved the bug out of the tab, and the report read before it still offered "Fix it".
  it('reads the open bug again after "Fix it", when the list no longer holds it', async () => {
    const standing = (name: string, line: string, kind: string) => ({ bug_state: { state: name, label: name, line, action: { kind, label: '' }, fix_offered: true } })
    const waiting = { ...standing('diagnosed', 'Copy the fix prompt.', 'fix'), component: 'src/Pay.tsx' }
    const gamma = { ...ROWS[2]!, ...waiting }
    server.whole = waiting
    server.list = { ok: true, data: { reports: [ROWS[0], gamma], total: 2, facets: { total: 2, openCount: 2 } } }
    await open(WIDE, `/reports?project=${APP}&preview=c`)
    const foot = () => panel()!.querySelector('[data-testid="what-now"]')!
    expect(foot().textContent).toContain('Copy the fix prompt.')
    server.whole = { ...standing('drafting', 'A coding agent is writing a fix.', 'none'), status: 'fixing' }
    server.list = { ok: true, data: { reports: [ROWS[0]], total: 1, facets: { total: 1, openCount: 1 } } }
    await act(async () => foot().querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]')!.click())
    await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="dialog"] button')].find((b) => b.textContent?.includes('Start the fix'))!.click())
    await settle()
    expect(inPanel()).toBe('Gamma')
    expect(host.querySelector('tbody')!.textContent).not.toContain('Gamma')
    expect(foot().textContent).toContain('A coding agent is writing a fix.')
    expect(foot().querySelector('[data-button-strength="main"], button[aria-haspopup="dialog"]')).toBeNull()
  })

  it('every row shows its box while something is ticked', async () => {
    await open(WIDE)
    const picking = () => host.querySelector('[data-picking] tbody')
    expect(picking()).toBeNull()
    await key('x')
    expect(picking()).not.toBeNull()
    await key('x')
    expect(picking()).toBeNull()
  })

  describe('a live bug waits for an answer', () => {
    const live = (r: (typeof ROWS)[number]) => ({ ...r, report_group_id: null, status: 'fixed', bug_state: { state: 'live', label: 'Live', line: 'Live.', action: { kind: 'none', label: '' }, fix_offered: false } })
    const listOf = (...rows: Array<(typeof ROWS)[number]>) => { server.list = { ok: true, data: { reports: rows.map(live), total: rows.length, facets: { total: rows.length, openCount: 0 } } } }
    const works = () => panel()!.querySelector<HTMLButtonElement>('[data-testid="tried-it-works"]')!
    /** The buttons open a moment after they appear. */
    const buttonsOpen = async () => {
      await act(async () => { await new Promise((r) => setTimeout(r, 800)) })
      expect(works().disabled).toBe(false)
    }
    const answer = async () => {
      await buttonsOpen()
      await act(async () => works().click())
      await settle()
    }

    it('moves on after "It works now" on a clicked bug, which the list no longer holds', async () => {
      listOf(ROWS[0]!, ROWS[2]!)
      await open(WIDE, `/reports?project=${APP}&status=fixed&preview=c`)
      expect(inPanel()).toBe('Gamma')
      listOf(ROWS[0]!)
      await answer()
      expect(at).not.toContain('preview')
      expect(inPanel()).toBe('Alpha')
      await buttonsOpen()
    })

    it('a late answer leaves the bug the person has opened since where it is', async () => {
      listOf(ROWS[0]!, ROWS[2]!)
      await open(WIDE, `/reports?project=${APP}&status=fixed&preview=c`)
      let reply = () => {}
      server.patch = new Promise<void>((r) => { reply = r })
      await answer()
      await act(async () => host.querySelectorAll<HTMLElement>('tbody td:nth-child(4)')[0]!.click())
      await settle()
      expect(at).toContain('preview=a')
      await act(async () => reply())
      await settle()
      expect(at).toContain('preview=a')
      expect(inPanel()).toBe('Alpha')
    })

    it('keeps the bug beside the list when the list comes back in another order', async () => {
      listOf(ROWS[0]!, ROWS[2]!)
      await open(WIDE, `/reports?project=${APP}&status=fixed`)
      expect(inPanel()).toBe('Alpha')
      listOf(ROWS[2]!, ROWS[0]!)
      await answer()
      expect(host.querySelector('tbody')!.textContent).toMatch(/Gamma.*Alpha/s)
      expect([inPanel(), current()]).toEqual(['Alpha', 'Alpha'])
    })
  })

  // It never shows the answer, so looking at it is not reading it (2026-12-25).
  it('keeps "New reply" on a bug that was only previewed', async () => {
    server.list = { ok: true, data: { reports: [ROWS[0], { ...ROWS[2], last_reporter_reply_at: '2026-10-03T10:00:00Z', admin_seen_at: null }], total: 2, facets: { total: 2, openCount: 2 } } }
    await open(WIDE, `/reports?project=${APP}&preview=c`)
    expect(wholeReads()).toEqual(['/v1/admin/reports/c?seen=0'])
    expect(host.querySelector('tbody')!.textContent).toContain('New reply')
    expect(panel()!.textContent).toContain('New reply')
  })

  it('a preview link reads its bug once, also one this page of the list does not hold', async () => {
    await open(WIDE, `/reports?project=${APP}&preview=c`)
    expect([inPanel(), current()]).toEqual(['Gamma', 'Gamma'])
    expect(wholeReads()).toEqual(['/v1/admin/reports/c?seen=0'])
  })

  it('keeps the checkbox, the menu and Space on a button their own', async () => {
    await open(WIDE)
    const more = host.querySelector('tbody [data-testid="report-row-more"]')!
    expect((await key(' ', more)).defaultPrevented).toBe(false)
    await key('Enter', more)
    expect(at).not.toContain('/reports/a')
    expect((await key(' ')).defaultPrevented).toBe(true)
    expect(at).toContain('preview=a')
  })
})

// Found 2026-12-18: the outline was the nth drawn row, the keys acted on the nth report. Below a folded
// repeat they were two different bugs. The same at any width, with or without the panel.
describe('folded repeats', () => {
  const outlined = () => [...host.querySelectorAll('tbody tr')].find((tr) => tr.hasAttribute('data-cursor'))
  const ticked = () => [...host.querySelectorAll('tbody tr')].filter((tr) => tr.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked)

  it('x ticks and Enter opens the outlined bug', async () => {
    await open(NARROW)
    await key('j')
    expect(outlined()?.textContent).toContain('Gamma')
    await key('x')
    expect(ticked()).toEqual([outlined()])
    await key('Enter')
    expect(at).toContain('/reports/c')
  })
})

describe('a 1280 px laptop with the sidebar open', () => {
  it('has the panel in every tab', async () => {
    await open(982)
    expect(inPanel()).toBe('Alpha')
    await act(async () => [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((t) => t.textContent!.startsWith('All'))!.click())
    await settle()
    expect(inPanel()).toBe('Alpha')
  })
})

describe('a page too narrow for it', () => {
  it('opens the report on a click, and Space opens the drawer', async () => {
    await open(NARROW)
    expect(panel()).toBeNull()
    await key(' ')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('Alpha')
    expect(wholeReads()).toEqual(['/v1/admin/reports/a?seen=0'])
    await act(async () => host.querySelectorAll<HTMLElement>('tbody td:nth-child(4)')[1]!.click())
    expect(at).toContain('/reports/c')
  })
})

describe('the order', () => {
  const lastList = () => server.calls.filter((p) => p.startsWith('/v1/admin/reports?') && p.includes('facets=1')).at(-1)

  it('is worst first and says so twice; one press on Age is newest first', async () => {
    await open(WIDE)
    expect(lastList()).toContain('sort=severity&dir=desc')
    expect(host.querySelector('th[aria-sort="descending"]')!.textContent).toBe('Severity↓')
    expect(host.querySelector('[data-testid="reports-foot"]')!.textContent).toContain('worst first')
    await act(async () => [...host.querySelectorAll<HTMLButtonElement>('th button')].find((b) => b.textContent === 'Age')!.click())
    await settle()
    expect(lastList()).toContain('sort=created_at&dir=desc')
    expect(host.querySelector('[data-testid="reports-foot"]')!.textContent).toContain('newest first')
  })
})

describe('situations', () => {
  it('a viewer sees who can act, and nothing to tick, dismiss, file or import, by hand or by key', async () => {
    server.role = 'viewer'
    await open(WIDE)
    expect(panel()!.textContent).toContain('Only an owner or member can start a fix or dismiss it.')
    await act(async () => host.querySelector<HTMLButtonElement>('tbody [data-testid="report-row-more"]')!.click())
    expect([...document.querySelectorAll('[role="menuitem"]')].map((i) => i.textContent)).not.toContain('Dismiss')
    expect(host.querySelector('input[type="checkbox"], [data-testid="mushi-reports-file-issue-toggle"], [data-testid="mushi-reports-sentry-import-toggle"]')).toBeNull()
    for (const k of ['x', 'a']) await key(k)
    expect(host.textContent).not.toMatch(/\d+ selected/)
  })

  // Its lane menu opens over the list: a scroll box round the bar cut it off (2026-12-23).
  it('keeps the selection bar out of the filters that scroll', async () => {
    await open(WIDE)
    await act(async () => host.querySelector<HTMLInputElement>('tbody input[type="checkbox"]')!.click())
    const scrolls = [...host.querySelectorAll('[class*="overflow-y-auto"]')]
    const bar = [...host.querySelectorAll('span, div')].find((e) => /^1 selected/.test(e.textContent ?? ''))!
    expect(bar).toBeTruthy()
    expect(scrolls.some((e) => e.querySelector('[data-testid="reports-filter-row"]'))).toBe(true)
    expect(scrolls.filter((e) => e.contains(bar))).toEqual([])
  })

  // Fresh-eyes sweep 2026-11-18: "3 reports waiting" stood in two cards, one under the other.
  it('says a waiting queue once, in the banner', async () => {
    server.stats = { topPriority: 'backlog', openBacklog: 3 }
    await open(WIDE)
    expect(host.textContent!.match(/waiting/gi)).toHaveLength(2)
    expect(host.textContent).not.toContain('waiting for triage')
  })

  it('a failed read says so and offers a retry: no rows, no panel, no zero', async () => {
    server.list = { ok: false, error: { code: 'INTERNAL', message: 'The list could not be read' } }
    await open(WIDE)
    expect(panel()).toBeNull()
    expect(host.querySelector('tbody')).toBeNull()
    expect([...host.querySelectorAll('button')].some((b) => /try again|retry/i.test(b.textContent ?? ''))).toBe(true)
    expect(host.querySelector('[role="tab"][aria-selected="true"]')!.textContent).not.toContain('0')
  })

  it('nothing open, though there were bugs: says so, with the way to all of them', async () => {
    server.list = { ok: true, data: { reports: [], total: 0, facets: { total: 3, openCount: 0 } } }
    await open(WIDE)
    expect(host.textContent).toContain('No open bugs')
    expect(panel()).toBeNull()
  })
})
