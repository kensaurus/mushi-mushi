/**
 * @vitest-environment jsdom
 */

/**
 * Home with a required setup step open (mushi-demo, 2026-10-26: the SDK never
 * checked in, setup 3/4). The setup checklist shows inline with Fix it on the
 * SDK step, and its Fix it opens SDK health. Its "Show setup guide" button
 * used to open a docked guide that was no longer mounted, so it did nothing.
 * The hero names the open step with its fix instead of "healthy, nothing
 * waiting on you".
 */
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const PROJECT = '11111111-1111-4111-8111-111111111111'

const steps = [
  { id: 'project_created', label: 'Create your first project', description: '', complete: true, required: true, cta_to: '/projects', cta_label: 'Manage projects' },
  { id: 'api_key_generated', label: 'Generate an API key', description: '', complete: true, required: true, cta_to: '/projects', cta_label: 'Generate key' },
  {
    id: 'sdk_installed',
    label: 'Install the SDK in your app',
    description: 'Drop the Mushi widget into your app so users can submit reports.',
    complete: false,
    required: true,
    cta_to: '/onboarding?tab=sdk',
    cta_label: 'Install SDK',
    diagnostic: { last_sdk_seen_at: null, last_sdk_origin: null, last_sdk_user_agent: null, last_sdk_endpoint_host: null },
  },
  { id: 'first_report_received', label: 'Receive your first bug report', description: '', complete: true, required: true, cta_to: '/reports', cta_label: 'Send test report' },
]
const project = {
  project_id: PROJECT,
  project_name: 'mushi-demo',
  project_slug: 'mushi-demo',
  created_at: '2026-10-01T00:00:00Z',
  steps,
  required_total: 4,
  required_complete: 3,
  total: 4,
  complete: 3,
  done: false,
  report_count: 5,
  fix_count: 0,
  merged_fix_count: 0,
}
const setup = {
  data: { admin_endpoint_host: 'x.supabase.co', has_any_project: true, projects: [project] },
  loading: false,
  error: null,
  resolved: true,
  hasAnyProject: true,
  reload: vi.fn(),
  activeProject: project,
  selectors: { required_total: 4, required_complete: 3, total: 4, complete: 3, done: false },
  isStepIncomplete: (id: string) => !steps.find((s) => s.id === id)?.complete,
  getStep: (id: string) => steps.find((s) => s.id === id) ?? null,
}
const section = <T,>(data: T) => ({ status: 'ok', data, connect: null, error: null })
// Home for an app whose SDK never checked in: SDK light off, nothing else wrong.
const home = {
  generatedAt: '2026-10-26T00:00:00Z',
  projectId: PROJECT,
  app: section({
    name: 'mushi-demo',
    slug: 'mushi-demo',
    iconUrl: null,
    liveUrl: null,
    platforms: [],
    version: null,
    sdkOrigin: null,
    repoUrl: null,
    thumbnail: null,
    thumbnailState: { available: true, canRefresh: false, reason: 'Add your live site address to take a screenshot.', lastError: null, lastAttemptAt: null },
  }),
  health: section([
    { id: 'sdk', label: 'SDK sending', status: 'not_connected', light: 'off', headline: 'Never checked in', detail: null, at: null, href: '/connect', connect: { label: 'Set up the SDK', to: `/connect?project=${PROJECT}#connect-sdk-health` } },
  ]),
  // The server's real hrefs: the setup duplicate goes to Connect's SDK health section.
  needsYou: section([
    { id: 'sdk_silent', impact: 65, text: 'Your app is not sending to Mushi yet, so users cannot report bugs.', action: { label: 'Set up the SDK', to: `/connect?project=${PROJECT}#connect-sdk-health` } },
    { id: 'critical_open', impact: 90, text: '1 critical bug is waiting for a fix.', action: { label: 'Open', to: '/reports?status=open&severity=critical' } },
  ]),
  release: { status: 'not_connected', data: null, connect: { label: 'Connect GitHub', to: '/connect' }, error: null },
  sitemap: { status: 'not_connected', data: null, connect: { label: 'Install the SDK', to: '/connect' }, error: null },
  week: section([]),
  activity: section([]),
  access: { status: 'error', data: null, connect: null, error: 'timeout' },
  partial: [],
}
const pageData = (data: unknown) => ({ data, loading: false, error: null, errorMessage: null, isValidating: false, lastFetchedAt: null, reload: vi.fn() })

vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) =>
    path?.endsWith('/security-line')
      ? pageData({ open: 0, reproduced: 0, verified: 0, suspected: 0, notRated: 0, held: 0, beingFixed: 0, fixWaiting: 0, waitingForRelease: 0, notStarted: 0 })
    : path?.includes('/sdk-health')
      ? pageData({ problems: [], notes: [], installed: null, lastSeenAt: null, repoUrl: null, siteUrl: null, checkedAt: '2026-10-26T00:00:00Z' })
      : /\/home(\?|$)/.test(path ?? '')
        ? pageData(home)
        : pageData(null),
}))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => setup }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: true, has: () => false }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => PROJECT }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../lib/copy', () => ({ usePageCopy: () => null }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('../lib/useMilestoneCelebration', () => ({ useMilestoneCelebration: () => ({ triggerKey: 0 }) }))
vi.mock('../lib/useNextStep', () => ({
  useNextStep: () => ({ step: null, stepId: 'sdk_installed', projectId: PROJECT, loading: false }),
  useClaimNextStep: () => {},
}))
vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async () => ({ ok: true, data: null })),
  apiFetchMutate: vi.fn(),
  supabase: { auth: { getSession: async () => ({ data: { session: null } }) } },
}))
vi.mock('../components/PagePosture', () => ({
  POSTURE_PRIORITY: { status: 0, nudge: 5, recommended: 10, heroOrSnapshot: 20, guide: 30 },
  PagePosture: ({ slots }: { slots: Array<{ show?: boolean; children: ReactNode }> }) =>
    createElement('div', null, ...slots.filter((s) => s.show !== false).map((s) => s.children)),
}))
// Chrome the setup state does not depend on.
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
vi.mock('../components/Confetti', () => ({ Confetti: () => null }))
vi.mock('../components/dashboard/QuotaBanner', () => ({ QuotaBanner: () => null }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve() })
}

describe('Home while a required setup step is open', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  async function mount() {
    const { DashboardPage } = await import('./DashboardPage')
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(DashboardPage)))
    })
    await flush()
  }

  it('shows the setup checklist inline, with Show me how on a never-seen SDK step, and no dead "Show setup guide"', async () => {
    await mount()
    const text = container.textContent ?? ''
    // The checklist's plain words for sdk_installed (lib/setupStepWords.ts, 2026-11-11).
    expect(text).toContain('Add the report button')
    expect(text).not.toContain('Show setup guide')
    const fixIt = Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Show me how')
    expect(fixIt).toBeTruthy()
    act(() => fixIt!.click())
    await flush()
    expect(container.querySelector('[data-testid="sdk-health-panel"]')).toBeTruthy()
  })

  it('names the open step once, in the checklist, never "healthy"', async () => {
    await mount()
    // The hero card that repeated the step, its button and a second count is
    // gone (owner, 2026-10-27); the checklist marks the step itself.
    expect(container.querySelector('[data-testid="dashboard-hero-setup"]')).toBeNull()
    expect(container.textContent).not.toContain('Setup 3 of 4 done')
    expect(container.textContent).toContain('Add the report button')
    expect(container.textContent).not.toContain('Loop is clean')
    expect(container.textContent).not.toContain('Nothing waiting on you')
  })

  // Fresh-account walk 2026-11-24: the checklist owns the report-button step, so Needs you and
  // the SDK light drop their copies of it, and the release / pages / week cards wait for setup.
  it('keeps real needs and read failures, without repeating the open setup step', async () => {
    await mount()
    const text = container.textContent ?? ''
    const needs = container.querySelector('[data-testid="home-needs-you"]')!.textContent
    expect(needs).toContain('1 critical bug is waiting for a fix.')
    expect(needs).not.toContain('Your app is not sending to Mushi yet')
    const sdkLight = container.querySelector('[data-testid="home-health-sdk"]')!.textContent
    expect(sdkLight).toContain('Never checked in')
    expect(sdkLight).not.toContain('Add the report button')
    expect(text).not.toContain('Connect your GitHub repo to see fixes move toward a release.')
    expect(text).toContain('Could not read access and details just now.')
    // An app with reports opens Home with the explainer closed.
    expect(container.querySelector('[data-testid="home-how-this-works"] button')!.getAttribute('aria-expanded')).toBe('false')
  })
})

// Fresh-eyes sweep 2026-11-18: "Needs you" sat in row 3, under the hero and four green lights.
// ADR 0069: it is the first thing on Home, always (after the setup checklist while setup is open).
describe('Home: problems first', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('puts the Needs you row above the health lights', async () => {
    const { DashboardPage } = await import('./DashboardPage')
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(DashboardPage)))
    })
    await flush()
    const needs = container.querySelector('[data-testid="home-needs-row"]')!
    const health = container.querySelector('[data-testid="home-health"]')!
    expect(needs.compareDocumentPosition(health) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

// ADR 0075 §10: the account's three first steps show on Home only while one is open, only
// when no setup step holds the page, and the "How this works" explainer waits behind them.
describe('Home: first steps (A1-A3)', () => {
  let container: HTMLDivElement
  let root: Root
  const open = { done: false, at: null }
  const done = { done: true, at: '2026-11-30T12:00:00Z' }
  const withHome = home as typeof home & { activation?: unknown }
  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    delete withHome.activation
    steps[2].complete = false
    setup.selectors.done = false
  })
  async function mount() {
    const { DashboardPage } = await import('./DashboardPage')
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(DashboardPage)))
    })
    await flush()
  }
  function setupDone() {
    steps[2].complete = true
    setup.selectors.done = true
  }

  it('waits while a setup step is open', async () => {
    withHome.activation = { a1: open, a2: open, a3: open, complete: false, next: 'a1' }
    await mount()
    expect(container.querySelector('[data-testid="home-first-steps"]')).toBeNull()
  })

  it('shows one line per step and one action, for the next open step, in place of the explainer', async () => {
    setupDone()
    withHome.activation = { a1: done, a2: open, a3: open, complete: false, next: 'a2' }
    await mount()
    expect(container.querySelector('[data-testid="home-first-step-a1"]')!.getAttribute('data-done')).toBe('true')
    expect(container.querySelector('[data-testid="home-first-step-a2"]')!.getAttribute('data-done')).toBe('false')
    expect(container.querySelector('[data-testid="home-first-steps-next"]')!.textContent).toBe('Check the bug button is live')
    expect(container.querySelector('[data-testid="home-how-this-works"]')).toBeNull()
  })

  it('is gone once all three are done', async () => {
    setupDone()
    withHome.activation = { a1: done, a2: done, a3: done, complete: true, next: null }
    await mount()
    expect(container.querySelector('[data-testid="home-first-steps"]')).toBeNull()
    expect(container.querySelector('[data-testid="home-how-this-works"]')).toBeTruthy()
  })
})

// ADR 0128: where the starting point applies (the server's `startingPoint`), the goal's steps
// replace the three, and a goal that does not start with the report button no longer lets the
// open SDK step hold Home. Where it does not apply, the saved goal changes nothing.
describe('Home: first steps follow the starting point', () => {
  let container: HTMLDivElement
  let root: Root
  const row = (id: string, done = false, optional = false) => ({ id, done, at: null, ...(optional ? { optional: true } : {}) })
  const withHome = home as typeof home & { activation?: unknown; startingPoint?: boolean; firstSteps?: unknown }
  beforeEach(async () => {
    window.localStorage.setItem('mushi:starting-point', 'pr_check')
    const { resetStartingPointCache } = await import('../lib/startingPoint')
    resetStartingPointCache()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    act(() => root.unmount())
    container.remove()
    delete withHome.activation
    delete withHome.startingPoint
    delete withHome.firstSteps
    window.localStorage.clear()
    const { resetStartingPointCache } = await import('../lib/startingPoint')
    resetStartingPointCache()
  })
  async function mount() {
    const { DashboardPage } = await import('./DashboardPage')
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(DashboardPage)))
    })
    await flush()
  }

  it("shows the pull request goal's steps, with Change, while the open SDK step stops holding Home", async () => {
    withHome.activation = { a1: { done: false, at: null }, a2: { done: false, at: null }, a3: { done: false, at: null }, complete: false, next: 'a1' }
    withHome.startingPoint = true
    withHome.firstSteps = {
      goal: 'pr_check',
      rows: [row('github', true), row('check_on'), row('check_posted'), row('check_screens', false, true), row('check_block', false, true)],
      next: 'check_on',
      complete: false,
    }
    await mount()
    expect(container.querySelector('[data-testid="home-first-steps"]')!.getAttribute('data-goal')).toBe('pr_check')
    expect(container.querySelector('[data-testid="home-first-step-check_on"]')).toBeTruthy()
    expect(container.querySelector('[data-testid="home-first-step-a1"]')).toBeNull()
    expect(container.querySelector('[data-testid="home-first-steps-next"]')!.textContent).toBe('Turn on Mushi check')
    expect(container.textContent).toContain('1 of 3 done')
    expect(container.querySelector('[data-testid="home-first-steps-change"]')!.textContent).toBe('Change')
    // The SDK step's checklist ("Show me how") no longer claims the page for this goal.
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent === 'Show me how')).toBe(false)
  })

  // ADR 0128 decision 5, changed 2026-12-24: the coding agent's first step is the editor.
  async function mountAgent(editorConnected: boolean) {
    window.localStorage.setItem('mushi:starting-point', 'agent')
    const { resetStartingPointCache } = await import('../lib/startingPoint')
    resetStartingPointCache()
    withHome.activation = { a1: { done: false, at: null }, a2: { done: false, at: null }, a3: { done: false, at: null }, complete: false, next: 'a1' }
    withHome.startingPoint = true
    withHome.firstSteps = {
      goal: 'agent',
      rows: [row('editor', editorConnected), row('sdk'), row('a1'), row('fix_context'), row('a3')],
      next: editorConnected ? 'sdk' : 'editor',
      complete: false,
    }
    await mount()
  }

  it('asks for the editor first when the goal is the coding agent and none is connected', async () => {
    await mountAgent(false)
    expect(container.querySelector('[data-testid="home-first-steps"]')!.getAttribute('data-goal')).toBe('agent')
    expect(container.querySelector('[data-testid="home-first-steps-next"]')!.textContent).toBe('Connect your editor')
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent === 'Show me how')).toBe(false)
  })

  it('asks the coding agent goal for the report button once an editor is connected', async () => {
    await mountAgent(true)
    expect(container.textContent).toContain('Add the report button')
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent === 'Show me how')).toBe(true)
    // One "do this next": the setup checklist holds Home, so the goal's own list waits.
    expect(container.querySelector('[data-testid="home-first-steps"]')).toBeNull()
  })

  it('changes nothing where the starting point does not apply', async () => {
    withHome.activation = { a1: { done: false, at: null }, a2: { done: false, at: null }, a3: { done: false, at: null }, complete: false, next: 'a1' }
    withHome.startingPoint = false
    withHome.firstSteps = null
    await mount()
    expect(Array.from(container.querySelectorAll('button')).some((b) => b.textContent === 'Show me how')).toBe(true)
    expect(container.querySelector('[data-testid="home-first-steps-change"]')).toBeNull()
  })
})

