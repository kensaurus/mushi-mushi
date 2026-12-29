/**
 * "Who fixes your bugs, and who pays" (/credits): one row per app with can it
 * be fixed now, who fixes it in order, who pays, the review follow-up key and
 * the one next step. Owner, 2026-12-02: the console said "Connected" while
 * the key that paid was dead; a refused Integrations key must show as
 * skipped, and the next key as the one that fixes and pays.
 */
import { describe, expect, it } from 'vitest'
import { accountStateLine, cloudAccounts, whoFixesEmptyLine, whoFixesRows, workerLogins, type WhoFixesData } from './whoFixes'
import type { WorkerHost, WorkerLane, WorkLanesData } from './workers'

const NOW = Date.parse('2026-12-04T10:00:00Z')

type Data = WhoFixesData
type App = Data['apps'][number]
type Account = Data['accounts'][number]

function account(over: Partial<Account> & Pick<Account, 'id' | 'kind'>): Account {
  return { label: null, keyHint: null, appName: null, spendDown: false, state: 'works', checkedAt: '2026-12-04T10:00:00Z', checkedLive: true, until: null, ...over }
}

function app(over: Partial<App> & Pick<App, 'projectId' | 'name'>): App {
  return { mode: 'on_request', hasRepo: true, cloudAgent: 'cursor_cloud', cursor: [], cursorFixer: null, spendDownBy: null, followups: { on: false, accountId: null }, ai: null, ...over }
}

const TEAM_KEY = account({ id: 'k-team', kind: 'shared', label: 'Team key' })
const DEAD_INTEGRATIONS = account({ id: 'integrations:p1', kind: 'integrations', appName: 'shop', state: 'refused' })

function host(over: Partial<WorkerHost> = {}): WorkerHost {
  return {
    id: 'h1',
    hostname: 'desk',
    platform: 'linux',
    version: '1.0.0',
    online: true,
    lastHeartbeatAt: '2026-12-04T09:59:00Z',
    status: { checks: { cursor: { result: 'expected', ageSec: 30, detail: '', account: 'ab***@ex***.com' } } },
    guards: { max_agents: 2, min_free_mem_gb: 4, gh_floor: 500 },
    revoked: false,
    mine: true,
    ...over,
  }
}

function lane(over: Partial<WorkerLane> = {}): WorkerLane {
  return {
    id: 'l1',
    hostId: 'h1',
    projectId: 'p1',
    projectName: 'shop',
    name: 'shop',
    config: { paused: false, concurrency: 1, model: null, mode: 'fix', stop_at: null, drain: false, prune_own: false },
    status: {},
    lastSeenAt: '2026-12-04T09:59:00Z',
    active: [],
    queue: [],
    recent: [],
    counts7d: { runs: 0, prs: 0, noChange: 0, timeouts: 0, errors: 0, infra: 0 },
    ...over,
  }
}

function lanesOf(hosts: WorkerHost[], lanes: WorkerLane[]): WorkLanesData {
  return { generatedAt: '2026-12-04T10:00:00Z', projects: [], hosts, lanes }
}

describe('whoFixesRows', () => {
  it('a refused Integrations key is skipped, and the next key is the one that fixes and pays', () => {
    const data: Data = {
      generatedAt: '2026-12-04T10:00:00Z',
      accounts: [DEAD_INTEGRATIONS, TEAM_KEY],
      apps: [
        app({
          projectId: 'p1',
          name: 'shop',
          cursor: [
            { accountId: 'integrations:p1', skip: 'refused', fixes: false },
            { accountId: 'k-team', skip: null, fixes: true },
          ],
          cursorFixer: 'k-team',
        }),
      ],
    }
    const [row] = whoFixesRows(data, null, NOW)
    expect(row!.canFix).toBe(true)
    expect(row!.fixers.map((f) => [f.pays, f.status, f.note])).toEqual([
      ["shop's Integrations key", 'cancelled', 'Cursor refused it, so it is skipped'],
      ['Team key (shared)', 'passed', null],
    ])
    // It fixes, but the refused key is still saved: that is the one thing left to do.
    expect(row!.action).toEqual({ label: 'Remove the refused key', to: '/integrations/config#platform-card-cursor_cloud' })
    expect(cloudAccounts(data).find((a) => a.account.id === 'k-team')?.paysFor).toEqual(['shop'])
    expect(cloudAccounts(data).find((a) => a.account.id === 'integrations:p1')?.skippedBy).toEqual(['shop'])
  })

  it('your worker comes first, paid by its Cursor sign-in; the cloud fix follows when you ask', () => {
    const data: Data = {
      generatedAt: '2026-12-04T10:00:00Z',
      accounts: [TEAM_KEY],
      apps: [app({ projectId: 'p1', name: 'shop', cursor: [{ accountId: 'k-team', skip: null, fixes: true }], cursorFixer: 'k-team' })],
    }
    const [row] = whoFixesRows(data, lanesOf([host()], [lane()]), NOW)
    expect(row!.fixers.map((f) => [f.who, f.when, f.pays])).toEqual([
      ['Your worker desk (Cursor)', 'own', 'Cursor sign-in ab***@ex***.com'],
      ['Cursor in the cloud', 'ask', 'Team key (shared)'],
    ])
    expect(row!.action.label).toBe('Fix one now')
  })

  // Screens check 2026-12-05: "Removed workers obscure the active route" (overseas-ci listed 4 times, removed).
  it('a lane on a removed worker is counted, not listed: the order shows only who fixes', () => {
    const data: Data = {
      generatedAt: '2026-12-04T10:00:00Z',
      accounts: [TEAM_KEY],
      apps: [app({ projectId: 'p1', name: 'shop', cursor: [{ accountId: 'k-team', skip: null, fixes: true }], cursorFixer: 'k-team' })],
    }
    const gone = host({ id: 'h2', hostname: 'old', revoked: true })
    const [row] = whoFixesRows(data, lanesOf([host(), gone], [lane(), lane({ id: 'l2', hostId: 'h2' }), lane({ id: 'l3', hostId: 'h-missing' })]), NOW)
    expect(row!.fixers.map((f) => f.who)).toEqual(['Your worker desk (Cursor)', 'Cursor in the cloud'])
    expect(row!.removed).toBe(2)
    expect(row!.canFix).toBe(true)
  })

  it('who pays never shows a whole account address, even the one the machine was set to (2026-12-05)', () => {
    const data: Data = {
      generatedAt: '2026-12-04T10:00:00Z',
      accounts: [TEAM_KEY],
      apps: [app({ projectId: 'p1', name: 'shop', cursor: [{ accountId: 'k-team', skip: null, fixes: true }], cursorFixer: 'k-team' })],
    }
    const h = host({ cursorAccount: 'dev@example.com', status: { checks: { cursor: { result: 'expected', ageSec: 30, detail: '', account: null } } } })
    const [row] = whoFixesRows(data, lanesOf([h], [lane()]), NOW)
    expect(row!.fixers[0]!.pays).toBe('Cursor sign-in d***@e***.com')
    expect(JSON.stringify(row)).not.toContain('dev@example.com')
  })

  it('no Cursor key: cannot be fixed, and the step is to add one', () => {
    const data: Data = { generatedAt: '2026-12-04T10:00:00Z', accounts: [], apps: [app({ projectId: 'p1', name: 'shop' })] }
    const [row] = whoFixesRows(data, null, NOW)
    expect(row).toMatchObject({ canFix: false, why: 'No Cursor key it can use.', action: { label: 'Add a Cursor key', to: '/settings?tab=byok' } })
  })

  it('a key Cursor refused when asked just now stops the app, with "Replace the key"', () => {
    const dead = account({ id: 'k-own', kind: 'app', label: 'Shop key', state: 'refused' })
    const data: Data = {
      generatedAt: '2026-12-04T10:00:00Z',
      accounts: [dead],
      apps: [app({ projectId: 'p1', name: 'shop', cursor: [{ accountId: 'k-own', skip: null, fixes: true }], cursorFixer: 'k-own' })],
    }
    const [row] = whoFixesRows(data, null, NOW)
    expect(row).toMatchObject({ canFix: false, why: 'Cursor refused Shop key.', action: { label: 'Replace the key' } })
  })

  it("an app that only explains bugs: the worker you set up comes first, else the app's setting", () => {
    const offline = host({ online: false, lastHeartbeatAt: '2026-12-03T08:00:00Z' })
    const base: Data = {
      generatedAt: '2026-12-04T10:00:00Z',
      accounts: [TEAM_KEY],
      apps: [app({ projectId: 'p1', name: 'shop', mode: 'diagnose_only', cursor: [{ accountId: 'k-team', skip: null, fixes: true }], cursorFixer: 'k-team' })],
    }
    const [withWorker] = whoFixesRows(base, lanesOf([offline], [lane()]), NOW)
    expect(withWorker).toMatchObject({ canFix: false, action: { label: 'Start the worker', to: '/pipeline?tab=workers' } })
    expect(withWorker!.why).toMatch(/^Your worker desk is offline since 3 Dec/)
    const [alone] = whoFixesRows(base, null, NOW)
    expect(alone).toMatchObject({ canFix: false, why: 'This app only explains bugs, and no worker takes them.', action: { label: 'Let Mushi Mushi draft fixes' } })
    // The cloud fix is listed, struck, with why.
    expect(alone!.fixers[0]).toMatchObject({ status: 'cancelled', note: 'off: this app only explains bugs' })
  })

  it("a worker that takes the app's bugs fixes it even when the app only explains bugs", () => {
    const data: Data = { generatedAt: '2026-12-04T10:00:00Z', accounts: [], apps: [app({ projectId: 'p1', name: 'shop', mode: 'diagnose_only' })] }
    const [row] = whoFixesRows(data, lanesOf([host()], [lane()]), NOW)
    expect(row!.canFix).toBe(true)
  })

  it('a repo no agent may open: the worker waits for you, says why and leads to Security', () => {
    const data: Data = { generatedAt: '2026-12-04T10:00:00Z', accounts: [], apps: [app({ projectId: 'p1', name: 'shop', mode: 'diagnose_only' })] }
    const agentStop = 'A hidden script in this repo can start when an agent opens it, so no agent may open the repo.'
    const [row] = whoFixesRows(data, lanesOf([host()], [lane({ agentStop })]), NOW)
    expect(row!.canFix).toBe(false)
    expect(row!.fixers[0]).toMatchObject({ status: 'waiting', note: 'waits for you' })
    expect(row!.why).toBe(agentStop)
    expect(row!.action).toEqual({ label: 'Open Security', to: '/security?project=p1&view=ai' })
  })

  it("Mushi Mushi's own fixer is paid by the app's AI key or by Mushi Mushi's allowance", () => {
    const data: Data = {
      generatedAt: '2026-12-04T10:00:00Z',
      accounts: [],
      apps: [
        app({ projectId: 'p1', name: 'shop', cloudAgent: 'claude_code', ai: { payer: 'app', provider: 'anthropic' } }),
        app({ projectId: 'p2', name: 'blog', cloudAgent: 'claude_code', ai: { payer: 'mushi', provider: null } }),
      ],
    }
    const rows = whoFixesRows(data, null, NOW)
    expect(rows.map((r) => r.fixers[0]!.pays)).toEqual(["Mushi Mushi's AI, within your plan", "the app's own AI key (Claude)"])
  })

  it('lists apps that cannot be fixed first', () => {
    const data: Data = {
      generatedAt: '2026-12-04T10:00:00Z',
      accounts: [TEAM_KEY],
      apps: [
        app({ projectId: 'p1', name: 'alpha', cursor: [{ accountId: 'k-team', skip: null, fixes: true }], cursorFixer: 'k-team' }),
        app({ projectId: 'p2', name: 'zeta', hasRepo: false }),
      ],
    }
    expect(whoFixesRows(data, null, NOW).map((r) => [r.name, r.canFix])).toEqual([['zeta', false], ['alpha', true]])
  })

  it('review follow-ups name the key they use', () => {
    const data: Data = {
      generatedAt: '2026-12-04T10:00:00Z',
      accounts: [TEAM_KEY],
      apps: [
        app({ projectId: 'p1', name: 'shop', followups: { on: true, accountId: 'k-team' } }),
        app({ projectId: 'p2', name: 'blog', followups: null }),
      ],
    }
    expect(whoFixesRows(data, null, NOW).map((r) => r.followups)).toEqual(['Not known just now', 'Team key (shared)'])
  })
})

describe('whoFixesEmptyLine', () => {
  // Screens check 2026-12-11 (r8): "No app yet. Add one" on /credits with mushi-mushi open, for a person
  // given that one app of another team (the route lists only apps of the caller's own teams).
  it('never says "No app yet" when the caller has an app open on another team', () => {
    expect(whoFixesEmptyLine({ hidden: 1 })).toBe('The app you can open belongs to a team you are not on, so who fixes its bugs and who pays is shown to that team only.')
    expect(whoFixesEmptyLine({ hidden: 1 })).not.toContain('No app yet')
    expect(whoFixesEmptyLine({ hidden: 0 })).toBe('No app yet. Add one, and this shows who fixes its bugs.')
    expect(whoFixesEmptyLine({})).toContain('No app yet')
  })
})

describe('accountStateLine', () => {
  it('says "checked" only for a live answer; otherwise the last test or "could not be checked"', () => {
    const now = new Date(NOW)
    expect(accountStateLine(TEAM_KEY, now).text).toBe('Works, checked just now')
    expect(accountStateLine(account({ id: 'a', kind: 'shared', checkedLive: false, checkedAt: '2026-12-01T09:00:00Z' }), now).text).toBe('Works, last test 1 Dec')
    expect(accountStateLine(account({ id: 'b', kind: 'integrations', state: 'unknown', checkedLive: false, checkedAt: null }), now)).toEqual({
      status: 'idle',
      text: 'Could not be checked just now',
    })
  })

  it("never names someone else's key for every app", () => {
    const data: Data = { generatedAt: '', accounts: [account({ id: 'u', kind: 'universal', mine: false })], apps: [] }
    expect(cloudAccounts(data)[0]!.name).toBe("an owner's key for every app")
  })
})

describe('workerLogins', () => {
  it('a Claude Code machine shows its Claude Code sign-in, never a Cursor account', () => {
    const claude = host({ status: { agent: 'claude', checks: { claude: { result: 'expected', ageSec: 10, detail: '' } } } })
    expect(workerLogins(lanesOf([claude], []))).toEqual([
      { hostId: 'h1', hostname: 'desk', agent: 'Claude Code', online: true, signIn: { ok: true, account: null, words: 'signed in' } },
    ])
  })

  it('a signed-out Cursor machine says so', () => {
    const out = host({ status: { checks: { cursor: { result: 'signed_out', ageSec: 10, detail: '', account: null } } } })
    expect(workerLogins(lanesOf([out], []))[0]!.signIn).toEqual({ ok: false, account: null, words: 'signed out' })
  })
})
