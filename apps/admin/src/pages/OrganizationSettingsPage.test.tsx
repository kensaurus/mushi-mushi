/**
 * FILE: apps/admin/src/pages/OrganizationSettingsPage.test.tsx
 * PURPOSE: Roster columns at phone width (report ab58a9ea), the Actions
 *          remove control (report d1630d72), and the invite cancel control
 *          (report 049cd260). Active stays in the table below sm, a long email
 *          wraps in Member, Remove / Leave stay inside the card at 390px, and
 *          Remove and Cancel are words on a 32px target.
 */

import { createRequire } from 'node:module'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'

const mockInvites = vi.hoisted(() => ({ list: [] as unknown[] }))
const plan = vi.hoisted(() => ({ statsTeams: undefined as boolean | undefined, entitlementTeams: true }))

vi.mock('../lib/track', () => ({
  trackSelf: () => {},
}))

vi.mock('../lib/realtime', () => ({
  useRealtimeReload: () => ({ channelState: 'idle' }),
}))

vi.mock('../lib/auth', () => ({
  useAuth: () => ({ user: { id: 'user-self' } }),
}))

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const idle = {
      loading: false,
      error: null,
      errorCode: null,
      errorMessage: null,
      requestId: null,
      errorEndpoint: null,
      isValidating: false,
      lastFetchedAt: '2026-10-31T00:00:00Z',
      reload: () => {},
    }
    if (!path) return { ...idle, data: null }
    if (path.includes('/members/stats')) {
      return {
        ...idle,
        data: {
          memberCount: 2,
          pendingInvites: 0,
          seatLimit: 5,
          seatsUsed: 2,
          seatsRemaining: 3,
          inactiveCount: 1,
          activeLast7d: 1,
          expiringSoonInvites: 0,
          atSeatCap: false,
          planId: 'pro',
          planDisplayName: 'Studio',
          teamsEnabled: plan.statsTeams,
          currentUserRole: 'owner',
          canManage: true,
          organizationName: 'Acme',
        },
      }
    }
    if (path.includes('/members')) {
      return {
        ...idle,
        data: {
          organization: {
            id: '11111111-1111-4111-8111-111111111111',
            slug: 'acme',
            name: 'Acme',
            plan_id: 'pro',
          },
          currentUserRole: 'owner',
          invitations: mockInvites.list,
          members: [
            {
              user_id: 'user-self',
              email: 'ada@example.com',
              role: 'owner',
              invited_by: null,
              created_at: '2026-01-01T00:00:00Z',
              last_active_at: '2026-10-30T00:00:00Z',
              joined_via: 'founding_owner',
            },
            {
              user_id: 'user-owner-2',
              email: 'bob@example.com',
              role: 'owner',
              invited_by: null,
              created_at: '2026-01-02T00:00:00Z',
              last_active_at: '2026-10-29T00:00:00Z',
              joined_via: 'direct_admin',
            },
            {
              user_id: 'user-other',
              email: 'very.long.teammate.address@example.com',
              role: 'member',
              invited_by: 'user-self',
              created_at: '2026-02-01T00:00:00Z',
              last_active_at: null,
              joined_via: 'invitation',
            },
          ],
        },
      }
    }
    if (path.includes('/entitlements')) {
      return {
        ...idle,
        data: {
          planId: plan.entitlementTeams ? 'pro' : 'free_cloud',
          planName: plan.entitlementTeams ? 'Studio' : 'Free',
          featureFlags: { teams: plan.entitlementTeams },
          gatedRoutes: [],
          isSuperAdmin: false,
          hasProject: true,
        },
      }
    }
    return { ...idle, data: null }
  },
}))

import { OrganizationSettingsPage } from './OrganizationSettingsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const ORG = '11111111-1111-4111-8111-111111111111'
const LONG_EMAIL = 'very.long.teammate.address@example.com'

let host: HTMLDivElement
let root: Root
let scrolledTo: string[] = []

beforeEach(() => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
    dispatchEvent() { return false },
  }))
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  // jsdom has no scrollIntoView; a `?tab=` link scrolls to its part.
  scrolledTo = []
  Element.prototype.scrollIntoView = function (this: Element) { scrolledTo.push(this.id) }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render(tab?: string) {
  act(() => {
    root.render(createElement(
      MemoryRouter,
      { initialEntries: [`/organization/members?org=${ORG}${tab ? `&tab=${tab}` : ''}`] },
      createElement(OrganizationSettingsPage),
    ))
  })
}

function classTokens(className: string | null | undefined): string[] {
  return (className ?? '').split(/\s+/).filter(Boolean)
}

function rosterTable(): HTMLTableElement {
  const table = Array.from(host.querySelectorAll('table')).find((candidate) => {
    const headers = Array.from(candidate.querySelectorAll('th')).map((th) => th.textContent?.trim())
    return headers.includes('Member') && headers.includes('Active')
  })
  if (!table) throw new Error('roster table not rendered')
  return table
}

describe('the plan label and the gate (report 9db915d0)', () => {
  afterEach(() => {
    plan.statsTeams = undefined
    plan.entitlementTeams = true
  })
  const locked = () => /Inviting people needs Studio or Enterprise/.test(host.textContent ?? '')

  it("follow this team's plan when the open app belongs to a Free team", () => {
    plan.statsTeams = true
    plan.entitlementTeams = false
    render()
    expect(host.textContent).toContain('Plan: Studio')
    expect(locked()).toBe(false)
  })

  it("lock a team whose own plan has no teams, even with a Studio team's app open", () => {
    plan.statsTeams = false
    render()
    expect(locked()).toBe(true)
  })
})

describe('one page instead of four tabs (2026-12-24)', () => {
  it.each([['invites', 'invites'], ['setup', 'team-rules']])('a saved ?tab=%s link opens #%s', (tab, id) => {
    render(tab)
    expect(host.querySelector(`#${id}`)).toBeTruthy()
    expect(scrolledTo).toContain(id)
  })

  it('shows the people, the invites, the rules and the roles together', () => {
    render()
    const titles = [...host.querySelectorAll('h2, summary')].map((h) => h.textContent)
    expect(titles).toEqual(expect.arrayContaining(['Members', 'Invites', 'Team rules']))
    expect(titles.some((x) => x?.startsWith('What each role can do'))).toBe(true)
    expect(scrolledTo).toEqual([])
  })
})

describe('team roster at phone width', () => {
  // 2026-11-18 (fresh eyes, 390px): the wrapped email broke mid-word
  // ("test@mushim / ushi.dev") and Actions had no header. Below 480px each
  // member is a stacked row: email on one line with an ellipsis (full address
  // in the title), then role, Active and remove. From 480px it is a table.
  it('stacks each member below 480px, email on one line, and names every column', () => {
    render()
    const table = rosterTable()
    expect(classTokens(table.className)).toContain('block')
    expect(table.className).toContain('min-[480px]:table')
    expect(table.className).toContain('min-[480px]:table-fixed')

    const headers = Array.from(table.querySelectorAll('th'))
    expect(headers.map((th) => th.textContent?.trim())).toEqual(['Member', 'Role', 'Active', 'Actions'])
    expect(table.querySelector('thead')?.className).toContain('min-[480px]:table-header-group')
    expect(headers[3].querySelector('.sr-only')).toBeNull()

    const neverSeen = Array.from(table.querySelectorAll('td')).find((td) => td.textContent?.includes('Never seen'))
    expect(neverSeen).toBeTruthy()
    expect(classTokens(neverSeen?.className)).not.toContain('hidden')

    const email = Array.from(table.querySelectorAll('td span')).find((el) => el.textContent?.trim() === LONG_EMAIL)
    expect(email).toBeTruthy()
    expect(classTokens(email?.className)).toContain('truncate')
    expect(classTokens(email?.className)).toContain('whitespace-nowrap')
    expect(classTokens(email?.className)).not.toContain('wrap-break-word')
    expect(email?.getAttribute('title')).toBe(LONG_EMAIL)
    // The email cell takes the whole first line of the stacked row.
    expect(classTokens(email?.closest('td')?.className)).toContain('basis-full')

    expect(table.querySelector('button[aria-label="Leave this team"]')).toBeTruthy()
    expect(table.querySelector(`button[aria-label="Remove ${LONG_EMAIL}"]`)).toBeTruthy()
  })

  // Report d1630d72: the Actions column's remove control was a 16px trash
  // glyph. The name was only in aria-label, so the action was hard to
  // recognise and the hit area stayed the size of the icon.
  it('names member removal in words on a 32px target', () => {
    render()
    const table = rosterTable()
    const removes = Array.from(table.querySelectorAll('button[aria-label^="Remove "]'))
    expect(removes.length).toBeGreaterThan(0)
    for (const button of removes) {
      expect(button.textContent?.trim()).toBe('Remove')
      expect(button.className).toContain('min-h-8')
      expect(button.className).toContain('max-sm:min-h-10')
      expect(button.className).toContain('max-sm:min-w-10')
    }
  })

  // Report 049cd260: pending-invite cancel was a 16px trash glyph. The name
  // lived only in aria-label, and px-2 kept the hit area at the icon.
  it('names invite cancellation in words on a 32px target', () => {
    const day = 24 * 60 * 60 * 1000
    mockInvites.list = [{
      id: 'fresh',
      email: 'fresh@example.com',
      role: 'member',
      token: 'tok',
      invited_by: 'user-self',
      invited_by_email: 'ada@example.com',
      expires_at: new Date(Date.now() + 5 * day).toISOString(),
      created_at: '2026-11-01T00:00:00Z',
      last_seen_at: null,
      resend_count: 0,
      last_resent_at: null,
    }]
    try {
      render('invites')
      const cancel = host.querySelector('button[aria-label="Cancel invitation for fresh@example.com"]')
      expect(cancel).toBeTruthy()
      expect(cancel?.textContent?.trim()).toBe('Cancel')
      expect(cancel?.querySelector('svg')).toBeNull()
      const tokens = classTokens(cancel?.className)
      expect(tokens).toContain('min-h-8')
      expect(tokens).toContain('max-sm:min-h-10')
      expect(tokens).toContain('max-sm:min-w-10')
      expect(tokens).not.toContain('px-2')
    } finally {
      mockInvites.list = []
    }
  })

  // 2026-11-18: each invite's state is a status pill, and the counts are pills too.
  it('marks each pending invitation with its state', () => {
    const day = 24 * 60 * 60 * 1000
    const invite = (id: string, expiresIn: number, seen: boolean) => ({
      id,
      email: `${id}@example.com`,
      role: 'member',
      token: null,
      invited_by: 'user-self',
      invited_by_email: 'ada@example.com',
      expires_at: new Date(Date.now() + expiresIn).toISOString(),
      created_at: '2026-11-01T00:00:00Z',
      last_seen_at: seen ? '2026-11-02T00:00:00Z' : null,
      resend_count: 0,
      last_resent_at: null,
    })
    mockInvites.list = [invite('fresh', 5 * day, false), invite('opened', 5 * day, true), invite('soon', 2 * 60 * 60 * 1000, true), invite('old', -day, false)]
    try {
      render('invites')
      const pillFor = (email: string) => {
        const row = Array.from(host.querySelectorAll('li')).find((li) => li.textContent?.includes(email))
        const p = row?.querySelector('[data-testid="status-pill"]')
        return [p?.getAttribute('data-status'), p?.textContent]
      }
      expect(pillFor('fresh@example.com')).toEqual(['waiting', 'Not opened'])
      expect(pillFor('opened@example.com')).toEqual(['waiting', 'Opened'])
      expect(pillFor('soon@example.com')).toEqual(['slow', 'Expires soon'])
      expect(pillFor('old@example.com')).toEqual(['failed', 'Expired'])
      const counts = [...host.querySelectorAll('[data-testid="invites-counts"] [data-testid="status-pill"]')].map((p) => p.textContent)
      expect(counts).toEqual(['3 open', '1 expired'])
    } finally {
      mockInvites.list = []
    }
  })

  // The unit job does not install a browser. Skip there; run wherever Chromium is present.
  const chromiumBin = (() => {
    try {
      const { chromium } = createRequire(import.meta.url)('playwright') as {
        chromium: { executablePath: () => string }
      }
      const bin = chromium.executablePath()
      return existsSync(bin) ? bin : null
    } catch {
      return null
    }
  })()

  it.skipIf(!chromiumBin)('shows Active and Remove inside the card at a 390px viewport', async () => {
    render()
    const table = rosterTable()
    let card: HTMLElement | null = table.parentElement
    while (card && !classTokens(card.getAttribute('class')).includes('overflow-hidden')) {
      card = card.parentElement
    }
    expect(card).toBeTruthy()

    const classNames = new Set<string>(['px-4', 'w-full'])
    for (const el of [card!, ...Array.from(card!.querySelectorAll('*'))]) {
      for (const token of classTokens(el.getAttribute('class'))) classNames.add(token)
    }
    const require = createRequire(import.meta.url)
    const fromVite = createRequire(require.resolve('@tailwindcss/vite'))
    const { compile } = await import(fromVite.resolve('@tailwindcss/node')) as {
      compile: (css: string, options: { base: string, onDependency: () => void }) => Promise<{ build: (candidates: string[]) => string }>
    }
    const compiler = await compile('@import "tailwindcss";\n', {
      base: join(__dirname, '../..'),
      onDependency() {},
    })
    const utilityCss = compiler.build([...classNames])

    const { chromium } = require('playwright') as {
      chromium: { launch: () => Promise<{ newPage: (opts: { viewport: { width: number, height: number } }) => Promise<PwPage>, close: () => Promise<void> }> }
    }
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 } })
      await page.setContent(
        `<!doctype html><html><head><meta charset="utf-8"><style>${utilityCss}</style></head><body style="margin:0"><div id="viewport" style="width:390px;overflow:hidden"><div class="w-full px-4">${card!.outerHTML}</div></div></body></html>`,
        { waitUntil: 'load' },
      )
      const box = await page.evaluate(() => {
        const viewport = document.getElementById('viewport')!
        const cardEl = viewport.querySelector('.overflow-hidden')!
        const roster = [...cardEl.querySelectorAll('table')].find((candidate) =>
          [...candidate.querySelectorAll('th')].some((th) => th.textContent?.trim() === 'Member'),
        )!
        const headers = [...roster.querySelectorAll('th')]
        const member = headers[0]!
        const active = headers.find((th) => th.textContent?.trim() === 'Active')!
        const actions = headers.find((th) => th.textContent?.trim() === 'Actions')!
        const neverCell = [...roster.querySelectorAll('td')].find((td) => td.textContent?.includes('Never seen'))!
        const never = [...neverCell.querySelectorAll('span')].find((el) => el.textContent?.trim() === 'Never seen')!
        const email = [...roster.querySelectorAll('span')].find((el) => el.textContent === 'very.long.teammate.address@example.com')!
        const remove = roster.querySelector('button[aria-label^="Remove "]')!
        const leave = roster.querySelector('button[aria-label="Leave this team"]')!
        const selects = [...roster.querySelectorAll('select')]
        const cr = cardEl.getBoundingClientRect()
        const vr = viewport.getBoundingClientRect()
        const rect = (el: Element) => el.getBoundingClientRect()
        const inside = (outer: DOMRect, inner: DOMRect) =>
          inner.width > 0 && inner.height > 0
          && inner.left >= outer.left - 0.5
          && inner.right <= outer.right + 0.5
          && inner.top >= outer.top - 0.5
          && inner.bottom <= outer.bottom + 0.5
        const overlaps = (a: DOMRect, b: DOMRect) =>
          a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5
        const memberBox = rect(member)
        const activeBox = rect(active)
        const actionsBox = rect(actions)
        const neverBox = rect(never)
        const emailBox = rect(email)
        const removeBox = rect(remove)
        const leaveBox = rect(leave)
        const memberCell = email.closest('td')!.getBoundingClientRect()
        const activeCell = neverCell.getBoundingClientRect()
        return {
          memberWidth: memberBox.width,
          actionsWidth: actionsBox.width,
          activeWidth: activeBox.width,
          emailInsideCell: inside(memberCell, emailBox),
          neverInsideCell: inside(activeCell, neverBox),
          neverInsideCard: inside(cr, neverBox),
          activeInsideCard: inside(cr, activeBox),
          actionsInsideCard: inside(cr, actionsBox),
          removeInsideCard: inside(cr, removeBox),
          leaveInsideCard: inside(cr, leaveBox),
          removeWidth: removeBox.width,
          leaveWidth: leaveBox.width,
          selectFits: selects.every((el) => el.scrollWidth <= el.clientWidth + 1),
          selectInsideCard: selects.every((el) => inside(cr, rect(el))),
          headersOverlap: overlaps(activeBox, actionsBox) || overlaps(memberBox, activeBox),
          cardInsideViewport: inside(vr, cr),
          scrollOverflow: cardEl.scrollWidth - cardEl.clientWidth,
        }
      })
      const detail = JSON.stringify(box)
      // Below 480px each member stacks and the header row is hidden (see 'stacks each member
      // below 480px'), so at 390px the headers take no width; every cell and button still fits.
      // This assertion used to expect the old table columns; the test was skipped wherever
      // Playwright's Chromium was missing, so the stacked layout never ran against it.
      expect(box.memberWidth + box.activeWidth + box.actionsWidth, detail).toBe(0)
      expect(box.emailInsideCell, detail).toBe(true)
      expect(box.neverInsideCell, detail).toBe(true)
      expect(box.neverInsideCard, detail).toBe(true)
      expect(box.removeInsideCard, detail).toBe(true)
      expect(box.leaveInsideCard, detail).toBe(true)
      expect(box.removeWidth, detail).toBeGreaterThan(16)
      expect(box.leaveWidth, detail).toBeGreaterThan(24)
      expect(box.selectFits, detail).toBe(true)
      expect(box.selectInsideCard, detail).toBe(true)
      expect(box.cardInsideViewport, detail).toBe(true)
      expect(box.scrollOverflow, detail).toBeLessThanOrEqual(1)

      const desktop = await browser.newPage({ viewport: { width: 1440, height: 900 } })
      await desktop.setContent(
        `<!doctype html><html><head><meta charset="utf-8"><style>${utilityCss}</style></head><body style="margin:0"><div id="viewport" style="width:1440px;overflow:hidden"><div class="w-full px-4">${card!.outerHTML}</div></div></body></html>`,
        { waitUntil: 'load' },
      )
      const wide = await desktop.evaluate(() => {
        const cardEl = document.querySelector('.overflow-hidden')!
        const roster = [...cardEl.querySelectorAll('table')].find((candidate) =>
          [...candidate.querySelectorAll('th')].some((th) => th.textContent?.trim() === 'Member'),
        )!
        const headers = [...roster.querySelectorAll('th')]
        const actions = headers.find((th) => th.textContent?.trim() === 'Actions')!
        // The header's own text, whether or not it sits in a <span>.
        const label = document.createRange()
        label.selectNodeContents(actions)
        const active = [...roster.querySelectorAll('td')].find((td) => td.textContent?.includes('Never seen'))!
        const remove = roster.querySelector('button[aria-label^="Remove "]')!
        const cr = cardEl.getBoundingClientRect()
        const labelBox = label.getBoundingClientRect()
        const actionsBox = actions.getBoundingClientRect()
        const inside = (outer: DOMRect, inner: DOMRect) =>
          inner.width > 8 && inner.height > 0
          && inner.left >= outer.left - 0.5
          && inner.right <= outer.right + 0.5
          && inner.top >= outer.top - 0.5
          && inner.bottom <= outer.bottom + 0.5
        return {
          headers: headers.map((th) => th.textContent?.trim()),
          labelInsideHeader: inside(actionsBox, labelBox),
          labelInsideCard: inside(cr, labelBox),
          activeInsideCard: inside(cr, active.getBoundingClientRect()),
          removeInsideCard: inside(cr, remove.getBoundingClientRect()),
          scrollOverflow: cardEl.scrollWidth - cardEl.clientWidth,
        }
      })
      const wideDetail = JSON.stringify(wide)
      expect(wide.headers, wideDetail).toEqual(['Member', 'Role', 'Active', 'Actions'])
      expect(wide.labelInsideHeader, wideDetail).toBe(true)
      expect(wide.labelInsideCard, wideDetail).toBe(true)
      expect(wide.activeInsideCard, wideDetail).toBe(true)
      expect(wide.removeInsideCard, wideDetail).toBe(true)
      expect(wide.scrollOverflow, wideDetail).toBeLessThanOrEqual(1)
    } finally {
      await browser.close()
    }
  })
})

interface PwPage {
  setContent: (html: string, opts: { waitUntil: 'load' }) => Promise<void>
  evaluate: <T>(fn: () => T) => Promise<T>
}
