// SPDX-License-Identifier: MIT
/**
 * The explorer's rules with no browser (ADR 0137): state keys from aria
 * snapshots, the not-found fingerprint, which controls are clicked, the
 * click-path labels, the breadth-first walk against a fixture app, the
 * budgets, and the coverage file.
 */
import { describe, expect, it } from 'vitest'
import {
  ariaShape,
  captureOrder,
  clickPathLabel,
  coverageFile,
  EXPLORE_LIMITS,
  exploreRoutesThenPanels,
  httpOutcome,
  isDynamicRoute,
  looksForbidden,
  matchesNotFound,
  matchesRoutePattern,
  notFoundProbePath,
  pageFingerprint,
  rankTriggers,
  RouteQueue,
  stateKey,
  stateUploadKey,
  underBase,
  appRelative,
  walkStates,
  type ExploreDriver,
  type RoutesFirstDriver,
  type TriggerCandidate,
  type VisitedState,
} from './explore-plan.js'
import { scorecardPageKey } from './scorecard-rubric.js'

/** scorecard.ts captureFolder, word for word (scorecard.ts pulls in the browser and the model client, not loaded here). */
const captureFolder = (key: string) => key.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).join('-').slice(0, 110) || 'root'

const SHELL = `- navigation:
  - link "Reports (3)":
    - /url: /reports
  - link "Settings":
    - /url: /settings`

describe('state keys', () => {
  it('ignore names, text, counts and link targets, and collapse repeated rows', () => {
    const a = `- main:\n  - heading "Inbox (2)" [level=1]\n  - list:\n    - listitem: one\n    - listitem: two\n  - text: hello`
    const b = `- main:\n  - heading "Inbox (5)" [level=1]\n  - list:\n    - listitem: one\n    - listitem: two\n    - listitem: three\n    - listitem: four`
    expect(ariaShape(a)).toBe(ariaShape(b))
    expect(stateKey('/inbox', a)).toBe(stateKey('/inbox', b))
  })

  it('tell two pages of one app shell apart by their main region, not the shared sidebar', () => {
    const settings = `- main:\n  - heading "Settings" [level=1]\n  - tablist:\n    - tab "General" [selected]\n    - tab "Billing"\n  - textbox "Name"`
    const reports = `- main:\n  - heading "Reports" [level=1]\n  - table:\n    - row "a"`
    expect(stateKey('/settings', settings)).not.toBe(stateKey('/reports', reports))
    // The shell alone would have made them one (the console kept 3 of 75 by body shape).
    expect(ariaShape(SHELL)).toBe(ariaShape(SHELL))
  })

  it('see a selected tab, an expanded section and an open dialog as new states', () => {
    const general = `- main:\n  - tab "General" [selected]\n  - tab "Billing"`
    const billing = `- main:\n  - tab "General"\n  - tab "Billing" [selected]`
    expect(ariaShape(general)).not.toBe(ariaShape(billing))
    const closed = `- main:\n  - button "Advanced"`
    const open = `- main:\n  - button "Advanced" [expanded]\n  - group:\n    - checkbox "Beta"`
    expect(stateKey('/s', closed)).not.toBe(stateKey('/s', open))
    expect(stateKey('/s', closed)).not.toBe(stateKey('/s', closed, { role: 'dialog', aria: '- dialog "Change plan":\n  - button "Close"' }))
  })

  it('collapse ids in the route, so /reports/1 and /reports/2 are one state', () => {
    const m = '- main:\n  - heading "Report" [level=1]'
    expect(stateKey('/reports/1', m)).toBe(stateKey('/reports/2?tab=x', m))
  })
})

describe('the not-found fingerprint', () => {
  const nf = pageFingerprint({ finalPath: '/__mushi_nf_ab12', title: 'glot.it', heading: 'You wandered off the path', text: 'You wandered off the path. Go home', mainAria: '- main:\n  - heading "You wandered off the path"' })

  it('one made-up path per run, under the base path', () => {
    expect(notFoundProbePath('/glot-it/', new Uint8Array([1, 2, 255]))).toBe('/glot-it/__mushi_nf_0102ff')
    expect(notFoundProbePath('', new Uint8Array([10]))).toBe('/__mushi_nf_0a')
  })

  it("matches the app's own not-found page by heading, text or shape, with no wording rule", () => {
    const same = pageFingerprint({ finalPath: '/words/zzz', title: 'glot.it', heading: 'You wandered off the path', text: 'You wandered off the path. Go home', mainAria: '- main:\n  - heading "x"' })
    expect(matchesNotFound(nf, same)).toBe(true)
    const real = pageFingerprint({ finalPath: '/words', title: 'glot.it', heading: 'Your words', text: 'Your words: 12 saved', mainAria: '- main:\n  - heading "Your words"\n  - list:\n    - listitem: a' })
    expect(matchesNotFound(nf, real)).toBe(false)
  })

  it('never matches when the made-up path was sent home (no not-found page to tell apart)', () => {
    const home = pageFingerprint({ finalPath: '/', title: 'App', heading: 'Welcome', text: 'Welcome', mainAria: '- main' })
    expect(matchesNotFound(home, home)).toBe(false)
    expect(matchesNotFound(null, home)).toBe(false)
  })

  it('reads a short "no access" page as needing a role, in English and Japanese', () => {
    expect(looksForbidden("You don't have access to this page.")).toBe(true)
    expect(looksForbidden('この操作を行う権限がありません')).toBe(true)
    expect(looksForbidden('Team settings. Invite people, manage roles and access.')).toBe(false)
    expect(httpOutcome(403)).toBe('forbidden')
    expect(httpOutcome(401)).toBe('needs_sign_in')
    expect(httpOutcome(410)).toBe('not_found')
    expect(httpOutcome(502)).toBe('error')
    expect(httpOutcome(200)).toBeNull()
  })
})

const trig = (label: string, hint: 'aria' | 'none' = 'aria', selector = `role=button[name="${label}"]`): TriggerCandidate => ({ selector, label, role: 'button', hint })

describe('which controls the explorer clicks', () => {
  it('never a refused verb, marked openers first, then opening verbs among plain buttons', () => {
    const got = rankTriggers([trig('Do thing', 'none'), trig('Delete account'), trig('Billing', 'aria'), trig('Details', 'none'), trig('ログアウト'), trig('Open menu', 'aria')])
    expect(got.map((t) => t.label)).toEqual(['Open menu', 'Billing', 'Details', 'Do thing'])
  })

  it('caps how many a state offers, and drops the same selector twice', () => {
    const many = Array.from({ length: 20 }, (_, i) => trig(`Tab ${i}`))
    expect(rankTriggers(many, 12)).toHaveLength(12)
    expect(rankTriggers([trig('A', 'aria', 'x'), trig('B', 'aria', 'x')])).toHaveLength(1)
  })

  it("puts the app shell's controls after the page's own, even its plain buttons", () => {
    const shell: TriggerCandidate = { ...trig('Account menu'), scope: 'shell' }
    expect(rankTriggers([shell, trig('Do thing', 'none'), trig('Billing')]).map((t) => t.label)).toEqual(['Billing', 'Do thing', 'Account menu'])
  })
})

describe('click-path labels and keys', () => {
  it('read as the page, then each click with what it opened', () => {
    expect(clickPathLabel('Settings', [{ label: 'Billing', opened: 'tab' }, { label: 'Change plan', opened: 'dialog' }])).toBe('Settings › Billing tab › Change plan dialog')
    expect(clickPathLabel('Settings', [{ label: 'Billing tab', opened: 'tab' }])).toBe('Settings › Billing tab')
    expect(clickPathLabel('Help', [{ label: 'Advanced', opened: 'section' }, { label: 'More', opened: 'menu' }])).toBe('Help › Advanced section › More menu')
  })

  it('give each state its own upload key that the scorecard keeps and the folder keeps apart', () => {
    const step = (label: string) => ({ action: 'click' as const, selector: `role=tab[name="${label}"]`, label })
    const a = stateUploadKey('/settings', [step('Billing')])
    const b = stateUploadKey('/settings', [step('Billing'), step('Change plan')])
    expect(stateUploadKey('/settings', [])).toBe('/settings')
    expect(a).toMatch(/^\/settings\?panel=billing-[0-9a-f]{6}$/)
    expect(scorecardPageKey(a)).toBe(a)
    expect(new Set([scorecardPageKey('/settings'), scorecardPageKey(a), scorecardPageKey(b)]).size).toBe(3)
    expect(new Set([captureFolder('/settings'), captureFolder(a), captureFolder(b)]).size).toBe(3)
  })

  it('photographs pages first, then shallower states, and puts paths under the base path', () => {
    const order = captureOrder([
      { kind: 'dialog', steps: [1, 2], n: 'deep' },
      { kind: 'tab', steps: [1], n: 'tab' },
      { kind: 'page', steps: [], n: 'p1' },
      { kind: 'page', steps: [], n: 'p2' },
    ])
    expect(order.map((x) => x.n)).toEqual(['p1', 'p2', 'tab', 'deep'])
    expect(underBase('/glot-it', '/me')).toBe('/glot-it/me')
    expect(underBase('/glot-it/', '/glot-it/me')).toBe('/glot-it/me')
    expect(underBase('', '/me')).toBe('/me')
    expect(underBase('/glot-it', '/')).toBe('/glot-it/')
  })

  it('reads a path as the app names it, the inverse of underBase', () => {
    expect(appRelative('/glot-it', '/glot-it/me')).toBe('/me')
    expect(appRelative('/glot-it/', '/glot-it')).toBe('/')
    expect(appRelative('/glot-it', '/glot-it/')).toBe('/')
    expect(appRelative('/glot-it', '/glot-it?tab=a')).toBe('/?tab=a')
    expect(appRelative('/glot-it', '/glot-itself')).toBe('/glot-itself')
    expect(appRelative('/glot-it', '/other')).toBe('/other')
    expect(appRelative('', '/me')).toBe('/me')
    for (const p of ['/me', '/', '/a/b']) expect(appRelative('/glot-it', underBase('/glot-it', p))).toBe(p)
  })
})

/**
 * A fixture app: /settings has a Billing tab (which has a Change plan dialog
 * with a Compare menu) and an Advanced section; a "Help" button navigates to
 * /help; Delete account is never clicked.
 */
function fixtureDriver(): ExploreDriver & { visits: string[] } {
  const visits: string[] = []
  const states: Record<string, Omit<VisitedState, 'landed'> & { landed?: string }> = {
    '': { key: 'settings|root', kind: 'page', triggers: [trig('Billing', 'aria', 'billing'), trig('Advanced', 'aria', 'advanced'), trig('Help', 'none', 'help'), trig('Delete account', 'aria', 'delete')] },
    billing: { key: 'settings|billing', kind: 'tab', triggers: [trig('Billing', 'aria', 'billing'), trig('Change plan', 'aria', 'plan')] },
    'billing>plan': { key: 'settings|plan', kind: 'dialog', triggers: [trig('Compare', 'aria', 'compare')] },
    'billing>plan>compare': { key: 'settings|compare', kind: 'menu', triggers: [] },
    advanced: { key: 'settings|advanced', kind: 'section', triggers: [] },
    help: { key: 'help|root', kind: 'page', triggers: [], landed: '/help' },
    delete: { key: 'never', kind: 'dialog', triggers: [] },
  }
  return {
    visits,
    async visit(path, steps) {
      const id = steps.map((s) => s.selector).join('>')
      visits.push(id)
      const s = states[id]
      if (!s) return null
      return { key: s.key, kind: s.kind, triggers: s.triggers, landed: s.landed ?? path }
    },
  }
}

describe('the walk over states', () => {
  const opts = (over: Partial<Parameters<typeof walkStates>[2]> = {}) => ({ maxDepth: 3, statesLeft: 100, deadline: Number.POSITIVE_INFINITY, seen: new Set(['settings|root']), clicked: new Set<string>(), ...over })

  it('reaches a menu inside a dialog inside a tab, labels each by its click path, and never clicks a refused verb', async () => {
    const d = fixtureDriver()
    const r = await walkStates(d, { path: '/settings', label: 'Settings', triggers: (await d.visit('/settings', []))!.triggers }, opts())
    expect(r.states.map((s) => s.label)).toEqual(['Settings › Billing tab', 'Settings › Advanced section', 'Settings › Billing tab › Change plan dialog', 'Settings › Billing tab › Change plan dialog › Compare menu'])
    expect(r.states.map((s) => s.depth)).toEqual([1, 1, 2, 3])
    expect(d.visits).not.toContain('delete')
    // The button that navigated is handed back as a page to crawl, not a state.
    expect(r.links).toEqual(['/help'])
    expect(r.stoppedBy).toBeNull()
  })

  it('keeps depth 1 at depth 1, and clicks each control once per page', async () => {
    const d = fixtureDriver()
    const r = await walkStates(d, { path: '/settings', label: 'Settings', triggers: (await d.visit('/settings', []))!.triggers }, opts({ maxDepth: 1 }))
    expect(r.states.map((s) => s.label)).toEqual(['Settings › Billing tab', 'Settings › Advanced section'])
    // The Billing tab shows again inside its own state: never clicked a second time.
    expect(d.visits.filter((v) => v === 'billing')).toHaveLength(1)
  })

  it('stops at the state budget and at the deadline, and counts what it did not try', async () => {
    const d = fixtureDriver()
    const byStates = await walkStates(d, { path: '/settings', label: 'Settings', triggers: (await d.visit('/settings', []))!.triggers }, opts({ statesLeft: 1 }))
    expect(byStates.states).toHaveLength(1)
    expect(byStates.stoppedBy).toBe('states')
    expect(byStates.notTried).toBeGreaterThan(0)
    let t = 0
    const byTime = await walkStates(fixtureDriver(), { path: '/settings', label: 'Settings', triggers: (await d.visit('/settings', []))!.triggers }, opts({ deadline: 2, now: () => t++ }))
    expect(byTime.stoppedBy).toBe('time')
    expect(byTime.states.length).toBeLessThan(4)
  })

  it('skips a state another page already showed', async () => {
    const d = fixtureDriver()
    const r = await walkStates(d, { path: '/settings', label: 'Settings', triggers: (await d.visit('/settings', []))!.triggers }, opts({ seen: new Set(['settings|root', 'settings|advanced']) }))
    expect(r.states.map((s) => s.label)).not.toContain('Settings › Advanced section')
  })
})

describe('example values for code routes with a parameter', () => {
  it('match a real address to its code route in any router spelling, never an address with no value', () => {
    expect(matchesRoutePattern('/(app)/reports/[id]', '/reports/3fa85f64')).toBe(true)
    expect(matchesRoutePattern('/team/:id', '/team/42?tab=members')).toBe(true)
    expect(matchesRoutePattern('/glot-it/words/[slug]', '/glot-it/words/hello')).toBe(true)
    expect(matchesRoutePattern('/reports/:id', '/reports/a/b')).toBe(false)
    expect(matchesRoutePattern('/reports/[id]', '/reports')).toBe(false)
    expect(matchesRoutePattern('/reports/[id]', '/reports/[id]')).toBe(false)
    expect(matchesRoutePattern('/reports', '/reports')).toBe(false)
    expect(isDynamicRoute('/files/*')).toBe(true)
    expect(isDynamicRoute('/settings/billing')).toBe(false)
  })
})

describe('the route queue', () => {
  it('loads redirect targets, then seeds, then examples, then links, one link per route', () => {
    const q = new RouteQueue()
    q.add('/a', 'seed')
    q.add('/b', 'seed')
    q.add('/about', 'link')
    q.add('/reports/1', 'link')
    expect(q.add('/reports/2', 'link')).toBe(false)
    q.add('/team/42', 'example')
    q.add('/landed', 'next')
    expect(q.paths()).toEqual(['/landed', '/a', '/b', '/team/42', '/about', '/reports/1'])
    expect(q.next()).toBe('/landed')
    expect(q.add('/landed', 'seed')).toBe(false)
    expect(q.keepOnly((p) => p === '/a')).toBe(4)
    expect(q.paths()).toEqual(['/a'])
  })
})

/**
 * A fixture app for the two phases: each route has panels (tabs) and maybe
 * the shell's account menu; `clock` moves one tick per load and per click.
 */
function appDriver(app: Record<string, { links?: string[]; panels?: number; shell?: boolean }>, clock?: { t: number }): { driver: RoutesFirstDriver; log: string[] } {
  const log: string[] = []
  const driver: RoutesFirstDriver = {
    async load(path) {
      log.push(`load ${path}`)
      if (clock) clock.t++
      const p = app[path]
      if (!p) return null
      const own = Array.from({ length: p.panels ?? 0 }, (_, j): TriggerCandidate => ({ selector: `${path}#p${j}`, label: `Panel ${j}`, role: 'tab', hint: 'aria', scope: 'main' }))
      const shell: TriggerCandidate[] = p.shell ? [{ selector: 'shell#account', label: 'Account menu', role: 'button', hint: 'aria', scope: 'shell' }] : []
      return { page: { path, label: path, triggers: [...shell, ...own] }, links: p.links ?? [] }
    },
    async visit(path, steps) {
      const last = steps[steps.length - 1]!
      log.push(`click ${path} ${last.selector}`)
      if (clock) clock.t++
      return { key: `${path}|${steps.map((s) => s.selector).join('>')}`, landed: path, kind: last.selector.startsWith('shell') ? 'menu' : 'tab', triggers: [] }
    },
  }
  return { driver, log }
}

const explore = (driver: RoutesFirstDriver, over: Partial<Parameters<typeof exploreRoutesThenPanels>[1]>) =>
  exploreRoutesThenPanels(driver, { seeds: [], maxStates: 100, maxDepth: 2, routesDeadline: Number.POSITIVE_INFINITY, deadline: Number.POSITIVE_INFINITY, maxLoads: 1000, seen: new Set(), clicked: new Set(), ...over })

describe('routes first, then panels', () => {
  const routes = (n: number, page: { links?: string[]; panels?: number; shell?: boolean }) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`/r${i}`, page]))

  it('loads every route before it clicks any panel, then spreads the panels over every page', async () => {
    const app = routes(30, { panels: 8, shell: true })
    const { driver, log } = appDriver(app)
    const r = await explore(driver, { seeds: Object.keys(app), maxStates: 70 })
    const kinds = log.map((l) => l.split(' ')[0])
    expect(kinds.filter((k) => k === 'load')).toHaveLength(30)
    expect(kinds.lastIndexOf('load')).toBeLessThan(kinds.indexOf('click'))
    expect(r.pages).toHaveLength(30)
    expect(r.states).toHaveLength(40)
    const perPage = new Map<string, number>()
    for (const s of r.states) perPage.set(s.path, (perPage.get(s.path) ?? 0) + 1)
    // 240 panels for 40 states: every page gets one, none more than two (not 8 on the first five pages).
    expect(perPage.size).toBe(30)
    expect(Math.max(...perPage.values())).toBe(2)
    expect(Math.min(...perPage.values())).toBe(1)
    // The pages first in line take the odd states.
    expect(perPage.get('/r0')).toBe(2)
    expect(perPage.get('/r29')).toBe(1)
    expect(r.notTried).toEqual([])
  })

  it("opens the app shell's menu once per run, not once per page", async () => {
    const app = routes(5, { panels: 1, shell: true })
    const { driver, log } = appDriver(app)
    const r = await explore(driver, { seeds: Object.keys(app) })
    expect(log.filter((l) => l.endsWith('shell#account'))).toHaveLength(1)
    expect(r.states.filter((s) => s.kind === 'tab')).toHaveLength(5)
    expect(r.states.filter((s) => s.kind === 'menu')).toHaveLength(1)
  })

  it('opens each code route with a parameter once, with an id from a link the app showed, and only one page per template', async () => {
    const a = '/reports/3fa85f64-5717-4562-b3fc-2c963f66afa6'
    const b = '/reports/9b2e7c1a-0000-4000-8000-000000000001'
    const { driver, log } = appDriver({
      '/': { links: ['/about', '/team/42', '/reports'] },
      '/reports': { links: ['/reports/new', a, b] },
      '/reports/new': {},
      '/about': {},
      '/team/42': {},
      [a]: {},
      [b]: {},
    })
    const examples: string[] = []
    const r = await explore(driver, {
      seeds: ['/', '/reports', '/reports/new'],
      statics: ['/reports/new'],
      patterns: ['/reports/[id]', '/team/:id', '/words/[slug]'],
      onExample: (pattern, path) => examples.push(`${pattern} ${path}`),
    })
    expect([...r.examples]).toEqual([
      ['/team/:id', '/team/42'],
      ['/reports/[id]', a],
    ])
    expect(examples).toEqual(['/team/:id /team/42', `/reports/[id] ${a}`])
    // Seeds first, then examples, then plain links; the second report is the same template, never loaded.
    expect(log.filter((l) => l.startsWith('load'))).toEqual(['load /', 'load /reports', 'load /reports/new', 'load /team/42', `load ${a}`, 'load /about'])
    // No link to a word: that route keeps no example (coverage says it needs one).
    expect(r.examples.has('/words/[slug]')).toBe(false)
  })

  it('stops the route pass at its share of the time, opens panels with the rest, and says why the rest was not tried', async () => {
    const clock = { t: 0 }
    const app = routes(20, { panels: 3 })
    const { driver } = appDriver(app, clock)
    const r = await explore(driver, { seeds: Object.keys(app), routesDeadline: 10, deadline: 15, now: () => clock.t })
    expect(r.pages.map((p) => p.path)).toEqual(Object.keys(app).slice(0, 10))
    expect(r.states.length).toBeGreaterThan(0)
    expect(r.stoppedBy).toBe('time')
    expect(r.notTried.map((x) => x.path)).toEqual(Object.keys(app).slice(10))
    expect(new Set(r.notTried.map((x) => x.reason))).toEqual(new Set(['The time box ran out before this route was loaded.']))
    // Panels went page by page within their time slices, not all on the first page.
    expect(new Set(r.states.map((s) => s.path)).size).toBe(r.states.length)
  })

  it('stops at the load cap with its own reason', async () => {
    const app = routes(6, {})
    const r = await explore(appDriver(app).driver, { seeds: Object.keys(app), maxLoads: 4 })
    expect(r.pages).toHaveLength(4)
    expect(r.notTried).toEqual([
      { path: '/r4', reason: "The run's page-load cap ran out before this route." },
      { path: '/r5', reason: "The run's page-load cap ran out before this route." },
    ])
  })

  it('keeps the most-linked pages when the state budget is short, and gives pages back what panels leave', async () => {
    const busy = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`/p${i}`, { panels: 5, links: ['/p9'] }]))
    const r = await explore(appDriver(busy).driver, { seeds: Object.keys(busy), maxStates: 10 })
    expect(r.pages[0]!.path).toBe('/p9')
    expect(r.pages).toHaveLength(6)
    expect(r.states).toHaveLength(4)
    expect(r.unkept).toHaveLength(4)
    const quiet = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`/p${i}`, {}]))
    const q = await explore(appDriver(quiet).driver, { seeds: Object.keys(quiet), maxStates: 10 })
    expect(q.pages).toHaveLength(10)
    expect(q.unkept).toEqual([])
  })

  it('loads pages a click led to after the panels, while time is left', async () => {
    const { driver, log } = appDriver({ '/': { panels: 1 }, '/help': {} })
    const moving: RoutesFirstDriver = { load: driver.load, visit: async (path, steps) => ({ ...(await driver.visit(path, steps))!, landed: '/help' }) }
    const r = await explore(moving, { seeds: ['/'] })
    expect(log).toEqual(['load /', 'click / /#p0', 'load /help'])
    expect(r.pages.map((p) => p.path)).toEqual(['/', '/help'])
  })
})

describe('coverage.json', () => {
  it('is capped, one plain line per label, and keeps a finalPath only when there is one', () => {
    const f = coverageFile({
      persona: { id: null, label: 'Alice\n(owner)' },
      budget: EXPLORE_LIMITS,
      stoppedBy: 'time',
      codeRoutes: ['/a', '/a', '/b/[id]'],
      sitemap: [],
      routes: [{ path: '/a', outcome: 'reached', origin: 'start', linked: true }, { path: '/old', outcome: 'redirected', origin: 'code', linked: false, finalPath: '/new' }],
      states: Array.from({ length: 700 }, (_, i) => ({ path: '/a', surfaceKey: null, label: `S ${i}`, kind: 'tab' as const, steps: ['x'] })),
    })
    expect(f.version).toBe(1)
    expect(f.persona?.label).toBe('Alice (owner)')
    expect(f.codeRoutes).toEqual(['/a', '/b/[id]'])
    expect(f.routes[0]).not.toHaveProperty('finalPath')
    expect(f.routes[1]!.finalPath).toBe('/new')
    expect(f.states).toHaveLength(600)
  })
})
