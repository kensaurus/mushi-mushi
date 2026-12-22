/**
 * @vitest-environment jsdom
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ hasApp: true, operator: false }))

const PROJECT = {
  project_id: 'p-1',
  project_name: 'Demo app',
  project_slug: 'demo-app',
  done: false,
  complete: 2,
  total: 4,
  required_complete: 2,
  required_total: 4,
  steps: [
    { id: 'project_created', required: true, complete: true },
    { id: 'api_key_generated', required: true, complete: true },
    { id: 'sdk_installed', required: true, complete: false },
    { id: 'first_report_received', required: true, complete: false },
  ],
}

vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async () => ({ ok: true, data: null })),
  apiFetchMutate: vi.fn(async () => ({ ok: true, data: null })),
}))
vi.mock('../lib/useActivationStatus', () => ({
  useActivationStatus: () => ({
    setup: { projects: [PROJECT], admin_endpoint_host: null },
    stats: { hasAnyProject: true, projectId: PROJECT.project_id, projectName: PROJECT.project_name, hasApiKey: true, reportCount: 0, setupDone: false, requiredComplete: 2, requiredTotal: 4 },
    loading: false,
    error: null,
    reload: vi.fn(),
    hasAnyProject: state.hasApp,
    resolved: true,
    activeProject: state.hasApp ? PROJECT : null,
    selectors: {},
    isStepIncomplete: (id: string) => PROJECT.steps.some((s) => s.id === id && !s.complete),
    getStep: (id: string) => PROJECT.steps.find((s) => s.id === id) ?? null,
  }),
}))
vi.mock('../lib/useSetupStatus', () => ({
  useSetupStatus: () => ({
    data: { projects: [PROJECT] },
    loading: false,
    error: null,
    activeProject: state.hasApp ? PROJECT : null,
    isStepIncomplete: (id: string) => PROJECT.steps.some((s) => s.id === id && !s.complete),
    reload: vi.fn(),
  }),
}))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => PROJECT.project_id }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn() }) }))
vi.mock('../lib/useSendTestReport', () => ({ useSendTestReport: () => async () => ({ ok: true, reportId: 'r-1', projectName: 'Demo app' }), testReportHref: () => '/reports' }))
vi.mock('../lib/useTimeToFirstDiagnosis', () => ({ invalidateTimeToFirstDiagnosis: vi.fn() }))
vi.mock('../lib/useCreateProject', () => ({
  PLAN_APP_LIMIT_TITLE: 'Limit',
  PLANS_HREF: '/plans',
  useCreateProject: () => ({ create: vi.fn(), creating: false, error: null, clearError: vi.fn() }),
}))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../lib/copy', () => ({ usePageCopy: () => null }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => {} }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ isOperator: state.operator }) }))
vi.mock('../lib/startingPoint', () => ({
  setStartingPoint: vi.fn(),
  startingPointPreview: () => false,
  suggestStartingPoint: () => null,
  useStartingPoint: () => null,
  useStartingPointOn: () => false,
}))
vi.mock('../components/PagePosture', () => ({
  POSTURE_PRIORITY: { status: 0, nudge: 5, recommended: 10, heroOrSnapshot: 20, guide: 30 },
  PagePosture: ({ slots }: { slots: Array<{ show?: boolean; children: ReactNode }> }) =>
    createElement('div', null, ...slots.filter((sl) => sl.show !== false).map((sl) => sl.children)),
}))
vi.mock('../components/onboarding/SetupProgressRail', () => ({ SetupProgressRail: () => createElement('div', { 'data-testid': 'rail' }) }))
vi.mock('../components/onboarding/SetupGapsSection', () => ({ SetupGapsSection: () => null }))
vi.mock('../components/onboarding/OnboardingSetupReadout', () => ({ OnboardingSetupReadout: () => null }))
vi.mock('../components/onboarding/TimeToFirstDiagnosisCard', () => ({ TimeToFirstDiagnosisCard: () => createElement('div', { 'data-testid': 'ttfd' }) }))
vi.mock('../components/onboarding/IsItLiveCard', () => ({ IsItLiveCard: () => createElement('div', { 'data-testid': 'live-card' }) }))
vi.mock('../components/SetupChecklist', () => ({ SetupChecklist: () => createElement('div', { 'data-testid': 'checklist' }) }))
vi.mock('../components/SdkInstallCard', () => ({ SdkInstallCard: () => createElement('div', { 'data-testid': 'sdk-install-card' }) }))
vi.mock('../components/BackendDiagnostics', () => ({ BackendDiagnostics: () => null }))

import { OnboardingPage } from './OnboardingPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let latestSearch = ''
function SearchSpy() {
  latestSearch = useLocation().search
  return null
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  latestSearch = ''
  state.hasApp = true
  state.operator = false
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockReturnValue({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }),
  })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function mountAt(initialEntry: string) {
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        { initialEntries: [initialEntry] },
        createElement(SearchSpy),
        createElement(OnboardingPage),
      ),
    )
  })
}

function clickTab(label: string) {
  const tabs = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="tab"]'))
  const btn = tabs.find((t) => t.textContent?.includes(label))
  if (!btn) throw new Error(`Tab "${label}" not found among: ${tabs.map((t) => t.textContent).join(', ')}`)
  act(() => { btn.click() })
}

function selectedTabLabel(): string | null {
  return host.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.textContent?.trim() ?? null
}

describe('OnboardingPage CLI setup tab navigation', () => {
  // mushi-report: 7ee25d2d-23ab-4fa0-b57d-1180f8623be8
  it('allows switching to and staying on any tab while setup=cli is active', () => {
    mountAt('/onboarding?tab=steps&setup=cli')
    expect(selectedTabLabel()).toContain('More to connect')

    clickTab('Install')
    expect(selectedTabLabel()).toContain('Install')
    expect(host.querySelector('[data-testid="sdk-install-card"]')).not.toBeNull()

    clickTab('Test it')
    expect(selectedTabLabel()).toContain('Test it')
    expect(host.querySelector('[data-testid="ttfd"]')).not.toBeNull()

    clickTab('Overview')
    expect(selectedTabLabel()).toContain('Overview')
    expect(new URLSearchParams(latestSearch).get('setup')).toBe('cli')
  })

  // mushi-report: 7ee25d2d-23ab-4fa0-b57d-1180f8623be8
  it('defaults to the Steps tab when landing on /onboarding?setup=cli with no tab param', () => {
    mountAt('/onboarding?setup=cli')
    expect(selectedTabLabel()).toContain('More to connect')
    expect(host.querySelector('[data-testid="onboarding-cli-setup-banner"]')).not.toBeNull()
  })
})

describe('OnboardingPage before the first report', () => {
  // mushi-report 9721ac60: /judge is staff only, so everyone else landed on "for the Mushi Mushi team".
  it('links to the judge scores for staff only', async () => {
    for (const operator of [false, true]) {
      state.operator = operator
      mountAt('/onboarding?tab=verify')
      const send = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Send a test report'))!
      await act(async () => send.click())
      expect(host.textContent).toContain('Follow the test bug')
      expect(host.querySelector('a[href="/judge"]') !== null, `operator ${operator}`).toBe(operator)
      act(() => root.unmount())
      root = createRoot(host)
    }
  })

  // mushi-report ce2270dd: "Add the report button" links to ?tab=sdk and landed on the wizard.
  it('a link to one tab opens that tab; a plain visit still opens the first run', () => {
    mountAt('/onboarding?tab=sdk')
    expect(host.querySelector('[data-testid="sdk-install-card"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="onboarding-first-run"]')).toBeNull()
    act(() => root.unmount())
    root = createRoot(host)
    mountAt('/onboarding')
    expect(host.querySelector('[data-testid="onboarding-first-run"]')).not.toBeNull()
  })

  // mushi-report d16573e5: Home sends an account with no app straight back here.
  it('offers no way to Home before there is an app', () => {
    state.hasApp = false
    mountAt('/onboarding')
    expect(host.textContent).not.toContain('go to Home')
    act(() => root.unmount())
    root = createRoot(host)
    state.hasApp = true
    mountAt('/onboarding')
    expect(host.textContent).toContain('go to Home')
  })
})
