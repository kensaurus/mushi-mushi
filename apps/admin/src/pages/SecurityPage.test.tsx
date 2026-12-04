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
import { statusLine, withAccepted } from '../lib/securityCheckView'

const state = vi.hoisted(() => ({
  data: null as unknown,
  mutations: [] as Array<{ path: string; body: string | undefined }>,
}))

vi.mock('../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetchMutate: async (path: string, init?: { body?: string }) => {
    state.mutations.push({ path, body: init?.body })
    return { ok: true, data: {} }
  },
}))
vi.mock('../lib/usePageData', () => ({
  usePageData: () => ({ data: state.data, loading: false, error: null, errorCode: null, isValidating: false, reload: () => {}, lastFetchedAt: null }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => 'p1' }))
vi.mock('../components/PageHeaderBar', async () => {
  const { createElement: h } = await import('react')
  return {
    PageHeaderBar: ({ title, children }: { title: string; children?: unknown }) => h('header', null, h('h1', null, title), children as never),
  }
})

import { SecurityPage } from './SecurityPage'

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
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function render() {
  act(() => {
    root.render(createElement(MemoryRouter, { initialEntries: ['/security'] }, createElement(SecurityPage)))
  })
}

describe('SecurityPage', () => {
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
    expect(rows[0]!.textContent).toContain('Mushi kept no row data')
    // A write policy has no live test at all; the old copy said one "ran" for none.
    expect(rows[1]!.textContent).toContain('From your database settings. There is no live test for this kind of finding.')
    const fix = [...rows[0]!.querySelectorAll('button')].find((b) => b.textContent === 'Fix it')!
    await act(async () => fix.click())
    expect(state.mutations).toEqual([{ path: '/v1/admin/fixes/dispatch', body: JSON.stringify({ reportId: 'r1', projectId: 'p1' }) }])
  })

  it('a merged fix the live project still shows says so and offers a re-test', async () => {
    state.data = response({ findings: [finding({ state: 'merged_not_live' })] })
    render()
    const row = host.querySelector('[data-testid="security-finding"]')!
    expect(row.textContent).toContain('Merged, not live yet')
    expect(row.textContent).toContain('Apply the migration, then re-test')
    const retest = [...row.querySelectorAll('button')].find((b) => b.textContent === 'Re-test')!
    await act(async () => retest.click())
    expect(state.mutations).toEqual([{ path: '/v1/admin/projects/p1/security-check/verify', body: JSON.stringify({ reportId: 'r1' }) }])
  })

  it('with nothing found it lists what was not checked and never says "secure"', () => {
    state.data = response()
    render()
    expect(host.querySelector('[data-testid="security-status"]')!.textContent).toBe('Nothing found in the checks that ran. 1 check was not run.')
    expect(host.querySelector('[data-testid="security-not-checked"]')!.textContent).toContain('Live test: one user reads another')
    expect(host.textContent!.toLowerCase()).not.toMatch(/\bsecure\b/)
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
    render()
    const live = host.querySelector('[data-testid="security-live-tests"]')!.textContent!
    expect(live).not.toContain('read from Supabase')
    expect(live).toContain('no public key')
    expect(host.querySelector('[data-testid="security-key-problem"]')!.textContent).toBe(problem)
    expect(host.querySelector('[data-testid="security-status"]')!.textContent).toBe('3 open findings. None was tested live: Mushi has no public key for this project.')
  })

  it('reads the same from a run made before the server recorded the key source', () => {
    state.data = noKeyRun()
    render()
    expect(host.querySelector('[data-testid="security-live-tests"]')!.textContent).not.toContain('read from Supabase')
    expect(host.querySelector('[data-testid="security-status"]')!.textContent).toContain('None was tested live')
  })

  it('after a run with live tests off, turning them on says the key is read next, not that reading failed', () => {
    state.data = noKeyRun({ on: false, publicKey: null, problem: null })
    render()
    const live = host.querySelector('[data-testid="security-live-tests"]')!.textContent!
    expect(live).not.toContain('could not read')
    expect(live).not.toContain('read from Supabase')
    expect(live).toContain('the next scan reads it')
    expect(host.querySelector('[data-testid="security-status"]')!.textContent).toContain('None was tested live: live tests are turned off for this app.')
  })

  it('says "read from Supabase" only when the run used a key it read there', () => {
    state.data = response({ lastRun: { ...response().lastRun!, summary: { ...response().lastRun!.summary!, liveTests: { on: true, publicKey: 'supabase', problem: null } } } })
    render()
    expect(host.querySelector('[data-testid="security-live-tests"]')!.textContent).toContain('public key read from Supabase')
    expect(host.querySelector('[data-testid="security-key-problem"]')).toBeNull()
  })

  it("an advisor finding says it came from Supabase's advisor and links its steps; a settings finding says its test did not run", () => {
    state.data = noKeyRun({ on: true, publicKey: null, problem: 'x' })
    render()
    const rows = [...host.querySelectorAll('[data-testid="security-finding"]')]
    const text = (i: number) => rows[i]!.textContent!
    expect(text(0)).toContain('The live test did not run this time')
    expect(text(1)).toContain("From Supabase's security advisor. There is no live test for this kind of finding.")
    expect(rows[1]!.querySelector('a[href^="https://supabase.com/docs/"]')).not.toBeNull()
    for (const i of [0, 1, 2]) expect(text(i)).not.toContain('No live test ran for this one')
  })

  it('an INFO lint offers "Meant to be this way?" but no "Fix it"', () => {
    state.data = noKeyRun({ on: true, publicKey: null, problem: 'x' })
    render()
    const info = [...host.querySelectorAll('[data-testid="security-finding"]')][2]!
    expect([...info.querySelectorAll('button')].some((b) => b.textContent === 'Fix it')).toBe(false)
    expect(info.querySelector('[data-testid="security-accept"]')).not.toBeNull()
  })
})

describe('accepting a finding', () => {
  it('needs a reason, keeps the other overrides, records the target, then dismisses the report as works-as-intended', async () => {
    state.data = response({
      findings: [finding({ target: { kind: 'table', name: 'catalog' } })],
      settings: { liveTests: true, publicKeySet: false, testLoginsSet: false, rulesOff: [{ ruleId: 'supabase_advisor', reason: 'noisy' }], severityOverrides: [], accepted: [{ target: 'bucket:logos', reason: 'brand assets', at: '2026-11-30' }], updatedAt: null },
    })
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-02T03:00:00Z'))
    render()
    const box = host.querySelector('[data-testid="security-accept"]')!
    const accept = [...box.querySelectorAll('button')].find((b) => b.textContent === 'Accept for this app')!
    expect(accept.disabled).toBe(true)
    const input = box.querySelector('input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'A public product catalog')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(accept.disabled).toBe(false)
    await act(async () => accept.click())
    expect(state.mutations).toEqual([
      {
        path: '/v1/admin/projects/p1/security-check/settings',
        body: JSON.stringify({ overrides: { rules: { supabase_advisor: { enabled: false, reason: 'noisy' } }, accepted: [{ target: 'bucket:logos', reason: 'brand assets', at: '2026-11-30' }, { target: 'table:catalog', reason: 'A public product catalog', at: '2026-12-02' }] } }),
      },
      { path: '/v1/admin/reports/r1', body: JSON.stringify({ status: 'dismissed', closed_reason: 'working_as_intended' }) },
    ])
    vi.useRealTimers()
  })

  it('keeps the advisor targets an earlier acceptance named when another finding is accepted', () => {
    const settings = { liveTests: true, publicKeySet: false, testLoginsSet: false, rulesOff: [], severityOverrides: [], updatedAt: null, accepted: [{ target: 'advisor:lint_x', reason: 'checked', at: '2026-12-01', only: ['fn_a', 'fn_b'] }] }
    expect(withAccepted(settings, 'table:catalog', 'public catalog', '2026-12-02')).toEqual({
      rules: {},
      accepted: [
        { target: 'advisor:lint_x', reason: 'checked', at: '2026-12-01', only: ['fn_a', 'fn_b'] },
        { target: 'table:catalog', reason: 'public catalog', at: '2026-12-02' },
      ],
    })
  })

  it('is offered only on open findings', () => {
    state.data = response({ findings: [finding({ state: 'merged_not_live' })] })
    render()
    expect(host.querySelector('[data-testid="security-accept"]')).toBeNull()
  })
})

describe('statusLine', () => {
  it('never claims the app is secure', () => {
    for (const d of [null, response(), response({ lastRun: null }), response({ available: false }), response({ running: true })]) {
      expect(statusLine(d).text.toLowerCase()).not.toMatch(/\bsecure\b/)
    }
  })
})
