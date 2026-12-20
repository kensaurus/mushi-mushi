/**
 * @vitest-environment jsdom
 */

/**
 * One fact, one place (owner's console audit, 2026-12-16; promise N4). Every page that shows a
 * registered fact (lib/facts.ts) is rendered from ONE fixture, the server's answers for one app on
 * one day, and each fact must read the same everywhere it appears:
 *   - every element tagged with a fact id carries the same value;
 *   - its visible text is that value in the fact's one wording;
 *   - the fact shows on every page the registry says it does.
 *
 * The fixture is built so the old code paths disagreed: the unread high-risk held fixes take 520
 * minutes at their lower bounds (each fix's own reading time), while 17 × 10 minutes is 170. Home
 * said "≥2.5 h" and Sign-offs "at least 8½ hours" for the same fixes.
 */

import { act, createElement, type ReactElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HeldCounts } from './heldCounts'
import type { HeldFixesData, HeldFixRow } from './heldFixes'
import type { PromiseHealthData, PromiseHealthMetric, PromiseHealthRow } from './promiseHealth'
import type { FixSupervision } from '../components/fixes/FixSupervisionStrip'

const P = '22222222-2222-4222-8222-222222222222'
const page = vi.hoisted(() => ({ data: null as unknown }))

vi.mock('./usePageData', () => ({
  usePageData: (path: string | null) => ({ data: path?.endsWith('/sample') ? null : page.data, loading: false, error: null, isValidating: false, lastFetchedAt: null, reload: vi.fn() }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => P }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
vi.mock('./supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: null })) }))

import { FACTS, factWords, type FactId } from './facts'
import { heldShipsGate } from './homeOwnerGates'
import { SignOffHero } from '../components/home/SignOffHero'
import { PromiseTilesView } from '../components/home/PromiseTiles'
import { NeedsYouCard } from '../components/home/NeedsYouCard'
import { FixesHeldPage } from '../pages/FixesHeldPage'
import { PromisesTable } from '../pages/PromisesPage'
import { AttentionBudgetDrawer } from '../components/promises/AttentionBudgetDrawer'
import { PromiseHealthView } from '../components/judge/PromiseHealthSection'
import { FixSupervisionStrip } from '../components/fixes/FixSupervisionStrip'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = Date.parse('2026-12-16T12:00:00Z')
const daysAgo = (d: number) => new Date(NOW - d * 86_400_000).toISOString()

// ── The one fixture: what the server answered for this app today ────────────────────────────────

/** GET …/held-fixes?view=counts and the list's counts. 18 unread high risk, 17 lead, 1 baseline only. */
const counts: HeldCounts = {
  shipped: 61,
  unreviewed: 61,
  high: 18,
  highUnreviewed: 18,
  riskUnknown: 1,
  riskUnknownUnreviewed: 1,
  leadUnreviewed: 17,
  acknowledged: 0,
  // 17 known high risk at "about 30 minutes" or more (30 each) + 1 with no file list (the 10-minute floor).
  highUnreadLeastMinutes: 520,
}

const heldRow = (n: number, over: Partial<HeldFixRow> = {}): HeldFixRow => ({
  attemptId: `6000000e-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
  reportId: `4000000e-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`,
  reportTitle: `Held fix ${n}`,
  prNumber: 1400 + n,
  prUrl: null,
  diffUrl: null,
  batchPrNumber: 1500,
  batchPrUrl: null,
  shippedAt: daysAgo(3),
  verdict: 'hold',
  reviewSummary: null,
  high: true,
  areas: ['server functions'],
  highFiles: ['supabase/functions/api/index.ts'],
  person: null,
  decidedAt: null,
  note: null,
  cameBack: false,
  pending: false,
  readBucket: 'gt30',
  readBasis: 'contract',
  ...over,
})
const held: HeldFixesData = { projectId: P, days: 30, rows: [heldRow(1), heldRow(2, { readBucket: 'le30' }), heldRow(3, { high: false, areas: [], highFiles: [], readBucket: 'le2' })], counts }

const metric = (over: Partial<PromiseHealthMetric>): PromiseHealthMetric => ({
  id: 'decisions_by_person',
  computed: true,
  planned: false,
  unit: 'share',
  value: 0,
  of: 20,
  windowDays: 30,
  lastAt: daysAgo(1),
  producedLately: true,
  state: 'ok',
  population: 'all_activity',
  ...over,
})
const promiseRow = (promise: PromiseHealthRow['promise'], metrics: PromiseHealthMetric[]): PromiseHealthRow => ({ promise, state: 'ok', measured: metrics.length, total: metrics.length, metrics })

/** GET …/promise-health: N6's held-fix number is 61 of the 75 fixes shipped; the owner's debt is 580 minutes. */
const promises: PromiseHealthData = {
  projectId: P,
  generatedAt: daysAgo(0),
  freshDays: 7,
  audience: 'users',
  // 520 from the held fixes that shipped (the Sign-offs sum) + 2 open held PRs (60): not the 520 alone.
  attention: { gateOn: true, budgetMinutes: 120, week: { budgetMinutes: 120, backlogShare: 0.5, forNewMinutes: 60, usedMinutes: 20, leftMinutes: 40, started: 2 }, debt: { minutes: 580, heldShippedMinutes: 520, openHeldMinutes: 60, openHeld: 2, apps: 1 }, waiting: 3, record: { likely: true, basis: '21 of the last 30 reviewed fixes needed a person', needed: 21, of: 30 }, canSet: true },
  promises: [
    promiseRow('N6', [
      metric({ id: 'decisions_by_person' }),
      metric({ id: 'held_shipped_without_person', unit: 'count', value: 61, of: 75, state: 'needs_you' }),
    ]),
  ],
}

/** GET /v1/admin/fixes/queue `supervision`: every fix shipped in 30 days. */
const supervision: FixSupervision = {
  days: 30,
  shipped: 75,
  noDecision: 68,
  shippedUnread: 75,
  byKind: { person: 0, agent: 0, fold_agent: 4, mushi_policy: 3, external: 7 },
  consoleUnverified: 2,
  regressed: 1,
}

// ── Pages ─────────────────────────────────────────────────────────────────────────────────────

const PAGES: Record<string, () => ReactElement> = {
  home: () =>
    createElement(
      'div',
      null,
      createElement(SignOffHero, { state: { kind: 'ready', counts }, projectId: P }),
      createElement(NeedsYouCard, { section: { status: 'ok', data: [], connect: null, error: null }, gates: [heldShipsGate({ counts }, P)!] }),
      createElement(PromiseTilesView, { data: promises, now: NOW }),
    ),
  signoffs: () => createElement(FixesHeldPage),
  promises: () =>
    createElement(
      'div',
      null,
      createElement(PromisesTable, { data: promises, now: NOW }),
      createElement(AttentionBudgetDrawer, { projectId: P, attention: promises.attention!, onSaved: () => {} }),
    ),
  judge: () => createElement(PromiseHealthView, { data: promises, now: NOW }),
  fixes: () => createElement(FixSupervisionStrip, { data: supervision }),
}

/** Where each fact must show. A fact shown on one page only still says which. */
const SHOWN_ON: Readonly<Record<FactId, readonly string[]>> = {
  'held.read_least_minutes': ['home', 'signoffs'],
  'held.shipped_past_hold_30d': ['signoffs'],
  'held.not_read_since_ship_30d': ['home', 'signoffs'],
  // Home's N6 tile leads with the debt (which counts these held fixes) and keeps verified decisions.
  'held.shipped_unsigned_30d': ['promises', 'judge'],
  'fixes.shipped_no_decision_30d': ['fixes'],
  'fixes.shipped_before_read_30d': ['fixes'],
  'supervision.debt_minutes': ['home', 'promises', 'judge'],
  'supervision.week_minutes': ['home', 'promises'],
}

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  page.data = held
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

interface Seen {
  page: string
  id: FactId
  value: string
  text: string
}

async function collect(): Promise<Seen[]> {
  const seen: Seen[] = []
  for (const [name, el] of Object.entries(PAGES)) {
    await act(async () => {
      root.render(createElement(MemoryRouter, null, el()))
    })
    // Promises keeps each promise's other numbers behind its toggle (ADR 0147): they are on the page, opened.
    for (const b of Array.from(container.querySelectorAll<HTMLButtonElement>('[data-testid="promises-show-more"]'))) await act(async () => b.click())
    for (const node of Array.from(container.querySelectorAll<HTMLElement>('[data-fact]'))) {
      seen.push({ page: name, id: node.dataset.fact as FactId, value: node.dataset.factValue ?? '', text: node.textContent ?? '' })
    }
  }
  return seen
}

const parse = (v: string) => {
  const [value, of] = v.split('/')
  return { value: Number(value), ...(of === undefined ? {} : { of: Number(of) }) }
}

describe('one fact, one place (review 2026-12-16)', () => {
  it('each fact reads the same value, in its one wording, on every page that shows it', async () => {
    const seen = await collect()
    for (const id of Object.keys(FACTS) as FactId[]) {
      const mine = seen.filter((s) => s.id === id)
      // Shown where the registry says, and nowhere unknown.
      expect([...new Set(mine.map((s) => s.page))].sort(), id).toEqual([...SHOWN_ON[id]].sort())
      const values = [...new Set(mine.map((s) => s.value))]
      expect(values, `${id} reads ${values.join(' and ')}`).toHaveLength(1)
      expect(values[0], id).not.toBe('unknown')
      const words = factWords(id, parse(values[0]!))
      for (const s of mine) expect(s.text, `${id} on ${s.page}`).toContain(words)
    }
  })

  it('the reading time is the sum of each fix\'s own time, never the count times 10 minutes', async () => {
    const seen = await collect()
    const time = seen.filter((s) => s.id === 'held.read_least_minutes')
    expect(time.map((s) => s.value)).toEqual(['520', '520'])
    for (const s of time) {
      expect(s.text).toContain('at least 8½ hours')
      expect(s.text).not.toMatch(/2\.5 h|2½/)
    }
  })

  it('no two facts share a name, and the names say whose fixes they count', () => {
    const names = Object.values(FACTS).map((f) => f.name)
    expect(new Set(names).size).toBe(names.length)
    expect(FACTS['held.shipped_unsigned_30d'].name).toMatch(/held only/)
    expect(FACTS['fixes.shipped_no_decision_30d'].name).toMatch(/all fixes/)
    expect(FACTS['fixes.shipped_before_read_30d'].name).toMatch(/before/)
    expect(FACTS['held.not_read_since_ship_30d'].name).toMatch(/since shipping/)
  })
})

// ── Reading size (lead's ruling on the owner's console audit, 2026-12-16) ──────────────────────
// A sentence a person must read is body text, text-sm (ADR 0078). jsdom has no layout, so the size
// is the nearest size class: text-2xs / text-[≤13px] is small (text-xs is 14 px since ADR 0147); none is the page's body.
// The same exclusions as scripts/page-layout/sentences.mjs (check:page-layout C9), which measures
// the built console in a browser.
const SMALL_SIZE = /(?:^|\s)(?:text-2xs|text-3xs|text-\[(?:1[0-3]|[0-9])(?:\.\d+)?px\])(?:\s|$)/
const ANY_SIZE = /(?:^|\s)text-(?:3xs|2xs|xs|sm|base|lg|xl|2xl|3xl|\[\d+(?:\.\d+)?px\])(?:\s|$)/
const SKIP = '[data-meta], label, th, dt, caption, legend, button, [role="button"], [role="tab"], select, option, input, textarea, code, pre, kbd, [hidden], [aria-hidden="true"], .sr-only'
const INLINE_TAGS = new Set(['A', 'ABBR', 'B', 'BDI', 'CODE', 'EM', 'I', 'KBD', 'MARK', 'Q', 'S', 'SMALL', 'SPAN', 'STRONG', 'SUB', 'SUP', 'TIME', 'U', 'VAR'])

function smallSentencesIn(rootEl: HTMLElement): string[] {
  const groups = new Map<Element, number>()
  const walker = document.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT)
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const p = n.parentElement
    if (!p || p.closest(SKIP)) continue
    // A closed explanation (HelpNote's <details>) is read on request, not on the page.
    if (p.closest('details:not([open])') && !p.closest('summary')) continue
    const words = (n.nodeValue ?? '').split(/\s+/).filter((w) => /\p{L}/u.test(w)).length
    if (!words) continue
    let sized: Element | null = p
    while (sized && sized !== rootEl && !ANY_SIZE.test(sized.getAttribute('class') ?? '')) sized = sized.parentElement
    if (!sized || !SMALL_SIZE.test(sized.getAttribute('class') ?? '')) continue
    let block: Element = p
    while (block !== rootEl && INLINE_TAGS.has(block.tagName) && block.parentElement) block = block.parentElement
    groups.set(block, (groups.get(block) ?? 0) + words)
  }
  return [...groups].filter(([, w]) => w >= 7).map(([b]) => (b.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 80))
}

describe('a sentence a person must read is body text (check:page-layout C9)', () => {
  for (const name of ['home', 'promises'] as const) {
    it(`${name}: no 7-word sentence under 14 px; scope lines say data-meta`, async () => {
      await act(async () => {
        root.render(createElement(MemoryRouter, null, PAGES[name]!()))
      })
      expect(smallSentencesIn(container)).toEqual([])
    })
  }
})
