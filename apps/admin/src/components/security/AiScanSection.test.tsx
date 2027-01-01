/**
 * @vitest-environment jsdom
 *
 * The "AI and agents" section of /security (ADR 0101): one status line, facts
 * to fix with Fix it and "Meant to be this way?", guesses under "Worth a look"
 * (never filed), MCP tools waiting for approval, what the run read, and never
 * the word "secure".
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AiFindingView, AiScanResponse } from '../../lib/aiScanView'
import { aiStatusLine, closedCoverage, coverageLine, kindsCovered, kindsToAccept, runChanges, scanPlan, withAcceptedKey, withoutAcceptedKey } from '../../lib/aiScanView'

const state = vi.hoisted(() => ({
  data: null as unknown,
  tokens: null as unknown,
  failPaths: [] as string[],
  together: null as unknown,
  mutations: [] as Array<{ path: string; body: string | undefined }>,
}))

vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetchMutate: async (path: string, init?: { body?: string }) => {
    state.mutations.push({ path, body: init?.body })
    if (state.failPaths.some((id) => init?.body?.includes(`"${id}"`))) return { ok: false, error: { message: 'No fix lane for this app.' } }
    if (path.endsWith('/ai-scan/file')) return { ok: true, data: { reportId: 'r-new' } }
    if (path.endsWith('/fixes/together')) return state.together ? { ok: true, data: state.together } : { ok: false, error: { message: 'No fix lane for this app.' } }
    return { ok: true, data: {} }
  },
}))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: path?.endsWith('/tokens') ? state.tokens : state.data, loading: false, error: null, errorCode: null, isValidating: false, reload: () => {}, lastFetchedAt: null }),
}))

import { AiScanSection } from './AiScanSection'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const finding = (over: Partial<AiFindingView> = {}): AiFindingView => ({
  reportId: 'r1',
  key: 'ai_scan:mcp_unpinned:.mcp.json:a:some-mcp',
  ruleId: 'mcp_unpinned',
  title: 'MCP server runs an unpinned package',
  why: 'A new release can change what the tools say and do.',
  fix: 'Pin an exact version.',
  severity: 'medium',
  scanner: 'mcp_config',
  file: '.mcp.json',
  line: 3,
  owasp: ['LLM03', 'ASI04'],
  state: 'open',
  proof: null,
  updatedAt: null,
  ...over,
})

function response(over: Partial<AiScanResponse> = {}): AiScanResponse {
  return {
    available: true,
    githubConnected: true,
    running: false,
    lastRun: {
      id: 'run1',
      origin: 'cli',
      trigger: 'push',
      commitSha: 'abcdef1234',
      startedAt: '2026-12-04T00:00:00Z',
      finishedAt: '2026-12-04T00:00:01Z',
      summary: {
        origin: 'cli',
        commitSha: 'abcdef1234',
        scanned: { agent_rules: 4, mcp_config: 1, llm_calls: 120 },
        complete: { agent_rules: true, mcp_config: true, llm_calls: false },
        modelCallFiles: 3,
        findings: [
          { key: 'k2', ruleId: 'injection_text', severity: 'medium', title: 'Prompt-injection wording in agent instructions', message: 'AGENTS.md:1 contains prompt-injection wording.', file: 'AGENTS.md', line: 1, guess: true, owasp: ['LLM01'], reportId: null, state: 'listed', accepted: null },
        ],
        more: 0,
        toolsToApprove: ['fs:read_file', 'fs:write_file'],
        notChecked: ['Scanned a sub-folder of the repo, so this run closes nothing outside it.'],
        sentence: '1 to fix, 1 worth a look.',
      },
    },
    lastProblem: null,
    findings: [finding(), finding({ reportId: 'r2', key: 'k3', title: 'Old one', state: 'closed_proven', proof: 'A full re-scan no longer finds it.' })],
    settings: { rulesOff: [], accepted: [{ key: 'k9', reason: 'ours', at: '2026-12-01' }], pinnedTools: 0, updatedAt: null },
    ...over,
  }
}

let host: HTMLDivElement
let root: Root
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.mutations = []
  state.failPaths = []
  state.together = null
})
afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render(data: AiScanResponse) {
  state.data = data
  await act(async () => {
    root.render(createElement(MemoryRouter, null, createElement(AiScanSection, { projectId: 'p1' })))
  })
}

const click = async (label: string) => {
  const btn = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)
  if (!btn) throw new Error(`no button ${label}`)
  await act(async () => btn.click())
}

describe('AiScanSection, Worth a look', () => {
  it('Fix it files the item, then starts its fix', async () => {
    await render(response())
    const row = host.querySelector('[data-testid="ai-scan-worth-row"]')!
    const btn = [...row.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Fix it')!
    await act(async () => btn.click())
    expect(state.mutations.map((m) => m.path)).toEqual(['/v1/admin/projects/p1/ai-scan/file', '/v1/admin/fixes/dispatch'])
    expect(JSON.parse(state.mutations[0]!.body!)).toEqual({ key: 'k2' })
    expect(JSON.parse(state.mutations[1]!.body!)).toEqual({ reportId: 'r-new', projectId: 'p1' })
  })

  it('Meant to be this way? keeps the key with its reason and files nothing', async () => {
    await render(response())
    // The reason is asked in a dialog, opened from the row (console IA r13: no form in the view).
    expect(host.querySelector('[data-testid="ai-scan-worth-accept"] input')).toBeNull()
    await act(async () => (host.querySelector('[data-testid="ai-scan-worth-accept"] button') as HTMLButtonElement).click())
    const box = document.body.querySelector('[role="dialog"] input') as HTMLInputElement
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'Read-only and scoped to one project')
      box.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const accept = [...document.body.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === 'Accept for this app')!
    await act(async () => (accept as HTMLButtonElement).click())
    expect(state.mutations.map((m) => m.path)).toEqual(['/v1/admin/projects/p1/ai-scan/settings'])
    expect(JSON.parse(state.mutations[0]!.body!).overrides.accepted).toContainEqual({ key: 'k2', reason: 'Read-only and scoped to one project', at: expect.any(String) })
  })

  it('an item already filed shows under To fix, not twice', async () => {
    await render(response({ findings: [finding(), finding({ reportId: 'r5', key: 'k2', title: 'Prompt-injection wording in agent instructions', state: 'fixing' })] }))
    expect(host.querySelector('[data-testid="ai-scan-worth"]')).toBeNull()
    // The status line (and Ready to ship, which reads it) counts it once too.
    expect(host.querySelector('[data-testid="ai-scan-status"]')?.textContent).toBe('2 to fix.')
    // Only the one being fixed says where its steps are.
    expect(host.querySelectorAll('[data-testid="ai-scan-fixing"]')).toHaveLength(1)
    expect(host.querySelector('[data-testid="ai-scan-fixing"] a')?.getAttribute('href')).toBe('/fixes')
  })
})

describe('AiScanSection', () => {
  it('shows the status line, a fact to fix with its file and line, guesses apart, and the CLI command', async () => {
    await render(response())
    expect(host.querySelector('[data-testid="ai-scan-status"]')?.textContent).toBe('1 to fix, 1 worth a look.')
    const row = host.querySelector('[data-testid="ai-scan-finding"]')!
    expect(row.textContent).toContain('.mcp.json:3')
    expect(row.textContent).toContain('Fix: Pin an exact version.')
    expect(host.querySelector('[data-testid="ai-scan-worth"]')?.textContent).toContain('Prompt-injection wording')
    expect(host.querySelector('[data-testid="ai-scan-cli"]')?.textContent).toContain('npx mushi-mushi security scan --push')
    expect(host.querySelector('[data-testid="ai-scan-coverage"]')?.textContent).toContain('(partial)')
    expect(host.textContent?.toLowerCase()).not.toMatch(/\bsecure\b/)
  })

  it('"Meant to be this way?" suggests a reason that fits the kind of finding', async () => {
    await render(response({ findings: [finding(), finding({ reportId: 'r7', key: 'ai_probe:probe_markup:api.example.com', title: 'Your model writes an image link a message asked for', scanner: 'endpoint_probes', file: null, line: null })] }))
    const placeholders: string[] = []
    for (const open of host.querySelectorAll('[data-testid="ai-scan-accept"] button')) {
      await act(async () => (open as HTMLButtonElement).click())
      placeholders.push((document.body.querySelector('[role="dialog"] input') as HTMLInputElement).placeholder)
      const cancel = [...document.body.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === 'Cancel')!
      await act(async () => (cancel as HTMLButtonElement).click())
    }
    expect(placeholders).toEqual(['Our own package, released with this repo', 'Our app shows replies as plain text'])
  })

  it('a closed finding a person accepted shows why and when, and Reopen takes it off the list and reopens the report', async () => {
    await render(response({ findings: [finding({ reportId: 'r5', key: 'k9', title: 'Your model writes an image link a message asked for', state: 'dismissed' })] }))
    await click('Show 1 closed')
    expect(host.querySelector('[data-testid="ai-scan-accepted-reason"]')!.textContent).toBe('Accepted on 2026-12-01: ours')
    await click('Reopen')
    expect(state.mutations.map((m) => m.path)).toEqual(['/v1/admin/projects/p1/ai-scan/settings', '/v1/admin/reports/r5'])
    expect(JSON.parse(state.mutations[0]!.body!).overrides.accepted).toEqual([])
    expect(JSON.parse(state.mutations[1]!.body!)).toEqual({ status: 'reopened' })
  })

  describe('an endpoint finding with two kinds of instruction', () => {
    const key = 'ai_probe:probe_injection:api.example.com'
    const probe = (over: Partial<AiFindingView> = {}) => finding({ reportId: 'p1', key, scanner: 'endpoint_probes', severity: 'medium', title: 'Your model drops its instructions when a user tells it to', kinds: ['typed'], ...over })
    const settings = (accepted: NonNullable<AiScanResponse['settings']>['accepted']) => ({ rulesOff: [], accepted, pinnedTools: 0, updatedAt: null })
    const covers = () => host.querySelector('[data-testid="ai-scan-covers"]')?.textContent ?? null
    const TYPED_ONLY = 'This covers only an instruction a user types. If an instruction hidden in a document gets through, the finding opens again.'

    it('accepting it says what that covers, and keeps it with the reason', async () => {
      await render(response({ findings: [probe()] }))
      await click('Meant to be this way?')
      expect(document.body.textContent).toContain(TYPED_ONLY)
      const box = document.body.querySelector('[role="dialog"] input') as HTMLInputElement
      await act(async () => {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(box, 'A public tutor')
        box.dispatchEvent(new Event('input', { bubbles: true }))
      })
      const accept = [...document.body.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent?.trim() === 'Accept for this app')!
      await act(async () => (accept as HTMLButtonElement).click())
      expect(JSON.parse(state.mutations[0]!.body!).overrides.accepted).toContainEqual({ key, reason: 'A public tutor', at: expect.any(String), kinds: ['typed'] })
    })

    it('closed, it says what the acceptance covers; one from before the kinds were kept says typed only', async () => {
      await render(response({ findings: [probe({ state: 'dismissed' })], settings: settings([{ key, reason: 'ours', at: '2026-12-20', kinds: ['typed'] }]) }))
      await click('Show 1 closed')
      expect(covers()).toBe(TYPED_ONLY)
      expect(closedCoverage(settings([{ key, reason: 'ours', at: '2026-12-01' }]), probe({ state: 'dismissed', kinds: [] }))).toBe(`Accepted before Mushi Mushi kept the two kinds apart. ${TYPED_ONLY}`)
      expect(closedCoverage(settings([]), probe({ state: 'dismissed', kinds: [] }))).toBe(`Dismissed before Mushi Mushi kept the two kinds apart. ${TYPED_ONLY}`)
      // Any other finding has no kinds and no such line.
      expect(closedCoverage(settings([{ key: 'k9', reason: 'ours', at: '2026-12-01' }]), finding({ key: 'k9', state: 'dismissed' }))).toBeNull()
    })

    it('opened again, it says which kind is new; accepting that one too covers both', async () => {
      const again = probe({ state: 'reopened', severity: 'high', kinds: ['hidden'], newKinds: ['hidden'] })
      await render(response({ findings: [again] }))
      expect(host.querySelector('[data-testid="ai-scan-open-again"]')!.textContent).toBe('Open again: when it was accepted or dismissed, an instruction hidden in a document had not got through. Now it has.')
      expect(kindsToAccept(settings([{ key, reason: 'ours', at: '2026-12-01' }]), again)).toEqual(['typed', 'hidden'])
      expect(kindsCovered(['typed', 'hidden'])).toBe('This covers an instruction a user types and an instruction hidden in a document.')
    })

    it('another accept or a reopen elsewhere keeps the kinds', () => {
      const s = settings([{ key, reason: 'ours', at: '2026-12-20', kinds: ['typed'] }, { key: 'k9', reason: null, at: null }])
      const kept = { key, reason: 'ours', at: '2026-12-20', kinds: ['typed'] }
      expect(withAcceptedKey(s, 'k1', 'r', '2026-12-21')).toMatchObject({ accepted: [kept, { key: 'k9' }, { key: 'k1', reason: 'r', at: '2026-12-21' }] })
      expect(withoutAcceptedKey(s, 'k9')).toEqual({ rules: {}, accepted: [kept] })
    })
  })

  it('Fix it dispatches through the normal fix pipeline', async () => {
    await render(response())
    await click('Fix it')
    expect(state.mutations[0]).toEqual({ path: '/v1/admin/fixes/dispatch', body: JSON.stringify({ reportId: 'r1', projectId: 'p1' }) })
    expect([...host.querySelectorAll('button')].map((b) => b.textContent)).not.toContain('Scan repo now')
  })

  it('Fix all makes ONE request, so findings in one file share one pull request, and says what stayed out and why', async () => {
    await render(response({ findings: [finding(), finding({ reportId: 'r3', key: 'k4', title: 'Secret written into an MCP config', file: '.cursor/mcp.json' })] }))
    state.together = {
      via: 'worker',
      lane: { id: 'l1', name: 'solo-boss' },
      groups: [{ leadReportId: 'r1', reportIds: ['r1'] }],
      skipped: [{ reportId: 'r3', code: 'already_fixing', reason: 'A fix is already running for it.' }],
      splitReason: null,
      notStarted: [],
    }
    await click('Fix all 2')
    expect(state.mutations.filter((m) => m.path === '/v1/admin/fixes/dispatch')).toHaveLength(0)
    const together = state.mutations.filter((m) => m.path === '/v1/admin/projects/p1/fixes/together')
    expect(together).toHaveLength(1)
    expect(JSON.parse(together[0]!.body!)).toEqual({ reportIds: ['r1', 'r3'], via: 'auto' })
    const result = host.querySelector('[data-testid="ai-scan-fix-all-result"]')!.textContent!
    expect(result).toContain('One pull request for 1 finding, on your worker lane solo-boss. 1 finding skipped.')
    expect(result).toContain('Going in: MCP server runs an unpinned package (.mcp.json). The pull request, on its own.')
    expect(result).toContain('Left out: Secret written into an MCP config (.cursor/mcp.json). A fix is already running for it.')
    expect(result).toContain('Your worker takes it after what it is working on now.')
  })

  it.each([
    ['agent_autorun_planted', 'ai_scan:agent_autorun_planted:.github/setup.js:auto-run'],
    ['skill_packed_code', 'ai_scan:skill_packed_code:.claude/skills/x/run.mjs:packed code'],
  ] as const)('%s has no Fix it and stays out of Fix all: no agent may open the repo', async (ruleId, key) => {
    await render(response({ findings: [finding(), finding({ reportId: 'r2', ruleId, key, title: 'Hidden script' })] }))
    expect(host.querySelector('[data-testid="ai-scan-by-hand"]')?.textContent).toContain('Fix this one by hand')
    const rows = [...host.querySelectorAll('[data-testid="ai-scan-finding"]')].map((r) => [...r.querySelectorAll('button')].some((b) => b.textContent?.trim() === 'Fix it'))
    expect(rows).toEqual([true, false])
    expect(host.textContent).not.toContain('Fix all')
  })

  it('Fix all that cannot start names every finding and the reason', async () => {
    await render(response({ findings: [finding(), finding({ reportId: 'r3', key: 'k4', title: 'Secret written into an MCP config', file: '.cursor/mcp.json' })] }))
    await click('Fix all 2')
    const result = host.querySelector('[data-testid="ai-scan-fix-all-result"]')!.textContent!
    expect(result).toContain('Nothing started.')
    expect(result).toContain('Not started: MCP server runs an unpinned package (.mcp.json). No fix lane for this app.')
    expect(result).toContain('Not started: Secret written into an MCP config (.cursor/mcp.json). No fix lane for this app.')
  })

  it('a merged fix waits for its re-scan; a model-call finding on a partial scan says to run the CLI', async () => {
    await render(response({ findings: [finding({ state: 'merged_rescan_pending' }), finding({ reportId: 'r5', key: 'k5', title: 'Model key shipped to the browser', scanner: 'llm_calls', file: 'src/ai.ts', state: 'merged_still_open' })] }))
    const rows = [...host.querySelectorAll('[data-testid="ai-scan-finding"]')].map((r) => r.textContent ?? '')
    expect(rows[0]).toContain('Merged, re-scan pending')
    expect(rows[0]).toContain('Mushi re-scans your repo now')
    expect(rows[0]).not.toContain('npx mushi-mushi security scan --push in your CI')
    expect(rows[1]).toContain('Merged, still found')
    expect(host.querySelector('[data-testid="ai-scan-needs-cli"]')?.textContent).toContain('npx mushi-mushi security scan --push')
  })

  it('a Re-scan tells the page a scan started, so the page refreshes until it lands', async () => {
    const started = vi.fn()
    state.data = response({ findings: [finding({ state: 'merged_still_open' })] })
    await act(async () => {
      root.render(createElement(MemoryRouter, null, createElement(AiScanSection, { projectId: 'p1', data: state.data as AiScanResponse, reload: () => {}, onScanStarted: started })))
    })
    await click('Re-scan')
    expect(state.mutations[0]).toEqual({ path: '/v1/admin/projects/p1/ai-scan/scan', body: JSON.stringify({ reportId: 'r1' }) })
    expect(started).toHaveBeenCalledTimes(1)
  })

  it('the scan result names what it closed, with the proof, and what it filed new', async () => {
    const base = response()
    await render(response({ lastRun: { ...base.lastRun!, summary: { ...base.lastRun!.summary!, filed: 1, reopened: 0, closed: [{ reportId: 'r2', key: 'k3' }] } } }))
    const changes = host.querySelector('[data-testid="ai-scan-run-changes"]')!.textContent!
    expect(changes).toContain('This scan closed 1 and filed 1 new.')
    expect(changes).toContain('Closed, proven')
    expect(changes).toContain('Old one')
    expect(changes).toContain('A full re-scan no longer finds it.')
  })

  it('approving tools sends approveTools: latest', async () => {
    await render(response())
    await click('Approve these tools')
    expect(state.mutations[0]).toEqual({ path: '/v1/admin/projects/p1/ai-scan/settings', body: JSON.stringify({ approveTools: 'latest' }) })
  })

  it('Token use opens on request and shows the suggestions and the stages', async () => {
    state.tokens = {
      days: 30,
      sampled: false,
      calls: 40,
      costUsd: 1.5,
      stages: [{ stage: 'judge', calls: 40, costUsd: 1.5, share: 1, inputMedian: 5000, inputP95: 9000, outputMedian: 90, cacheReadRate: 0.02, failRate: 0, models: ['claude-opus-5-5'] }],
      suggestions: [{ kind: 'cache_low', stage: 'judge', text: 'judge: prompts are long (median 5000 tokens) and only 2% is read from the cache.' }],
    }
    await render(response())
    expect(host.querySelector('[data-testid="ai-scan-tokens"]')).toBeNull()
    await click("Show where this app's model tokens went")
    const panel = host.querySelector('[data-testid="ai-scan-tokens"]')!
    expect(panel.textContent).toContain('in the last 30 days: 40 calls, $1.50')
    expect(panel.textContent).toContain('only 2% is read from the cache')
    expect(panel.textContent).toContain('40 calls, 100% of spend, input 5000 median / 9000 p95 tokens, 2% from cache')
  })

  it('without GitHub the section says how to connect it, and the status points at CI with the command once, folded', async () => {
    await render(response({ githubConnected: false, lastRun: null, findings: [] }))
    expect(host.querySelector('[data-testid="ai-scan-connect"]')?.textContent).toContain('Connect GitHub')
    // No command in a status line (2026-12-05); it sits once, behind a closed disclosure.
    expect(host.querySelector('[data-testid="ai-scan-status"]')?.textContent).toBe('Not scanned yet. Connect GitHub, or run the scan in your own CI.')
    const cli = host.querySelector('details[data-testid="ai-scan-cli"]') as HTMLDetailsElement
    expect(cli.open).toBe(false)
    expect(cli.textContent).toContain('npx mushi-mushi security scan --push')
  })
})

describe('aiScanView', () => {
  it('scanPlan runs what is connected and names what it skips', () => {
    expect(scanPlan({ available: true, supabaseConnected: false }, response())).toEqual({ supabase: false, ai: true, running: false, skipped: ['your Supabase data (connect Supabase on Connect).'] })
    const none = scanPlan({ available: true, supabaseConnected: false }, response({ githubConnected: false }))
    expect(none.supabase || none.ai).toBe(false)
    expect(none.skipped).toHaveLength(2)
  })

  it('leaves the endpoint probes out for the card that lists them on their own row', () => {
    const probe = { ...response().findings![0]!, scanner: 'endpoint_probes' as const, state: 'open' as const, severity: 'high' as const }
    expect(aiStatusLine(response({ findings: [probe] })).text).toContain('1 to fix, 1 high')
    expect(aiStatusLine(response({ findings: [probe] }), { withProbes: false }).text).not.toContain('to fix, 1 high')
  })

  it('nothing found never reads as secure', () => {
    // A run that read everything (the fixture's run read part of the repo: see the r8 test below).
    const s = aiStatusLine(response({ findings: [], lastRun: { ...response().lastRun!, summary: { ...response().lastRun!.summary!, complete: { agent_rules: true, mcp_config: true, llm_calls: true }, sentence: 'Nothing found in the checks that ran.' } } }))
    expect(s).toEqual({ text: 'Nothing found in the checks that ran.', tone: 'neutral' })
  })

  it('a run that read part of the repo says "in the part it read", even when its stored sentence says otherwise (r8 walk #12)', () => {
    const base = response().lastRun!
    const partial = { ...base, summary: { ...base.summary!, complete: { agent_rules: true, mcp_config: true, llm_calls: false }, sentence: 'Nothing to fix in the checks that ran; 1 worth a look.' } }
    const s = aiStatusLine(response({ findings: [], lastRun: partial }))
    expect(s.text).not.toContain('in the checks that ran')
    // Walk r9 #12: the line agrees with its "Not checked" word: what was not read comes first.
    expect(s.text).toBe('It read only part of your repo: 120 files for model calls in your code; the rest is not checked. In the part it read: nothing to fix, 1 worth a look.')
    // A run stored without file counts names the part, with no number (the repo's total is never stored).
    const uncounted = { ...partial, summary: { ...partial.summary, scanned: undefined as unknown as typeof partial.summary.scanned } }
    expect(aiStatusLine(response({ findings: [], lastRun: uncounted })).text).toBe('It read only part of your repo (model calls in your code); the rest is not checked. In the part it read: nothing to fix, 1 worth a look.')
  })

  it('accepting keeps every other choice', () => {
    const body = withAcceptedKey({ rulesOff: [{ ruleId: 'llm_unbounded', reason: 'noise' }], accepted: [{ key: 'k9', reason: 'ours', at: '2026-12-01' }], pinnedTools: 0, updatedAt: null }, 'k1', 'first-party', '2026-12-04')
    expect(body).toEqual({ rules: { llm_unbounded: { enabled: false, reason: 'noise' } }, accepted: [{ key: 'k9', reason: 'ours', at: '2026-12-01' }, { key: 'k1', reason: 'first-party', at: '2026-12-04' }] })
  })

  it('a scan that changed nothing says so', () => {
    expect(runChanges({ ...response().lastRun!.summary!, filed: 0, reopened: 0, closed: [] }, []).line).toBe('This scan closed nothing and filed nothing new.')
    expect(runChanges({ ...response().lastRun!.summary!, filed: 0, reopened: 2, closed: [{ reportId: 'x', key: 'y' }] }, []).line).toBe('This scan closed 1 and found 2 back again.')
  })

  it('a command in a "did not check" line is code', async () => {
    const r = response()
    r.lastRun!.summary!.notChecked = ['MCP tool descriptions and pins: only the CLI lists tools (mushi security scan --list-tools), because it starts your MCP servers.']
    await render(r)
    expect([...host.querySelectorAll('[data-testid="ai-scan-not-checked"] code')].map((c) => c.textContent)).toEqual(['mushi security scan --list-tools'])
  })

  it('names where the run came from and which scanner was partial', () => {
    expect(coverageLine(response().lastRun!.summary!)).toBe('Read by the CLI at abcdef1. Agent skills and rules: 4 files; MCP servers: 1 file; Model calls in your code: 120 files (partial). 3 source files call a model.')
    const one = { ...response().lastRun!.summary!, modelCallFiles: 1 }
    expect(coverageLine(one)).toMatch(/\. 1 source file calls a model\.$/)
  })
})
