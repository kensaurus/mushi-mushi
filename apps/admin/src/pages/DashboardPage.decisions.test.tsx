/**
 * @vitest-environment jsdom
 */

/**
 * Home's owner gates (review r7 S5, the lead on the owner's delegation, 2026-12-11; it changed
 * review r4 R4-3): Needs you leads with the person's own gates, outside the five rows. Home sends
 * the authenticator app, GET …/held-fixes?view=counts the fixes shipped past a hold (members who
 * can act); the
 * platform operator, on the Mushi Mushi app's own Home, also gets Mushi Mushi's decisions waiting
 * for an answer, every one of them, linking to the oldest entry on GitHub in a new tab. A
 * customer's Home never shows the decisions. The decisions list and the clock are fixed here, so
 * the test does not move with the real doc.
 */
import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PageLead } from '../lib/pageContext'

const PROJECT = '22222222-2222-4222-8222-222222222222'

const steps = [
  { id: 'project_created', label: 'Create your first project', description: '', complete: true, required: true, cta_to: '/projects', cta_label: 'Manage projects' },
  { id: 'api_key_generated', label: 'Generate an API key', description: '', complete: true, required: true, cta_to: '/projects', cta_label: 'Generate key' },
  { id: 'sdk_installed', label: 'Install the SDK in your app', description: '', complete: true, required: true, cta_to: '/onboarding?tab=sdk', cta_label: 'Install SDK' },
  { id: 'first_report_received', label: 'Receive your first bug report', description: '', complete: true, required: true, cta_to: '/reports', cta_label: 'Send test report' },
]
const project = {
  project_id: PROJECT,
  project_name: 'mushi-mushi',
  project_slug: 'mushi-mushi',
  created_at: '2026-10-01T00:00:00Z',
  steps,
  required_total: 4,
  required_complete: 4,
  total: 4,
  complete: 4,
  done: true,
  report_count: 12,
  fix_count: 3,
  merged_fix_count: 2,
}
const setup = {
  data: { admin_endpoint_host: 'x.supabase.co', has_any_project: true, projects: [project] },
  loading: false,
  error: null,
  resolved: true,
  hasAnyProject: true,
  reload: vi.fn(),
  activeProject: project,
  selectors: { required_total: 4, required_complete: 4, total: 4, complete: 4, done: true },
  isStepIncomplete: () => false,
  getStep: (id: string) => steps.find((s) => s.id === id) ?? null,
}
const section = <T,>(data: T) => ({ status: 'ok', data, connect: null, error: null })
const home = {
  generatedAt: '2026-12-24T00:00:00Z',
  projectId: PROJECT,
  app: section({
    name: 'mushi-mushi',
    slug: 'mushi-mushi',
    iconUrl: null,
    liveUrl: null,
    platforms: [],
    version: null,
    sdkOrigin: null,
    repoUrl: null,
    thumbnail: null,
    thumbnailState: { available: true, canRefresh: false, reason: null, lastError: null, lastAttemptAt: null },
  }),
  health: section([]),
  needsYou: section([
    { id: 'critical_waiting', impact: 90, text: '1 critical bug is open.', action: { label: 'Open', to: '/reports?status=open&severity=critical' } },
  ]),
  release: { status: 'not_connected', data: null, connect: { label: 'Connect GitHub', to: '/connect' }, error: null },
  sitemap: { status: 'not_connected', data: null, connect: { label: 'Install the SDK', to: '/connect' }, error: null },
  week: section([]),
  activity: section([]),
  access: { status: 'error', data: null, connect: null, error: 'timeout' },
  partial: [],
  ownerGates: null as unknown,
}
const pageData = (data: unknown) => ({ data, loading: false, error: null, errorMessage: null, isValidating: false, lastFetchedAt: null, reload: vi.fn() })
const ent = { isOperator: false as boolean | undefined, projectRole: 'owner' as string | null }
/** GET …/held-fixes?view=counts (Sign-offs' counts); null: not answered. */
const heldCounts = { data: null as unknown, asked: [] as string[], keptWhenNull: false }

vi.mock('../lib/delegatedDecisions.generated.json', () => ({
  default: [
    { id: 'D1', title: 'Stage 2 never reads the raw report text', date: '2026-12-08', status: 'proposed', anchor: 'd1-stage-2-never-reads-the-raw-report-text' },
    { id: 'D10', title: 'No release flag for the diff-read gate', date: '2026-12-08', status: 'proposed', anchor: 'd10-no-release-flag-for-the-diff-read-gate' },
    { id: 'D2', title: 'Answered', date: '2026-12-08', status: 'accepted', anchor: 'd2-answered' },
  ],
}))
const connections = vi.hoisted(() => ({ path: '/v1/admin/connections', data: null as { needsAttention: number; apps: never[] } | null }))
const elsewhere = vi.hoisted(() => ({ data: null as { counts: Record<string, number> } | null }))
const security = vi.hoisted(() => ({ data: null as Record<string, number> | null }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => {
    if (/\/home(\?|$)/.test(path ?? '')) return pageData(home)
    if (path?.endsWith('/security-line')) return pageData(security.data)
    if (path === '/v1/admin/needs-you/counts') return pageData(elsewhere.data)
    if (path === connections.path) return pageData(connections.data)
    if (path && /\/held-fixes\?view=counts$/.test(path)) {
      heldCounts.asked.push(path)
      return pageData(heldCounts.data)
    }
    // A data hook that keeps its last answer when its path turns null (the role changed).
    if (path === null && heldCounts.keptWhenNull) return pageData(heldCounts.data)
    return pageData(null)
  },
}))
vi.mock('../lib/useSetupStatus', () => ({ useSetupStatus: () => setup }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ canEditProject: ent.projectRole !== 'viewer', projectRole: ent.projectRole, has: () => false, isOperator: ent.isOperator }) }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => PROJECT }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => ({ channelState: 'idle' }) }))
const published = vi.hoisted(() => ({ ctx: null as { lead?: PageLead | null } | null }))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: (ctx: typeof published.ctx) => { published.ctx = ctx } }))
vi.mock('../lib/copy', () => ({ usePageCopy: () => null }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn() }) }))
vi.mock('../lib/useMilestoneCelebration', () => ({ useMilestoneCelebration: () => ({ triggerKey: 0 }) }))
vi.mock('../lib/useNextStep', () => ({
  useNextStep: () => ({ step: null, stepId: null, projectId: PROJECT, loading: false }),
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
vi.mock('../components/PageHeaderBar', () => ({ PageHeaderBar: () => null }))
vi.mock('../components/Confetti', () => ({ Confetti: () => null }))
// Home's own reads (whose voice, promise tiles, where flow breaks) as markers: this file checks
// where they sit, their own tests check what they say.
vi.mock('../components/home/VoiceBar', () => ({ VoiceBar: () => createElement('div', { 'data-testid': 'mock-voice' }) }))
vi.mock('../components/home/PromiseTiles', () => ({ usePromiseTileReads: () => ({ health: { data: null, error: 'not read here' }, owner: { data: null, error: null } }), PromiseTiles: () => createElement('div', { 'data-testid': 'mock-promises' }) }))
vi.mock('../components/home/FlowBreaksCard', () => ({ FlowBreaksCard: () => createElement('div', { 'data-testid': 'mock-flow-breaks' }) }))

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function flush(): Promise<void> {
  for (let i = 0; i < 8; i += 1) await act(async () => { await Promise.resolve() })
}

describe('Home: the owner\'s gates lead Needs you (review r7 S5)', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    // Only Date is faked: React and the promise flushes keep real timers.
    vi.useFakeTimers({ toFake: ['Date'] })
    // The reminder shows on the Mushi Mushi app's own Home only (D30).
    vi.stubEnv('VITE_MUSHI_SELF_PROJECT_ID', PROJECT)
    home.ownerGates = null
    security.data = { open: 0, reproduced: 0, verified: 0, suspected: 0, notRated: 0, held: 0, beingFixed: 0, fixWaiting: 0, waitingForRelease: 0, notStarted: 0 }
    ent.projectRole = 'owner'
    heldCounts.keptWhenNull = false
    heldCounts.data = { counts: { shipped: 0, unreviewed: 0, high: 0, highUnreviewed: 0 } }
    heldCounts.asked = []
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  async function mount(isOperator: boolean | undefined, now: string, underKenji = false) {
    ent.isOperator = isOperator
    vi.setSystemTime(new Date(now))
    const { DashboardPage } = await import('./DashboardPage')
    const { PageNoteFrame } = await import('../lib/pageNotes')
    act(() => {
      root.render(createElement(MemoryRouter, { initialEntries: ['/dashboard'] }, createElement(PageNoteFrame, { value: underKenji }, createElement(DashboardPage))))
    })
    await flush()
  }

  const row = () => container.querySelector('[data-testid="home-needs-you-delegated_decisions"]')

  const gateIds = () => Array.from(container.querySelectorAll('[data-testid="home-owner-gates-list"] > li')).map((li) => li.getAttribute('data-testid'))

  // Console review 2026-12-18 J2 (plan P0.4): the high-severity findings nobody started lead, then the fixes
  // ready to merge, each opening exactly its own list.
  it('shows the not-started high-severity row and the ready-to-merge row together, each with its own list', async () => {
    security.data = { open: 32, reproduced: 0, verified: 0, suspected: 0, notRated: 32, held: 6, beingFixed: 0, fixWaiting: 3, waitingForRelease: 0, notStarted: 23, notStartedHigh: 20, notStartedCritical: 0 }
    heldCounts.data = { counts: { shipped: 0, unreviewed: 0, high: 0, highUnreviewed: 0 } }
    await mount(false, '2026-12-19T08:00:00Z')
    expect(gateIds().slice(0, 2)).toEqual(['home-needs-you-security_high_not_started', 'home-needs-you-security_fixes_waiting'])
    const href = (id: string) => container.querySelector(`[data-testid="home-needs-you-${id}"] a`)?.getAttribute('href') ?? ''
    expect(href('security_high_not_started')).toContain('fix_state=not_started&severity=high')
    expect(href('security_fixes_waiting')).toContain('fix_state=fix_waiting')
  })

  // Phone review 2026-12-24: the header's link to the apps with a broken connection hid behind "…". Worst first
  // on every width (ADR 0163, 2026-12-25): it stood above a high-severity security finding.
  it('on a phone the apps that need attention are a row after the security steps, with the link the header has on a wide page', async () => {
    security.data = { open: 1, reproduced: 0, verified: 0, suspected: 0, notRated: 1, held: 0, beingFixed: 0, fixWaiting: 0, waitingForRelease: 0, notStarted: 1, notStartedHigh: 1, notStartedCritical: 0 }
    const width = window.matchMedia
    connections.data = { needsAttention: 1, apps: [] }
    window.matchMedia = ((q: string) => ({ matches: q.includes('639.98'), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
    try {
      await mount(false, '2026-12-19T08:00:00Z')
      expect(gateIds().slice(0, 2)).toEqual(['home-needs-you-security_high_not_started', 'home-needs-you-gate_connections'])
      const row = container.querySelector('[data-testid="home-needs-you-gate_connections"]')!
      expect(row.textContent).toContain('1 app needs attention')
      expect(row.querySelector('a')?.getAttribute('href')).toBe('/portfolio?view=connections')
    } finally {
      connections.data = null
      window.matchMedia = width
    }
  })

  it('on a phone what needs you in another app is a row after the rows of this one', async () => {
    const width = window.matchMedia
    const apps = setup.data.projects
    elsewhere.data = { counts: { [PROJECT]: 5, other: 2 } }
    setup.data.projects = [...apps, { ...project, project_id: 'other', project_name: 'Shop' }]
    window.matchMedia = ((q: string) => ({ matches: q.includes('639.98'), media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
    try {
      await mount(false, '2026-12-19T08:00:00Z')
      expect(gateIds().at(-1)).toBe('home-needs-you-gate_other_apps')
      const row = container.querySelector('[data-testid="home-needs-you-gate_other_apps"]')!
      expect(row.textContent).toContain('2 bugs need you in Shop.')
      expect(row.querySelector('a')?.getAttribute('href')).toBe('/fixes?project=other')
    } finally {
      elsewhere.data = null
      setup.data.projects = apps
      window.matchMedia = width
    }
  })

  // Live walk 2026-12-19: the card said 17 high-risk and the Needs you row below it said 18.
  it('the held-fixes row says the same high-risk count as the card above it', async () => {
    security.data = null as never
    heldCounts.data = { counts: { shipped: 62, unreviewed: 62, high: 21, highUnreviewed: 18, leadUnreviewed: 17 } }
    await mount(false, '2026-12-19T08:00:00Z')
    const row = container.querySelector('[data-testid="home-needs-you-gate_held_ships"]')?.textContent ?? ''
    const card = container.querySelector('[data-testid="home-sign-off-hero"]')?.textContent ?? ''
    expect(card).toContain('17')
    expect(row).toContain('17 of them high risk')
    expect(row).not.toContain('18 of them')
  })

  // Owner's review r5 (2026-12-17): 24 held security findings were nowhere on Home.
  it('open security findings come first, above Changes to read, and Home never says nothing needs you under them', async () => {
    security.data = { open: 30, reproduced: 0, verified: 0, suspected: 0, notRated: 30, held: 25, beingFixed: 0, fixWaiting: 3, waitingForRelease: 0, notStarted: 2 }
    heldCounts.data = { counts: { shipped: 5, unreviewed: 3, high: 2, highUnreviewed: 2 } }
    const needs = home.needsYou.data
    try {
      await mount(false, '2026-12-17T08:00:00Z')
      const line = container.querySelector('[data-testid="home-security-line"]')!
      const signOffs = container.querySelector('[data-testid="home-sign-off-hero"]')!
      expect(line.textContent).toContain('Security findings')
      expect(line.textContent).toContain('30open')
      expect(gateIds()[0]).toBe('home-needs-you-security_fixes_waiting')
      expect(line.compareDocumentPosition(signOffs) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      act(() => root.unmount())
      root = createRoot(container)
      home.needsYou.data = []
      heldCounts.data = { counts: { shipped: 0, unreviewed: 0, high: 0, highUnreviewed: 0 } }
      await mount(false, '2026-12-17T08:00:00Z')
      expect(container.querySelector('[data-testid="home-security-line"]')).not.toBeNull()
      expect(container.textContent).not.toContain('Nothing needs you')
    } finally {
      home.needsYou.data = needs
    }
  })

  it('shows the operator every decision waiting, how many are overdue, and a link to the oldest on GitHub in a new tab', async () => {
    await mount(true, '2026-12-23T08:00:00Z')
    const r = row()!
    expect(r.textContent).toContain('2 decisions made on your behalf are waiting for your answer (oldest D1, 15 days). 2 of them are over 14 days old.')
    const link = r.querySelector('a')!
    expect(link.getAttribute('href')).toBe(
      'https://github.com/kensaurus/mushi-mushi/blob/master/docs/experience/delegated-decisions.md#d1-stage-2-never-reads-the-raw-report-text',
    )
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.textContent).toContain('Read on GitHub')
    // It leads, above the bug, outside the five rows; the bug row stays.
    expect(gateIds()).toEqual(['home-needs-you-delegated_decisions'])
    const bugs = Array.from(container.querySelectorAll('[data-testid="home-needs-you"] > li')).map((li) => li.getAttribute('data-testid'))
    expect(bugs).toEqual(['home-needs-you-critical_waiting'])
  })

  it('shows the operator the decisions before 14 days too (r7 S5: every one waiting, not only the overdue)', async () => {
    await mount(true, '2026-12-10T08:00:00Z')
    expect(row()!.textContent).toContain('2 decisions made on your behalf are waiting for your answer (oldest D1, 2 days).')
    expect(row()!.textContent).not.toContain('over 14 days')
  })

  it('leads with the authenticator app, then the fixes shipped past a hold, then the decisions, each with its count', async () => {
    home.ownerGates = [
      { id: 'gate_authenticator', state: 'none', text: 'Add your authenticator app. Without it you cannot say a held fix is fine or merge a batch.', action: { label: 'Add it', to: '/settings?tab=security' } },
    ]
    heldCounts.data = { counts: { shipped: 5, unreviewed: 3, high: 2, highUnreviewed: 0 } }
    await mount(true, '2026-12-23T08:00:00Z')
    expect(gateIds()).toEqual(['home-needs-you-gate_authenticator', 'home-needs-you-gate_held_ships', 'home-needs-you-delegated_decisions'])
    const held = container.querySelector('[data-testid="home-needs-you-gate_held_ships"]')!
    expect(held.textContent).toContain('Read the fixes that shipped past a hold')
    expect(held.textContent).toContain('3 not read since shipping, 0 of them high risk.')
    expect(held.querySelector('a')!.getAttribute('href')).toBe(`/sign-offs?project=${PROJECT}`)
    expect(container.querySelector('[data-testid="home-needs-you-gate_authenticator"] a')!.getAttribute('href')).toBe('/settings?tab=security')
  })

  it('counts the high-risk held fixes nobody read under Needs you, which says what to do about them (spec §3.6 item 1)', async () => {
    home.ownerGates = [
      { id: 'gate_authenticator', state: 'none', text: 'Add your authenticator app. Without it you cannot say a held fix is fine or merge a batch.', action: { label: 'Add it', to: '/settings?tab=security' } },
    ]
    heldCounts.data = { counts: { shipped: 61, unreviewed: 61, high: 17, highUnreviewed: 17, riskUnknown: 0, riskUnknownUnreviewed: 0 } }
    await mount(true, '2026-12-23T08:00:00Z')
    const hero = container.querySelector('[data-testid="home-sign-off-hero"]')!
    expect(hero.textContent).toContain('17high-risk')
    expect(hero.querySelector('[data-testid="stacked-share-bar"]')!.getAttribute('aria-label')).toBe('Fixes shipped past a hold that nobody read: read first 17, can wait 44')
    expect(hero.querySelector('a')!.getAttribute('href')).toBe(`/sign-offs?project=${PROJECT}`)
    expect(gateIds()).toEqual(['home-needs-you-gate_authenticator', 'home-needs-you-gate_held_ships', 'home-needs-you-delegated_decisions'])
    // What to do comes first, the number under it.
    const needs = container.querySelector('[data-testid="home-needs-row"]')!
    expect(needs.compareDocumentPosition(hero) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('reads top to bottom in one column: Needs you, where the bugs stand, the numbers, health, the promises, where flow breaks', async () => {
    heldCounts.data = { counts: { shipped: 3, unreviewed: 3, high: 1, highUnreviewed: 1 } }
    await mount(false, '2026-12-23T08:00:00Z')
    const ids = ['home-needs-row', 'home-way', 'home-sign-off-hero', 'mock-voice', 'home-health', 'mock-promises', 'mock-flow-breaks']
    const els = ids.map((id) => container.querySelector(`[data-testid="${id}"], #${id}`))
    els.forEach((el, i) => expect(el, ids[i]).not.toBeNull())
    for (let i = 1; i < els.length; i++) {
      expect(els[i - 1]!.compareDocumentPosition(els[i]!) & Node.DOCUMENT_POSITION_FOLLOWING, `${ids[i - 1]} before ${ids[i]}`).toBeTruthy()
    }
    // The live-site screenshot is gone from Home (spec A1).
    expect(container.querySelector('[data-testid="home-app-picture"]')).toBeNull()
  })

  it('no Changes to read number before the counts arrive, when they failed, or for a viewer', async () => {
    heldCounts.data = null
    await mount(false, '2026-12-23T08:00:00Z')
    expect(container.querySelector('[data-testid="home-sign-off-hero"]')).toBeNull()
    heldCounts.data = { projectId: PROJECT, days: 30, rows: [] }
    await mount(false, '2026-12-23T08:00:00Z')
    expect(container.querySelector('[data-testid="home-sign-off-hero"]')).toBeNull()
    heldCounts.data = { counts: { shipped: 2, unreviewed: 2, high: 2, highUnreviewed: 2 } }
    ent.projectRole = 'viewer'
    await mount(false, '2026-12-23T08:00:00Z')
    expect(container.querySelector('[data-testid="home-sign-off-hero"]')).toBeNull()
  })

  it("a waiting authenticator app says when it starts to count, in this browser's time", async () => {
    home.ownerGates = [
      { id: 'gate_authenticator', state: 'waiting', alertedAt: '2026-12-23T05:00:00Z', text: 'server words', action: { label: 'Open Settings › Security', to: '/settings?tab=security' } },
    ]
    // Something needs it: a fix shipped past a hold, not read yet.
    heldCounts.data = { counts: { shipped: 1, unreviewed: 1, high: 0, highUnreviewed: 0 } }
    await mount(false, '2026-12-23T08:00:00Z')
    const r = container.querySelector('[data-testid="home-needs-you-gate_authenticator"]')!
    expect(r.textContent).toMatch(/^Your new authenticator app counts from .+\. Confirm it from the email to use it now\./)
    expect(r.textContent).not.toContain('server words')
  })

  it('a viewer gets no decisions row and no held-fixes read, even as the operator', async () => {
    ent.projectRole = 'viewer'
    await mount(true, '2026-12-23T08:00:00Z')
    expect(row()).toBeNull()
    expect(heldCounts.asked).toEqual([])
  })

  it('asks nothing while the role is unknown (entitlements loading)', async () => {
    ent.projectRole = null
    await mount(true, '2026-12-23T08:00:00Z')
    expect(heldCounts.asked).toEqual([])
    expect(row()).toBeNull()
  })

  it('a member who becomes a viewer loses the held row, even if the data hook kept its answer', async () => {
    heldCounts.data = { counts: { shipped: 5, unreviewed: 3, high: 2, highUnreviewed: 0 } }
    heldCounts.keptWhenNull = true
    ent.projectRole = 'member'
    await mount(false, '2026-12-23T08:00:00Z')
    expect(container.querySelector('[data-testid="home-needs-you-gate_held_ships"]')).toBeTruthy()
    ent.projectRole = 'viewer'
    const { DashboardPage } = await import('./DashboardPage')
    act(() => {
      root.render(createElement(MemoryRouter, null, createElement(DashboardPage)))
    })
    await flush()
    expect(container.querySelector('[data-testid="home-needs-you-gate_held_ships"]')).toBeNull()
  })

  it('held counts not sent (an older server): no row, and Needs you says a check could not be read', async () => {
    heldCounts.data = { projectId: PROJECT, days: 30, rows: [] }
    await mount(false, '2026-12-23T08:00:00Z')
    expect(container.querySelector('[data-testid="home-needs-you-gate_held_ships"]')).toBeNull()
    expect(container.textContent).toContain('could not be read')
    expect(container.textContent).not.toContain('0 fixes')
  })

  it('never shows a customer the row, however old the decisions are', async () => {
    await mount(false, '2027-06-01T00:00:00Z')
    expect(row()).toBeNull()
    expect(container.textContent).not.toContain('made on your behalf')
    expect(container.querySelector('[data-testid="home-needs-you-critical_waiting"]')).toBeTruthy()
  })

  it("shows the operator nothing on another app's Home (Mushi Mushi's own decisions stay on its own app)", async () => {
    vi.stubEnv('VITE_MUSHI_SELF_PROJECT_ID', '33333333-3333-4333-8333-333333333333')
    await mount(true, '2027-06-01T00:00:00Z')
    expect(row()).toBeNull()
    expect(container.textContent).not.toContain('made on your behalf')
  })

  it('shows nothing while the operator flag is still loading', async () => {
    await mount(undefined, '2027-06-01T00:00:00Z')
    expect(row()).toBeNull()
  })

  describe('Kenji says the first one (ADR 0167)', () => {
    const NOW = '2026-12-19T08:00:00Z'
    const waiting = home.needsYou
    afterEach(() => { home.needsYou = waiting })
    const lead = () => published.ctx!.lead
    const inList = (id: string) => container.querySelector(`[data-testid="home-needs-you-${id}"]`)

    it('the security step he says is not in the list under him, and the next task is', async () => {
      security.data = { open: 2, reproduced: 0, verified: 2, suspected: 0, notRated: 0, held: 0, beingFixed: 0, fixWaiting: 0, waitingForRelease: 0, notStarted: 2, notStartedHigh: 2, notStartedCritical: 0 }
      await mount(false, NOW, true)
      expect(lead()).toMatchObject({ headline: 'Start with the 2 high-severity security findings nobody has started.', action: { projectId: PROJECT } })
      expect(inList('security_high_not_started')).toBeNull()
      expect(inList('critical_waiting')).toBeTruthy()
      expect(container.textContent).toContain('Then these')
    })

    it('says nothing yet while the security findings are read, and holds the place of the list', async () => {
      security.data = null
      await mount(false, NOW, true)
      expect(lead()).toBeNull()
      expect(inList('critical_waiting')).toBeNull()
    })

    it('says that nothing waits, and the list does not say it again', async () => {
      home.needsYou = section([])
      await mount(false, NOW, true)
      expect(lead()).toEqual({ headline: 'Nothing needs you right now.', facts: 'I list it here the moment something does.' })
      expect(container.textContent).not.toContain('Nothing needs you right now')
    })

    it('two security steps and nothing else: he says one, the other has its row', async () => {
      home.needsYou = section([])
      security.data = { open: 3, reproduced: 0, verified: 3, suspected: 0, notRated: 0, held: 0, beingFixed: 0, fixWaiting: 1, waitingForRelease: 0, notStarted: 2, notStartedHigh: 2, notStartedCritical: 0 }
      await mount(false, NOW, true)
      expect(lead()!.facts).toBe('1 other thing waits below.')
      expect(inList('security_fixes_waiting')).toBeTruthy()
    })

    it('the page is as before when no note stands over it', async () => {
      await mount(false, NOW)
      expect(lead()).toBeNull()
      expect(inList('critical_waiting')).toBeTruthy()
      expect(container.textContent).not.toContain('Then these')
    })
  })

  it('no authenticator row when nothing waits that needs it (lead, on the owner\'s delegation, 2026-12-11)', async () => {
    home.ownerGates = [
      { id: 'gate_authenticator', state: 'none', text: 'Add your authenticator app. Without it you cannot say a held fix is fine or merge a batch.', action: { label: 'Add it', to: '/settings?tab=security' } },
    ]
    await mount(false, '2026-12-23T08:00:00Z')
    expect(container.querySelector('[data-testid="home-needs-you-gate_authenticator"]')).toBeNull()
  })
})
