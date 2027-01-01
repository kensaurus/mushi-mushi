/**
 * @vitest-environment jsdom
 *
 * /pipeline Workers tab (ADR 0048): machines, lanes and queues from
 * GET /v1/admin/work/lanes; pausing a lane sends only `paused`; moving or
 * removing a queued report sends that one report (POST …/queue/move), never
 * the whole list; pasted ids go to the top or the end; the empty state shows
 * the install command; "Send to my local worker" puts the report at the top
 * of the only lane (fix next); the pipeline's
 * Requeue posts local worker run ids as claimIds. P3 modes: the mode menu
 * offers all five, an audit lane sets its veto model, and a conflict or audit
 * run shows as text (it holds no report).
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { laneTaking, moveWholeQueue, myLanesFor, putQueue, queueStartLine, workersSummary, type WorkerFlag, type WorkerFlagAction, type WorkLanesData } from '../../lib/workers'

const state = vi.hoisted(() => ({
  data: null as unknown,
  paths: [] as Array<string | null>,
  calls: [] as Array<{ path: string; method: string; body: unknown }>,
  /** The next write's answer, when a test needs one (null: the default). */
  answer: null as unknown,
  /** A refusal for the next call only. */
  refuse: null as null | { ok: false; error: { code: string; message: string } },
}))

vi.mock('../../lib/supabase', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiFetch: async (path: string, opts: { method?: string; body?: string } = {}) => {
    if (state.refuse) {
      const r = state.refuse
      state.refuse = null
      return r
    }
    state.calls.push({ path, method: opts.method ?? 'GET', body: opts.body ? JSON.parse(opts.body) : null })
    return { ok: true, data: state.answer ?? { results: [], reportIds: [] } }
  },
}))
vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    state.paths.push(path)
    return { data: path ? state.data : null, loading: false, error: null, isValidating: false, reload: () => {}, lastFetchedAt: null }
  },
}))

import { lanesSandboxLine, sandboxLine, unsandboxedPrompt, WorkersPanel } from './WorkersPanel'
import { commonLaneSettings, groupRecentRuns, queueDuplicates, recentGroupText } from './WorkerLaneCard'
import { isWorkersTabLink, WorkerFlagsStrip } from './WorkerFlags'
import { SendToWorkerButton } from './SendToWorkerButton'
import { runPipelineAction } from '../../lib/pipeline'
import { comprehensionProblems } from '../../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const NOW = Date.parse('2026-10-27T12:00:00Z')

function fixture(): WorkLanesData {
  return {
    generatedAt: '2026-10-27T12:00:00Z',
    projects: [{ id: 'p1', name: 'glot.it' }],
    hosts: [
      {
        id: 'h1',
        hostname: 'alienware',
        platform: 'wsl2',
        version: '0.31.0',
        online: true,
        lastHeartbeatAt: '2026-10-27T11:59:00Z',
        status: { state: 'working', agents: 2, memAvailableGb: 12, ghRemaining: 4200, cursor: 'signed_in' },
        guards: { max_agents: 6, min_free_mem_gb: 5, gh_floor: 800 },
        revoked: false,
        mine: true,
      },
    ],
    lanes: [
      {
        id: 'l1',
        hostId: 'h1',
        projectId: 'p1',
        projectName: 'glot.it',
        name: 'glot',
        config: { paused: false, concurrency: 1, model: 'claude-opus-5-5-medium', mode: 'fix', stop_at: null, drain: false, prune_own: false },
        status: { state: 'working', runs: 4 },
        lastSeenAt: '2026-10-27T11:59:00Z',
        active: [{ claimId: 'c9', reportId: 'r9', title: 'Login button does nothing', since: '2026-10-27T11:40:00Z', leaseUntil: '2026-10-27T12:40:00Z', fromQueue: true }],
        queue: [
          { reportId: 'r1', title: 'First queued', severity: 'high', status: 'classified', source: 'console', position: 0 },
          { reportId: 'r2', title: 'Second queued', severity: null, status: 'classified', source: 'console', position: 1 },
        ],
        recent: [
          { claimId: 'c1', reportId: 'r5', title: 'Shop card', outcome: 'pr_opened', failureKind: null, prUrl: 'https://github.com/o/r/pull/7', detail: 'pull request opened', claimedAt: '2026-10-27T09:00:00Z', finishedAt: '2026-10-27T09:30:00Z', autoRequeued: false },
          { claimId: 'c2', reportId: 'r6', title: 'Clone failed', outcome: 'failed', failureKind: 'infra', prUrl: null, detail: 'permission denied', claimedAt: '2026-10-27T10:00:00Z', finishedAt: '2026-10-27T10:01:00Z', autoRequeued: true },
        ],
        counts7d: { runs: 4, prs: 1, noChange: 1, timeouts: 1, errors: 1, infra: 1 },
      },
    ],
  }
}

let root: Root
let host: HTMLDivElement

beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  state.data = fixture()
  state.paths = []
  state.calls = []
  state.answer = null
  state.refuse = null
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

async function render(el: ReturnType<typeof createElement>) {
  await act(async () => {
    root.render(createElement(MemoryRouter, null, el))
  })
}
const q = (id: string) => document.querySelector(`[data-testid="${id}"]`) as HTMLElement | null
async function click(el: Element | null) {
  if (!el) throw new Error('missing element')
  await act(async () => {
    ;(el as HTMLElement).click()
    for (let i = 0; i < 5; i++) await Promise.resolve()
  })
}

describe('WorkersPanel', () => {
  // 2026-12-03: worker keys no machine used stayed live unseen; only machines were listed here.
  it('reads (live walk 2026-12-05): no repeated counts, no raw state or ids in view, limits and revoke folded', async () => {
    // The walked state: a machine at its cap (6 of 6), a lane mid-run with its log lines.
    const d = fixture()
    const h = d.hosts[0]!
    h.status = {
      ...h.status,
      state: 'slot-wait',
      agents: 6,
      load1: 21.7,
      cpus: 32,
      waitWhy: "6 agents running, the host's cap is 6",
      slots: ['glot', 'twm', 'yen-yen', 'tsumagoi', 'lets-talk', 'mushi'].map((lane, i) => ({ lane, runId: `c${i + 9}`, kind: 'fix', ageSec: 420, stage: 'agent', stageSec: 360 })),
    }
    d.lanes[0]!.status = { state: 'working', runs: 4, inflight: [{ runId: 'c9', kind: 'fix', reportId: 'r9', ageSec: 480, stage: 'agent', stageSec: 360, model: 'grok-4.7-xhigh', log: ['deps: npm ci', 'agent: cursor-agent in …/f0c1f060; fix 25dd9c7b-a7b0-40bc-b2e2-e5742bc1ecd7 shows as running in the console'] }] }
    state.data = d
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    // The sentence says workers online and lanes taking reports; no tiles say them again.
    expect(q('workers-status')!.textContent).not.toMatch(/Workers online|Lanes taking reports/)
    expect(q('workers-status')!.textContent).toContain('Reports queued')
    // No raw state word, no agents count beside the heartbeat (the agent-spaces bar has it).
    expect(q('worker-host-h1-heartbeat')!.textContent).not.toMatch(/slot-wait|agents/)
    // A full bar is the cap: no "Waiting" line repeating it.
    expect(q('worker-host-h1-wait')).toBeNull()
    expect(q('worker-host-h1-slots')!.textContent).toContain('6/6')
    // Telemetry, limits and Revoke sit behind one closed disclosure.
    const fold = q('worker-host-h1-details') as HTMLDetailsElement
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')!.textContent).toBe('Machine details, limits and revoke')
    expect(fold.contains(q('worker-host-h1-revoke'))).toBe(true)
    expect(fold.textContent).toContain('load 21.7 on 32 cores')
    // The run's log lines (install step, run folder, fix id) are folded too.
    expect((q('worker-lane-l1-run-c9-log') as HTMLDetailsElement).open).toBe(false)
    expect(comprehensionProblems(host)).toEqual([])
  })

  it("shows when the machine's key ends, and that its access ended", async () => {
    const at = async (keyExpiresAt: string | null) => {
      const data = fixture()
      data.hosts[0]!.keyExpiresAt = keyExpiresAt
      state.data = data
      act(() => root.unmount())
      root = createRoot(host)
      await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
      return q('worker-host-h1-key-end')?.textContent ?? null
    }
    expect(await at(null)).toBeNull()
    expect(await at('2026-10-30T12:00:00Z')).toMatch(/^worker key ends on 30 Oct/)
    expect(await at('2026-10-26T12:00:00Z')).toMatch(/^Access ended on 26 Oct/)
  })

  it('lists worker keys no machine uses and revokes one through the account-key route', async () => {
    const data = fixture()
    data.idleKeys = [{ id: 'k1', prefix: 'mushi_1ecd55', label: 'worker:spare', createdAt: '2026-10-27T09:00:00Z', lastSeenAt: null, expiresAt: null }]
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('workers-idle-key-k1')!.textContent).toContain('worker:spare')
    expect(q('workers-idle-key-k1')!.textContent).toContain('use not recorded · no expiry')
    // P4 walk (2026-12-04): each card had a bare "Revoke"; the buttons now say what they revoke.
    expect(q('workers-idle-key-k1-revoke')!.getAttribute('aria-label')).toBe('Revoke worker:spare mushi_1ecd55')
    const hostRevoke = document.querySelector('[data-testid^="worker-host-"][data-testid$="-revoke"]')
    expect(hostRevoke?.getAttribute('aria-label')).toBe('Revoke alienware')
    await click(q('workers-idle-key-k1-revoke'))
    await click(document.querySelector('[data-primary]'))
    expect(state.calls).toContainEqual({ path: '/v1/admin/mcp/account-keys/k1', method: 'DELETE', body: null })

    // None: no section at all.
    act(() => root.unmount())
    root = createRoot(host)
    state.data = fixture()
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('workers-idle-keys')).toBeNull()
  })

  it('shows the Cursor account the lanes spend, and Switch account for the machine\'s owner only', async () => {
    const data = fixture()
    data.hosts[0] = { ...data.hosts[0]!, cursorAccount: 'dev@example.com', cursorLogin: { requestId: 'x', state: 'link_ready', account: 'dev@example.com', requestedAt: '2026-10-27T11:58:00Z', at: '2026-10-27T11:59:00Z', detail: null }, canSwitchAccount: true }
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    // Masked for the owner too, like every other account line on the page (2026-12-05).
    expect(q('worker-host-h1-account')!.textContent).toContain('Lanes spend:d***@e***.com')
    expect(q('workers-panel')!.textContent).not.toContain('dev@example.com')
    expect(q('worker-host-h1-account')!.textContent).toContain('sign-in link ready')
    expect(q('worker-host-h1-switch-account')!.textContent).toBe('Open the sign-in')
    act(() => root.unmount())
    root = createRoot(host)
    const other = fixture()
    other.hosts[0] = { ...other.hosts[0]!, mine: false, cursorAccount: 'd***@e***.com' }
    state.data = other
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('worker-host-h1-account')!.textContent).toContain('d***@e***.com')
    expect(q('worker-host-h1-switch-account')).toBeNull()
  })

  it('folds revoked machines into one line under the live ones, their detail inside (2026-12-05)', async () => {
    const data = fixture()
    const live = data.hosts[0]!
    data.hosts = [
      { ...live, id: 'h2', hostname: 'old-box', revoked: true, online: false, cursorAccount: 'old@example.com' },
      live,
      { ...live, id: 'h3', hostname: 'older-box', revoked: true, online: false },
    ]
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const liveList = q('workers-hosts-live')!
    expect(liveList.querySelector('[data-testid="worker-host-h1"]')).not.toBeNull()
    expect(liveList.querySelector('[data-testid="worker-host-h2"]')).toBeNull()
    const fold = q('workers-hosts-revoked') as HTMLDetailsElement
    expect(fold.tagName).toBe('DETAILS')
    expect(fold.open).toBe(false)
    expect(fold.querySelector('summary')!.textContent).toBe('▸2 revoked machines')
    expect(fold.querySelector('[data-testid="worker-host-h2"]')).not.toBeNull()
    expect(fold.querySelector('[data-testid="worker-host-h3"]')).not.toBeNull()
    // The section counts the machines it lists in the open: the live ones.
    expect(q('workers-panel')!.textContent).toContain('Machines (1)')
    // A revoked machine's account is masked inside the fold too.
    expect(fold.textContent).toContain('o***@e***.com')
    expect(fold.textContent).not.toContain('old@example.com')
    // A revoked machine takes nothing: no stale checks, sandbox sentence or limits per card (2026-12-05).
    for (const id of ['h2', 'h3']) {
      const card = q(`worker-host-${id}`)!
      expect(card.querySelector(`[data-testid="worker-host-${id}-checks"], [data-testid="worker-host-${id}-sandbox"], [data-testid="worker-host-${id}-update-cli"]`)).toBeNull()
      expect(card.textContent).not.toContain('Limits:')
    }
    // The live machine keeps them (its owner's limit fields included).
    expect(liveList.querySelector('[data-testid="worker-host-h1-checks"], [data-testid="worker-host-h1-update-cli"]')).not.toBeNull()
    expect(q('worker-host-h1-max-agents')).not.toBeNull()
  })

  it('names a Claude Code worker\'s account, with no Cursor account switch (2026-11-20)', async () => {
    const data = fixture()
    data.hosts[0] = {
      ...data.hosts[0]!,
      status: { ...data.hosts[0]!.status, agent: 'claude', checks: { cursor: { result: 'expected', ageSec: 30, detail: 'Logged in', account: null } } },
      canSwitchAccount: true,
    }
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('worker-host-h1-account')!.textContent).toContain('the Claude account Claude Code is signed in to')
    expect(q('worker-host-h1-switch-account')).toBeNull()
    expect(q('worker-host-h1-checks')!.textContent).toContain('Claude Code account:')
    expect(q('worker-host-h1-checks')!.textContent).not.toContain('Cursor account')
  })

  it("a Claude Code worker's account line shows its Claude check, never Cursor's beside it (2026-12-02)", async () => {
    const data = fixture()
    data.hosts[0] = {
      ...data.hosts[0]!,
      status: {
        ...data.hosts[0]!.status,
        agent: 'claude',
        checks: {
          claude: { result: 'expected', ageSec: 30, detail: 'logged in (claude.ai)' },
          cursor: { result: 'signed_out', ageSec: 30, detail: 'Not logged in', account: 'k***@e***.com' },
        },
      },
    }
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const checks = q('worker-host-h1-checks')!.textContent
    expect(checks).toContain('Claude Code account:')
    expect(checks).toContain('signed in as expected')
    expect(checks).toContain('logged in (claude.ai)')
    expect(checks).not.toContain('signed out')
    expect(checks).not.toContain('k***@e***.com')
  })

  it('reads this app and shows the machine, its lane, what it runs, its queue and its runs', async () => {
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(state.paths[0]).toBe('/v1/admin/work/lanes?projectId=p1')
    expect(q('workers-status')!.textContent).toContain('1 worker online; 1 lane taking reports.')
    expect(q('worker-host-h1')!.textContent).toContain('alienware')
    expect(q('worker-host-h1')!.textContent).toContain('online')
    expect(q('worker-host-h1-heartbeat')!.textContent).toContain('1 min ago')
    const lane = q('worker-lane-l1')!
    expect(lane.textContent).toContain('Login button does nothing')
    expect(q('worker-lane-l1-queue')!.textContent).toContain('First queued')
    expect(q('worker-lane-l1-recent')!.textContent).toContain('Opened a PR')
    expect(q('worker-lane-l1-recent')!.textContent).toContain('Failed · machine')
    // States are status pills (2026-11-18): the machine is online, a PR passed,
    // a machine failure is slow rather than the code's fault.
    const pills = (id: string) => [...q(id)!.querySelectorAll('[data-testid="status-pill"]')].map((p) => [p.getAttribute('data-status'), p.textContent])
    expect(pills('worker-host-h1')).toEqual(expect.arrayContaining([['passed', 'online']]))
    expect(pills('worker-lane-l1-recent')).toEqual(expect.arrayContaining([['passed', 'Opened a PR'], ['slow', 'Failed · machine']]))
  })

  it('pausing a lane sends only paused', async () => {
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const switches = q('worker-lane-l1')!.querySelectorAll('button[role="switch"]')
    await click(switches[0]!)
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1', method: 'PATCH', body: { paused: true } }])
  })

  // Lane settings belong to the machine's owner and the app's owners and admins; others queue reports.
  it('a lane the caller may not change shows its settings in words and says who can; the queue still works', async () => {
    const data = fixture()
    data.lanes[0]!.canChange = false
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('worker-lane-l1-locked')!.textContent).toMatch(/Only the owner of .+, or an owner or admin of .+, can change these/)
    expect(q('worker-lane-l1-settings-fields')).toBeNull()
    expect(q('worker-lane-l1-settings-saved')!.textContent).toContain('claude-opus-5-5-medium')
    expect(q('worker-lane-l1')!.querySelectorAll('[role="switch"], select, [data-testid$="-stop"]')).toHaveLength(0)
    expect(q('workers-group-h1-pause-all')).toBeNull()
    await click(q('worker-lane-l1-queue-r1-down'))
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1/queue/move', method: 'POST', body: { reportId: 'r1', to: 'down' } }])
  })

  it('on a machine with a lane you may not change, the button counts only yours', async () => {
    const data = fixture()
    const [one] = data.lanes
    data.lanes = [one!, { ...one!, id: 'l2', name: 'b' }, { ...one!, id: 'l3', name: 'c', canChange: false, config: { ...one!.config, paused: true } }]
    state.data = data
    await render(createElement(WorkersPanel, { projectId: null, now: NOW }))
    expect(q('workers-group-h1')!.textContent).toContain('3 lanes, 1 paused')
    expect(q('workers-group-h1-pause-all')!.textContent).toBe('Pause 2 lanes')
    expect(q('workers-group-h1-resume-all')).toBeNull()
  })

  it("a problem offers only what you may do about it: another person's machine and lane keep the words", async () => {
    const data = fixture()
    data.hosts[0]!.mine = false
    data.lanes[0]!.canChange = false
    const flag: WorkerFlag = {
      id: 'f1', kind: 'run_stuck', severity: 'danger', hostId: 'h1', hostname: 'alienware', laneId: 'l1', laneName: 'glot', projectId: 'p1', title: 'A run is stuck', cause: 'It waits.', sinceSec: 60,
      actions: [{ kind: 'stop_run', label: 'Stop this run', claimId: 'c9' }, { kind: 'pause_lane', label: 'Pause this lane', laneId: 'l1' }, { kind: 'recheck_account', label: 'Re-check', hostId: 'h1' }, { kind: 'open_report', label: 'Open the report', reportId: 'r9' }],
    }
    state.data = { ...data, flags: [flag] }
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const card = q('worker-flag-run_stuck')!
    expect(card.textContent).toContain('It waits.')
    expect([...card.querySelectorAll('button, a')].map((b) => b.textContent)).toEqual(['Open the report'])
  })

  it('moving a queued report sends only that report and where it goes', async () => {
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    await click(q('worker-lane-l1-queue-r1-down'))
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1/queue/move', method: 'POST', body: { reportId: 'r1', to: 'down' } }])
  })

  it('Top moves a report to the top; the first report cannot move up', async () => {
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect((q('worker-lane-l1-queue-r1-top') as HTMLButtonElement).disabled).toBe(true)
    await click(q('worker-lane-l1-queue-r2-top'))
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1/queue/move', method: 'POST', body: { reportId: 'r2', to: 'top' } }])
  })

  it('removing a queued report sends only that report', async () => {
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    await click(q('worker-lane-l1-queue-r2-remove'))
    expect(state.calls[0]).toEqual({ path: '/v1/admin/work/lanes/l1/queue/move', method: 'POST', body: { reportId: 'r2', to: 'remove' } })
  })

  it('pasted report ids (a lane-v4 queue file) go to the end, or to the top', async () => {
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const input = q('worker-lane-l1-add') as HTMLInputElement
    const ids = ['2000000a-0000-4000-8000-000000000000', '2000000b-0000-4000-8000-000000000000']
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      set.call(input, `${ids[0]}
${ids[1]} ${ids[0]}`)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(q('worker-lane-l1-add-top')!.textContent).toContain('Add 2 to top')
    await click(q('worker-lane-l1-add-save'))
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1/queue', method: 'PUT', body: { reportIds: ids, append: true } }])
  })

  it('with no worker, shows how to install one and the lanes.conf import', async () => {
    state.data = { ...fixture(), hosts: [], lanes: [] }
    await render(createElement(WorkersPanel, { projectId: null, now: NOW }))
    expect(state.paths[0]).toBe('/v1/admin/work/lanes')
    expect(q('workers-first-step')!.textContent).toContain('No worker on your computer yet')
    expect(q('workers-empty')!.textContent).toContain('mushi worker install --lane my-app')
    expect(q('workers-empty')!.textContent).toContain('--lanes-conf')
  })
})

describe('lane modes (P3)', () => {
  it('offers the five modes and saves only the mode', async () => {
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const select = q('worker-lane-l1-mode') as HTMLSelectElement
    expect([...select.options].map((o) => o.value)).toEqual(['fix', 'followups', 'conflicts', 'audit', 'skill'])
    await act(async () => {
      select.value = 'conflicts'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1', method: 'PATCH', body: { mode: 'conflicts' } }])
  })

  it('an audit lane sets its veto model; a conflict and an audit run show as text, with their counts', async () => {
    const data = fixture()
    const lane = data.lanes[0]!
    lane.config.mode = 'audit'
    lane.repo = 'kensaurus/glot.it'
    lane.active = [{ claimId: 'c8', kind: 'conflict', reportId: null, title: 'Merge conflict on kensaurus/glot.it#7', since: '2026-10-27T11:50:00Z', leaseUntil: '2026-10-27T12:35:00Z', fromQueue: false }]
    lane.recent = [{ claimId: 'c3', kind: 'audit', reportId: null, title: 'Code-read audit pass', outcome: 'filed', failureKind: null, prUrl: null, detail: 'src/a.tsx: 1 filed', claimedAt: '2026-10-27T11:00:00Z', finishedAt: '2026-10-27T11:10:00Z', autoRequeued: false }]
    lane.counts7d = { ...lane.counts7d, runs: 3, filed: 1 }
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const card = q('worker-lane-l1')!
    expect(card.textContent).toContain('(kensaurus/glot.it)')
    expect(card.textContent).toContain('3 screens read, 1 with findings filed')
    expect(q('worker-lane-l1-mode-hint')!.textContent).toMatch(/files only those its own check reproduces/)
    expect(card.querySelector('a[href="/reports/null"]')).toBeNull()
    expect(card.textContent).toContain('Merge conflict on kensaurus/glot.it#7')
    expect(q('worker-lane-l1-recent')!.textContent).toContain('Filed findings')
    // An audit lane finds its own work: no queue to fill.
    expect(q('worker-lane-l1-queue')).toBeNull()
    expect(q('worker-lane-l1-add')).toBeNull()

    const input = q('worker-lane-l1-review-model') as HTMLInputElement
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      set.call(input, 'claude-opus-5-5-medium')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click(q('worker-lane-l1-review-model-save'))
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1', method: 'PATCH', body: { review_model: 'claude-opus-5-5-medium' } }])
  })

  it('"Send to my local worker" offers only lanes that fix reports', async () => {
    const data = fixture()
    data.lanes[0]!.config.mode = 'conflicts'
    state.data = data
    await render(createElement(SendToWorkerButton, { projectId: 'p1', reportIds: ['r7'] }))
    expect(q('send-to-worker')).toBeNull()
  })
})

describe('SendToWorkerButton', () => {
  it('puts the report at the top of your only lane for the app (fix next)', async () => {
    await render(createElement(SendToWorkerButton, { projectId: 'p1', reportIds: ['r7'] }))
    expect(state.paths[0]).toBe('/v1/admin/work/lanes?projectId=p1')
    await click(q('send-to-worker'))
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1/queue', method: 'PUT', body: { reportIds: ['r7'], front: true } }])
  })

  it('is hidden when you have no lane for the app', async () => {
    const data = fixture()
    data.hosts[0]!.mine = false
    state.data = data
    await render(createElement(SendToWorkerButton, { projectId: 'p1', reportIds: ['r7'] }))
    expect(q('send-to-worker')).toBeNull()
  })
})

describe('Requeue', () => {
  it('posts local worker run ids as claimIds', async () => {
    await runPipelineAction('requeue', ['c2'])
    expect(state.calls).toEqual([{ path: '/v1/admin/pipeline/actions', method: 'POST', body: { action: 'requeue', claimIds: ['c2'] } }])
  })
})

describe('worker problems are loud and fixable (ADR 0048 amendment 2026-10-28)', () => {
  function withIncident(): WorkLanesData {
    const data = fixture()
    data.hosts[0]!.status = {
      ...data.hosts[0]!.status,
      load1: 37,
      cpus: 16,
      checks: { cursor: { result: 'timed_out', ageSec: 900, detail: 'timed out after 90 s', account: 's***@g***.com' }, gh: { result: 'signed_in', ageSec: 60, detail: '' } },
      slots: [{ lane: 'glot', runId: 'c9', kind: 'fix', ageSec: 4 * 3600 + 600, stage: 'commit', stageSec: 4 * 3600 }],
      waitWhy: "6 agents running, the host's cap is 6",
    }
    data.lanes[0]!.status = { state: 'working', runs: 4, inflight: [{ runId: 'c9', kind: 'fix', reportId: 'r9', ageSec: 4 * 3600 + 600, stage: 'commit', stageSec: 4 * 3600, model: 'grok-4.7-xhigh-fast', log: ['commit: pnpm exec tsc --noEmit'] }] }
    data.flags = [
      {
        id: 'run_stuck:c9',
        kind: 'run_stuck',
        severity: 'danger',
        hostId: 'h1',
        hostname: 'alienware',
        laneId: 'l1',
        laneName: 'glot',
        projectId: 'p1',
        title: 'glot: a run has held an agent space for 4 hours 10 min',
        cause: "It has been in the repo's own commit hook (git commit) for 4 h.",
        sinceSec: 4 * 3600 + 600,
        stage: 'commit',
        log: ['commit: pnpm exec tsc --noEmit'],
        actions: [
          { kind: 'stop_run', label: 'Stop this run', claimId: 'c9' },
          { kind: 'open_report', label: 'Open the report', reportId: 'r9' },
          { kind: 'copy_command', label: 'Find it on the machine', command: "ps -eo pid,etime,stat,args | grep -E 'git (commit|push)' | grep -v grep" },
        ],
      },
      {
        id: 'account_check:h1',
        kind: 'account_check',
        severity: 'warn',
        hostId: 'h1',
        hostname: 'alienware',
        laneId: null,
        laneName: null,
        projectId: null,
        title: 'The Cursor account check timed out on alienware',
        cause: '`cursor-agent status` did not answer in time under load 37 on 16 cores 15 min ago.',
        sinceSec: 900,
        actions: [
          { kind: 'recheck_account', label: 'Re-check the account', hostId: 'h1' },
          { kind: 'copy_command', label: 'Check it on the machine', command: 'cursor-agent status' },
        ],
      },
    ]
    return data
  }
  const buttonByText = (text: string) => [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === text) ?? null

  it('shows a stuck run first: what, why, its stage and last log lines, and the command for the machine', async () => {
    state.data = withIncident()
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const list = q('worker-flags')!
    // The status, above the cards, counts the problems once (round-2 review, 2026-11-18).
    expect(q('workers-status')!.textContent).toContain('2 things stop the workers on your computer from fixing bugs (1 to fix now).')
    expect(q('workers-status')!.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(list.textContent).toContain('An agent space is one coding agent running at a time')
    const stuck = q('worker-flag-run_stuck')!
    expect(stuck.textContent).toContain('Stuck run')
    expect(stuck.textContent).toContain('glot: a run has held an agent space for 4 hours 10 min')
    expect(stuck.textContent).toContain('for 4 hours 10 min')
    expect(q('worker-flag-run_stuck-stage')!.textContent).toContain("in the repo's commit hook")
    expect(q('worker-flag-run_stuck-log')!.textContent).toContain('commit: pnpm exec tsc --noEmit')
    expect(stuck.textContent).toContain('Find it on the machine, on alienware:')
    expect(stuck.textContent).toContain("ps -eo pid,etime,stat,args")
    expect(stuck.querySelector('a[href="/reports/r9"]')).not.toBeNull()
    // The status line counts the problems, never "all fine", and does not restate the first card.
    expect(q('workers-status')!.textContent).not.toContain('glot: a run has held an agent space')
    expect(q('workers-status')!.textContent).not.toContain('worker online')
    // The machine card says who holds the spaces, and the account check as it answered.
    expect(q('worker-host-h1-slots')!.textContent).toContain("glot (4 hours 10 min, in the repo's commit hook)")
    expect(q('worker-host-h1-checks')!.textContent).toContain('check timed out')
    expect(q('worker-host-h1-checks')!.textContent).toContain('(s***@g***.com) checked 15 min ago: "timed out after 90 s"')
    expect(q('worker-host-h1')!.textContent).toContain('load 37 on 16 cores')
    // The lane card shows the run's stage and log too.
    expect(q('worker-lane-l1-run-c9-detail')!.textContent).toContain("in the repo's commit hook")
    // Durations as of now: the lane row is a minute old (lastSeenAt 11:59), so a minute is added (laneRuns).
    expect(q('worker-lane-l1-run-c9-detail')!.textContent).toContain('for 4 hours 1 min · run 4 hours 11 min · grok-4.7-xhigh-fast')
  })

  it('Stop this run asks first, then ends the claim', async () => {
    state.data = withIncident()
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    await click(q('worker-flag-run_stuck-stop_run'))
    expect(state.calls).toEqual([])
    await click(buttonByText('Stop the run'))
    expect(state.calls).toEqual([{ path: '/v1/admin/work/claims/c9/stop', method: 'POST', body: {} }])
  })

  it('Re-check the account asks the machine', async () => {
    state.data = withIncident()
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    await click(q('worker-flag-account_check-recheck_account'))
    expect(state.calls).toEqual([{ path: '/v1/admin/work/hosts/h1/recheck', method: 'POST', body: {} }])
  })

  it('flags show even with no machine registered (a script ran mushi work outside the worker)', async () => {
    state.data = {
      ...fixture(),
      hosts: [],
      lanes: [],
      flags: [{ id: 'unmanaged_run:f1', kind: 'unmanaged_run', severity: 'danger', hostId: null, hostname: null, laneId: null, laneName: null, projectId: 'p1', title: 'A local mushi work run has been running 4 h outside the worker', cause: 'A script on a machine started it.', sinceSec: 4 * 3600, actions: [{ kind: 'open_report', label: 'Open the report', reportId: 'r1' }] }],
    }
    await render(createElement(WorkersPanel, { projectId: null, now: NOW }))
    expect(q('worker-flag-unmanaged_run')!.textContent).toContain('outside the worker')
    expect(q('workers-first-step')).not.toBeNull()
  })

  it('a machine whose CLI predates the telemetry says to update it, never "all fine"', async () => {
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('worker-host-h1')!.textContent).toContain('does not report its checks')
    expect(q('worker-flags')).toBeNull()
  })
})

describe('every worker flag kind renders loud, with its label, title and fix (ADR 0048 amendment 2026-10-28)', () => {
  const base = { hostId: 'h1', hostname: 'alienware', laneId: null, laneName: null, projectId: 'p1', cause: 'Because.', sinceSec: 1200 }
  const cases: Array<{ kind: string; severity: 'danger' | 'warn'; label: string; title: string; actions?: WorkerFlagAction[] }> = [
    { kind: 'host_offline', severity: 'danger', label: 'Machine offline', title: 'alienware is offline', actions: [{ kind: 'copy_command', label: 'Check the worker on that machine', command: 'systemctl --user status mushi-worker.service --no-pager' }] },
    { kind: 'machine_not_ready', severity: 'danger', label: 'Lane cannot start', title: 'glot on alienware could not start' },
    { kind: 'lanes_waiting', severity: 'danger', label: 'Waiting for an agent space', title: '6 lanes on alienware have waited 3 h for an agent space' },
    { kind: 'gh_signed_out', severity: 'danger', label: 'GitHub sign-in', title: 'gh is not signed in on alienware', actions: [{ kind: 'copy_command', label: 'Sign in on the machine', command: 'gh auth login' }] },
    { kind: 'capture_browser_missing', severity: 'danger', label: "Can't capture: browser missing", title: "Can't capture on alienware: browser missing", actions: [{ kind: 'copy_command', label: 'Install the browser', command: 'npx --yes --package @mushi-mushi/ux playwright install chromium-headless-shell' }] },
    { kind: 'machine_waiting', severity: 'warn', label: 'Machine waiting', title: 'alienware has taken nothing new for 20 min' },
    { kind: 'machine_busy', severity: 'warn', label: 'Machine overloaded', title: 'alienware is overloaded: load 37 on 16 cores' },
    {
      kind: 'hook_failures',
      severity: 'warn',
      label: 'Git hooks failing',
      title: "glot: 2 runs failed in the repo's git hooks in 24 h",
      actions: [
        { kind: 'pause_lane', label: 'Pause this lane', laneId: 'l1' },
        { kind: 'open_pr', label: 'Open its PR', prUrl: 'https://github.com/kensaurus/glot.it/pull/12' },
      ],
    },
    { kind: 'credits_idle', severity: 'danger', label: 'Credits idle', title: 'Cursor credits idle for 7 h', actions: [{ kind: 'open_page', label: 'Spend credits', to: '/credits' }] },
  ]

  it.each(cases)('$kind: $label', async (c) => {
    state.data = { ...fixture(), flags: [{ ...base, id: `${c.kind}:x`, kind: c.kind, severity: c.severity, title: c.title, actions: c.actions ?? [] }] }
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const el = q(`worker-flag-${c.kind}`)!
    // The kind label and the duration show once: beside the title only when the title does not say them.
    expect(el.textContent!.toLowerCase()).toContain(c.label.toLowerCase())
    expect(el.textContent).toContain(c.title)
    expect(el.textContent!.split('for 20 min').length - 1).toBeLessThanOrEqual(1)
    expect(el.textContent).toContain(c.title.includes('for 20 min') ? c.title : 'for 20 min')
    for (const a of c.actions ?? []) {
      if (a.kind === 'copy_command') expect(el.textContent).toContain(a.command)
      else expect(el.textContent).toContain(a.label)
    }
    // The status line counts the problem; it never says all is well.
    expect(q('workers-status')!.textContent).toContain('1 thing stops the workers on your computer from fixing bugs')
    // Idle credits are a warning, not a failure, whatever the server's severity.
    if (c.kind === 'credits_idle') expect(el.getAttribute('data-tone')).toBe('warn')
  })

  it("an ending key's problem names the date in the reader's time zone, on the tab and above the Pipeline tabs", async () => {
    vi.stubEnv('TZ', 'Asia/Tokyo')
    // The key ends in another year than "today", so the date names its year.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-20T00:00:00Z') })
    try {
      const ending: WorkerFlag = { ...base, id: 'key_ending:h1', kind: 'key_ending', severity: 'warn', hostname: 'alienware', title: 'The worker key of alienware ends on 3 January 2027, 18:38 UTC', sinceSec: null, endsAt: '2027-01-03T18:38:00Z', actions: [] }
      await render(createElement(WorkerFlagsStrip, { flags: [ending], workersHref: '/pipeline?tab=workers' }))
      expect(q('worker-flags-strip')!.textContent).toBe('The worker key of alienware ends on 4 Jan 2027 03:38.')
      state.data = { ...fixture(), flags: [{ ...ending, severity: 'danger' }] }
      await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
      expect(q('worker-flag-key_ending')!.textContent).toContain('Access of alienware ended on 4 Jan 2027 03:38')
    } finally {
      vi.useRealTimers()
      vi.unstubAllEnvs()
    }
  })

  it('Pause this lane sends only paused, and the PR link opens the PR', async () => {
    const hooks = cases.find((c) => c.kind === 'hook_failures')!
    state.data = { ...fixture(), flags: [{ ...base, id: 'hook_failures:l1', kind: hooks.kind, severity: hooks.severity, title: hooks.title, actions: hooks.actions! }] }
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('worker-flag-hook_failures-open_pr')!.getAttribute('href')).toBe('https://github.com/kensaurus/glot.it/pull/12')
    await click(q('worker-flag-hook_failures-pause_lane'))
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1', method: 'PATCH', body: { paused: true } }])
  })
})

describe('Workers round-2 review (2026-11-18)', () => {
  it('a lane on an offline machine reads offline, never "idle" and "Taking reports"', async () => {
    const data = fixture()
    data.hosts[0]!.online = false
    data.lanes[0]!.status = { state: 'idle' }
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const lane = q('worker-lane-l1')!
    expect(lane.querySelector('[data-testid="status-pill"]')!.textContent).toBe('offline')
    expect(lane.textContent).not.toContain('Taking reports')
    expect(lane.textContent).toContain('Takes reports once alienware is back')
  })

  it('a lane on a revoked machine says it takes nothing, never "once it is back"', async () => {
    const data = fixture()
    data.hosts[0]!.revoked = true
    data.lanes[0]!.status = { state: 'idle' }
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    // Revoked machines' lanes are folded away until asked for.
    const show = [...document.querySelectorAll('button')].find((b) => /Show \d+ old lane/.test(b.textContent ?? ''))
    if (show) await click(show)
    const lane = q('worker-lane-l1')!
    expect(lane.textContent).toContain('alienware was revoked: this lane takes nothing')
    expect(lane.textContent).not.toContain('is back')
    expect(lane.textContent).not.toContain('Taking reports')
  })

  it('a lane whose stop date passed says so', async () => {
    const data = fixture()
    data.lanes[0]!.config = { ...data.lanes[0]!.config, stop_at: new Date(NOW - 4 * 86_400_000).toISOString() }
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('worker-lane-l1')!.querySelector('[data-testid="status-pill"]')!.textContent).toBe('stopped')
    expect(q('worker-lane-l1-stopped')!.textContent).toContain('Its stop date passed')
  })

  it('a long queue shows ten rows and marks a same-title duplicate', async () => {
    const data = fixture()
    data.lanes[0]!.queue = Array.from({ length: 14 }, (_, i) => ({ reportId: `q${i}`, title: i === 12 ? 'Title 3' : `Title ${i}`, severity: 'low', status: 'classified', source: 'console', position: i }))
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('worker-lane-l1-queue')!.querySelectorAll('li[data-testid^="worker-lane-l1-queue-q"]').length).toBe(10)
    await act(async () => q('worker-lane-l1-queue-toggle')!.click())
    expect(q('worker-lane-l1-queue')!.querySelectorAll('li[data-testid^="worker-lane-l1-queue-q"]').length).toBe(14)
    expect(q('worker-lane-l1-queue-q12-dupe')!.textContent).toBe('same as #4')
    expect(q('worker-lane-l1')!.textContent).toContain('Queue (14, 1 with the same title as one above)')
  })
})

describe('lane helpers', () => {
  it('groups last runs with the same outcome and error; a run with no detail stands alone', () => {
    const run = (id: string, detail: string | null, outcome = 'failed') => ({ claimId: id, reportId: `r-${id}`, title: id, outcome, failureKind: 'infra' as const, prUrl: null, detail, claimedAt: '2026-11-17T00:00:00Z', finishedAt: null, autoRequeued: false })
    const groups = groupRecentRuns([run('a', 'git fetch failed: bad object'), run('b', 'git fetch failed: bad object'), run('c', null, 'pr_opened'), run('d', 'other')])
    expect(groups.map((g) => g.runs.map((r) => r.claimId))).toEqual([['a', 'b'], ['c'], ['d']])
  })

  it('says shared lane settings once, and nothing when lanes differ in all of them', () => {
    const lane = (model: string, concurrency: number) => ({ config: { ...fixture().lanes[0]!.config, model, concurrency } })
    expect(commonLaneSettings([lane('m', 1), lane('m', 1)])).toMatchObject({ model: 'm', concurrency: 1 })
    expect(commonLaneSettings([lane('m', 1), lane('n', 1)])!.model).toBeUndefined()
    expect(commonLaneSettings([lane('m', 1)])).toBeNull()
    expect(queueDuplicates([{ reportId: 'a', title: 'X' }, { reportId: 'b', title: ' x ' }, { reportId: 'c', title: 'Y' }])).toEqual([null, 1, null])
  })

  it('reports queued counts each report once across lanes', () => {
    const data = fixture()
    const q = data.lanes[0]!.queue
    data.lanes.push({ ...data.lanes[0]!, id: 'l2', queue: [q[0]!] })
    expect(workersSummary(data, NOW).queued).toBe(q.length)
  })
})

describe('Workers round-3 review (2026-11-19)', () => {
  function offlineMachine(): WorkLanesData {
    const data = fixture()
    // Last heartbeat 35 hours ago; the machine's last word still says it was working.
    data.hosts[0] = {
      ...data.hosts[0]!,
      online: false,
      lastHeartbeatAt: new Date(NOW - 35 * 3600_000).toISOString(),
      status: {
        state: 'working',
        agents: 2,
        checks: { cursor: { result: 'expected', ageSec: 1020, detail: '', account: 's***@g***.com' }, gh: { result: 'signed_in', ageSec: 60, detail: '' } },
        slots: [{ lane: 'glot', runId: 'c9', kind: 'fix', ageSec: 180, stage: 'agent', stageSec: 30 }],
      },
    }
    data.lanes[0]!.status = { state: 'working', inflight: [{ runId: 'c9', kind: 'fix', reportId: 'r9', ageSec: 180, stage: 'agent', stageSec: 30, model: null, log: [] }] }
    return data
  }
  const pills = (el: Element) => [...el.querySelectorAll('[data-testid="status-pill"]')].map((p) => p.getAttribute('data-status'))

  it('an offline machine shows its last word as the past: no "working", no agents in use, no running pill', async () => {
    state.data = offlineMachine()
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const heartbeat = q('worker-host-h1-heartbeat')!.textContent!
    expect(heartbeat).toContain('35 hours ago')
    expect(heartbeat).not.toContain('working')
    expect(heartbeat).not.toContain('agents')
    expect(q('worker-host-h1-slots')!.textContent).toContain('At its last heartbeat')
    expect(q('worker-host-h1-slots')!.textContent).not.toContain('in use')
    expect(q('worker-host-h1-slots')!.textContent).not.toContain('coding agent at work')
    // The account check's age counts from now, not from the last heartbeat.
    expect(q('worker-host-h1-checks')!.textContent).toContain('checked 35 hours ago')
    // Account, gh and (ADR 0087) the sandbox line: all idle on a machine that is offline.
    expect(pills(q('worker-host-h1-checks')!)).toEqual(['idle', 'idle', 'idle'])
    expect(pills(q('worker-host-h1-sandbox')!)).toEqual(['idle'])
    // The lane: its last heartbeat, never "Working on now" with a pulsing pill.
    expect(q('worker-lane-l1-now-heading')!.textContent).toContain('At its last heartbeat')
    const detail = q('worker-lane-l1-run-c9-detail')!
    expect(pills(detail)).toEqual(['idle'])
    expect(detail.textContent).not.toContain('under a minute')
    expect(q('worker-lane-l1')!.querySelector('[data-status="running"]')).toBeNull()
    // The machine's offline state is said on the machine; the lane's is grey, not a red cross.
    expect(q('worker-lane-l1')!.querySelector('[data-testid="status-pill"]')!.getAttribute('data-status')).toBe('idle')
  })

  it('a quiet lane (empty queue, nothing running) is one line until opened', async () => {
    const data = fixture()
    data.lanes[0]!.queue = []
    data.lanes[0]!.active = []
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const lane = q('worker-lane-l1')!
    expect(lane.getAttribute('data-quiet')).toBe('true')
    expect(lane.textContent).toContain('4 runs, 1 PRs')
    expect(q('worker-lane-l1-add')).toBeNull()
    expect(lane.textContent).not.toContain('Drain')
    await click(q('worker-lane-l1-expand'))
    expect(q('worker-lane-l1-add')).not.toBeNull()
    expect(q('worker-lane-l1')!.textContent).toContain('Drain')
  })

  it('lanes are divider rows in one card, not cards in a card', async () => {
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    // Grouped by machine since 2026-12-04: each machine's lanes are divider rows.
    expect(q('workers-group-h1-lanes')!.className).toContain('divide-y')
    expect(q('worker-lane-l1')!.className).not.toMatch(/(^|\s)border(\s|$)/)
    expect(q('worker-lane-l1-queue')!.className).not.toContain('rounded')
  })

  it('no worker yet is one solid line with its action, not a dashed box', async () => {
    state.data = { ...fixture(), hosts: [], lanes: [], flags: [] }
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('workers-first-step')!.tagName).toBe('P')
    expect(q('workers-first-step')!.className).not.toContain('dashed')
    expect(q('workers-create-key')!.textContent).toBe('Create a worker key')
  })

  it('a link back to the Workers tab is dropped from a card on the Workers tab', async () => {
    state.data = {
      ...fixture(),
      flags: [{ id: 'credits_idle:x', kind: 'credits_idle', severity: 'danger', hostId: 'h1', hostname: 'alienware', laneId: null, laneName: null, projectId: 'p1', title: 'Cursor credits idle for 34 h', cause: '', sinceSec: 60, actions: [{ kind: 'open_page', label: 'Open Workers', to: '/pipeline?tab=workers' }, { kind: 'open_page', label: 'Spend credits', to: '/credits' }] }],
    }
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const card = q('worker-flag-credits_idle')!
    expect(card.textContent).not.toContain('Open Workers')
    expect(card.textContent).toContain('Spend credits')
    expect(isWorkersTabLink({ kind: 'open_page', label: 'x', to: '/pipeline?scope=all&tab=workers' })).toBe(true)
    expect(isWorkersTabLink({ kind: 'open_page', label: 'x', to: '/pipeline?tab=workers#workers-lanes' })).toBe(true)
    expect(isWorkersTabLink({ kind: 'open_page', label: 'x', to: '/pipeline' })).toBe(false)
  })

  it('groups successes by outcome and says what went right', () => {
    const run = (id: string, outcome: string, detail: string | null) => ({ claimId: id, reportId: `r-${id}`, title: id, outcome, failureKind: null, prUrl: null, detail, claimedAt: '2026-11-17T00:00:00Z', finishedAt: null, autoRequeued: false })
    const groups = groupRecentRuns([run('a', 'gone', 'fix already on origin/main at abc'), run('b', 'gone', 'fix already on origin/main at def'), run('c', 'pr_opened', 'pull request opened'), run('d', 'pr_opened', 'pull request opened')])
    expect(groups.map((g) => g.runs.map((r) => r.claimId))).toEqual([['a', 'b'], ['c', 'd']])
    expect(recentGroupText(groups[1]!.runs)).toBe('2 runs opened a PR')
    expect(recentGroupText(groups[0]!.runs)).toBe('2 runs were already fixed')
    expect(recentGroupText([{ ...run('x', 'pushed', 'e'), kind: 'upkeep' }, { ...run('y', 'pushed', 'e'), kind: 'upkeep' }])).toBe('2 runs made an upkeep change')
    expect(recentGroupText([run('x', 'failed', 'e'), run('y', 'failed', 'e')])).toBe('2 runs ended with the same error')
  })

  it(`asks a "sandbox": "off" machine's owner once, then shows the decision (release 8)`, () => {
    const off = { status: { sandbox: { state: 'off' } }, mine: true, revoked: false }
    expect(unsandboxedPrompt({ ...off, unsandboxed: null })).toBe('ask')
    expect(unsandboxedPrompt({ ...off, unsandboxed: { decision: 'allowed', reason: 'VM', decidedAt: null } })).toBe('decided')
    expect(unsandboxedPrompt({ ...off, unsandboxed: { decision: 'refused', reason: 'no', decidedAt: null } })).toBe('decided')
    // Only its owner, only a live machine, only "off".
    expect(unsandboxedPrompt({ ...off, mine: false, unsandboxed: null })).toBeNull()
    expect(unsandboxedPrompt({ ...off, revoked: true, unsandboxed: null })).toBeNull()
    expect(unsandboxedPrompt({ ...off, status: { sandbox: { state: 'bwrap' } }, unsandboxed: null })).toBeNull()
  })

  it("says in plain words where each machine's coding agents run (ADR 0087)", () => {
    expect(sandboxLine({ sandbox: { state: 'bwrap', detail: '' } })).toMatchObject({ status: 'passed', label: 'on', text: expect.stringMatching(/run in a sandbox: they cannot read your files or keys/) })
    // Release 8: "off" takes captures only until its owner allowed code work without a sandbox (audited).
    expect(sandboxLine({ sandbox: { state: 'off', detail: '' } })).toEqual({ status: 'failed', label: 'off', text: 'This machine can only take captures and first visit tests, never code fixes or review changes: its sandbox is turned off and its owner has not allowed code work without one.' })
    expect(sandboxLine({ sandbox: { state: 'off', detail: '' } }, { decision: 'refused', reason: 'not on this box', decidedAt: null }).status).toBe('failed')
    expect(sandboxLine({ sandbox: { state: 'off', detail: '' } }, { decision: 'allowed', reason: 'throwaway VM', decidedAt: null })).toEqual({ status: 'slow', label: 'off', text: `Runs its coding agents without the sandbox, so it takes only low-risk reports (no security report, no report that names no file, no audit). Turn it on with the worker setting "sandbox": "auto". Its agents can read this machine's files. Its owner allowed code work without a sandbox: "throwaway VM".` })
    expect(sandboxLine({ sandbox: { state: 'none', detail: 'bubblewrap (bwrap) is not installed' } })).toMatchObject({ status: 'failed', label: 'missing', text: 'This machine can only take captures and first visit tests, never code fixes or review changes: no sandbox is installed. bubblewrap (bwrap) is not installed' })
    expect(sandboxLine({}).text).toMatch(/^This machine can only take captures .* until its CLI says where its agents run/)
    // On the machine's lanes: one line, none when it runs the sandbox.
    expect(lanesSandboxLine({ sandbox: { state: 'off' } })).toBe('Sandbox off: this machine can only take captures until its owner allows code work without a sandbox. Its lanes take no code fixes or review changes.')
    expect(lanesSandboxLine({ sandbox: { state: 'off' } }, { decision: 'allowed', reason: 'r', decidedAt: null })).toBe('Sandbox off: Runs its coding agents without the sandbox, so it takes only low-risk reports (no security report, no report that names no file, no audit). Turn it on with the worker setting "sandbox": "auto".')
    expect(lanesSandboxLine({ sandbox: { state: 'none' } })).toBe('Sandbox missing: this machine can only take captures. Its lanes take no code fixes or review changes.')
    expect(lanesSandboxLine({})).toBe('Sandbox not reported: this machine can only take captures. Its lanes take no code fixes or review changes.')
    expect(lanesSandboxLine({ sandbox: { state: 'bwrap' } })).toBeNull()
    // An older CLI sends nothing: never shown as safe.
    // The run folders' size, when the worker sends it (CLI 2026-12-04).
    expect(sandboxLine({ sandbox: { state: 'bwrap', detail: '', diskGb: 3.4, diskCapGb: 10 } }).text).toMatch(/Run folders use 3\.4 GB of 10 GB on its disk\.$/)
    expect(sandboxLine({ sandbox: { state: 'bwrap', detail: '' } }).text).not.toMatch(/Run folders/)
    expect(sandboxLine({})).toMatchObject({ status: 'idle', label: 'not reported' })
    expect(sandboxLine(null).status).toBe('idle')
  })
})

describe('Workers by machine (2026-12-04 console gaps P6-P8)', () => {
  /** k (online, every lane paused), overseas-ci twice (both online), and a revoked overseas-ci with old twins. */
  function fleet(): WorkLanesData {
    const base = fixture()
    const h = base.hosts[0]!
    const lane = base.lanes[0]!
    const mk = (id: string, hostId: string, name: string, over: Partial<typeof lane> = {}) => ({ ...lane, id, hostId, name, queue: [], active: [], recent: [], status: {}, ...over, config: { ...lane.config, paused: false, ...(over.config ?? {}) } })
    return {
      ...base,
      hosts: [
        { ...h, id: 'hk000000-k', hostname: 'k' },
        { ...h, id: 'h2818ae7d-a', hostname: 'overseas-ci' },
        { ...h, id: 'h48b0602e-b', hostname: 'overseas-ci' },
        { ...h, id: 'h9f1869d5-old', hostname: 'overseas-ci', online: false, revoked: true },
      ],
      lanes: [
        mk('lk1', 'hk000000-k', 'mushi-mushi', { config: { ...lane.config, paused: true } }),
        mk('lk2', 'hk000000-k', 'glot', { config: { ...lane.config, paused: true } }),
        mk('la1', 'h2818ae7d-a', 'mushi-mushi', { config: { ...lane.config, model: 'grok-4.7-xhigh' } }),
        mk('la2', 'h2818ae7d-a', 'mushi-mushi-opus', { config: { ...lane.config, model: 'grok-4.7-xhigh' } }),
        mk('lb1', 'h48b0602e-b', 'hhtp', { config: { ...lane.config, model: 'claude-opus-5-5-medium' } }),
        mk('lo1', 'h9f1869d5-old', 'mushi-mushi', { config: { ...lane.config, model: 'claude-opus-5-5-medium', stop_at: new Date(NOW - 86_400_000).toISOString() } }),
        mk('lo2', 'h9f1869d5-old', 'mushi-mushi-opus', { config: { ...lane.config, model: 'claude-opus-5-5-medium' } }),
      ],
    }
  }

  it('groups lanes under their machine, hides a revoked machine\'s lanes until asked, and never shows two look-alike headings', async () => {
    state.data = fleet()
    await render(createElement(WorkersPanel, { projectId: null, now: NOW }))
    const labels = [...document.querySelectorAll('[data-testid$="-label"]')].map((e) => e.textContent)
    expect(labels).toEqual(['k', 'overseas-ci (id h2818ae7)', 'overseas-ci (id h48b0602)'])
    expect(q('worker-lane-lo1')).toBeNull()
    expect(document.body.textContent).toContain('Lanes (5)')
    expect(q('workers-old-lanes-toggle')!.textContent).toBe('Show 2 old lanes (1 revoked machine)')
    // The lane with the same name on two machines sits under each machine's own heading.
    expect(q('workers-group-hk000000-k')!.contains(q('worker-lane-lk1'))).toBe(true)
    expect(q('workers-group-h2818ae7d-a')!.contains(q('worker-lane-la1'))).toBe(true)
    await click(q('workers-old-lanes-toggle'))
    expect(q('worker-lane-lo1')).not.toBeNull()
    expect(q('workers-group-h9f1869d5-old-label')!.textContent).toBe('overseas-ci (id h9f1869d)')
    // No "Pause all" on a revoked machine, and its lane gives no stale "stop date passed" alarm.
    expect(q('workers-group-h9f1869d5-old-pause-all')).toBeNull()
    expect(q('worker-lane-lo1-stopped')).toBeNull()
  })

  it('each card leads with the model it runs and the pool billed; the name is the second label', async () => {
    state.data = fleet()
    await render(createElement(WorkersPanel, { projectId: null, now: NOW }))
    expect(q('worker-lane-la2-headline')!.textContent).toBe('grok-4.7-xhigh · Cursor pool')
    expect(q('worker-lane-la2-name')!.textContent).toContain('mushi-mushi-opus')
    expect(q('worker-lane-lb1-headline')!.textContent).toBe('claude-opus-5-5-medium · Other models pool')
  })

  it('"Resume all" on one machine is one request, after a confirm, and the result names what changed and what was left', async () => {
    state.data = fleet()
    await render(createElement(WorkersPanel, { projectId: null, now: NOW }))
    expect(q('workers-group-hk000000-k-resume-all')!.textContent).toBe('Resume all 2 paused lanes')
    await click(q('workers-group-hk000000-k-resume-all'))
    expect(state.calls).toEqual([])
    await click([...document.querySelectorAll('button')].find((b) => b.textContent === 'Resume all') ?? null)
    expect(state.calls).toEqual([{ path: '/v1/admin/work/hosts/hk000000-k/lanes', method: 'POST', body: { paused: false } }])
    // A machine with nothing paused offers the mirror action.
    expect(q('workers-group-h2818ae7d-a-pause-all')!.textContent).toBe('Pause all lanes')
  })
})

describe('worker helpers (2026-12-04)', () => {
  it('names the pool a model bills, and no pool for a model it does not know', async () => {
    const { modelPool } = await import('../../lib/workers')
    expect(modelPool('cursor', 'grok-4.7-xhigh')).toBe('Cursor pool')
    expect(modelPool('cursor', 'composer-2.5')).toBe('Cursor pool')
    expect(modelPool('cursor', null)).toBe('Cursor pool')
    expect(modelPool('cursor', 'claude-opus-5-5-medium')).toBe('Other models pool')
    expect(modelPool('cursor', 'gpt-6.1-sol')).toBe('Other models pool')
    expect(modelPool('cursor', 'mystery-1')).toBeNull()
    expect(modelPool('claude', 'opus')).toBe('Claude plan')
  })

  it('a resume result says what changed, what was already so, what still drains, and each lane left with why', async () => {
    const { hostLanesResultLines } = await import('../../lib/workers')
    const r = hostLanesResultLines({
      hostname: 'k',
      paused: false,
      changed: [{ id: 'a', name: 'glot' }, { id: 'b', name: 'twm' }],
      unchanged: [{ id: 'c', name: 'hhtp' }],
      skipped: [{ id: 'd', name: 'solo', reason: 'Its stop date passed (2026-12-03 22:00 UTC). Clear or move the date in its settings, then resume it.' }],
      draining: [{ id: 'b', name: 'twm' }],
    })
    expect(r.ok).toBe(false)
    expect(r.headline).toBe('Resumed 2 lanes on k: glot, twm. The machine picks it up within a minute. 1 was already taking reports. Still set to drain, so it takes nothing new: twm.')
    expect(r.skipped).toEqual(['solo: Its stop date passed (2026-12-03 22:00 UTC). Clear or move the date in its settings, then resume it.'])
  })

  it('a revoked machine\'s queue is not "waiting for a machine to come back"', () => {
    const data = fixture()
    data.hosts[0]!.revoked = true
    data.hosts[0]!.online = false
    data.lanes[0]!.queue = [{ reportId: 'r1', title: 'x', severity: null, status: 'classified', source: 'console', position: 0 }]
    expect(workersSummary(data, NOW).sentence).not.toContain('reports waiting')
  })
})

describe('Takes: Queue only (2026-12-04 P7)', () => {
  it('offers "Queue only (nothing new)", saves it as the lane\'s Takes, and says the lane never takes a new report', async () => {
    const data = fixture()
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const select = q('worker-lane-l1-min-severity') as HTMLSelectElement
    expect([...select.options].map((o) => o.textContent)).toContain('Queue only (nothing new)')
    await act(async () => {
      select.value = 'queue_only'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1', method: 'PATCH', body: { min_severity: 'queue_only' } }])
    data.lanes[0]!.minSeverity = 'queue_only'
    data.lanes[0]!.queue = []
    state.data = { ...data }
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW + 1 }))
    expect(q('worker-lane-l1-takes-hint')!.textContent).toContain('never takes a new report')
  })
})

describe('Takes: Captures only (2026-12-04)', () => {
  it('offers "Captures only (no code)", saves it, and says the lane fixes no code and takes no report', async () => {
    const data = fixture()
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const select = q('worker-lane-l1-min-severity') as HTMLSelectElement
    expect([...select.options].map((o) => o.textContent)).toContain('Captures only (no code)')
    await act(async () => {
      select.value = 'captures_only'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1', method: 'PATCH', body: { min_severity: 'captures_only' } }])
    data.lanes[0]!.minSeverity = 'captures_only'
    data.lanes[0]!.queue = []
    state.data = { ...data }
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW + 1 }))
    expect(q('worker-lane-l1-takes-hint')!.textContent).toContain('never fixes code')
    // No empty queue to fill: nothing can be sent here.
    expect(document.body.textContent).not.toContain('Empty: the lane takes the worst open reports first')
  })

  it('shows reports queued before the switch with what to do, and is never offered as a place to send reports', async () => {
    const data = fixture()
    data.lanes[0]!.minSeverity = 'captures_only'
    data.lanes[0]!.queue = [{ reportId: 'r1', title: 'x', severity: null, status: 'classified', source: 'console', position: 0 }]
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('worker-lane-l1-queue-captures-only')!.textContent).toContain('Remove them, or send them to another lane')
    expect(myLanesFor(data, data.lanes[0]!.projectId).map((l) => l.id)).not.toContain('l1')
    expect(laneTaking(data.lanes[0]!, data.hosts.find((h) => h.id === data.lanes[0]!.hostId), NOW)).toBe(false)
  })
})

// 2026-12-04: report a8fd4aca sat queued behind its open worker PR #1365 with no reason shown.
describe('a queued report that waits behind an open fix PR', () => {
  it('the queue row says which PR it waits on, with a link', async () => {
    const data = fixture()
    data.lanes[0]!.queue = [{ reportId: 'r1', title: 'Undersized target', severity: null, status: 'classified', source: 'console', position: 0, openPr: { number: 1365, url: 'https://github.com/o/r/pull/1365' } }]
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const link = q('worker-lane-l1-queue-r1-open-pr') as HTMLAnchorElement
    expect(link.textContent).toBe('waits: PR #1365 is open')
    expect(link.getAttribute('href')).toBe('https://github.com/o/r/pull/1365')
  })

  it('adding one says it waits until that PR is merged or closed', async () => {
    state.answer = { laneId: 'l1', reportIds: ['r1', 'r2'], added: 2, moved: 0, skippedClosed: 0, heldOpenPr: 1 }
    const res = await putQueue('l1', ['r1', 'r2'], 'end')
    expect(res).toMatchObject({ ok: true })
    expect((res as { message: string }).message).toBe('Added 2 reports to the end of the queue. One already has an open fix PR, so it waits until that PR is merged or closed.')
  })
})

// 2026-12-04: reports queued on lanes that never run (a revoked machine's) could only be re-added by id.
describe('Move all: a queue that never runs here goes to another lane', () => {
  const withTarget = () => {
    const data = fixture()
    data.hosts.push({ ...data.hosts[0]!, id: 'h2', hostname: 'overseas-ci' })
    data.lanes.push({ ...data.lanes[0]!, id: 'l2', hostId: 'h2', name: 'glot-b', queue: [] })
    data.lanes[0]!.queue = [
      { reportId: 'r1', title: 'a', severity: null, status: 'classified', source: 'console', position: 0 },
      { reportId: 'r2', title: 'b', severity: null, status: 'classified', source: 'console', position: 1 },
    ]
    return data
  }

  it('a captures-only lane offers "Move all 2" to another lane of the app, asks first, then moves them in one request', async () => {
    const data = withTarget()
    data.lanes[0]!.minSeverity = 'captures_only'
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const btn = q('worker-lane-l1-move-all') as HTMLButtonElement
    expect(btn.textContent).toContain('Move all 2')
    expect([...(q('worker-lane-l1-move-to') as HTMLSelectElement).options].map((o) => o.textContent)).toEqual(['glot-b'])
    state.calls = []
    await act(async () => {
      btn.click()
    })
    // Nothing moves until the person confirms.
    expect(state.calls).toEqual([])
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]')
    expect(dialog?.textContent).toContain('Move all 2 reports to glot-b?')
    expect(dialog?.textContent).toContain('each one there says where it came from')
    const confirm = [...dialog!.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Move them')!
    state.answer = { moved: 2, alreadyThere: 0 }
    await act(async () => {
      confirm.click()
    })
    expect(state.calls).toEqual([{ path: '/v1/admin/work/lanes/l1/queue/move-all', method: 'POST', body: { toLaneId: 'l2' } }])
  })

  it('one report: the confirm talks about it, not "they"', async () => {
    const data = withTarget()
    data.lanes[0]!.minSeverity = 'captures_only'
    data.lanes[0]!.queue = data.lanes[0]!.queue.slice(0, 1)
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    await act(async () => {
      ;(q('worker-lane-l1-move-all') as HTMLButtonElement).click()
    })
    const dialog = document.querySelector('[role="dialog"], [role="alertdialog"]')
    expect(dialog?.textContent).toContain('Move the report to glot-b?')
    expect(dialog?.textContent).toContain('so it never runs here. It goes to the end of glot-b')
    expect(dialog?.textContent).not.toContain('they never run')
  })

  it('a captures-only lane says it is taking captures, not reports', async () => {
    const data = withTarget()
    data.lanes[0]!.minSeverity = 'captures_only'
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const lane = q('worker-lane-l1')!
    expect(lane.textContent).toContain('Taking captures')
    expect(lane.textContent).not.toContain('Taking reports')
  })

  it('a report moved here says from which lane and why', async () => {
    const data = withTarget()
    data.lanes[1]!.queue = [{ reportId: 'r9', title: 'z', severity: null, status: 'classified', source: 'moved', position: 0, movedFrom: { lane: 'glot-a', reason: 'machine_revoked' } }]
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('worker-lane-l2-queue-r9-moved')!.textContent).toBe('moved from glot-a: its machine was revoked')
  })

  it('moveWholeQueue says why the server refused, and reports the move', async () => {
    const data = withTarget()
    state.calls = []
    state.refuse = { ok: false, error: { code: 'QUEUE_FULL', message: 'glot-b already has 200 reports waiting and holds at most 200.' } }
    const res = await moveWholeQueue(data.lanes[0]!, data.lanes[1]!)
    expect(res).toEqual({ ok: false, message: 'glot-b already has 200 reports waiting and holds at most 200.' })
    state.answer = { moved: 2, alreadyThere: 1 }
    const ok = await moveWholeQueue(data.lanes[0]!, data.lanes[1]!)
    expect(ok.message).toBe('Moved 2 reports to glot-b. They wait at the end of its queue (1 was already there).')
  })
})

describe('Who pays on a worker with several Cursor accounts (ADR 0109)', () => {
  const ACCOUNTS = [
    { id: 'main', email: 'm***@e***.com', state: 'spent', first: 99.2, other: 40, total: null, resetAt: '2026-10-28T12:00:00Z', onDemand: { enabled: false, spentCents: 0 }, plan: 'Ultra', readAgeSec: 60, readError: null, running: 1 },
    { id: 'spare', email: null, state: 'ready', first: 12, other: 3, total: null, resetAt: '2026-11-20T00:00:00Z', onDemand: { enabled: true, spentCents: 0 }, plan: null, readAgeSec: 60, readError: null, running: 0 },
  ]
  function withAccounts(mine = true) {
    const data = fixture()
    data.hosts[0] = { ...data.hosts[0]!, mine, status: { ...data.hosts[0]!.status, accounts: ACCOUNTS }, accountRouting: null }
    state.data = data
  }

  it('says who pays now and who is next, with each meter and reset, in place of the one-account switch', async () => {
    withAccounts()
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('worker-host-h1-switch-account')).toBeNull()
    expect(q('worker-host-h1-who-pays-sentence')!.textContent).toBe('Who pays: Paying now: main (1 run). Next run goes to spare. Spent: main.')
    const main = q('worker-host-h1-who-pays-main')!
    expect(main.dataset.state).toBe('spent')
    expect(main.textContent).toContain('spent until it resets')
    expect(main.textContent).toContain('resets in 24 h')
    expect(q('worker-host-h1-who-pays-main-first')!.textContent).toContain('99%')
    expect(q('worker-host-h1-who-pays-spare')!.textContent).toContain('on-demand billing is on')
  })

  it('spends the account that resets first by default; the owner can set an order, stop an account and save once', async () => {
    withAccounts()
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect((q('worker-host-h1-who-pays-save') as HTMLButtonElement).disabled).toBe(true)
    // Automatic order: main resets first, so it is listed first, and there is nothing to move.
    expect([...document.querySelectorAll('[data-testid^="worker-host-h1-who-pays-"][data-state]')].map((e) => e.getAttribute('data-testid'))).toEqual(['worker-host-h1-who-pays-main', 'worker-host-h1-who-pays-spare'])
    expect(q('worker-host-h1-who-pays-spare-up')).toBeNull()
    await click(q('worker-host-h1-who-pays-auto')!.querySelector('input'))
    await click(q('worker-host-h1-who-pays-spare-up'))
    await click(q('worker-host-h1-who-pays-main-toggle'))
    await click(q('worker-host-h1-who-pays-save'))
    expect(state.calls).toContainEqual({
      path: '/v1/admin/work/hosts/h1/accounts',
      method: 'PUT',
      body: { routing: { paused: false, allowUnmetered: false, accounts: [{ id: 'spare', priority: 1, enabled: true, capFirst: 98, capOther: 98 }, { id: 'main', priority: 2, enabled: false, capFirst: 98, capOther: 98 }] } },
    })
  })

  it('reads as accounts and meters: the order and limits fold under one line, Stop all stays in view (2026-12-05)', async () => {
    withAccounts()
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const edit = q('worker-host-h1-who-pays-edit') as HTMLDetailsElement
    expect(edit.tagName).toBe('DETAILS')
    expect(edit.open).toBe(false)
    expect(edit.querySelector('summary')!.textContent).toBe('Change the order and limits')
    // Every owner control is inside the fold: the number fields, Stop per account, the options and Save.
    for (const id of ['main-cap-first', 'main-cap-other', 'main-toggle', 'spare-toggle', 'auto', 'save']) {
      expect(edit.contains(q(`worker-host-h1-who-pays-${id}`))).toBe(true)
    }
    // The read rows hold no field and no button; the emergency stop is outside the fold.
    for (const row of ['main', 'spare']) expect(q(`worker-host-h1-who-pays-${row}`)!.querySelector('input, button')).toBeNull()
    const stopAll = q('worker-host-h1-who-pays-stop-all')!
    expect(edit.contains(stopAll)).toBe(false)
    // Field labels name the meter they stop, the way the row names it.
    expect(edit.textContent).toContain("Cursor's models: stop at %")
    expect(edit.textContent).toContain('Other models: stop at %')
    // An unsaved change keeps the fold open and says so.
    await click(q('worker-host-h1-who-pays-main-toggle'))
    expect(edit.open).toBe(true)
    expect(edit.querySelector('summary')!.textContent).toBe('Change the order and limits (not saved yet)')
  })

  it('Stop all asks first and sends the reason; someone else only reads', async () => {
    withAccounts()
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    await click(q('worker-host-h1-who-pays-stop-all'))
    await click(document.querySelector('[data-primary]'))
    const put = state.calls.find((c) => c.method === 'PUT')!
    expect(put.body).toMatchObject({ routing: { paused: true } })

    act(() => root.unmount())
    root = createRoot(host)
    withAccounts(false)
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    expect(q('worker-host-h1-who-pays-save')).toBeNull()
    expect(q('worker-host-h1-who-pays')!.textContent).toContain("Only the machine's owner changes the order and limits.")
  })
})

describe('when a waiting queue starts (a lane is not dead between its checks)', () => {
  it('an idle lane that takes reports says it starts at its next check, and when the machine last checked in', () => {
    const data = fixture()
    const lane = { ...data.lanes[0]!, active: [] }
    const host0 = data.hosts[0]!
    expect(queueStartLine(lane, host0, NOW)).toBe(
      'It takes the first one at its next check, within about a minute of queueing (at least every 15 minutes). The machine last checked in 1 min ago.',
    )
  })

  it('a repo a person must clean first: the lane says why its fixes wait and links the finding, never that they start soon', async () => {
    const reason = 'A hidden script in this repo can start when an agent opens it, so no agent may open the repo. Remove it by hand first: the console names the file under Security, AI and agents. Then press Scan now there.'
    const data = fixture()
    const lane = Object.assign(data.lanes[0]!, { active: [], agentStop: reason })
    expect(queueStartLine(lane, data.hosts[0]!, NOW)).toBeNull()
    state.data = data
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW }))
    const stop = q('worker-lane-l1-agent-stop')!
    expect(stop.textContent).toContain(reason)
    expect(stop.textContent).toContain('wait here in their order')
    expect(stop.querySelector('a')!.getAttribute('href')).toBe('/security?project=p1&view=ai')
    expect(q('worker-lane-l1-queue-start')).toBeNull()
    expect(document.body.textContent).not.toContain('Queued reports go whatever')

    // A lane with nothing queued says it too: it would take new reports by itself.
    lane.queue = []
    state.data = { ...data }
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW + 1 }))
    expect(q('worker-lane-l1-agent-stop')!.textContent).toContain(reason)

    // Captures open no repo: such a lane is not held.
    lane.minSeverity = 'captures_only'
    state.data = { ...data }
    await render(createElement(WorkersPanel, { projectId: 'p1', now: NOW + 2 }))
    expect(q('worker-lane-l1-agent-stop')).toBeNull()
  })

  it('says that the queue waits for an upkeep job, and since when the lane does it', () => {
    const data = fixture()
    const upkeep = { ...data.lanes[0]!.active[0]!, kind: 'upkeep' as const, reportId: null, title: 'Upkeep job', since: new Date(NOW - 20 * 60_000).toISOString() }
    const lane = { ...data.lanes[0]!, active: [upkeep] }
    expect(queueStartLine(lane, data.hosts[0]!, NOW)).toBe('This lane is doing an upkeep job, started 20 min ago. It takes the first one when that job ends.')
    expect(queueStartLine({ ...lane, config: { ...lane.config, concurrency: 2 } }, data.hosts[0]!, NOW)).toMatch(/^It takes the first one at its next check/)
  })

  it('says nothing while a run is going, or when the lane is not taking reports', () => {
    const data = fixture()
    const host0 = data.hosts[0]!
    expect(queueStartLine(data.lanes[0]!, host0, NOW)).toBeNull()
    const idle = { ...data.lanes[0]!, active: [] }
    expect(queueStartLine({ ...idle, config: { ...idle.config, paused: true } }, host0, NOW)).toBeNull()
    expect(queueStartLine(idle, { ...host0, online: false }, NOW)).toBeNull()
    expect(queueStartLine({ ...idle, queue: [] }, host0, NOW)).toBeNull()
  })
})
