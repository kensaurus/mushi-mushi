/**
 * @vitest-environment jsdom
 *
 * /security (ADR 0095): one status line, open findings ranked with what the
 * live test showed, "Fix it" through the normal fix pipeline, "Re-test" on a
 * merged fix, the checks that did not run, and never the word "secure".
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SecFindingView, SecurityCheckResponse } from '../lib/securityCheckView'
import { dayAfter, fixAllPlan, statusLine, withDecisions } from '../lib/securityCheckView'
import { comprehensionProblems } from '../lib/comprehension'
import { ToastProvider } from '../lib/toast'

const state = vi.hoisted(() => ({
  data: null as unknown,
  ai: null as unknown,
  aiPrimary: null as boolean | null,
  // Other sources of Ready to ship? (ADR 0107): path suffix -> data; absent = the route 404s.
  extra: {} as Record<string, unknown>,
  /** Every path the page asked usePageData for. */
  paths: [] as string[],
  mutations: [] as Array<{ path: string; body: string | undefined }>,
  reloads: [] as string[],
  /** What a mutation answers; ok with empty data when unset. */
  respond: null as null | ((path: string, body: string | undefined) => { ok: boolean; data?: unknown; error?: { code: string; message: string } }),
}))

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetchMutate: async (path: string, init?: { body?: string }) => {
    state.mutations.push({ path, body: init?.body })
    return state.respond ? state.respond(path, init?.body) : { ok: true, data: {} }
  },
}))
// A list longer than one request: a hundred whole findings took over 30 s on a busy CI machine.
vi.mock('../lib/securityCheckView', async (importOriginal) => ({ ...(await importOriginal<Record<string, unknown>>()), DECIDE_AT_ONCE: 3 }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    if (path) state.paths.push(path)
    const kind = !path ? 'none' : path.endsWith('/ai-scan') ? 'ai' : path.endsWith('/security-check') ? 'sec' : (Object.keys(state.extra).find((k) => path.includes(k)) ?? 'other')
    const data = kind === 'ai' ? state.ai : kind === 'sec' ? state.data : kind in state.extra ? state.extra[kind] : null
    return { data, loading: false, error: data === null && kind !== 'none' && kind !== 'ai' && kind !== 'sec' ? 'Not found' : null, errorCode: null, isValidating: false, reload: () => { if (kind === 'ai' || kind === 'sec') state.reloads.push(kind) }, lastFetchedAt: null }
  },
}))
// Room for the list and the finding beside each other; a phone shows one of the two (FindingsView's own test).
vi.mock('../lib/useWideBody', async () => {
  const { useRef } = await import('react')
  return { useWideBody: () => [useRef(null), wideBody.on] }
})
const wideBody = vi.hoisted(() => ({ on: true }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
// The AI and agents section (ADR 0101) reads its own route; its own test covers it (AiScanSection.test.tsx).
vi.mock('../components/security/AiScanSection', () => ({ AiScanSection: (p: { primary?: boolean }) => { state.aiPrimary = p.primary ?? null; return null } }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: h } = await import('react')
  return {
    PageHeaderBar: ({ title, strip, children }: { title: string; strip?: unknown; children?: unknown }) => h('header', null, h('h1', null, title), strip as never, children as never),
  }
})

import { SecurityPage } from './SecurityPage'
import { LiveTestSettings } from '../components/security/LiveTestSettings'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const finding = (over: Partial<SecFindingView>): SecFindingView => ({
  reportId: 'r1',
  title: 'Table open to the internet: notes',
  severity: 'critical',
  state: 'open',
  ruleId: 'rls_off_exposed',
  target: { kind: 'table', name: 'notes' },
  evidence: { kind: 'anon_read', reproduced: true, count: 3, columns: ['body', 'id'], detail: 'A request with only the public key can read 3 rows (columns: body, id). Mushi kept no row data.' },
  advisors: [],
  migration: 'alter table public.notes enable row level security;',
  proof: null,
  fixPrUrl: null,
  firstSeenAt: '2026-12-02T00:00:00Z',
  updatedAt: null,
  ...over,
})

function response(over: Partial<SecurityCheckResponse> = {}): SecurityCheckResponse {
  return {
    available: true,
    supabaseConnected: true,
    running: false,
    lastRun: { id: 'run1', status: 'done', trigger: 'manual', started_at: '2026-12-02T05:40:00Z', finished_at: '2026-12-02T05:41:00Z', summary: { status: 'done', checked: ['tables', 'policies', 'anon_read'], notChecked: [{ check: 'cross_user_read', reason: 'Add two test logins.' }], findings: [] } },
    findings: [],
    settings: { liveTests: true, publicKeySet: false, testLoginsSet: false, rulesOff: [], severityOverrides: [], accepted: [], updatedAt: null },
    ...over,
  }
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.mutations = []
  state.reloads = []
  state.ai = null
  state.respond = null
  state.extra = {}
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

/** The page at one of its views (r13: ?view=findings by default, ai, probes, history). */
function render(view?: 'findings' | 'ai' | 'probes' | 'history') {
  act(() => {
    // Keyed by view: a router keeps its location across re-renders, so a new view needs a new router.
    root.render(createElement(MemoryRouter, { key: view ?? 'findings', initialEntries: [view ? `/security?view=${view}` : '/security'] }, createElement(SecurityPage)))
  })
}

/** A finding's detail and its decisions stand in the pane beside the list. */
async function openFinding(row: Element = host.querySelector('[data-testid="security-finding"]')!): Promise<HTMLElement> {
  await act(async () => (row.querySelector('[data-testid="security-finding-review"]') as HTMLElement).click())
  return host.querySelector('[data-testid="security-pane"] [data-testid="security-finding-detail"]') as HTMLElement
}

/** "Meant to be this way?" on the open finding: its form is a drawer in document.body (a status page holds no form). */
async function openDecide(): Promise<HTMLElement> {
  const detail = await openFinding()
  await act(async () => (detail.querySelector('[data-testid="security-accept"]') as HTMLElement).click())
  return document.body.querySelector('[data-testid="security-accept-drawer"]') as HTMLElement
}

describe('SecurityPage', () => {
  it('a fix PR with failing checks says which, and that nothing merges until they pass', async () => {
    state.data = response({ findings: [finding({ state: 'fixing', fixPrUrl: 'https://github.com/acme/app/pull/7', prChecks: { prNumber: 7, failing: ['Build & Test'] } })] })
    render()
    expect(host.querySelector('[data-testid="security-finding"]')!.textContent).toContain('Checks failing')
    await openFinding()
    const line = host.querySelector('[data-testid="security-pr-checks"]')!
    expect(line.textContent).toContain('Checks failing on PR #7: Build & Test. Mushi Mushi merges nothing until they pass.')
    expect(line.querySelector('a')!.getAttribute('href')).toBe('https://github.com/acme/app/pull/7')
    state.data = response({ findings: [finding({ state: 'fixing' })] })
    render()
    expect(host.querySelector('[data-testid="security-pr-checks"]')).toBeNull()
  })

  it('says when the last fix of an open finding stopped, why in words, and links to it', async () => {
    // The live text (2026-12-05): the worker's raw error with its verdict token and a cut marker.
    const raw = 'Agent says this needs a person: Mushi verdict: needs_human The report is Mushi\'s "Made outside your migrations" check: a live row-level security policy that no SQL file creates. E [cut]'
    state.data = response({ findings: [finding({ lastFix: { attemptId: 'fa1', why: raw, at: '2026-12-05T04:23:28Z' } })] })
    render()
    expect(host.querySelector('[data-testid="security-finding"]')!.textContent).toContain('Fix stopped')
    await openFinding()
    const line = host.querySelector('[data-testid="security-fix-stopped"]')!
    expect(line.textContent).toBe('The last fix stopped. The agent needs a decision from you. See the attempt')
    expect(line.textContent).not.toMatch(/needs_human|\[cut\]|Mushi verdict/)
    expect(line.querySelector('a')!.getAttribute('href')).toBe('/fixes?view=attempts&fix=fa1')
    // A reason no rule knows is not printed raw: the attempt holds it.
    state.data = response({ findings: [finding({ lastFix: { attemptId: 'fa2', why: 'Qwz plover said nothing a rule knows. [cut]', at: '2026-12-05T04:23:28Z' } })] })
    render()
    expect(host.querySelector('[data-testid="security-fix-stopped"]')!.textContent).toBe('The last fix stopped. See the attempt')
    // A finding with nothing stopped says nothing extra.
    state.data = response({ findings: [finding({})] })
    render()
    expect(host.querySelector('[data-testid="security-fix-stopped"]')).toBeNull()
  })

  it('has one primary button: the next step (Supabase fixes, then AI and agents, then Scan now)', async () => {
    const isPrimary = (b: Element | undefined) => b?.getAttribute('data-button-strength') === 'main'
    const btn = (label: string) => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(label))
    state.data = response({ findings: [finding({}), finding({ reportId: 'r2', title: 'Anyone can change rows: posts.update', severity: 'high', ruleId: 'policy_open_write', probe: null, evidence: null, migration: null })] })
    state.ai = { available: true, githubConnected: true, running: false, lastRun: null, findings: [{ reportId: 'a1', key: 'k', ruleId: null, title: 't', why: null, fix: null, severity: 'medium', scanner: 'mcp_config', file: '.mcp.json', line: 1, owasp: [], state: 'open', proof: null, updatedAt: null }] }
    render()
    const primaries = [...host.querySelectorAll('button')].filter(isPrimary)
    // Only r1 has a migration to apply, so there is no Fix all: the one primary leads to it, and then is its Fix it.
    expect(primaries.map((b) => b.textContent?.trim())).toEqual(['Review and fix'])
    await act(async () => (primaries[0] as HTMLElement).click())
    const opened = [...host.querySelectorAll('button')].filter(isPrimary)
    expect(opened.map((b) => b.textContent?.trim())).toEqual(['Fix it'])
    expect(opened[0]!.closest('[data-testid="security-finding-detail"]')!.textContent).toContain(finding({}).title)
    expect(isPrimary(btn('Scan now'))).toBe(false)
    render('ai')
    expect(state.aiPrimary).toBe(false)

    // Two to fix: Fix all is the one primary; the open finding's Fix it is not.
    state.data = response({ findings: [finding({}), finding({ reportId: 'r2', title: 'Anyone can read rows: notes' })] })
    render()
    expect([...host.querySelectorAll('button')].filter(isPrimary).map((b) => b.textContent?.trim())).toEqual(['Fix all (2)'])

    // No Supabase finding to fix: the AI and agents section holds it.
    state.data = response({ findings: [] })
    render()
    expect([...host.querySelectorAll('button')].filter(isPrimary)).toHaveLength(0)
    render('ai')
    expect(state.aiPrimary).toBe(true)

    // Nothing to fix anywhere: Scan now.
    state.ai = { available: true, githubConnected: true, running: false, lastRun: null, findings: [] }
    render('ai')
    expect([...host.querySelectorAll('button')].filter(isPrimary).map((b) => b.textContent?.trim())).toEqual(['Scan now'])
    expect(state.aiPrimary).toBe(false)
  })


  it('ranks open findings with their live evidence and starts a fix through the fix pipeline', async () => {
    state.data = response({
      findings: [
        finding({}),
        finding({ reportId: 'r2', title: 'Anyone can change rows: posts.update', severity: 'high', ruleId: 'policy_open_write', probe: null, evidence: null, migration: null }),
        finding({ reportId: 'r3', title: 'Closed one', state: 'closed_proven', proof: 'Live test: read no rows.' }),
      ],
    })
    render()
    expect(host.querySelector('[data-testid="security-status"]')!.textContent).toBe('2 open findings, 1 proven by a live test.')
    const rows = [...host.querySelectorAll('[data-testid="security-finding"]')]
    expect(rows).toHaveLength(2)
    expect(rows[0]!.textContent).toContain('Critical')
    const first = await openFinding(rows[0])
    expect(first.textContent).toContain('Mushi kept no row data')
    // A write policy has no live test at all; the old copy said one "ran" for none. Plain words, said
    // once (2026-12-05: "There is no live test for this kind of finding" read as jargon).
    const second = await openFinding(rows[1])
    expect(second.textContent).toContain('From your database settings.')
    expect(second.textContent).not.toContain('live test')
    const fix = [...(await openFinding(rows[0])).querySelectorAll('button')].find((b) => b.textContent === 'Fix it')!
    await act(async () => fix.click())
    expect(state.mutations).toEqual([{ path: '/v1/admin/fixes/dispatch', body: JSON.stringify({ reportId: 'r1', projectId: 'p1' }) }])
  })

  it('a merged fix the live project still shows says so and offers a re-test', async () => {
    state.data = response({ findings: [finding({ state: 'merged_not_live' })] })
    render()
    const row = host.querySelector('[data-testid="security-finding"]')!
    expect(row.textContent).toContain('Merged, but still found')
    const detail = await openFinding(row)
    expect(detail.textContent).toContain('Did its migration run? Then re-test')
    const retest = [...detail.querySelectorAll('button')].find((b) => b.textContent === 'Re-test')!
    await act(async () => retest.click())
    expect(state.mutations).toEqual([{ path: '/v1/admin/projects/p1/security-check/verify', body: JSON.stringify({ reportId: 'r1' }) }])
  })

  it('Findings never says "in the checks that ran" when no check ran (r8 walk #11, kensaur.us)', () => {
    // Not connected: "Connect Supabase first" is the only empty state.
    state.data = response({ supabaseConnected: false, lastRun: null })
    render()
    expect(host.textContent).toContain('Connect Supabase first')
    expect(host.textContent).not.toContain('No open Supabase findings in the checks that ran')
    expect(host.querySelector('[data-testid="security-no-open"]')).toBeNull()
    // Connected, never run: not checked yet, never "no open findings".
    state.data = response({ lastRun: null })
    render()
    expect(host.querySelector('[data-testid="security-not-checked-yet"]')!.textContent).toContain('No check has run on this app yet.')
    expect(host.textContent).not.toContain('No open findings')
    // A finished run with nothing open: the claim is true now.
    state.data = response()
    render()
    expect(host.querySelector('[data-testid="security-no-open"]')!.textContent).toContain('No open Supabase findings in the checks that ran.')
    expect(host.querySelector('[data-testid="security-open-elsewhere"]')).toBeNull()
  })

  it('an empty Supabase list says how many security findings are open elsewhere, and opens them', () => {
    // Walk of 2026-12-27: Home said "3 high security findings", this page "No open findings".
    state.data = response()
    state.extra = { '/security-line': { open: 3 } }
    render()
    expect(host.querySelector('[data-testid="security-no-open"]')!.textContent).toContain('Nothing open in Supabase')
    const link = host.querySelector('[data-testid="security-open-elsewhere"]')!
    expect(link.textContent).toBe('3 possible security problems are open in Bugs: read them there')
    expect(link.getAttribute('href')).toContain('risk_kind=security')
  })

  it('with nothing found it lists what was not checked and never says "secure"', () => {
    state.data = response()
    render('history')
    expect(host.querySelector('[data-testid="security-status"]')!.textContent).toBe('Nothing found in the checks that ran. 1 check was not run.')
    expect(host.querySelector('[data-testid="security-not-checked"]')!.textContent).toContain('Live test: one user reads another')
    expect(host.textContent!.toLowerCase()).not.toMatch(/\bsecure\b/)
  })

  it('a check that stopped without finishing says so in the status and under "What this run checked", never "nothing found"', () => {
    state.data = response({ findings: [], lastRun: { id: 'run3', status: 'error', trigger: 'manual', started_at: '2026-12-02T05:40:00Z', finished_at: null, summary: { status: 'error', checked: [], notChecked: [], findings: [], sentence: 'This check stopped without finishing. Scan again.' } } })
    render('history')
    expect(host.querySelector('[data-testid="security-status"]')!.textContent).toBe('This check stopped without finishing. Scan again.')
    expect(host.textContent).not.toContain('Nothing found in the checks that ran')
    expect(host.textContent).not.toContain('Checked: nothing')
  })

  it('while a check runs, "What this run checked" says so instead of "Checked: nothing"', () => {
    state.data = response({ running: true, lastRun: { id: 'run2', status: 'running', trigger: 'manual', started_at: '2026-12-02T05:40:00Z', finished_at: null, summary: null } })
    render('history')
    expect(host.textContent).toContain('A check is running. What it checked appears here when it finishes.')
    expect(host.textContent).not.toContain('Checked: nothing')
  })

  it('Scan now starts a check; without Supabase connected it asks to connect instead', async () => {
    state.data = response()
    render()
    const scan = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Scan now')!
    await act(async () => scan.click())
    expect(state.mutations[0]!.path).toBe('/v1/admin/projects/p1/security-check/scan')

    act(() => root.unmount())
    root = createRoot(host)
    state.data = response({ supabaseConnected: false })
    render()
    expect([...host.querySelectorAll('button')].some((b) => b.textContent === 'Scan now')).toBe(false)
    expect(host.textContent).toContain('Connect Supabase first')
  })

  it('says a scan runs until every check it started has a newer run, and says when none came', async () => {
    vi.useFakeTimers()
    try {
      const line = () => host.querySelector('[data-testid="security-run"]')!.textContent
      const run = { id: 'ai1', origin: 'github' as const, trigger: 'manual', commitSha: null, startedAt: '2026-12-02T05:40:00Z', finishedAt: '2026-12-02T05:41:00Z', summary: null }
      state.data = response()
      const ai = { available: true, githubConnected: true, running: false, lastRun: run, findings: [] }
      state.ai = ai
      render()
      const scan = () => [...host.querySelectorAll('button')].find((b) => b.textContent === 'Scan now')!
      await act(async () => scan().click())
      expect(line()).toContain('Checking now.')
      // One of the two is back: the other still runs.
      state.data = response({ lastRun: { ...response().lastRun!, id: 'run2' } })
      render()
      expect(line()).toContain('Checking now.')
      state.ai = { ...ai, running: true }
      render()
      await act(async () => void vi.advanceTimersByTime(5 * 60_000))
      expect(line()).toContain('Checking now.')
      state.ai = ai
      render()
      expect(line()).toContain('No result after 5 minutes.')
      state.ai = { ...ai, lastRun: { ...run, id: 'ai2' } }
      render()
      expect(line()).toContain('The check has ended.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('one Scan now runs both checks when both are connected (ADR 0101)', async () => {
    state.data = response()
    state.ai = { available: true, githubConnected: true, running: false, lastRun: null, findings: [] }
    render()
    const scan = [...host.querySelectorAll('button')].filter((b) => b.textContent === 'Scan now')
    expect(scan).toHaveLength(1)
    await act(async () => scan[0].click())
    expect(state.mutations.map((m) => m.path)).toEqual(['/v1/admin/projects/p1/security-check/scan', '/v1/admin/projects/p1/ai-scan/scan'])
  })

  it('with only GitHub connected, Scan now runs the AI and agents scan instead of leaving no action', async () => {
    state.data = response({ supabaseConnected: false })
    state.ai = { available: true, githubConnected: true, running: false, lastRun: null, findings: [] }
    render()
    const scan = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Scan now')!
    await act(async () => scan.click())
    expect(state.mutations.map((m) => m.path)).toEqual(['/v1/admin/projects/p1/ai-scan/scan'])
  })
})

describe('the list beside the finding', () => {
  afterEach(() => { wideBody.on = true })

  it('a link to a finding opens it; one that is not on the list says so and shows Ready to ship?', () => {
    state.data = response({ findings: [finding({}), finding({ reportId: 'r2', title: 'Table open: posts' })] })
    const open = (id: string) => act(() => root.render(createElement(MemoryRouter, { key: id, initialEntries: [`/security?finding=${id}`] }, createElement(SecurityPage))))
    open('r2')
    expect(host.querySelector('[data-testid="security-finding-detail"] h3')!.textContent).toBe('Table open: posts')
    open('gone')
    expect(host.querySelector('[data-testid="security-finding-missing"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="security-pane"] [data-testid="ready-to-ship-headline"]')).not.toBeNull()
  })

  it('on a phone the finding takes the list\u2019s place, and Back brings the list again', async () => {
    wideBody.on = false
    state.data = response({ findings: [finding({ state: 'merged_not_live' })] })
    render()
    expect(host.querySelector('[data-testid="security-pane"]')).toBeNull()
    await act(async () => (host.querySelector('[data-testid="security-finding"]') as HTMLElement).click())
    expect(host.querySelector('[data-testid="security-finding-detail"]')!.textContent).toContain('Re-test')
    // The list stays in the page, hidden, so its place is kept.
    const hidden = () => host.querySelector('[data-testid="security-list"]')!.closest('[hidden], .hidden, [inert]') !== null
    expect(hidden()).toBe(true)
    await act(async () => (host.querySelector('[data-testid="pane-back"]') as HTMLElement).click())
    expect(host.querySelector('[data-testid="security-finding-detail"]')).toBeNull()
    expect(hidden()).toBe(false)
  })
})

describe('Ready to ship? (ADR 0107)', () => {
  it('is the page\u2019s one status, in a posture slot, and a route this server lacks reads Not checked', () => {
    state.data = response()
    state.ai = { available: true, githubConnected: true, running: false, lastRun: null, findings: [] }
    render()
    expect(host.querySelectorAll('[data-status-region="ready-to-ship"]')).toHaveLength(1)
    // The Supabase check here skipped a test, so it ran in part; the rest did not run.
    expect(host.querySelector('[data-testid="ready-to-ship-headline"]')!.textContent).toBe('Not proven ready: 5 not checked.')
    // One status word per check, from one vocabulary (2026-12-05); each row keeps its reason.
    const word = (id: string) => host.querySelector(`[data-testid="ready-to-ship-row-${id}"] [data-status-word]`)!.textContent
    expect(['supabase', 'ai_scan', 'probes', 'proof', 'quality'].map(word)).toEqual(['Not checked', 'Not checked', 'Not checked', 'Not checked', 'Not checked'])
    expect(host.querySelector('[data-testid="ready-to-ship-row-quality"]')!.textContent).toContain('The quality gate is not on this server yet.')
    // No "Next:" line repeating a row, and the page reads (lib/comprehension.ts).
    expect(host.querySelector('[data-testid="ready-next"]')).toBeNull()
    expect(comprehensionProblems(host)).toEqual([])
    // The Supabase and AI rows carry the checks' own status lines.
    expect(host.querySelector('[data-testid="ready-to-ship-row-supabase"] [data-testid="security-status"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="ready-to-ship-row-ai_scan"] [data-testid="security-status-ai"]')).not.toBeNull()
  })

  it('an open critical Supabase finding blocks shipping', () => {
    state.data = response({ findings: [finding({})] })
    render()
    expect(host.querySelector('[data-testid="ready-to-ship-headline"]')!.textContent).toBe('Not ready to ship: 1 needs you, 4 not checked.')
    expect(host.querySelector('[data-testid="ready-to-ship-row-supabase"] [data-status-word="blocks"]')!.textContent).toBe('Needs you')
  })
})

describe('a running scan', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  // MB-089: a scan being watched polls every 10 s (LIVE_RUN_POLL_MS), only while the tab is visible.
  it('refreshes both checks every 10 s while one runs, so the result lands without a reload', () => {
    vi.useFakeTimers()
    state.data = response()
    state.ai = { available: true, githubConnected: true, running: true, lastRun: null, findings: [] }
    render()
    expect(host.querySelector('[data-testid="security-status-ai"]')!.textContent).toContain('Scanning your repo now')
    act(() => vi.advanceTimersByTime(9_900))
    expect(state.reloads).toEqual([])
    act(() => vi.advanceTimersByTime(10_200))
    expect(state.reloads).toEqual(['sec', 'ai', 'sec', 'ai'])
  })

  it('does not refresh when nothing runs, and after Scan now refreshes often only until the watch window ends', async () => {
    vi.useFakeTimers()
    state.data = response()
    state.ai = { available: true, githubConnected: true, running: false, lastRun: null, findings: [] }
    render()
    act(() => vi.advanceTimersByTime(20_000))
    expect(state.reloads).toEqual([])

    const scan = [...host.querySelectorAll('button')].find((b) => b.textContent === 'Scan now')!
    await act(async () => scan.click())
    state.reloads = []
    act(() => vi.advanceTimersByTime(10_100))
    expect(state.reloads).toEqual(['sec', 'ai'])

    // After that at most once a minute, for a result that lands late.
    act(() => vi.advanceTimersByTime(5 * 60_000))
    state.reloads = []
    act(() => vi.advanceTimersByTime(60_000))
    expect(state.reloads.filter((r) => r === 'sec').length).toBeLessThanOrEqual(1)
  })
})

describe('live tests and where a finding came from', () => {
  // The 2026-12-04 page: the app's token could not read the API keys, so no live test ran, yet the
  // Live tests line said "public key read from Supabase" and every finding said "No live test ran".
  const noKeyRun = (liveTests?: { on: boolean; publicKey: 'supabase' | 'saved' | null; problem: string | null }) =>
    response({
      lastRun: {
        id: 'run1', status: 'done', trigger: 'manual', started_at: '2026-12-04T00:00:00Z', finished_at: '2026-12-04T00:00:03Z',
        summary: {
          status: 'done',
          checked: ['tables', 'policies', 'storage', 'advisors', 'served_keys'],
          notChecked: ['anon_read', 'anon_list', 'cross_user_read'].map((check) => ({ check, reason: 'Mushi has no publishable key for this project. Add it under Security › Live tests.' })),
          findings: [],
          ...(liveTests ? { liveTests } : {}),
        },
      },
      findings: [
        finding({ reportId: 'v1', title: 'View skips row level security: board', severity: 'high', ruleId: 'view_bypasses_rls', probe: 'anon_read', evidence: null, target: { kind: 'view', name: 'board' } }),
        finding({ reportId: 'a1', title: 'Supabase advisor: Function Search Path Mutable', severity: 'medium', ruleId: 'supabase_advisor', probe: null, advisorLevel: 'WARN', remediation: 'https://supabase.com/docs/guides/database/database-linter?lint=0011_function_search_path_mutable', evidence: null, target: { kind: 'advisor', name: 'function_search_path_mutable' } }),
        finding({ reportId: 'a2', title: 'Supabase advisor: RLS Enabled No Policy', severity: 'low', ruleId: 'supabase_advisor', probe: null, advisorLevel: 'INFO', evidence: null, target: { kind: 'advisor', name: 'rls_enabled_no_policy' } }),
      ],
    })

  it('never says the key was read from Supabase when the run had none, and says why', () => {
    const problem = "Your Supabase access token is not allowed to read this project's API keys, so Mushi has no public key to test with."
    state.data = noKeyRun({ on: true, publicKey: null, problem })
    render('history')
    const live = host.querySelector('[data-testid="security-live-tests"]')!.textContent!
    expect(live).not.toContain('read from Supabase')
    expect(live).toContain('no public key')
    expect(host.querySelector('[data-testid="security-key-problem"]')!.textContent).toBe(problem)
    expect(host.querySelector('[data-testid="security-status"]')!.textContent).toBe('3 open findings. None was tested live: Mushi Mushi has no public key for this project.')
  })

  it('reads the same from a run made before the server recorded the key source', () => {
    state.data = noKeyRun()
    render('history')
    expect(host.querySelector('[data-testid="security-live-tests"]')!.textContent).not.toContain('read from Supabase')
    expect(host.querySelector('[data-testid="security-status"]')!.textContent).toContain('None was tested live')
  })

  it('after a run with live tests off, turning them on says the key is read next, not that reading failed', () => {
    state.data = noKeyRun({ on: false, publicKey: null, problem: null })
    render('history')
    const live = host.querySelector('[data-testid="security-live-tests"]')!.textContent!
    expect(live).not.toContain('could not read')
    expect(live).not.toContain('read from Supabase')
    expect(live).toContain('the next scan reads it')
    expect(host.querySelector('[data-testid="security-status"]')!.textContent).toContain('None was tested live: live tests are turned off for this app.')
  })

  it('says "read from Supabase" only when the run used a key it read there', () => {
    state.data = response({ lastRun: { ...response().lastRun!, summary: { ...response().lastRun!.summary!, liveTests: { on: true, publicKey: 'supabase', problem: null } } } })
    render('history')
    expect(host.querySelector('[data-testid="security-live-tests"]')!.textContent).toContain('public key read from Supabase')
    expect(host.querySelector('[data-testid="security-key-problem"]')).toBeNull()
  })

  it("an advisor finding says it came from Supabase's advisor and links its steps; a settings finding says its test did not run", async () => {
    state.data = noKeyRun({ on: true, publicKey: null, problem: 'x' })
    render()
    const text = async (i: number) => (await openFinding([...host.querySelectorAll('[data-testid="security-finding"]')][i]!)).textContent!
    expect(await text(0)).toContain('The live test did not run this time')
    expect(await text(1)).toContain("From Supabase's security advisor.")
    expect(await text(1)).not.toContain('There is no live test')
  })

  it("an advisor finding links Supabase's steps for it", async () => {
    state.data = noKeyRun({ on: true, publicKey: null, problem: 'x' })
    render()
    const rows = [...host.querySelectorAll('[data-testid="security-finding"]')]
    const drawer = await openFinding(rows[1]!)
    expect(drawer.querySelector('a[href^="https://supabase.com/docs/"]')).not.toBeNull()
    for (const row of rows) expect((await openFinding(row)).textContent).not.toContain('No live test ran for this one')
  })

  it('an INFO lint offers "Meant to be this way?" but no "Fix it"', async () => {
    state.data = noKeyRun({ on: true, publicKey: null, problem: 'x' })
    render()
    const info = [...host.querySelectorAll('[data-testid="security-finding"]')][2]!
    expect([...info.querySelectorAll('button')].some((b) => b.textContent === 'Fix it')).toBe(false)
    const drawer = await openFinding(info)
    expect([...drawer.querySelectorAll('button')].some((b) => b.textContent === 'Fix it')).toBe(false)
    expect(drawer.querySelector('[data-testid="security-accept"]')).not.toBeNull()
  })
})

async function type(input: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const button = (el: Element, text: string) => [...el.querySelectorAll('button')].find((b) => b.textContent === text)

/** The decide route as the server answers it: one result per id. */
function decideAnswers(outcome: string, detail = 'done') {
  state.respond = (path, body) => {
    if (!path.endsWith('/security-check/decide')) return { ok: true, data: {} }
    const ids = (JSON.parse(body ?? '{}') as { reportIds: string[] }).reportIds
    return { ok: true, data: { results: ids.map((id) => ({ reportId: id, title: `finding ${id}`, outcome, detail })) } }
  }
}

describe('accepting a finding', () => {
  it('a finding back open because new objects appeared since its acceptance names them', async () => {
    state.data = response({ findings: [finding({ ruleId: 'supabase_advisor', probe: null, evidence: null, migration: null, target: { kind: 'advisor', name: 'rls_enabled_no_policy' }, newSinceAccepted: ['ai_scan_runs', 'ai_scan_settings'] })] })
    render()
    expect(host.querySelector('[data-testid="security-finding"]')!.textContent).toContain('Back open')
    await openFinding()
    // Walk r9 #38: the names are database objects, said so and shown as code, not as words.
    const line = host.querySelector('[data-testid="security-new-since-accepted"]')!
    expect(line.textContent).toBe('Why it is open againBack open: you accepted it for the database objects it named then. It now also names 2 more: ai_scan_runs, ai_scan_settings. Accept it again if these are meant to be this way too.')
    expect([...line.querySelectorAll('code')].map((c) => c.textContent)).toEqual(['ai_scan_runs', 'ai_scan_settings'])
  })

  it('needs a reason, then accepts and closes its report in one request, and shows the result', async () => {
    state.data = response({ findings: [finding({ target: { kind: 'table', name: 'catalog' } })] })
    decideAnswers('accepted', 'Accepted. Its report is closed as works as intended.')
    render()
    const box = await openDecide()
    const accept = button(box, 'Accept for this app')!
    expect(accept.disabled).toBe(true)
    await type(box.querySelector('input')!, 'A public product catalog')
    expect(accept.disabled).toBe(false)
    await act(async () => accept.click())
    // One request: never a settings PUT followed by a report PATCH that can fail on its own.
    expect(state.mutations).toEqual([
      { path: '/v1/admin/projects/p1/security-check/decide', body: JSON.stringify({ action: 'accept', reportIds: ['r1'], reason: 'A public product catalog' }) },
    ])
    const result = host.querySelector('[data-testid="security-result"]')!
    expect(result.textContent).toContain('1 accepted.')
    expect(result.textContent).toContain('Its report is closed as works as intended.')
  })

  it('the status line and lists change the moment the server answers, not after the reload', async () => {
    // usePageData's reload never refetches here: only the decide answer can move the page.
    state.data = response({ findings: [finding({ target: { kind: 'table', name: 'catalog' } })] })
    decideAnswers('accepted', 'Accepted. Its report is closed as works as intended.')
    render()
    // "Ready to ship?" shows it before the finding is opened, and again once the finding is gone.
    const status = () => host.querySelector('[data-testid="security-status"]')!.textContent
    expect(status()).toContain('1 open finding')
    const box = await openDecide()
    await type(box.querySelector('input')!, 'A public product catalog')
    await act(async () => button(box, 'Accept for this app')!.click())
    expect(status()).not.toContain('open finding')
    expect(host.querySelectorAll('[data-testid="security-finding"]')).toHaveLength(0)
    expect(withDecisions(state.data as SecurityCheckResponse, [{ reportId: 'r1', outcome: 'later', reason: 'after launch', until: '2027-01-10' }])?.findings?.[0]).toMatchObject({ state: 'later', later: { until: '2027-01-10', reason: 'after launch' } })
    expect(withDecisions(state.data as SecurityCheckResponse, [{ reportId: 'r1', outcome: 'skipped', reason: null, until: null }])?.findings?.[0]?.state).toBe('open')
  })

  it('accepts every ticked finding with one reason', async () => {
    state.data = response({
      findings: [
        finding({ reportId: 'a1', title: 'Advisor: RLS Enabled No Policy', ruleId: 'supabase_advisor', advisorLevel: 'INFO', target: { kind: 'advisor', name: 'rls_enabled_no_policy' } }),
        finding({ reportId: 'a2', title: 'Advisor: Extension in public', ruleId: 'supabase_advisor', advisorLevel: 'WARN', target: { kind: 'advisor', name: 'extension_in_public' } }),
        finding({ reportId: 'r3', state: 'fixing' }),
      ],
    })
    decideAnswers('accepted')
    render()
    const picks = [...host.querySelectorAll<HTMLInputElement>('[data-testid="security-pick"]')]
    // A finding with a fix running cannot be ticked.
    expect(picks).toHaveLength(2)
    expect(host.querySelector('[data-testid="security-bulk"]')).toBeNull()
    for (const p of picks) await act(async () => p.click())
    const bar = host.querySelector('[data-testid="security-bulk"]')!
    expect(bar.textContent).toContain('2 selected')
    // The shared reason and the decisions open in a drawer (r13): the view holds no form.
    expect(bar.querySelector('input')).toBeNull()
    await act(async () => button(bar, 'Decide…')!.click())
    const decideDrawer = document.body.querySelector('[data-testid="security-bulk-drawer"]')!
    await type(decideDrawer.querySelector('input')!, 'Server-only, checked by hand')
    await act(async () => button(decideDrawer, 'Accept 2 as meant to be')!.click())
    expect(state.mutations).toEqual([
      { path: '/v1/admin/projects/p1/security-check/decide', body: JSON.stringify({ action: 'accept', reportIds: ['a1', 'a2'], reason: 'Server-only, checked by hand' }) },
    ])
    expect(host.querySelector('[data-testid="security-result-sentence"]')!.textContent).toBe('2 accepted.')
  })

  it('fixes ticked findings together in one pull request, the main action of the bar', async () => {
    state.data = response({ findings: [finding({ reportId: 'a1' }), finding({ reportId: 'a2', title: 'Table open: posts' })] })
    state.respond = (path) =>
      path.endsWith('/fixes/together')
        ? { ok: true, data: { via: 'worker', lane: { id: 'l1', name: 'glot-a' }, groups: [{ leadReportId: 'a1', reportIds: ['a1', 'a2'] }], skipped: [], splitReason: null, notStarted: [] } }
        : { ok: true, data: {} }
    render()
    for (const p of host.querySelectorAll<HTMLInputElement>('[data-testid="security-pick"]')) await act(async () => p.click())
    const bar = host.querySelector('[data-testid="security-bulk"]')!
    await act(async () => button(bar, 'Fix 2 together')!.click())
    expect(state.mutations).toEqual([{ path: '/v1/admin/projects/p1/fixes/together', body: JSON.stringify({ reportIds: ['a1', 'a2'], via: 'auto' }) }])
    const result = host.querySelector('[data-testid="security-result"]')!
    expect(host.querySelector('[data-testid="security-result-sentence"]')!.textContent).toBe('One pull request for 2 findings, on your worker lane glot-a.')
    expect(result.textContent).toContain('The pull request, with 1 other finding.')
    expect(result.textContent).toContain('Your worker takes it after what it is working on now.')
  })

  it('sets ticked findings for later, to a day ahead', async () => {
    state.data = response({ findings: [finding({ reportId: 'a1' }), finding({ reportId: 'a2' })] })
    decideAnswers('later')
    render()
    for (const p of host.querySelectorAll<HTMLInputElement>('[data-testid="security-pick"]')) await act(async () => p.click())
    const bar = host.querySelector('[data-testid="security-bulk"]')!
    await act(async () => button(bar, 'Decide…')!.click())
    const decideDrawer = document.body.querySelector('[data-testid="security-bulk-drawer"]')!
    await type(decideDrawer.querySelector('input')!, 'After users move to the new version')
    await act(async () => button(decideDrawer, 'Fix 2 later')!.click())
    const body = JSON.parse(state.mutations[0]!.body!) as { action: string; until: string }
    expect(body.action).toBe('later')
    expect(body.until).toBe(dayAfter(90))
  })

  // 2026-12-24: the second request failing said only "Nothing changed." and cleared every tick.
  it('a second request that fails: says how far it came and keeps the rest ticked', async () => {
    state.data = response({ findings: Array.from({ length: 5 }, (_, i) => finding({ reportId: `f${i}` })) })
    decideAnswers('later')
    const firstRequest = state.respond
    state.respond = (path, body) => (state.mutations.length > 1 ? { ok: false, error: { code: 'INTERNAL', message: 'The database did not answer.' } } : firstRequest!(path, body))
    act(() => root.render(createElement(MemoryRouter, { initialEntries: ['/security'] }, createElement(ToastProvider, null, createElement(SecurityPage)))))
    await act(async () => host.querySelectorAll<HTMLInputElement>('[data-testid="security-pick"]').forEach((p) => p.click()))
    await act(async () => button(host.querySelector('[data-testid="security-bulk"]')!, 'Decide…')!.click())
    const decideDrawer = document.body.querySelector('[data-testid="security-bulk-drawer"]')!
    await type(decideDrawer.querySelector('input')!, 'After users move to the new version')
    await act(async () => button(decideDrawer, 'Fix 5 later')!.click())
    expect(state.mutations.map((m) => JSON.parse(m.body!).reportIds.length)).toEqual([3, 2])
    expect(document.body.textContent).toContain('Stopped after 3 of 5')
    expect(document.body.textContent).toContain('The database did not answer. 2 more are still ticked.')
    expect(host.querySelector('[data-testid="security-bulk"]')!.textContent).toContain('2 selected')
  })

  it('sends as many at a time as the server takes', async () => {
    expect((await vi.importActual<{ DECIDE_AT_ONCE: number }>('../lib/securityCheckView')).DECIDE_AT_ONCE).toBe(100)
  })

  it('an accepted finding can be reopened from Closed', async () => {
    state.data = response({ findings: [finding({ state: 'accepted', accepted: { reason: 'Public catalog', at: '2026-12-02' } })] })
    decideAnswers('reopened')
    render('history')
    await act(async () => button(host, 'Show 1 closed')!.click())
    const closed = host.querySelector('[data-testid="security-closed"]')!
    expect(closed.textContent).toContain('Public catalog')
    await act(async () => button(closed, 'Reopen')!.click())
    expect(state.mutations).toEqual([{ path: '/v1/admin/projects/p1/security-check/decide', body: JSON.stringify({ action: 'reopen', reportIds: ['r1'] }) }])
  })

  it('a finding set for later is listed with its day and can come back now, and is not counted open', async () => {
    state.data = response({ findings: [finding({ state: 'later', later: { until: '2027-03-01', reason: 'After adoption', at: '2026-12-04' } })] })
    render()
    expect(host.querySelector('[data-testid="security-findings"]')).toBeNull()
    const later = host.querySelector('[data-testid="security-later"]')!
    expect(later.textContent).toContain('Back on 2027-03-01')
    const detail = await openFinding(later.querySelector('[data-testid="security-finding"]')!)
    expect(detail.textContent).toContain('After adoption')
    await act(async () => button(detail, 'Bring back now')!.click())
    expect(JSON.parse(state.mutations[0]!.body!)).toEqual({ action: 'reopen', reportIds: ['r1'] })
  })

  it('is offered only on open findings', async () => {
    state.data = response({ findings: [finding({ state: 'merged_not_live' })] })
    render()
    expect(host.querySelector('[data-testid="security-pick"]')).toBeNull()
    expect((await openFinding()).querySelector('[data-testid="security-accept"]')).toBeNull()
  })
})

describe('Fix all', () => {
  const sql = 'alter table public.notes enable row level security;'
  const findings = () => [
    finding({ reportId: 'f1', migration: sql }),
    finding({ reportId: 'f2', title: 'Table open: posts', migration: sql }),
    finding({ reportId: 'f3', title: 'Advisor: definers', ruleId: 'supabase_advisor', advisorLevel: 'WARN', migration: '-- revoke execute on function public.x() from authenticated;', target: { kind: 'advisor', name: 'authenticated_security_definer_function_executable' } }),
    finding({ reportId: 'f4', title: 'Advisor: no policy', ruleId: 'supabase_advisor', advisorLevel: 'INFO', migration: null, target: { kind: 'advisor', name: 'rls_enabled_no_policy' } }),
  ]

  // ADR 0111 (2026-12-04): Fix all is ONE request for one pull request (the fewest when they do not
  // fit), not one dispatch per finding. The server says which stayed out and why.
  it('starts only the findings with a real migration, after a confirm, in one pull request, and says what it skipped and why', async () => {
    state.data = response({ findings: findings() })
    state.respond = (path) =>
      path.endsWith('/fixes/together')
        ? { ok: true, data: { via: 'cloud', lane: null, agent: 'claude_code', groups: [{ leadReportId: 'f1', reportIds: ['f1'], dispatchId: 'd1' }], skipped: [{ reportId: 'f2', code: 'already_fixing', reason: 'A fix is already running for it.' }], splitReason: null, notStarted: [] } }
        : { ok: true, data: {} }
    render()
    await act(async () => (host.querySelector('[data-testid="security-fix-all"]') as HTMLButtonElement).click())
    // Nothing starts before the confirm.
    expect(state.mutations).toEqual([])
    await act(async () => button(document.body, 'Start the fix')!.click())
    expect(state.mutations).toEqual([{ path: '/v1/admin/projects/p1/fixes/together', body: JSON.stringify({ reportIds: ['f1', 'f2'], via: 'auto' }) }])
    const result = host.querySelector('[data-testid="security-result"]')!
    expect(host.querySelector('[data-testid="security-result-sentence"]')!.textContent).toBe('One pull request for 1 finding, on Mushi Mushi (Claude). 3 findings skipped.')
    expect(result.textContent).toContain('A fix is already running for it.')
    expect(result.textContent).toContain('the proposed migration only lists options')
    expect(result.textContent).toContain('Nothing to fix: accept it')
    // What the scan left out is on the result too, by count: why is said once, under What this run checked.
    expect(result.textContent).toContain('The last scan did not run 1 check: see What this run checked.')
    // What this run checked is in History (r13); the result stays on screen across views.
    const history = [...host.querySelectorAll<HTMLElement>('[role="tab"]')].find((a) => a.textContent === 'History')!
    await act(async () => history.click())
    expect(host.querySelector('[data-testid="security-not-checked"]')!.textContent).toContain('Live test: one user reads another')
    expect(host.querySelector('[data-testid="security-result"]')).not.toBeNull()
  })

  it('a finding whose draft only lists options has no Fix it, and says what to do instead', async () => {
    state.data = response({ findings: [findings()[2]!] })
    render()
    const row = host.querySelector('[data-testid="security-finding"]')!
    const drawer = await openFinding(row)
    expect(button(drawer, 'Fix it')).toBeUndefined()
    expect(drawer.querySelector('[data-testid="security-advice-only"]')!.textContent).toContain('options only, copy the lines you want or accept it')
    // It can still be accepted or set for later.
    expect(drawer.querySelector('[data-testid="security-accept"]')).not.toBeNull()
  })

  it('a commented-out draft is advice, not a fix, block comments included', () => {
    const plan = fixAllPlan([...findings(), finding({ reportId: 'f5', migration: '/* revoke execute on function public.x() from anon; */' })])
    expect(plan.fix.map((f) => f.reportId)).toEqual(['f1', 'f2'])
    expect(plan.skip.map((s) => s.f.reportId)).toEqual(['f3', 'f4', 'f5'])
  })

  it('while Fix all runs, every other action waits, so nothing starts twice', async () => {
    state.data = response({ findings: findings() })
    render()
    await openFinding()
    await act(async () => (host.querySelector('[data-testid="security-fix-all"]') as HTMLButtonElement).click())
    // Start it, and look before its dispatches settle.
    act(() => { button(document.body, 'Start the fix')!.click() })
    const fixButtons = [...host.querySelectorAll('[data-testid="security-finding-detail"] button')].filter((b) => b.textContent === 'Fix it') as HTMLButtonElement[]
    expect(fixButtons.length).toBeGreaterThan(0)
    expect(fixButtons.every((b) => b.disabled)).toBe(true)
    await act(async () => { await Promise.resolve() })
  })
})

describe('made outside your migrations', () => {
  it('says where it came from, offers Fix it for its draft, and lists the check when it did not run', async () => {
    const sql = 'drop policy if exists api_keys_owner_insert on public.api_keys;\ncreate policy api_keys_owner_insert on public.api_keys for insert to authenticated with check ((auth.uid() = owner_id));'
    state.data = response({
      lastRun: { ...response().lastRun!, summary: { ...response().lastRun!.summary!, notChecked: [{ check: 'drift', reason: 'No GitHub repo is connected to this app, so Mushi cannot compare your live database with your migrations. Connect it under Connect › GitHub.' }] } },
      findings: [finding({ reportId: 'd1', title: 'Policies and functions made outside your migrations', severity: 'medium', ruleId: 'live_only', probe: null, evidence: null, target: { kind: 'drift', name: 'objects' }, migration: sql })],
    })
    render()
    const row = await openFinding()
    expect(row.textContent).toContain("Found by comparing your live database with your repo's SQL files.")
    expect(button(row, 'Fix it')).toBeDefined()
    expect(row.querySelector('[data-testid="security-accept"]')).not.toBeNull()
    render('history')
    expect(host.querySelector('[data-testid="security-not-checked"]')!.textContent).toContain('Not checked: Policies and functions made outside your migrations. No GitHub repo is connected')
  })

  // Each object has a block in the draft; its first line says whether Fix it keeps or removes it.
  const DRIFT = [
    '-- These functions exist in your live database, but no SQL file in acme/app@aaaaaaa creates them.',
    '',
    '-- object: public.grant_admin | keep',
    '-- drop| drop function if exists public.grant_admin(uid uuid);',
    'create or replace function public.grant_admin(uid uuid) returns void language sql security definer as $$ select 1 $$;',
    '',
    '-- object: public.execute_sql | keep',
    '-- drop| drop function if exists public.execute_sql(sql text);',
    'create or replace function public.execute_sql(sql text) returns jsonb language sql security definer as $$ select null $$;',
  ].join('\n')
  const driftFinding = () => finding({ reportId: 'd1', title: 'Policies and functions made outside your migrations', severity: 'medium', ruleId: 'live_only', probe: null, evidence: null, target: { kind: 'drift', name: 'objects' }, migration: DRIFT })
  /** One object's Keep or Remove button, and what each object is set to. */
  const choice = (row: Element, target: string, word: 'Keep' | 'Remove') =>
    [...row.querySelectorAll(`[role="radiogroup"][aria-label="Keep or remove ${target}"] [role="radio"]`)].find((b) => b.textContent === word) as HTMLButtonElement
  const choices = (row: Element) => [...row.querySelectorAll('[data-testid="security-drift-row"] [role="radio"][aria-checked="true"]')].map((b) => b.textContent)
  const tick = async (row: Element, target: string) => {
    await act(async () => (choice(row, target, 'Remove')).click())
  }

  it('tick one to remove: Fix it says what is removed and kept, needs a reason, saves the choice, then starts the fix', async () => {
    state.data = response({ findings: [driftFinding()] })
    state.respond = (path) => path.endsWith('/security-check/decide')
      ? { ok: true, data: { results: [{ reportId: 'd1', title: 'Policies and functions made outside your migrations', outcome: 'chosen', detail: 'Set to remove 1 (public.execute_sql); 1 kept.' }] } }
      : { ok: true, data: {} }
    render()
    const row = await openFinding()
    expect(choices(row)).toEqual(['Keep', 'Keep'])
    await tick(row, 'public.execute_sql')
    await act(async () => button(row, 'Fix it')!.click())
    // Nothing is sent before the confirm.
    expect(state.mutations).toEqual([])
    const dialog = document.body.querySelector('[data-testid="security-drift-confirm"]')!
    expect(document.body.textContent).toContain('Fix it: remove 1, keep 1?')
    expect(dialog.textContent).toContain('Remove (dropped): public.execute_sql')
    expect(dialog.textContent).toContain('Keep (written down as it is live): public.grant_admin')
    // Before Fix it: which checks a new migration can break, and that nothing merges red.
    expect(dialog.querySelector('[data-testid="security-drift-checks-note"]')!.textContent).toBe(
      'Adding a migration can make checks that count files fail. Mushi Mushi updates the migration counts your READMEs state in the same pull request. If another check still fails, the pull request shows which one, and Mushi Mushi merges nothing until checks pass.',
    )
    const start = button(document.body, 'Start the fix')!
    expect(start.disabled).toBe(true)
    await type(dialog.querySelector('input')!, 'Nothing calls it any more')
    expect(start.disabled).toBe(false)
    await act(async () => start.click())
    expect(state.mutations).toEqual([
      { path: '/v1/admin/projects/p1/security-check/decide', body: JSON.stringify({ action: 'remove', reportIds: ['d1'], objects: ['public.execute_sql'], reason: 'Nothing calls it any more' }) },
      { path: '/v1/admin/fixes/dispatch', body: JSON.stringify({ reportId: 'd1', projectId: 'p1' }) },
    ])
    expect(host.querySelector('[data-testid="security-result-sentence"]')!.textContent).toBe('1 choice saved, 1 fix started.')
  })

  it('a choice that did not save never starts a fix with the old draft', async () => {
    state.data = response({ findings: [driftFinding()] })
    state.respond = (path) => path.endsWith('/security-check/decide') ? { ok: false, error: { code: 'RUN_IN_PROGRESS', message: 'A security check of this app is running. Try again when it finishes.' } } : { ok: true, data: {} }
    render()
    const row = await openFinding()
    await tick(row, 'public.execute_sql')
    await act(async () => button(row, 'Fix it')!.click())
    await type(document.body.querySelector('[data-testid="security-drift-confirm"] input') as HTMLInputElement, 'Nothing calls it')
    await act(async () => button(document.body, 'Start the fix')!.click())
    expect(state.mutations.map((m) => m.path)).toEqual(['/v1/admin/projects/p1/security-check/decide'])
    const result = host.querySelector('[data-testid="security-result"]')!
    expect(result.textContent).toContain('A security check of this app is running. Try again when it finishes. No fix started.')
  })

  it('with the choice unchanged, Fix it starts the fix with no reason asked and nothing saved', async () => {
    state.data = response({ findings: [driftFinding()] })
    render()
    const row = await openFinding()
    await act(async () => button(row, 'Fix it')!.click())
    expect(document.body.textContent).toContain('Fix it: remove 0, keep 2?')
    expect(document.body.querySelector('[data-testid="security-drift-confirm"] input')).toBeNull()
    await act(async () => button(document.body, 'Start the fix')!.click())
    expect(state.mutations).toEqual([{ path: '/v1/admin/fixes/dispatch', body: JSON.stringify({ reportId: 'd1', projectId: 'p1' }) }])
  })

  it('no removal ever starts ticked, even one saved earlier: removing is always a fresh tick', async () => {
    // A draft where one object was saved as "remove" (an earlier choice).
    state.data = response({ findings: [{ ...driftFinding(), migration: DRIFT.replace('-- object: public.execute_sql | keep', '-- object: public.execute_sql | remove') }] })
    render()
    const drawer = await openFinding()
    expect(choices(drawer)).toEqual(['Keep', 'Keep'])
  })

  it('a database other apps share: the list is read-only, with no tick boxes, no Fix it and one line saying why', async () => {
    state.data = response({ findings: [driftFinding()], sharedDatabase: { apps: ['hhtp', 'yen-yen'], elsewhere: 0 } })
    render()
    const row = await openFinding()
    expect(row.querySelectorAll('[data-testid="security-drift-row"]')).toHaveLength(0)
    expect(row.querySelector('[data-testid="security-drift-objects"]')).toBeNull()
    expect(button(row, 'Fix it')).toBeUndefined()
    expect(row.querySelector('[data-testid="security-drift-shared-line"]')!.textContent).toBe("This database is shared by hhtp and yen-yen. Mushi Mushi can't tell which app owns these objects yet, so it won't drop any.")
    // Grouped and named for reading: functions together, no schema (2026-12-05); the full name is the title.
    expect(row.querySelector('[data-testid="security-drift-shared"]')!.textContent).toContain('Database functionsgrant_adminexecute_sql')
    expect(row.querySelector('[data-testid="security-drift-shared"] [title="public.execute_sql"]')!.textContent).toBe('execute_sql')
    // Accepting it as it is stays possible.
    expect(row.querySelector('[data-testid="security-accept"]')).not.toBeNull()
    // G7 (2026-12-06): no proposed migration listing other apps' objects; Scan now sorts them.
    expect(row.textContent).not.toContain('Proposed migration')
    expect(row.querySelector('pre')).toBeNull()
    expect(row.querySelector('[data-testid="security-drift-shared-rescan"]')!.textContent).toContain('Scan now')
  })

  it('a shared database the scan sorted by owner: only this app\'s own get tick boxes; the unclaimed are listed read-only', async () => {
    const drift = { sharedWith: ['yen-yen'], owned: ['public.grant_admin'], unclaimed: ['public.hear_hear_x', 'public.kenji_y'], unclaimedCount: 25, excludedCount: 4, ownerNote: null }
    // The draft holds only the owned object.
    const owned = DRIFT.split('\n\n-- object: public.execute_sql')[0]!
    state.data = response({ findings: [{ ...driftFinding(), migration: owned, drift, savedRemove: ['public.grant_admin'] }], sharedDatabase: { apps: ['yen-yen'], elsewhere: 0 } })
    render()
    const row = await openFinding()
    expect([...row.querySelectorAll('[data-testid="security-drift-row"] [role="radiogroup"]')].map((g) => g.getAttribute('aria-label'))).toEqual(['Keep or remove public.grant_admin'])
    expect(choices(row)).toEqual(['Keep'])
    expect(button(row, 'Fix it')).toBeDefined()
    const un = row.querySelector('[data-testid="security-drift-unclaimed"]')!
    expect(un.querySelectorAll('input')).toHaveLength(0)
    expect(un.textContent).toContain("This database is shared by yen-yen. Only objects Mushi Mushi can tell are this app's own can be removed.")
    expect(un.textContent).toContain("Not in any connected app's migrations (25): listed, never removed")
    expect(un.textContent).toContain('public.hear_hear_x')
    expect(un.textContent).toContain('and 5 more')
    expect(un.textContent).toContain("4 more belong to yen-yen, so they are left out here.")
    // A plan saved before this page asked again is named as waiting, and its box is not ticked.
    expect(row.querySelector('[data-testid="security-drift-saved"]')!.textContent).toBe('Waiting for your confirmation: 1 object was saved to remove before this page asked again, marked in the list below. Nothing drops it until you set it to Remove there and press Fix it.')
    // The name is marked in the folded list, not printed in the sentence (2026-12-05: no raw names in view).
    const marked = row.querySelector('[data-testid="security-drift-saved-mark"]')!
    expect(marked.closest('tr')!.querySelector('[title="public.grant_admin"]')).not.toBeNull()
    expect(comprehensionProblems(host)).toEqual([])
    act(() => root.unmount())
    root = createRoot(host)
    state.data = response({ findings: [{ ...driftFinding(), migration: owned, drift, savedRemove: ['public.grant_admin'], savedRemoveConfirmed: true }], sharedDatabase: { apps: ['yen-yen'], elsewhere: 0 } })
    render()
    expect((await openFinding()).querySelector('[data-testid="security-drift-saved"]')!.textContent).toBe('Saved to remove earlier: 1 object, marked in the list below. Set it to Remove again to keep that choice; otherwise Fix it keeps it and asks why.')
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('a shared database where nothing is this app\'s: no tick boxes, no Fix it, the reason on the line', async () => {
    const drift = { sharedWith: ['app-b'], owned: [], unclaimed: ['public.x'], unclaimedCount: 1, excludedCount: 0, ownerNote: 'Mushi could not read the migrations of app-b, which uses this database too.' }
    state.data = response({ findings: [{ ...driftFinding(), migration: null, drift }], sharedDatabase: { apps: ['app-b'], elsewhere: 0 } })
    render()
    const row = await openFinding()
    expect(row.querySelectorAll('[data-testid="security-drift-row"]')).toHaveLength(0)
    expect(button(row, 'Fix it')).toBeUndefined()
    expect(row.querySelector('[data-testid="security-drift-shared-line"]')!.textContent).toContain('Mushi could not read the migrations of app-b')
  })

  it('reads: one sentence on what Fix it does, the objects in a closed table, then the SQL, closed too', async () => {
    const policies = [
      '-- object: public.notes.notes_owner_select | keep',
      'create policy notes_owner_select on public.notes for select using (true);',
      '',
      '-- object: public.notes.Service role only | keep',
      'create policy "Service role only" on public.notes for all using (false);',
    ].join('\n')
    state.data = response({ findings: [{ ...driftFinding(), migration: `${DRIFT}\n\n${policies}` }] })
    render()
    const row = await openFinding()
    expect(row.textContent).toContain("4 objects exist live but in none of your repo's SQL files. Fix it writes them into a migration as they are, so your repo matches.")
    const table = row.querySelector('[data-testid="security-drift-objects"]')!
    const folded = table.closest('details') as HTMLDetailsElement
    expect(folded.open).toBe(false)
    expect(folded.querySelector('summary')!.textContent).toBe('Review the 4 objects')
    const cells = [...table.querySelectorAll('tbody tr')].map((tr) => [...tr.querySelectorAll('td')].slice(0, 3).map((td) => td.textContent))
    expect(cells).toEqual([
      ['grant_admin', 'Function', 'none'],
      ['execute_sql', 'Function', 'none'],
      ['notes_owner_select', 'Access rule', 'notes'],
      ['Service role only', 'Access rule', 'notes'],
    ])
    await tick(row, 'public.notes.Service role only')
    expect(choices(row)).toEqual(['Keep', 'Keep', 'Keep', 'Remove'])
    expect(folded.querySelector('summary')!.textContent).toBe('Review the 4 objects (1 to remove)')
    // The choice goes back to Keep the same way.
    await act(async () => choice(row, 'public.notes.Service role only', 'Keep').click())
    expect(folded.querySelector('summary')!.textContent).toBe('Review the 4 objects')
    // The SQL comes after the objects, closed, and says the choices are not in it yet.
    const sql = row.querySelector('[data-testid="security-migration"]')!
    expect(folded.compareDocumentPosition(sql) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(sql.textContent).toContain('View SQL')
    expect(row.querySelector('pre')).toBeNull()
    expect(row.querySelector('[data-testid="security-migration-original"]')!.textContent).toContain('Your Keep and Remove choices apply when you press Fix it.')
    // The page reads: the SQL names sit only inside the closed list.
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('a database other apps share: its drift finding is never in a bulk action, even ticked before a reload (2026-12-05)', async () => {
    const other = finding({ reportId: 'a1', title: 'Table open: posts' })
    const sorted = { sharedWith: ['yen-yen'], owned: ['public.grant_admin'], unclaimed: [], unclaimedCount: 0, excludedCount: 0, ownerNote: null }
    decideAnswers('accepted')
    // Before a scan knew the database is shared, both rows could be ticked.
    state.data = response({ findings: [driftFinding(), other] })
    render()
    for (const p of host.querySelectorAll<HTMLInputElement>('[data-testid="security-pick"]')) await act(async () => p.click())
    expect(host.querySelector('[data-testid="security-bulk"]')!.textContent).toContain('2 selected')
    // The next read says it is shared, read-only or sorted by owner alike: the drift row has no box
    // and leaves the selection, so no bulk action (accept, later, fix together) can carry it.
    for (const drift of [undefined, sorted]) {
      state.data = response({ findings: [{ ...driftFinding(), ...(drift ? { drift } : {}) }, other], sharedDatabase: { apps: ['yen-yen'], elsewhere: 0 } })
      render()
      const driftRow = [...host.querySelectorAll('[data-testid="security-finding"]')].find((r) => r.textContent?.includes('made outside your migrations'))!
      expect(driftRow.querySelector('[data-testid="security-pick"]')).toBeNull()
      expect(host.querySelectorAll('[data-testid="security-pick"]')).toHaveLength(1)
      const bar = host.querySelector('[data-testid="security-bulk"]')!
      expect(bar.textContent).toContain('1 selected')
      expect(bar.querySelector('[data-testid="security-fix-together"]')).toBeNull()
    }
    const bar = host.querySelector('[data-testid="security-bulk"]')!
    await act(async () => button(bar, 'Decide…')!.click())
    const decideDrawer = document.body.querySelector('[data-testid="security-bulk-drawer"]')!
    await type(decideDrawer.querySelector('input')!, 'Checked by hand')
    await act(async () => button(decideDrawer, 'Accept 1 as meant to be')!.click())
    expect(state.mutations).toEqual([
      { path: '/v1/admin/projects/p1/security-check/decide', body: JSON.stringify({ action: 'accept', reportIds: ['a1'], reason: 'Checked by hand' }) },
    ])
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('Fix all leaves it alone: keeping or removing each object is the person\'s call', () => {
    const plan = fixAllPlan([finding({}), driftFinding()])
    expect(plan.fix.map((f) => f.reportId)).toEqual(['r1'])
    expect(plan.skip).toEqual([{ f: expect.objectContaining({ reportId: 'd1' }), why: 'Choose which objects to keep and which to remove first: use Fix it on its own row.' }])
  })
})

describe('statusLine with findings set for later', () => {
  it('never says "nothing found" while one waits', () => {
    const d = response({ findings: [finding({ state: 'later', later: { until: '2027-03-01', reason: null, at: null } })] })
    expect(statusLine(d)).toEqual({ tone: 'warn', text: 'Nothing open now, but 1 set for later (the first comes back on 2027-03-01). 1 check was not run.' })
    const both = response({ findings: [finding({}), finding({ reportId: 'r2', state: 'later', later: { until: '2027-01-10', reason: null, at: null } })] })
    expect(statusLine(both).text).toBe('1 open finding, 1 proven by a live test, 1 set for later (the first comes back on 2027-01-10).')
  })
})

describe('statusLine', () => {
  it('never claims the app is secure', () => {
    for (const d of [null, response(), response({ lastRun: null }), response({ available: false }), response({ running: true })]) {
      expect(statusLine(d).text.toLowerCase()).not.toMatch(/\bsecure\b/)
    }
  })
})

describe('test logins (Settings › Security since r13)', () => {
  const renderSettings = (settings = response().settings!) => {
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(LiveTestSettings, { projectId: 'p1', settings, summary: null, onSaved: () => {} })))
    })
  }
  const loginInputs = () => {
    const details = host.querySelector('#live-tests')!
    const all = [...details.querySelectorAll('input')].filter((i) => i.type === 'text' || i.type === 'password' || i.type === 'email' || i.type === '')
    const byLabel = (label: string) => all.find((i) => i.closest('label')?.textContent?.includes(label) || (i.id && details.querySelector(`label[for="${i.id}"]`)?.textContent?.includes(label)))!
    return { aEmail: byLabel('Account A email'), aPassword: byLabel('Account A password'), bEmail: byLabel('Account B email'), bPassword: byLabel('Account B password'), details }
  }

  it('the History view says where live tests stand and links to their setup; the page has no login form', () => {
    state.data = response()
    render('history')
    expect(host.querySelector('[data-testid="security-live-tests"] a')!.getAttribute('href')).toBe('/settings?tab=security#live-tests')
    expect(host.querySelector('input[type="password"]')).toBeNull()
  })

  it('saves login A alone (enough to sign endpoint probes) and never half of B', async () => {
    renderSettings()
    const { aEmail, aPassword, bEmail, details } = loginInputs()
    const save = button(details, 'Save test logins')!
    expect(save.disabled).toBe(true)
    await type(aEmail, 'tester-a@example.test')
    await type(aPassword, 'pw-a-123')
    expect(save.disabled).toBe(false)
    await type(bEmail, 'tester-b@example.test')
    expect(save.disabled).toBe(true)
    await type(bEmail, '')
    await act(async () => save.click())
    expect(state.mutations).toEqual([
      { path: '/v1/admin/projects/p1/security-check/settings', body: JSON.stringify({ testLogins: { a: { email: 'tester-a@example.test', password: 'pw-a-123' } } }) },
    ])
  })

  it('says when only login A is saved, and offers to remove it', () => {
    renderSettings({ ...response().settings!, testLoginASet: true })
    expect(host.querySelector('[data-testid="security-live-tests"]')!.textContent).toContain('test login A saved')
    expect(button(loginInputs().details, 'Remove test logins')).toBeDefined()
  })
})

// ADR 0136: Security › Encryption is never a "Ready to ship?" row (a layer that is not checked never blocks Ready).
describe('SecurityPage › Encryption', () => {
  const pqData = { checkedAt: '2026-12-09T05:40:00Z', status: 'pass', layers: [{ ruleId: 'pq_https_kex', title: '', state: 'ok', reason: "Visitors' browsers already use the new key exchange.", findings: [] }] }
  const tabs = () => [...host.querySelectorAll('[role="tablist"] [role="tab"]')].map((a) => a.textContent)

  it('an Encryption tab and its rows, and Ready to ship? does not count it', () => {
    state.data = response()
    state.extra = { '/pq-readiness': pqData }
    act(() => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/security?view=encryption'] }, createElement(SecurityPage)))
    })
    expect(tabs()).toContain('Encryption')
    expect(host.querySelector('[data-testid="encryption-section"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="encryption-row"]')!.textContent).toContain("Your site's key exchange")
    expect(host.textContent).not.toMatch(/\bsecure\b|quantum-safe/i)
    expect(comprehensionProblems(host)).toEqual([])
  })

  it('loads the Encryption data only while that view is open', () => {
    state.data = response()
    state.extra = { '/pq-readiness': pqData }
    state.paths = []
    act(() => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/security'] }, createElement(SecurityPage)))
    })
    expect(tabs()).toContain('Encryption')
    expect(state.paths.some((p) => p.endsWith('/pq-readiness'))).toBe(false)
  })
})
