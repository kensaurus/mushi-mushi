// SPDX-License-Identifier: MIT
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { secondLoad } from './second-load.js'
import { captureFolder, capturePage, COMPARED_WAIT, FACTS_SCRIPT, readCaptures, runScorecard, scorecardRunId, type Scorer } from './scorecard.js'
import { mergeGrouping, UX_DIMENSIONS, type UxPageFacts, type UxPageScore } from './scorecard-rubric.js'

const dirs: string[] = []
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

function facts(key: string, label: string, text: string): UxPageFacts {
  return { key, path: key, label, title: `${label} — App`, headings: [label], text, controls: [], settleMs: 1200, axe: { critical: 0, serious: 0, rules: [] }, overflowX: false, consoleErrors: 0, cls: 0, viewport: { width: 1440, height: 900 } }
}

function capturesDir(pages: UxPageFacts[]): string {
  const dir = mkdtempSync(join(tmpdir(), 'scorecard-'))
  dirs.push(dir)
  for (const f of pages) {
    const folder = join(dir, 'pages', captureFolder(f.key))
    mkdirSync(folder, { recursive: true })
    writeFileSync(join(folder, 'facts.json'), JSON.stringify(f))
    writeFileSync(join(folder, 'settled.png'), Buffer.from([]))
  }
  return dir
}

/** A scorer that answers from a table, the way a model would, through the real parser. */
function fakeScorer(answers: Record<string, { overall: number; issues: UxPageScore['issues'] }>): Scorer {
  return {
    name: 'fake',
    async score(f) {
      const a = answers[f.key]
      if (!a) return { error: 'no answer' }
      const scores = Object.fromEntries(UX_DIMENSIONS.map((d) => [d, a.overall])) as UxPageScore['scores']
      return { score: { key: f.key, page: f.label, scores, why: {}, capped: {}, overall: a.overall, issues: a.issues, claims: [], promptVersion: 'test' } }
    },
    async group(pages, base, prior) {
      return { causes: mergeGrouping(pages, base, { causes: [] }, prior) }
    },
  }
}

const banner = (title: string) => ({
  dimension: 'truthfulness' as const,
  severity: 'medium' as const,
  title,
  problem: 'The one-app banner shows on a page about the whole team',
  evidence: 'This page shows one app at a time',
  fix: 'Mark team pages as not app-scoped in the scope registry',
  cause: 'project scope registry',
  confidence: 0.8,
  evidenceSeen: true,
})

describe('the UX scorecard run', () => {
  it('a run id matches the console format', () => {
    expect(scorecardRunId(new Date('2026-11-21T10:05:09Z'), () => 0)).toBe('20261121-100509-aaaa')
    expect(scorecardRunId(new Date())).toMatch(/^[0-9]{8}-[0-9]{6}-[a-z0-9]{4}$/)
  })

  it('a page key becomes a folder name', () => {
    expect(captureFolder('/team?view=sso')).toBe('team-view-sso')
    expect(captureFolder('/')).toBe('root')
  })

  it('reads captures from disk and keeps each page view as its own key', () => {
    const dir = capturesDir([{ ...facts('/team?view=sso&project=1', 'Single sign-on', 'x'), key: '/team?project=1&view=sso' }])
    expect(readCaptures(dir).map((c) => c.facts.key)).toEqual(['/team?view=sso'])
    expect(readCaptures(join(dir, 'missing'))).toEqual([])
  })

  it('scores captures without a browser, groups the shared cause and writes the scorecard', async () => {
    const dir = capturesDir([
      facts('/team?view=billing', 'Billing', 'This page shows one app at a time: lets-talk. Team plan covers every app.'),
      facts('/feedback', 'Help & support', 'This page shows one app at a time: lets-talk. Contact us.'),
      facts('/queue', 'Processing jobs', 'Oldest pending job is 34865m old'),
    ])
    const result = await runScorecard({
      url: 'https://example.com/admin/',
      app: 'Example',
      fromCaptures: dir,
      runId: '20261121-100000-test',
      scorer: fakeScorer({
        '/team?view=billing': { overall: 6, issues: [banner('Scope bar on billing')] },
        '/feedback': { overall: 6, issues: [banner('One-app bar on help')] },
      }),
    })
    expect(result.pages.filter((p) => p.score).map((p) => p.facts.key).sort()).toEqual(['/feedback', '/team?view=billing'])
    expect(result.pages.find((p) => p.facts.key === '/queue')?.error).toBe('Not scored: no answer')
    const shared = result.causes.find((c) => c.kind === 'shared')
    expect(shared?.pages.map((p) => p.key).sort()).toEqual(['/feedback', '/team?view=billing'])
    expect(existsSync(join(dir, 'scorecard.md'))).toBe(true)
    expect(readFileSync(join(dir, 'scorecard.md'), 'utf8')).toContain('### 6 · Billing (`/team?view=billing`)')
    expect(JSON.parse(readFileSync(join(dir, 'scorecard.json'), 'utf8')).scoredBy).toBe('fake')
  })

  it('the in-page facts script is one expression any driver can evaluate', () => {
    expect(FACTS_SCRIPT.startsWith('(() => {')).toBe(true)
    expect(FACTS_SCRIPT.trim().endsWith('})()')).toBe(true)
    expect(() => new Function(`return ${FACTS_SCRIPT.replace(/\(\)\s*$/, '')}`)).not.toThrow()
  })
})

describe('a server-scored run keeps its screenshots', () => {
  it('the server scorer remembers what it uploaded, and the final sync sends those names, not []', async () => {
    const { serverScorer, syncScorecard } = await import('./scorecard.js')
    const { topCauses } = await import('./scorecard-rubric.js')
    const dir = capturesDir([facts('/queue', 'Processing jobs', 'Oldest pending job is 2400m old')])
    writeFileSync(join(dir, 'pages', 'queue', 'early.png'), Buffer.from([1]))
    const calls: Array<{ url: string; method: string; body: string }> = []
    const realFetch = globalThis.fetch
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      calls.push({ url, method, body: typeof init?.body === 'string' ? init.body : '' })
      const json = (data: unknown) => new Response(JSON.stringify({ ok: true, data }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (url.endsWith('/uploads')) {
        const names = (JSON.parse(String(init?.body)) as { names: string[] }).names
        return json({ uploads: names.map((name) => ({ name, signedUrl: `https://storage.test/${name}` })) })
      }
      if (url.startsWith('https://storage.test/')) return new Response('', { status: 200 })
      if (url.endsWith('/score')) {
        const scores = Object.fromEntries(UX_DIMENSIONS.map((d) => [d, 5])) as UxPageScore['scores']
        return json({ score: { key: '/queue', page: 'x', scores, why: {}, capped: {}, overall: 5, issues: [], claims: [], promptVersion: 'test' } })
      }
      return json({ id: 'run' })
    }) as typeof fetch
    try {
      const cfg = { apiKey: 'k', projectId: 'p', endpoint: 'https://api.test', mode: 'local' as const }
      const scorer = serverScorer(cfg, '20261121-130357-tfwt')
      const f = readCaptures(dir)[0]
      const s = await scorer.score(f.facts, f.folder, { app: 'Mushi', otherPages: [] })
      expect(s.score?.overall).toBe(5)
      expect(scorer.uploaded?.get('/queue')).toEqual(['queue/early.png', 'queue/settled.png'])
      await syncScorecard(cfg, {
        runId: '20261121-130357-tfwt',
        url: 'https://mushi.kensaur.us/',
        viewport: { width: 1440, height: 900 },
        scoredBy: 'server',
        startedAt: '2026-11-21T13:03:57Z',
        finished: true,
        pages: [{ facts: f.facts, folder: f.folder, score: s.score }],
        causes: topCauses([]),
        uploaded: scorer.uploaded,
      })
      const put = calls.find((c) => c.method === 'PUT' && c.url.startsWith('https://api.test'))!
      expect((JSON.parse(put.body) as { pages: Array<{ shots: string[] }> }).pages[0].shots).toEqual(['queue/early.png', 'queue/settled.png'])
    } finally {
      globalThis.fetch = realFetch
    }
  })
})


// 2026-12-23: a hidden button that stayed aria-busy kept a whole app from ever settling.
describe('FACTS_SCRIPT busy', () => {
  const box = (width: number, inside: unknown[] = [], control: unknown = null) => ({ getBoundingClientRect: () => ({ width, height: width }), querySelectorAll: () => inside, closest: () => control })
  type Read = { busy: boolean; loadingMark: boolean }
  const busyWith = (ariaBusy: unknown[], text = 'Words', animations: Array<[string, unknown]> = [], pulses: unknown[] = []) => read(ariaBusy, text, animations, pulses).busy
  const read = (ariaBusy: unknown[], text: string, animations: Array<[string, unknown]>, pulses: unknown[]): Read => {
    const g = globalThis as Record<string, unknown>
    const saved = { document: g.document, getComputedStyle: g.getComputedStyle, NodeFilter: g.NodeFilter, innerWidth: g.innerWidth, innerHeight: g.innerHeight }
    g.innerWidth = 1280
    g.innerHeight = 800
    g.NodeFilter = { SHOW_TEXT: 4 }
    g.getComputedStyle = () => ({ visibility: 'visible', display: 'block' })
    const main = { innerText: text, querySelectorAll: () => [], contains: () => true }
    g.document = {
      title: 't',
      querySelector: (q: string) => (q.startsWith('main') ? main : q.includes('aria-busy') ? (ariaBusy[0] ?? null) : null),
      querySelectorAll: (q: string) => (q.includes('aria-busy') ? ariaBusy : q === '.animate-pulse' ? pulses : []),
      documentElement: { scrollWidth: 100, clientWidth: 100 },
      createTreeWalker: () => ({ currentNode: null, nextNode: () => false }),
      getAnimations: () => animations.map(([animationName, target]) => ({ animationName, effect: { target } })),
    }
    try {
      return (0, eval)(FACTS_SCRIPT) as Read
    } finally {
      Object.assign(g, saved)
    }
  }
  it('waits for a visible busy element, and for one whose content alone has a size', () => {
    expect(busyWith([box(40)])).toBe(true)
    expect(busyWith([box(0, [box(40)])])).toBe(true)
    expect(busyWith([], 'Loading lists...')).toBe(true)
  })
  it('does not wait for a hidden one', () => {
    expect(busyWith([box(0, [box(0)])])).toBe(false)
    expect(busyWith([box(0), box(40)])).toBe(true)
  })
  it('waits for a visible placeholder that only its animation names, and for no other animation', () => {
    expect(busyWith([], '', [['skeleton-wave', box(300)]])).toBe(true)
    expect(busyWith([], '', [['skeleton-wave', box(0)]])).toBe(false)
    expect(busyWith([], 'Words', [['cloud-drift', box(300)]])).toBe(false)
    // A shine on a button with words is decoration; one on an empty button-sized box is a placeholder.
    expect(busyWith([], 'Words', [['shimmer', box(120, [], { innerText: 'Get started' })]])).toBe(false)
    expect(busyWith([], '', [['shimmer', box(120, [], { innerText: ' ' })]])).toBe(true)
  })
  it('a dot is no placeholder, and only a real mark says that the page still loads', () => {
    // A small "live" dot pulses for ever on a finished page.
    expect(read([], 'Words', [], [box(8)])).toEqual(expect.objectContaining({ busy: false, loadingMark: false }))
    expect(read([], 'Words', [['skeleton-wave', box(10)]], [])).toEqual(expect.objectContaining({ busy: false, loadingMark: false }))
    // A pulse that is small on the screen, or words alone: worth a wait, no proof.
    expect(read([], 'Words', [], [box(40)])).toEqual(expect.objectContaining({ busy: true, loadingMark: false }))
    expect(read([], 'Reading lists…', [], [])).toEqual(expect.objectContaining({ busy: true, loadingMark: false }))
    expect(read([], 'Words', [], [box(300)])).toEqual(expect.objectContaining({ busy: true, loadingMark: true }))
    expect(read([], '', [['skeleton-wave', box(300)]], [])).toEqual(expect.objectContaining({ busy: true, loadingMark: true }))
    expect(read([box(40)], 'Words', [], [])).toEqual(expect.objectContaining({ busy: true, loadingMark: true }))
  })
})

// Console review 2026-12-18: how the words look, measured on every captured page.
describe('FACTS_SCRIPT look', () => {
  it('counts each visible text element once: under 14 px, and in a red ink (oklch or rgb)', () => {
    const els = [
      { text: 'Body', fontSize: '14px', color: 'oklch(0.24 0.02 262)' },
      { text: 'Caveat', fontSize: '12px', color: 'oklch(0.4 0.01 262)' },
      { text: 'High risk', fontSize: '14px', color: 'oklch(0.48 0.19 25)' },
      { text: 'Broke', fontSize: '12px', color: 'rgb(200, 40, 40)' },
    ].map((e) => ({ ...e, parentElement: null as unknown }))
    const nodes = els.map((e) => {
      const el = { getBoundingClientRect: () => ({ width: 10, height: 10 }), _style: e, getAttribute: () => null, innerText: e.text }
      return { nodeValue: e.text, parentElement: el }
    })
    let i = -1
    const main = { innerText: els.map((e) => e.text).join(' '), querySelectorAll: () => [], contains: () => true }
    const g = globalThis as Record<string, unknown>
    const saved = { document: g.document, getComputedStyle: g.getComputedStyle, NodeFilter: g.NodeFilter }
    g.NodeFilter = { SHOW_TEXT: 4 }
    g.getComputedStyle = (el: { _style?: { fontSize: string; color: string } }) => ({ visibility: 'visible', display: 'block', fontSize: el._style?.fontSize ?? '14px', color: el._style?.color ?? 'rgb(0,0,0)' })
    g.document = {
      title: 't',
      querySelector: (q: string) => (q.startsWith('main') ? main : null),
      querySelectorAll: () => [],
      documentElement: { scrollWidth: 100, clientWidth: 100 },
      createTreeWalker: () => ({ get currentNode() { return nodes[i] }, nextNode: () => ++i < nodes.length }),
    }
    try {
      const out = (0, eval)(FACTS_SCRIPT) as { look: { textNodes: number; smallText: number; red: number } }
      expect(out.look).toEqual({ textNodes: 4, smallText: 0.5, red: 0.5 })
    } finally {
      Object.assign(g, saved)
    }
  })
})

// 2026-12-23: a page without a backend said "You're offline" for up to 4.3 s before its sign-in form.
describe('how long a page must hold still before its picture', () => {
  /** A page whose words change at the given moments; the clock moves only while the capture waits. */
  const pictured = async (stages: Array<[from: number, text: string]>, wait?: { quietMs: number; maxMs: number }, busy: false | 'words' | 'mark' = false) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      let t = 0
      vi.setSystemTime(0)
      const page = {
        on: () => {},
        setViewportSize: async () => {},
        goto: async () => ({}),
        waitForTimeout: async (ms: number) => void vi.setSystemTime((t += ms)),
        waitForLoadState: async () => {},
        screenshot: async () => Buffer.from([1]),
        evaluate: async () => {
          const text = stages.filter(([from]) => from <= t).at(-1)![1]
          return { title: 'Me', breadcrumb: '', headings: [], text, controls: [], overflowX: false, busy: !!busy, loadingMark: busy === 'mark', sig: text }
        },
        url: () => 'https://app.test/account',
        locator: () => ({ count: async () => 0 }),
      } as unknown as Parameters<typeof capturePage>[0]
      const { facts } = await capturePage(page, { baseUrl: 'https://app.test', path: '/account', viewport: { width: 1280, height: 800 }, axe: false, ...(wait ? { wait } : {}) })
      return { text: facts.text, settleMs: facts.settleMs!, stillLoading: facts.stillLoading }
    } finally {
      vi.useRealTimers()
    }
  }
  const slow: Array<[number, string]> = [[0, ''], [5000, 'You are offline'], [9300, 'Sign in']]

  it('a compared capture waits past a stage of 4.3 s, any other keeps the short wait', async () => {
    const compared = await pictured(slow, COMPARED_WAIT)
    expect(compared.text).toBe('Sign in')
    // The settle time is the last change, not the end of the calm: the page still counts as settled.
    expect(compared.settleMs).toBeGreaterThanOrEqual(9300)
    expect(compared.settleMs).toBeLessThan(10_000)
    expect((await pictured([[0, ''], [1500, 'You are offline'], [5800, 'Sign in']])).text).toBe('You are offline')
  })

  it('a page that never holds still is pictured at the limit and counts as not settled', async () => {
    const ticking = Array.from({ length: 60 }, (_, i): [number, string] => [i * 1000, `Tick ${i}`])
    const out = await pictured(ticking, COMPARED_WAIT)
    expect(out.settleMs).toBeGreaterThanOrEqual(COMPARED_WAIT.maxMs)
    // It changes, but nothing on it says that it loads.
    expect(out.stillLoading).toBeUndefined()
  })

  it('a page that stays in its placeholder says so', async () => {
    expect(await pictured([[0, '']], COMPARED_WAIT, 'mark')).toMatchObject({ stillLoading: true })
    // Only words that read as loading: a wait without an end, but no proof of a hang.
    expect((await pictured([[0, 'Reading lists…']], COMPARED_WAIT, 'words')).stillLoading).toBeUndefined()
    expect((await pictured([[0, 'Sign in']], COMPARED_WAIT)).stillLoading).toBeUndefined()
  })
})

describe('capturePage keeps a status that says the page did not open', () => {
  const status = async (code: number | null) => {
    const page = {
      on: () => {},
      setViewportSize: async () => {},
      goto: async () => (code === null ? null : { status: () => code }),
      waitForTimeout: async () => {},
      screenshot: async () => Buffer.from([1]),
      evaluate: async () => ({ title: 'x', breadcrumb: '', headings: [], text: 'x', controls: [], overflowX: false, busy: false, sig: 's' }),
      url: () => 'https://app.test/x',
      locator: () => ({ count: async () => 0 }),
    } as unknown as Parameters<typeof capturePage>[0]
    const { facts } = await capturePage(page, { baseUrl: 'https://app.test', path: '/x', viewport: { width: 1280, height: 800 }, axe: false, wait: { quietMs: 0, maxMs: 1000 } })
    return [facts.httpStatus, (secondLoad(facts) as { httpStatus?: number }).httpStatus]
  }
  it('on both loads, and nothing for a page that opened', async () => {
    expect(await status(404)).toEqual([404, 404])
    expect(await status(200)).toEqual([undefined, undefined])
    expect(await status(null)).toEqual([undefined, undefined])
  })
})

// ADR 0067 amendment 2026-12-22: only a page opened without an account is a public page.
describe('capturePage says when a page is public', () => {
  /** As much of a Playwright page as one capture touches. */
  const fakePage = (landed: string, passwordFields = 0) =>
    ({
      on: () => {},
      setViewportSize: async () => {},
      goto: async () => null,
      waitForTimeout: async () => {},
      waitForLoadState: async () => {},
      screenshot: async () => Buffer.from([1]),
      evaluate: async () => ({ title: 'Pricing', breadcrumb: '', headings: ['Pricing'], text: 'Plans', controls: [], overflowX: false, busy: false, sig: 's' }),
      url: () => landed,
      locator: () => ({ count: async () => passwordFields }),
    }) as unknown as Parameters<typeof capturePage>[0]
  const take = async (page: ReturnType<typeof fakePage>, signedOut?: boolean) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      let t = 0
      ;(page as unknown as { waitForTimeout: () => Promise<void> }).waitForTimeout = async () => void vi.setSystemTime((t += 700))
      vi.setSystemTime(0)
      return (await capturePage(page, { baseUrl: 'https://app.test', path: '/pricing', viewport: { width: 1440, height: 900 }, axe: false, signedOut })).facts.publicPage
    } finally {
      vi.useRealTimers()
    }
  }
  it('opened without an account and still showing the page: public', async () => {
    expect(await take(fakePage('https://app.test/pricing'), true)).toBe(true)
  })
  it('signed in, sent to a sign-in address, or showing a password field: not public', async () => {
    expect(await take(fakePage('https://app.test/pricing'))).toBeUndefined()
    expect(await take(fakePage('https://app.test/login'), true)).toBeUndefined()
    expect(await take(fakePage('https://app.test/pricing', 1), true)).toBeUndefined()
  })
})
