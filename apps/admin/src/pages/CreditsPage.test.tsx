/**
 * @vitest-environment jsdom
 *
 * /credits ("Spend credits"): each Cursor key's spend-down as a switch, the
 * model it runs on, review follow-ups with their models, the Firecrawl
 * balance and what the site watches use before it resets, and a site watch
 * switch per app.
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SpendDownKeyStatus } from '../components/settings/spendDown'

const state = vi.hoisted(() => ({
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  watches: {} as Record<string, unknown>,
  audits: {} as Record<string, unknown>,
  ranks: {} as Record<string, unknown>,
  unread: {} as Record<string, string[]>,
  workerFlags: [] as unknown[],
  skillRuns: {
    skills: [
      { slug: 'audit-accessibility', label: 'Accessibility (WCAG 2.2 AA)', measure: 'axe-core violations on each page in scope', inCatalog: true },
      { slug: 'audit-responsive', label: 'Layouts at every width', measure: 'horizontal scroll at 360 px', inCatalog: true },
    ],
    runs: [
      { id: 'run1', project_id: 'p2', skill_slug: 'audit-accessibility', scope: 'the booking flow', rounds_max: 3, round: 2, auto_merge: true, status: 'active', stop_reason: null, current_report_id: 'rep2', history: [{ round: 1, reportId: 'rep1', outcome: 'merged', prUrl: 'https://github.com/o/r/pull/9' }], created_at: '2026-10-23T09:00:00Z', updated_at: '2026-10-23T10:00:00Z' },
    ],
  } as unknown,
  lanes: null as unknown,
  whoFixes: null as unknown,
}))

const WORKER_LANES = {
  generatedAt: '2026-10-23T02:00:00Z',
  projects: [{ id: 'p2', name: 'tsumagoi' }],
  hosts: [{ id: 'h1', hostname: 'alienware', platform: 'wsl2', version: null, online: true, lastHeartbeatAt: '2026-10-23T01:59:00Z', status: {}, guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 }, revoked: false, mine: true }],
  lanes: [
    { id: 'l1', hostId: 'h1', projectId: 'p2', projectName: 'tsumagoi', name: 'tsumagoi', config: { paused: false, concurrency: 1, model: 'claude-opus-5-5-medium', mode: 'fix', stop_at: null, drain: false, prune_own: false }, status: {}, lastSeenAt: '2026-10-23T01:59:00Z', active: [], queue: [], recent: [], counts7d: { runs: 0, prs: 0, noChange: 0, timeouts: 0, errors: 0, infra: 0 } },
  ],
}

const KEY: SpendDownKeyStatus = {
  id: 'k1',
  label: 'hirose',
  keyHint: 'crsr_e76…c203',
  scope: 'project',
  status: 'active',
  enabled: false,
  creditsExpireAt: '2026-10-28T23:59:00Z',
  model: null,
  dailyLimit: 30,
  windowDays: 14,
  state: 'off',
  startsAt: null,
  dispatchedToday: 0,
  remainingToday: 0,
  projects: [{ id: 'p1', name: 'mushi-mushi' }],
  lastRunAt: null,
  lastSummary: null,
}

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, opts: { method?: string; body?: string } = {}) => {
    const method = opts.method ?? 'GET'
    const body = opts.body ? JSON.parse(opts.body) : null
    state.calls.push({ path, method, body })
    if (method === 'GET' && path.startsWith('/v1/admin/firecrawl/apps')) {
      const only = new URLSearchParams(path.split('?')[1]).get('project_id')
      const ids = only ? [only] : ['p1', 'p2', 'p3']
      return {
        ok: true,
        data: {
          apps: ids.map((pid) => {
            const audit = state.audits[pid] as { audit: unknown; findings: unknown[] } | undefined
            const ranks = state.ranks[pid] as { keywords: unknown[]; target: string | null } | undefined
            return {
              projectId: pid,
              ...(state.watches[pid] as object),
              audit: audit?.audit ?? null,
              auditFindings: audit?.findings.length ?? 0,
              ranks: ranks?.keywords ?? [],
              rankTarget: ranks?.target ?? null,
              failed: state.unread[pid] ?? [],
            }
          }),
        },
      }
    }
    if (method === 'PUT' && path.endsWith('/site-audit')) {
      const pid = path.split('/')[4]
      const slot = (state.audits[pid] as { audit: Record<string, unknown> | null; findings: unknown[] } | undefined) ?? {
        audit: null,
        findings: [],
      }
      const prev = slot.audit
      const patch = (body ?? {}) as { enabled?: boolean; baseUrl?: string; pageLimit?: number; cadenceDays?: number }
      state.audits[pid] = {
        findings: slot.findings,
        audit: {
          ...(prev ?? {}),
          id: (prev?.id as string | undefined) ?? `a-${pid}`,
          enabled: patch.enabled === true,
          base_url: patch.baseUrl ?? (prev?.base_url as string | undefined) ?? '',
          page_limit: patch.pageLimit ?? (prev?.page_limit as number | undefined) ?? 200,
          cadence_days: patch.cadenceDays ?? (prev?.cadence_days as number | undefined) ?? 7,
          next_run_at: (prev?.next_run_at as string | null | undefined) ?? null,
          batch_id: (prev?.batch_id as string | null | undefined) ?? null,
          last_run_at: (prev?.last_run_at as string | null | undefined) ?? null,
          last_error: (prev?.last_error as string | null | undefined) ?? null,
          last_summary: prev?.last_summary ?? null,
        },
      }
    }
    if (method === 'GET' && path === '/v1/admin/skill-runs') {
      return { ok: true, data: state.skillRuns }
    }
    if (method === 'POST' && path.endsWith('/skill-runs')) {
      return { ok: true, data: { run: { id: 'run2' } } }
    }
    return { ok: true, data: {} }
  },
}))

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const data =
      path === '/v1/admin/byok/credits'
        ? { keys: [{ id: 'fc', provider: 'firecrawl', credits: { kind: 'credits', remaining: 64175, limit: 100000, used: null, periodEnd: '2026-11-03T00:25:32Z', unit: 'credits', source: 'x' } }] }
        : path === '/v1/admin/byok/spend-down'
          ? { projectId: 'p1', keys: [KEY] }
          : path === '/v1/admin/byok/review-followups'
            ? { available: true, canManage: true, settings: { enabled: true, keyId: null, model: 'grok-4.7?reasoning_effort=xhigh', escalationModel: 'claude-opus-5-5', dailyLimit: 200 } }
            : path?.split('?')[0] === '/v1/admin/projects'
              ? { projects: [{ id: 'p1', name: 'mushi-mushi' }, { id: 'p2', name: 'tsumagoi' }, { id: 'p3', name: 'lets-talk' }] }
              : path === '/v1/admin/who-fixes'
                ? state.whoFixes
                : path === '/v1/admin/work/lanes'
                // Lanes stay on `state.lanes` so a test can swap the fixture
                // (empty lanes). Flags are read here, not copied onto the
                // fixture, because the idle-credits test replaces
                // `state.workerFlags` with a new array.
                ? state.lanes == null
                  ? null
                  : { ...(state.lanes as Record<string, unknown>), flags: state.workerFlags }
                : null
    return { data, loading: false, error: null, isValidating: false, reload: () => {}, lastFetchedAt: null }
  },
}))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: h } = await import('react')
  // The tabs sit in the header's top line.
  return { PageHeaderBar: ({ title, strip }: { title: string; strip?: ReactNode }) => h('div', null, h('h1', null, title), strip) }
})

import { CreditsPage, firecrawlBalance } from './CreditsPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  state.unread = {}
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-23T02:00:00Z'))
  state.calls = []
  state.lanes = WORKER_LANES
  state.workerFlags = []
  state.whoFixes = null
  state.watches = {
    p1: { watch: { base_url: 'https://kensaur.us/mushi-mushi', page_limit: 100, status: 'active', estimated_credits_per_month: 6000 }, openPages: [], suggestedUrl: null, firecrawlReady: true },
    p2: { watch: { base_url: 'https://tsumagoi.kensaur.us', page_limit: 30, status: 'active', estimated_credits_per_month: 1800 }, openPages: [], suggestedUrl: null, firecrawlReady: true },
    p3: { watch: null, openPages: [], suggestedUrl: 'https://talk.kensaur.us', firecrawlReady: true },
  }
  state.ranks = {
    p2: {
      target: 'tsumagoi.kensaur.us',
      keywords: [
        { id: 'r1', query: '嬬恋 車中泊', country: 'JP', last_rank: 2, last_top: ['carstay.jp'], last_checked_at: '2026-10-23T01:00:00Z', last_error: null, history: [{ at: '2026-10-23T01:00:00Z', rank: 2 }, { at: '2026-10-16T01:00:00Z', rank: 5 }] },
        { id: 'r2', query: 'Tsumagoi camping', country: 'US', last_rank: null, last_top: [], last_checked_at: '2026-10-23T01:00:00Z', last_error: null, history: [] },
      ],
    },
  }
  state.audits = {
    p2: {
      audit: { id: 'a2', enabled: true, base_url: 'https://tsumagoi.kensaur.us', page_limit: 139, cadence_days: 7, next_run_at: null, batch_id: null, last_run_at: '2026-10-22T02:00:00Z', last_error: null, last_summary: { pages: 76, credits: 76, reportsFiled: 2 } },
      findings: [{ rule: 'locale_text_leak' }, { rule: 'locale_link_drop' }],
    },
  }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
  vi.useRealTimers()
})

async function render(url = '/credits') {
  await act(async () => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(CreditsPage)))
  })
  await act(async () => {
    await Promise.resolve()
  })
}

/**
 * Axe `link-in-text-block`: an in-text link needs a resting underline, not
 * color plus hover only. `hover:underline` is a different class token.
 */
function expectRestingUnderline(rootEl: ParentNode) {
  const links = Array.from(rootEl.querySelectorAll('a'))
  expect(links.length).toBeGreaterThan(0)
  for (const a of links) {
    const tokens = a.className.split(/\s+/)
    expect(tokens, a.textContent ?? a.getAttribute('href') ?? 'link').toEqual(expect.arrayContaining(['underline', 'underline-offset-2']))
  }
}

/** An app's row in the Firecrawl table, by name (rows are worst first, so not by index). */
function appRow(name: string): Element {
  const li = Array.from(host.querySelectorAll('[aria-label="Site watch per app"] > li')).find(
    (n) => n.querySelector('[data-testid="firecrawl-app-row"]')?.textContent?.includes(name),
  )
  if (!li) throw new Error(`no app row "${name}"`)
  return li
}

function toggle(label: string): HTMLButtonElement | HTMLInputElement {
  const el = Array.from(host.querySelectorAll('[role="switch"], input[type="checkbox"]')).find((n) =>
    (n.getAttribute('aria-label') ?? n.closest('label')?.textContent ?? '').includes(label),
  )
  if (!el) throw new Error(`no toggle "${label}"`)
  return el as HTMLButtonElement
}

describe('CreditsPage', () => {
  it('opens on when the credits end, then what they bought, and a section link opens the tab that holds it (2026-12-18)', async () => {
    const shown = () => ['bought', 'pays'].filter((t) => !(host.querySelector(`[data-testid="credits-tab-${t}"]`) as HTMLElement).hidden)
    await render()
    expect(shown()).toEqual(['bought'])
    const first = host.querySelector('[data-testid="credits-tab-bought"]')!.textContent!
    expect(first.indexOf('spend-down is off')).toBeGreaterThan(-1)
    expect(first.indexOf('spend-down is off')).toBeLessThan(first.indexOf('What the credit bought'))
    const tab = (label: string) => Array.from(host.querySelectorAll<HTMLElement>('[role="tab"], [role="radio"]')).find((b) => b.textContent?.includes(label))!
    await act(async () => tab('Who fixes and who pays').click())
    expect(shown()).toEqual(['pays'])
    for (const hash of ['#who-fixes', '#cursor-fix-bugs', '#local-worker-models']) {
      act(() => root.unmount())
      root = createRoot(host)
      await render(`/credits${hash}`)
      expect(shown(), hash).toEqual(['pays'])
      expect(host.querySelector('[data-testid="credits-tab-pays"]')!.contains(document.getElementById(hash.slice(1))), hash).toBe(true)
      // The tabs still work from a section link.
      await act(async () => tab('Your credits').click())
      expect(shown(), hash).toEqual(['bought'])
    }
  })

  it('shows the Cursor key expiry and the follow-up models, and turns spend-down on with one switch', async () => {
    await render()
    // The page opens with the one thing to do: a key with an expiry date is not spending down.
    expect(host.textContent).toContain('1 Cursor key has an expiry date but spend-down is off.')
    expect(host.textContent).toContain('expires 28 Oct (5 days)')
    expect(host.textContent).toContain("Runs on each app's Cursor model")
    // 2026-11-19: off is an "Off" pill on the key row, not a fourth "Spend-down is off" sentence.
    const keyRow = [...host.querySelectorAll('li')].find((li) => li.textContent?.includes('crsr_…c203') && li.textContent?.includes('Runs on'))!
    expect(keyRow.querySelector('[data-testid="status-pill"]')?.textContent).toContain('Off')
    expect(keyRow.textContent).not.toContain('Spend-down is off')
    expect(host.textContent).toContain('Rounds run on Grok 4.7 (Extra high); the last round on Claude Opus 5.5.')
    await act(async () => toggle('Fix open bugs before the credits expire').click())
    expect(state.calls).toContainEqual({ path: '/v1/admin/byok/keys/k1/spend-down', method: 'PATCH', body: { enabled: true } })
  })

  it('shows the Firecrawl balance, the pace to its reset, and a switch per app', async () => {
    await render()
    // The balance is the countdown card's number; the Firecrawl section does not say it again (round-2 review).
    expect(host.textContent!.split('64,175').length - 1).toBe(1)
    expect(host.textContent).not.toContain('64,175 of 100,000 credits left')
    expect(host.textContent).toContain('Resets 3 Nov (10 days); unused credits do not roll over.')
    expect(host.textContent).toContain('Watches, audits and rank checks use about 272 a day · about 2,994 before 3 Nov · about 61,181 would go unused.')
    const rows = host.querySelectorAll('[aria-label="Site watch per app"] > li')
    expect(rows).toHaveLength(3)
  })

  it('widens a capped watch, and starts one for an unwatched app from its suggested address', async () => {
    await render()
    const widen = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Watch up to 100 pages'))!
    await act(async () => widen.click())
    expect(state.calls).toContainEqual({ path: '/v1/admin/projects/p2/site-watch', method: 'PUT', body: { baseUrl: 'https://tsumagoi.kensaur.us', pageLimit: 100 } })
    const letsTalk = appRow('lets-talk').querySelector('[role="switch"], input[type="checkbox"]') as HTMLButtonElement
    await act(async () => letsTalk.click())
    expect(state.calls).toContainEqual({ path: '/v1/admin/projects/p3/site-watch', method: 'PUT', body: { baseUrl: 'https://talk.kensaur.us', pageLimit: 25 } })
  })
})

// Fresh-eyes 2026-11-18: an app with no address was a block of empty fields each.
// Round-2 review 2026-11-18: eight near-identical per-app blocks.
describe('Firecrawl app table on /credits', () => {
  it('is one row per app, worst first, with the last audit as a pill and the settings inside the row', async () => {
    await render()
    const rows = Array.from(host.querySelectorAll('[data-testid="firecrawl-app-row"]'))
    // tsumagoi has 2 failing rules: it leads.
    expect(rows[0].textContent).toContain('tsumagoi')
    const pill = appRow('tsumagoi').querySelector('[data-testid="firecrawl-last-audit"] [data-testid="status-pill"]')!
    expect(pill.getAttribute('data-status')).toBe('failed')
    expect(pill.textContent).toBe('2 failing')
    // Watch and audit are separate columns, so "daily" and "Weekly" no longer read as one contradicting switch.
    expect(rows[0].textContent).toContain('Daily · 30 pages')
    expect(rows[0].textContent).toContain('Weekly · 139 pages')
    // Never audited: hollow, not a pass.
    expect(appRow('mushi-mushi').querySelector('[data-testid="firecrawl-last-audit"] [data-testid="status-pill"]')!.getAttribute('data-status')).toBe('idle')
    // The settings stay reachable inside each row.
    expect((appRow('tsumagoi').querySelector('details') as HTMLDetailsElement).open).toBe(false)
    expect(Array.from(appRow('tsumagoi').querySelectorAll('button')).some((b) => b.textContent === 'Run now')).toBe(true)
    // The "Its reports are on Reports" line is not repeated per app.
    expect(host.textContent).not.toContain('spend-down sends them to Cursor.')
  })
})

describe('Firecrawl apps not set up on /credits', () => {
  it('folds apps with no address and nothing on into one Add address row', async () => {
    state.watches = { ...state.watches, p3: { watch: null, openPages: [], suggestedUrl: null, firecrawlReady: true } }
    await render()
    const rows = host.querySelectorAll('[aria-label="Site watch per app"] > li')
    // p1 and p2 are set up; p3 sits in the one folded row.
    expect(rows).toHaveLength(3)
    const fold = host.querySelector('[data-testid="firecrawl-not-set-up"] details') as HTMLDetailsElement
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')!.textContent).toContain('1 app has no live site address')
    expect(fold.querySelector('summary')!.textContent).toContain('Add address')
    expect(fold.querySelector('input[type="url"]')).not.toBeNull()
  })
})

describe('expiry countdown on /credits', () => {
  it('opens on one card per expiring key, soonest first, and turns spend-down on from the status line', async () => {
    await render()
    const cards = Array.from(host.querySelectorAll('[aria-label="Credits by expiry date"] > li'))
    expect(cards.map((c) => c.textContent)).toEqual([
      expect.stringContaining('Cursor · hirose'),
      expect.stringContaining('Firecrawl'),
    ])
    expect(cards[0].textContent).toContain('Until the end of 28 Oct')
    expect(cards[0].textContent).not.toContain('Spend-down is off')
    expect(cards[1].textContent).toContain('64,175 credits left until the reset.')
    expect(cards[1].textContent).not.toContain('credits used')
    const turnOn = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Turn on spend-down')!
    await act(async () => turnOn.click())
    expect(state.calls).toContainEqual({ path: '/v1/admin/byok/keys/k1/spend-down', method: 'PATCH', body: { enabled: true } })
  })
})

describe('site audit on /credits', () => {
  it('shows the last run, counts audits in the pace, and turns one on or runs it now', async () => {
    await render()
    expect(host.textContent).toContain('76 pages, 2 rules failing, 2 reports filed.')
    // 260 a day of watches + (76 + 1) / 7 = 11 a day of audit.
    expect(host.textContent).toContain('Watches, audits and rank checks use about 272 a day')
    const auditSwitch = (row: Element) =>
      Array.from(row.querySelectorAll('[role="switch"], input[type="checkbox"]')).find((n) =>
        (n.getAttribute('aria-label') ?? n.closest('label')?.textContent ?? '').includes('Audit links'),
      ) as HTMLButtonElement
    await act(async () => auditSwitch(appRow('mushi-mushi')).click())
    expect(state.calls).toContainEqual({ path: '/v1/admin/projects/p1/site-audit', method: 'PUT', body: { enabled: true, baseUrl: 'https://kensaur.us/mushi-mushi' } })
    const runNow = Array.from(appRow('tsumagoi').querySelectorAll('button')).find((b) => b.textContent?.includes('Run now'))!
    await act(async () => runNow.click())
    expect(state.calls).toContainEqual({ path: '/v1/admin/projects/p2/site-audit/run', method: 'POST', body: null })
  })

  it('saves Daily and a page limit while the audit is on, and reloads the saved cadence', async () => {
    await render()
    const row = (name: string) =>
      Array.from(host.querySelectorAll('[aria-label="Site watch per app"] > li')).find((li) => li.textContent?.includes(name))!
    expect(row('mushi-mushi').querySelector('[aria-label="How often to audit"]')).toBeNull()
    const tsumagoi = row('tsumagoi')
    expect(tsumagoi.textContent).toContain('Up to 139 credits a run, one per page.')
    expect(Array.from(tsumagoi.querySelectorAll('[role="radio"]')).map((b) => b.textContent)).toEqual(['Daily', 'Every 3 days', 'Weekly'])
    expect(tsumagoi.querySelector('[aria-label="How often to audit"] [aria-checked="true"]')?.textContent).toBe('Weekly')
    const daily = Array.from(tsumagoi.querySelectorAll('[role="radio"]')).find((b) => b.textContent === 'Daily') as HTMLButtonElement
    await act(async () => daily.click())
    await act(async () => {
      await Promise.resolve()
    })
    expect(state.calls).toContainEqual({
      path: '/v1/admin/projects/p2/site-audit',
      method: 'PUT',
      body: { enabled: true, baseUrl: 'https://tsumagoi.kensaur.us', cadenceDays: 1 },
    })
    expect(row('tsumagoi').querySelector('[aria-label="How often to audit"] [aria-checked="true"]')?.textContent).toBe('Daily')
    const pages = row('tsumagoi').querySelector('select') as HTMLSelectElement
    expect(Array.from(pages.options).map((o) => o.textContent)).toEqual([
      'Up to 50 pages',
      'Up to 100 pages',
      'Up to 139 pages',
      'Up to 200 pages',
      'Up to 500 pages',
    ])
    await act(async () => {
      pages.value = '200'
      pages.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(state.calls).toContainEqual({
      path: '/v1/admin/projects/p2/site-audit',
      method: 'PUT',
      body: { enabled: true, baseUrl: 'https://tsumagoi.kensaur.us', pageLimit: 200 },
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(row('tsumagoi').textContent).toContain('Up to 200 credits a run, one per page.')
  })
})

describe('Firecrawl requests on /credits', () => {
  // mushi-report a642bf72: three reads for every app, and a save repeated them all.
  it('opening the page reads all apps in one request, and a save reads only that app again', async () => {
    await render()
    const firecrawlReads = () =>
      state.calls.filter((c) => c.method === 'GET' && /\/(?:site-watch|site-audit|search-ranks|firecrawl\/apps.*)$/.test(c.path)).map((c) => c.path)
    expect(firecrawlReads()).toEqual(['/v1/admin/firecrawl/apps'])
    state.calls.length = 0
    const widen = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Watch up to 100 pages'))!
    await act(async () => widen.click())
    await act(async () => {
      await Promise.resolve()
    })
    expect(firecrawlReads()).toEqual(['/v1/admin/firecrawl/apps?project_id=p2'])
  })

  it('an app whose audit could not be read says so, and is not listed as not set up', async () => {
    state.unread = { p3: ['audit'] }
    await render()
    expect(host.querySelector('[data-testid="firecrawl-app-p3"]')?.textContent).toContain("Could not read this app's audit. Reload to try again.")
    expect(host.querySelector('[data-testid="firecrawl-not-set-up"]')?.textContent ?? '').not.toContain('lets-talk')
  })
})

describe('skill runs on /credits', () => {
  it('lists runs with their round, and starts one on the chosen app, skill and part of the app', async () => {
    await render()
    expect(host.textContent).toContain('Cursor: improve your apps with skills')
    expect(host.textContent).toContain('tsumagoi · Accessibility (WCAG 2.2 AA) · the booking flow')
    expect(host.textContent).toContain('Round 2 of 3 · 1 merged')
    expect(host.textContent).toContain('Each round measures axe-core violations on each page in scope')
    const setValue = (el: HTMLInputElement | HTMLSelectElement, value: string) => {
      const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype
      Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value)
      el.dispatchEvent(new Event(el instanceof HTMLSelectElement ? 'change' : 'input', { bubbles: true }))
    }
    const selects = Array.from(host.querySelectorAll('select'))
    const appSelect = selects.find((s) => Array.from(s.options).some((o) => o.textContent === 'tsumagoi'))!
    const skillSelect = selects.find((s) => Array.from(s.options).some((o) => o.value === 'audit-responsive'))!
    const scope = host.querySelector('input[placeholder^="e.g. the /settings pages"]') as HTMLInputElement
    await act(async () => {
      setValue(appSelect, 'p3')
      setValue(skillSelect, 'audit-responsive')
      setValue(scope, 'the chat screens')
    })
    const start = Array.from(host.querySelectorAll('button')).find((b) => b.textContent === 'Start skill run')!
    await act(async () => start.click())
    expect(state.calls).toContainEqual({ path: '/v1/admin/projects/p3/skill-runs', method: 'POST', body: { skillSlug: 'audit-responsive', scope: 'the chat screens', rounds: 3, autoMerge: false } })
  })
})

describe('search rank on /credits', () => {
  it('shows each keyword\'s rank and its change, and saves edited keywords', async () => {
    await render()
    // Each keyword is a chip: rank, move since last check; the sentence is its label.
    const chips = Array.from(host.querySelectorAll('[data-testid="search-rank-chip"]'))
    expect(chips.map((c) => c.getAttribute('aria-label'))).toEqual(['嬬恋 車中泊 (JP): #2 (was #5)', 'Tsumagoi camping: not in the top 20'])
    expect(chips[0].textContent).toContain('#2')
    expect(chips[0].textContent).toContain('↑3')
    expect(chips[1].textContent).toContain('20+')
    const edit = Array.from(appRow('tsumagoi').querySelectorAll('button')).find((b) => b.textContent === 'Edit keywords')!
    await act(async () => edit.click())
    const box = appRow('tsumagoi').querySelector('textarea') as HTMLTextAreaElement
    expect(box.value).toBe('嬬恋 車中泊 @JP\nTsumagoi camping')
    const save = Array.from(appRow('tsumagoi').querySelectorAll('button')).find((b) => b.textContent?.includes('Save'))!
    await act(async () => save.click())
    expect(state.calls).toContainEqual({ path: '/v1/admin/projects/p2/search-ranks', method: 'PUT', body: { keywords: '嬬恋 車中泊 @JP\nTsumagoi camping' } })
  })
})

describe('Cursor key model on /credits', () => {
  it('names the model spend-down runs on, and links to Settings to change it', async () => {
    const { CursorLevers } = await import('../components/credits/CursorLevers')
    const key = (id: string, model: string | null): SpendDownKeyStatus => ({ ...KEY, id, model, state: 'active', enabled: true, dispatchedToday: 3 })
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(CursorLevers, {
        spendDown: { projectId: 'p1', keys: [key('k1', 'claude-opus-5-5?effort=high&context=1m'), key('k2', null)] },
        followups: null,
        now: new Date('2026-10-23T02:00:00Z'),
        onChanged: () => {},
      })))
    })
    const text = host.textContent ?? ''
    expect(text).toContain('Spending down: 3 of 30 fixes today')
    expect(text).toContain('on Claude Opus 5.5 (High, 1M)')
    expect(text).toContain("each app's Cursor model")
    const changes = Array.from(host.querySelectorAll('a')).filter((a) => a.textContent === 'Change')
    expect(changes.map((a) => a.getAttribute('href'))).toEqual(['/settings?tab=byok', '/settings?tab=byok'])
  })
})

describe('in-text links on /credits', () => {
  it('underlines every link at rest so color is not the only cue', async () => {
    await render()
    expect(host.textContent).toContain('current round')
    expect(host.textContent).toContain('Change models and lanes on the Workers tab')
    expectRestingUnderline(host)

    state.lanes = { ...WORKER_LANES, lanes: [] }
    await render()
    expect(host.textContent).toContain('set one up')
    expectRestingUnderline(host)

    const { CursorLevers } = await import('../components/credits/CursorLevers')
    const bare: SpendDownKeyStatus = { ...KEY, id: 'k-bare', enabled: false, creditsExpireAt: null }
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(CursorLevers, {
        spendDown: { projectId: 'p1', keys: [] },
        followups: null,
        now: new Date('2026-10-23T02:00:00Z'),
        onChanged: () => {},
      })))
    })
    expect(host.textContent).toContain('No Cursor key yet')
    expectRestingUnderline(host)

    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(CursorLevers, {
        spendDown: { projectId: 'p1', keys: [bare] },
        followups: null,
        now: new Date('2026-10-23T02:00:00Z'),
        onChanged: () => {},
      })))
    })
    expect(host.textContent).toContain('Set the expiry date first')
    expectRestingUnderline(host)

    state.watches = {
      p1: { watch: null, openPages: [], suggestedUrl: null, firecrawlReady: false },
    }
    const { FirecrawlLevers } = await import('../components/credits/FirecrawlLevers')
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(FirecrawlLevers, {
        balance: null,
        projects: [{ id: 'p1', name: 'mushi-mushi' }],
        now: new Date('2026-10-23T02:00:00Z'),
      })))
    })
    await act(async () => {
      await Promise.resolve()
    })
    expect(host.textContent).toContain('Add one in Settings')
    expect(host.textContent).toContain('This app has no Firecrawl key')
    expectRestingUnderline(host)
  })
})

describe('firecrawlBalance', () => {
  it('takes the first Firecrawl key that reported a balance', () => {
    expect(firecrawlBalance({ keys: [{ id: 'a', provider: 'firecrawl', credits: { kind: 'error' } }, { id: 'b', provider: 'firecrawl', credits: { kind: 'credits', remaining: 5, limit: 10, periodEnd: null } }] })).toEqual({ remaining: 5, limit: 10, periodEnd: null })
    expect(firecrawlBalance(null)).toBeNull()
  })
})

describe('Who fixes your bugs, and who pays', () => {
  it('leads the page sections: the accounts, then one row per app with its next step', async () => {
    state.whoFixes = {
      generatedAt: '2026-10-23T02:00:00Z',
      accounts: [
        { id: 'integrations:p1', kind: 'integrations', label: null, keyHint: null, appName: 'mushi-mushi', spendDown: false, state: 'refused', checkedAt: '2026-10-23T02:00:00Z', checkedLive: true, until: null },
        { id: 'k-team', kind: 'shared', label: 'Team key', keyHint: null, appName: null, spendDown: false, state: 'works', checkedAt: '2026-10-23T02:00:00Z', checkedLive: true, until: null },
      ],
      apps: [
        {
          projectId: 'p1', name: 'mushi-mushi', mode: 'on_request', hasRepo: true, cloudAgent: 'cursor_cloud',
          cursor: [{ accountId: 'integrations:p1', skip: 'refused', fixes: false }, { accountId: 'k-team', skip: null, fixes: true }],
          cursorFixer: 'k-team', spendDownBy: null, followups: { on: true, accountId: 'k-team' }, ai: null,
        },
        { projectId: 'p3', name: 'lets-talk', mode: 'on_request', hasRepo: false, cloudAgent: 'cursor_cloud', cursor: [], cursorFixer: null, spendDownBy: null, followups: { on: false, accountId: null }, ai: null },
      ],
    }
    await render()
    const section = host.querySelector('[data-testid="who-fixes"]')!
    const sections = [...host.querySelectorAll('[data-testid="who-fixes"], [data-testid="credits-worker-models"]')]
    expect(sections[0]).toBe(section)
    expect(section.querySelector('[data-testid="who-fixes-status"]')!.textContent).toBe('1 of 2 apps cannot be fixed now.')
    expect(section.querySelector('[data-testid="who-fixes-account-k-team"]')!.textContent).toContain('Works, checked just now')
    expect(section.querySelector('[data-testid="who-fixes-account-k-team"]')!.textContent).toContain('mushi-mushi')
    expect(section.querySelector('[data-testid="who-fixes-account-integrations:p1"]')!.textContent).toContain('Cursor refused it')
    // The app no one can fix leads, with why and its one step.
    const rows = [...section.querySelectorAll('[data-testid^="who-fixes-app-"][data-testid$="-action"]')]
    expect(rows.map((a) => a.textContent)).toEqual(['Connect a repo →', 'Remove the refused key →'])
    expect(section.querySelector('[data-testid="who-fixes-app-p3-why"]')!.textContent).toBe('No GitHub repo is connected, and no worker takes its bugs.')
    expectRestingUnderline(section)
  })
})

describe('Local workers on /credits', () => {
  it('lists each lane with its model and whether it takes reports, linked to the Workers tab', async () => {
    await render()
    const row = host.querySelector('[data-testid="credits-worker-model-l1"]')!
    expect(row.textContent).toContain('tsumagoi')
    // The model reads as its name (scorecard C2); the raw slug stays on hover.
    expect(row.textContent).toContain('Claude Opus 5.5 Medium')
    expect(row.textContent).not.toContain('claude-opus-5-5-medium')
    expect(row.querySelector('[title="claude-opus-5-5-medium"]')).not.toBeNull()
    expect(row.textContent).toContain('taking reports')
    expect(host.querySelector('[data-testid="credits-worker-models"] a[href="/pipeline?tab=workers"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="credits-idle"]')).toBeNull()
  })

  it('says the credits are idle, for how long and what blocks the work (ADR 0048 amendment 2026-10-28)', async () => {
    state.workerFlags = [
      {
        id: 'credits_idle',
        kind: 'credits_idle',
        severity: 'danger',
        hostId: null,
        hostname: null,
        laneId: null,
        laneName: null,
        projectId: null,
        title: 'Cursor credits idle for 7 h',
        cause: 'Cursor key "spare" expires in 24 h. What blocks the work: glot: a run has held an agent space for 4 h 10 min.',
        sinceSec: 7 * 3600,
        actions: [],
      },
    ]
    try {
      await render()
      // Round-2 review: the blocker leads the page as a red card, above the countdowns, said once.
      const card = host.querySelector('[data-testid="credits-alert-credits-idle"]')!
      expect(card.getAttribute('data-severity')).toBe('critical')
      expect(card.textContent).toContain('Cursor credits idle for 7 h')
      expect(card.textContent).toContain('7 h idle')
      expect(card.querySelector('[data-testid="credits-idle"]')!.textContent).toContain('What blocks the work: glot: a run has held an agent space')
      expect(card.querySelector('a[href="/pipeline?tab=workers"]')!.textContent).toBe('Open Workers')
      expect(host.querySelectorAll('[data-testid="credits-idle"]')).toHaveLength(1)
      const countdowns = host.querySelector('[data-testid="credit-countdowns"]')!
      expect(card.compareDocumentPosition(countdowns) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    } finally {
      state.workerFlags = []
    }
  })
})

describe('FirecrawlLevers while the project list loads', () => {
  it('says it is reading instead of claiming nothing is watched', async () => {
    const { FirecrawlLevers } = await import('../components/credits/FirecrawlLevers')
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(FirecrawlLevers, { balance: null, projects: null, now: new Date() })))
    })
    expect(host.textContent).toContain('Reading each app')
    expect(host.textContent).not.toContain('nothing is spent')
  })
})
