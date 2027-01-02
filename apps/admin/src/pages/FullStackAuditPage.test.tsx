/**
 * @vitest-environment jsdom
 */

/**
 * Full-stack audit: one list, worst first, beside the check in hand. The first sentence has the server's
 * exact counts; a check that never ran, or could not finish, is never a pass; old links open their check;
 * an audit shows its result as a row and follows the checks it started again.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { FullstackAuditStats } from '../components/fullstack-audit/FullstackAuditStatsTypes'

const mocks = vi.hoisted(() => ({
  wide: true,
  canEdit: true,
  project: 'p1' as string | null,
  reads: {} as Record<string, unknown>,
  reload: vi.fn(),
  fetch: vi.fn(),
  mutate: vi.fn(),
  follow: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), push: vi.fn(), warn: vi.fn() },
}))
vi.mock('../lib/supabase', () => ({ apiFetch: mocks.fetch, invalidateApiCache: vi.fn(), apiFetchMutate: mocks.mutate }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    const key = Object.keys(mocks.reads).find((k) => path?.includes(k))
    return key ? mocks.reads[key] : { data: null, loading: false, error: null, reload: mocks.reload }
  },
}))
vi.mock('../lib/useWideBody', () => ({ useWideBody: () => [() => {}, mocks.wide] }))
vi.mock('../lib/useFocusRefresh', async (original) => ({ ...(await original<object>()), useFocusRefresh: mocks.follow }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: mocks.canEdit }) }))
vi.mock('../lib/toast', () => ({ useToast: () => mocks.toast }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => mocks.project }))
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: ({ children }: { children?: unknown }) => createElement('header', null, children as never) }))

import { checkFindingsFixPrompt, findingFixPrompt } from '../components/gates/CopyFixPromptButton'
import { auditSentence, FullStackAuditPage, unfinishedChecks } from './FullStackAuditPage'

const STATS: FullstackAuditStats = { hasAnyProject: true, projectId: 'p1', projectName: 'Shop', errorCount: 9, warnCount: 9, failedGateCount: 0, topPriority: 'failures' }
const now = new Date().toISOString()
const run = (gate: string, status: string, at = now) => ({ id: `${gate}-run`, gate, status, started_at: at, completed_at: at })
const FINDINGS = {
  runs: [run('api_contract', 'fail'), run('portfolio_radar_vulns', 'warn'), run('crawl', 'error'), run('code_health', 'pass')],
  findings: [
    { id: 'f1', gate_run_id: 'api_contract-run', severity: 'warn', message: 'Response has no total', file_path: 'src/a.ts', line: 3, rule_id: null },
    { id: 'f2', gate_run_id: 'api_contract-run', severity: 'error', message: 'POST /orders body does not match', file_path: 'src/orders.ts', line: 41, rule_id: null },
    { id: 'v1', gate_run_id: 'portfolio_radar_vulns-run', severity: 'warn', message: 'next 16.3.8 has 3 known security holes', file_path: 'pnpm-lock.yaml', line: null, rule_id: 'known_vulnerable_dependency' },
  ],
}
const HOLES = { available: true, lastRun: null, dailyLimit: 5, filedToday: 0, counts: null, groups: [] }
const got = (data: unknown, over: object = {}) => ({ data, loading: false, error: null, reload: mocks.reload, ...over })

let host: HTMLDivElement
let root: Root
let address = ''
function Address() {
  const l = useLocation()
  address = `${l.search}${l.hash}`
  return null
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.clearAllMocks()
  Object.assign(mocks, { wide: true, canEdit: true, project: 'p1' })
  mocks.fetch.mockResolvedValue({ ok: true, data: null })
  mocks.reads = { '/fullstack-audit/stats': got(STATS), '/findings': got(FINDINGS), '/vulnerabilities': got(HOLES), '/db-advisors': got({ projectRef: null, reason: 'no_project_ref' }) }
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  Object.assign(navigator, { clipboard: { writeText: vi.fn(async () => undefined) } })
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

const render = (at = '/fullstack-audit') =>
  act(async () => root.render(createElement(MemoryRouter, { initialEntries: [at] }, createElement(FullStackAuditPage), createElement(Address))))
const names = () => [...host.querySelectorAll('[data-testid="audit-row"]')].map((r) => r.querySelector('a')!.textContent)
const inHand = () => host.querySelector('h3.text-xl')?.textContent ?? null
const button = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim().startsWith(text))
const press = (b: HTMLElement | undefined | null) => act(async () => b!.click())
/** The page follows the audit's checks and the dependency check each on its own. */
const following = () => mocks.follow.mock.calls.slice(-2).some((call) => (call as unknown as [unknown, { enabled: boolean }])[1].enabled)

describe('auditSentence', () => {
  it('states exact counts, never "at least"', () => {
    expect(auditSentence(STATS)).toBe('9 errors and 9 warnings are open.')
  })

  it('never calls a failed read, or an app no check has seen, healthy', () => {
    expect(auditSentence({ ...STATS, topPriority: 'unknown', readError: 'timeout' })).toBe('Mushi Mushi could not count the open findings: timeout. The list below may still load.')
    expect(auditSentence({ ...STATS, errorCount: 0, warnCount: 0, topPriority: 'healthy' }, [], false)).toBe('No check has run for this app yet. That is not a pass.')
  })

  it('never says nothing is open while the list marks a check "Needs you"', () => {
    expect(auditSentence({ ...STATS, errorCount: 0, warnCount: 0 }, [], true, ['Known holes in your dependencies'])).toBe('1 check needs you: Known holes in your dependencies.')
    expect(auditSentence({ ...STATS, errorCount: 0, warnCount: 0 })).toBe('Nothing is open in the newest run of each check.')
  })

  it('names each check that could not finish, and never calls a failing check unfinished', () => {
    expect(auditSentence({ ...STATS, errorCount: 0, warnCount: 0 }, ['API contract'])).toContain('1 check could not finish: API contract.')
    // failedGateCount counts `fail` runs: failing checks, not unfinished ones (2026-11-18).
    expect(auditSentence({ ...STATS, errorCount: 0, warnCount: 0, failedGateCount: 2 })).toBe('2 checks failing.')
  })

  it('reads unfinished checks from the newest run per check (status error), by name', () => {
    expect(unfinishedChecks(null)).toEqual([])
    expect(unfinishedChecks({ runs: [run('api_contract', 'error'), run('schema_drift', 'fail')], findings: [] })).toEqual(['API contract'])
  })
})

describe('findingFixPrompt', () => {
  it('names the check, the file and line, and what to do', () => {
    const text = findingFixPrompt({ gate: 'api_contract', message: 'POST /orders body does not match', file_path: 'src/orders.ts', line: 41 })
    expect(text).toContain('"API contract" check found a problem in src/orders.ts (line 41): POST /orders body does not match.')
    expect(text).toContain('run the tests')
  })

  it('puts every open finding of one check in one prompt (Fix all, 2026-11-19)', () => {
    const text = checkFindingsFixPrompt([
      { gate: 'api_contract', message: 'POST /orders body does not match', file_path: 'src/orders.ts', line: 41 },
      { gate: 'api_contract', message: 'GET /users is never called' },
    ])
    expect(text).toContain('"API contract" check found 2 problems:')
    expect(text).toContain('- POST /orders body does not match (src/orders.ts:41)')
    expect(text).toContain('- GET /users is never called')
  })
})

describe('the list', () => {
  it('puts the checks to look at first and folds the ones that are fine', async () => {
    await render()
    expect(names()).toEqual(['API contract', 'Known holes in your dependencies', 'Live route crawl', 'Database health'])
    expect(button('Checks OK')!.getAttribute('aria-expanded')).toBe('false')
    await press(button('Checks OK'))
    expect(names()).toContain('Code health (bundle size, big files)')
  })

  it('leads with the counts and the prompt for the worst finding, once', async () => {
    await render('/fullstack-audit?item=crawl')
    const status = host.querySelector('[data-testid="audit-status"]')!
    expect(status.textContent).toContain('9 errors and 9 warnings are open. 1 check could not finish: Live route crawl.')
    await press(status.querySelector<HTMLButtonElement>('[data-testid="copy-fix-prompt"]'))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(expect.stringContaining('src/orders.ts (line 41)'))
    // With its check in hand, the pane's own button covers it.
    act(() => root.unmount())
    root = createRoot(host)
    await render('/fullstack-audit?item=api_contract')
    expect(inHand()).toBe('API contract')
    expect(host.querySelector('[data-testid="audit-status"] [data-testid="copy-fix-prompt"]')).toBeNull()
    expect(button('Fix all 2: copy prompt')).toBeDefined()
  })

  it('draws every check as one mark, worst first, and a mark opens its check', async () => {
    await render('/fullstack-audit?item=api_contract')
    const marks = [...host.querySelectorAll<HTMLButtonElement>('[data-testid="state-marks"] button')]
    const words = marks.map((m) => m.getAttribute('aria-label')!)
    expect(words.length).toBeGreaterThan(host.querySelectorAll('[data-testid="audit-row"]').length - 1)
    const rank = (w: string) => ['Needs you', 'Not checked', 'Running', 'OK'].findIndex((x) => w.endsWith(x))
    expect(words.map(rank)).toEqual([...words.map(rank)].sort((a, b) => a - b))
    await press(marks.find((m) => m.getAttribute('aria-label')!.startsWith('Database health'))!)
    expect(inHand()).toBe('Database health')
  })

  it('opens the dependency holes in their own pane, never as findings a second time', async () => {
    await render('/fullstack-audit?item=dependency-holes')
    expect(host.querySelector('[data-testid="known-holes"]')).not.toBeNull()
    expect(host.textContent).not.toContain('next 16.3.8 has 3 known security holes')
  })

  it.each([['#check-api_contract', 'API contract'], ['#dependency-holes', 'Known holes in your dependencies'], ['#check-portfolio_radar_vulns', 'Known holes in your dependencies'], ['#check-code_health', 'Code health (bundle size, big files)'], ['#database-health', 'Database health']])('an old link %s opens its row', async (hash, name) => {
    await render(`/fullstack-audit${hash}`)
    expect(inHand()).toBe(name)
  })

  it('on a phone is the list alone, and a row takes its place', async () => {
    mocks.wide = false
    await render()
    expect(inHand()).toBeNull()
    await press(host.querySelector<HTMLElement>('[data-pane-row="api_contract"] a'))
    expect(address).toBe('?item=api_contract')
    expect(inHand()).toBe('API contract')
  })

  it('says a check in a link has no result, and keeps the list', async () => {
    await render('/fullstack-audit?item=spec_drift')
    expect(host.querySelector('[data-testid="audit-item-missing"]')!.textContent).toBe('The check in this link has no result for this app.')
    expect(names().length).toBeGreaterThan(0)
  })

  it('makes no pass of an app no check has seen', async () => {
    mocks.reads['/findings'] = got({ runs: [], findings: [] })
    mocks.reads['/fullstack-audit/stats'] = got({ ...STATS, errorCount: 0, warnCount: 0, topPriority: 'healthy' })
    await render()
    expect(host.textContent).toContain('No check has run for this app yet. That is not a pass.')
    expect(names()).toEqual(['Known holes in your dependencies', 'Database health'])
    expect(host.querySelector('[data-testid="audit-quiet"]')).toBeNull()
    // Its first step stands in the page, once: a phone keeps the header's buttons under "More".
    expect(host.querySelector('[data-testid="audit-status"]')!.textContent).toContain('Run audit')
    expect(host.querySelector('header')!.textContent).toBe('')
  })

  // Three cases of the section this list replaced (GateFindingsSection): what a capped read may and may not say.
  const design = (status: string) => ({ ...run('design_drift', status), summary: { phase: 'scan' } })
  const colours = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `d${i}`, gate_run_id: 'design_drift-run', severity: 'error', message: `Hex ${i}`, file_path: `src/C${i}.tsx`, line: 1, rule_id: 'off_token_color' }))
  const CAPPED = 'Only the newest 500 findings were read, so a check may have more than its row says.'

  it('lists a check whose newest run is older than the newest 50 runs, and warns of nothing', async () => {
    mocks.reads['/findings'] = got({ runs: [...Array.from({ length: 50 }, (_, i) => ({ ...run('schema_drift', 'pass'), id: `s${i}` })), design('fail')], findings: colours(1) })
    await render()
    expect(names()).toContain('Code off the design tokens')
    expect(host.textContent).not.toContain('newest 50')
    expect(host.textContent).not.toContain(CAPPED)
  })

  it('says a check may have more once the read stops at 500 findings, and only then', async () => {
    mocks.reads['/findings'] = got({ runs: [design('fail')], findings: colours(500) })
    await render()
    expect(host.textContent).toContain(CAPPED)
    act(() => root.unmount())
    root = createRoot(host)
    mocks.reads['/findings'] = got({ runs: [design('fail')], findings: colours(499) })
    await render()
    expect(host.textContent).not.toContain(CAPPED)
  })

  it('names every open design finding of the check, though the list starts short', async () => {
    mocks.reads['/findings'] = got({ runs: [design('fail')], findings: colours(230) })
    await render('/fullstack-audit?item=design_drift')
    expect(host.querySelector('[data-pane-row="design_drift"]')!.textContent).toContain('230 errors')
    expect(button('Fix all 230: copy prompt')).toBeDefined()
    const shown = host.querySelectorAll('[data-testid="gate-finding-row"]').length
    expect(shown).toBeGreaterThan(0)
    expect(button('Show ')!.textContent).toContain(`Show ${230 - shown} more`)
    await press(button('Show '))
    expect(host.querySelectorAll('[data-testid="gate-finding-row"]')).toHaveLength(230)
  })

  it('says which read failed, with a retry, and shows the rest', async () => {
    mocks.reads['/fullstack-audit/stats'] = got(null, { error: 'Network error' })
    await render()
    expect(host.textContent).toContain('The open findings could not be counted')
    expect(names()).toContain('API contract')
    await press(button('Retry'))
    expect(mocks.reload).toHaveBeenCalled()
  })
})

describe('Run audit', () => {
  const AUDIT = { audit_at: now, backend_linked: true, read_errors: ['The table list could not be read, so RLS was not checked.'], summary: { overall: 'unknown' }, findings: [{ severity: 'warn', category: 'advisor', title: 'No fixed search path', detail: 'd' }, { severity: 'error', category: 'api_contract', title: 'In the list already', detail: 'd' }], gate_refresh: { triggered: ['orphan_endpoint'], skipped: [] } }

  it('opens the result as a row, says what could not be read, and follows the checks it started', async () => {
    mocks.fetch.mockImplementation(async (path: string) => (path.endsWith('/audit') ? { ok: true, data: AUDIT } : { ok: true, data: null }))
    await render()
    expect(following()).toBe(false)
    await press(button('Run audit'))
    expect(inHand()).toBe('Audit result')
    const pane = host.querySelector('[data-testid="audit-result"]')!
    expect(pane.textContent).toContain('Incomplete: some checks could not be read')
    expect(pane.textContent).toContain('RLS was not checked')
    expect(pane.textContent).toContain('No fixed search path')
    expect(pane.textContent).not.toContain('In the list already')
    expect(host.querySelector('[data-testid="audit-running"]')!.textContent).toContain('Running: Unused backend endpoints.')
    expect(following()).toBe(true)
  })

  it('says which check gave no result in time', async () => {
    mocks.fetch.mockImplementation(async (path: string) => (path.endsWith('/audit') ? { ok: true, data: AUDIT } : { ok: true, data: null }))
    vi.useFakeTimers()
    try {
      await render()
      await press(button('Run audit'))
      await act(async () => void vi.advanceTimersByTime(5 * 60_000))
      expect(host.querySelector('[data-testid="audit-running"]')!.textContent).toContain('No new result after 5 minutes: Unused backend endpoints.')
    } finally {
      vi.useRealTimers()
    }
  })

  it('is not offered to a viewer, who reads once who can help', async () => {
    await render()
    expect(button('Run audit')).toBeDefined()
    expect(host.querySelector('[data-testid="read-only-line"]')).toBeNull()
    mocks.canEdit = false
    // An app no check has seen puts the button in the page itself.
    for (const findings of [FINDINGS, { runs: [], findings: [] }]) {
      mocks.reads['/findings'] = got(findings)
      act(() => root.unmount())
      root = createRoot(host)
      await render('/fullstack-audit?item=audit')
      expect(button('Run audit')).toBeUndefined()
      expect(host.textContent).not.toContain('Press Run audit')
      expect(host.querySelectorAll('[data-testid="read-only-line"]')).toHaveLength(1)
    }
  })

  it('says why it failed', async () => {
    mocks.fetch.mockImplementation(async (path: string) => {
      if (path.endsWith('/audit')) throw new Error('offline')
      return { ok: true, data: null }
    })
    await render()
    await press(button('Run audit'))
    expect(host.textContent).toContain('The audit could not run. Check your connection and try again.')
    expect(names()).not.toContain('Audit result')
  })
})

describe('Check now', () => {
  it.each([[{ ok: true, data: { queued: true } }], [{ ok: false, error: { code: 'RUN_IN_PROGRESS', message: 'running' } }]])('follows the dependency check, also one that runs already', async (answer) => {
    mocks.mutate.mockResolvedValue(answer)
    await render('/fullstack-audit?item=dependency-holes')
    await press(button('Check now'))
    expect(mocks.mutate).toHaveBeenCalledWith('/v1/admin/projects/p1/vulnerabilities/scan', { method: 'POST', body: '{}' })
    expect(following()).toBe(true)
    expect(mocks.toast.error).not.toHaveBeenCalled()
  })

  it('is not for a viewer', async () => {
    mocks.canEdit = false
    await render('/fullstack-audit?item=dependency-holes')
    expect(button('Check now')!.hasAttribute('disabled')).toBe(true)
  })
})
