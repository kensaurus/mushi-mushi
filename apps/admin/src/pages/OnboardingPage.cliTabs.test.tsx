/**
 * @vitest-environment jsdom
 */

import { act, createElement, type ReactNode } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ hasApp: true, hasKey: true, operator: false, id: 'p-1', name: 'Demo app', newKey: 'mushi_live_new' as string | null, refuseKeys: false, reported: false, goal: null as string | null, remember: vi.fn(), created: null as ((p: { id: string; name: string }) => void) | null }))

const PROJECT = {
  get project_id() { return state.id },
  get project_name() { return state.name },
  project_slug: 'demo-app',
  done: false,
  complete: 2,
  total: 4,
  required_complete: 2,
  required_total: 4,
  steps: [
    { id: 'project_created', required: true, complete: true },
    { id: 'api_key_generated', required: true, get complete() { return state.hasKey } },
    { id: 'sdk_installed', required: true, complete: false },
    { id: 'first_report_received', required: true, get complete() { return state.reported } },
  ],
}

vi.mock('../lib/supabase', () => ({
  apiFetch: vi.fn(async (path: string, init?: { method?: string }) =>
    init?.method === 'POST' && path.endsWith('/keys')
      ? state.refuseKeys
        ? { ok: false, error: { code: 'X', message: `No key for ${path.split('/')[4]}` } }
        : { ok: true, data: { key: `mushi_key_of_${path.split('/')[4]}`, prefix: 'mushi_key_of' } }
      : { ok: true, data: path.endsWith('/test-report') ? { reportId: 'r-1' } : null }),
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
vi.mock('../lib/useTimeToFirstDiagnosis', () => ({ invalidateTimeToFirstDiagnosis: vi.fn(), useTimeToFirstDiagnosis: () => ({ data: null, loading: false }) }))
vi.mock('../lib/useDispatchPreflight', () => ({ useDispatchPreflight: () => ({ loading: false, ready: false, checks: [], failing: [], error: null, reload: vi.fn(), repoUrl: null }) }))
vi.mock('../lib/usePageData', () => ({ usePageData: () => ({ data: null, loading: false, error: null, isValidating: false, reload: vi.fn(), lastFetchedAt: null }) }))
vi.mock('../lib/useCreateProject', () => ({
  PLAN_APP_LIMIT_TITLE: 'Limit',
  PLANS_HREF: '/plans',
  // Like the real one: the new app is active, with its key made, by the time the page hears of it.
  useCreateProject: ({ onCreated }: { onCreated: (p: object) => void }) => {
    state.created = onCreated
    return {
      create: async (name: string) => {
        Object.assign(state, { hasApp: true, hasKey: state.newKey != null, id: 'p-2', name })
        onCreated({ id: 'p-2', slug: 'new-app', name, apiKey: state.newKey, apiKeyId: 'k-2', keyPrefix: 'mushi_live_n' })
      },
      creating: false,
      error: null,
      clearError: vi.fn(),
    }
  },
}))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: () => {} }))
vi.mock('../lib/copy', () => ({ usePageCopy: () => null }))
vi.mock('../lib/realtime', () => ({ useRealtimeReload: () => {} }))
vi.mock('../lib/auth', () => ({ useAuth: () => ({ user: null }) }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ isOperator: state.operator, canEditProject: true, projectRole: 'owner' }) }))
vi.mock('../lib/startingPoint', () => ({
  rememberStartingPointFlag: state.remember,
  setStartingPoint: vi.fn(),
  startingPointPreview: () => false,
  suggestStartingPoint: () => null,
  useStartingPoint: () => state.goal,
  useStartingPointOn: () => false,
}))
vi.mock('../components/PagePosture', () => ({
  POSTURE_PRIORITY: { status: 0, nudge: 5, recommended: 10, heroOrSnapshot: 20, guide: 30 },
  PagePosture: ({ slots }: { slots: Array<{ show?: boolean; children: ReactNode }> }) =>
    createElement('div', null, ...slots.filter((sl) => sl.show !== false).map((sl) => sl.children)),
}))
vi.mock('../components/onboarding/SetupGapsSection', () => ({ SetupGapsSection: () => null }))
vi.mock('../components/onboarding/OnboardingSetupReadout', () => ({ OnboardingSetupReadout: () => null }))
vi.mock('../components/onboarding/TimeToFirstDiagnosisCard', () => ({ TimeToFirstDiagnosisCard: () => createElement('div', { 'data-testid': 'ttfd' }) }))
vi.mock('../components/onboarding/IsItLiveCard', () => ({ IsItLiveCard: () => createElement('div', { 'data-testid': 'live-card' }) }))
vi.mock('../components/SetupChecklist', () => ({ SetupChecklist: () => createElement('div', { 'data-testid': 'checklist' }), optionalLabel: () => 'Optional: 0 of 6 on' }))
vi.mock('./SetupCopilotPage', () => ({ SetupCopilotPage: () => createElement('div', { 'data-testid': 'copilot' }) }))
vi.mock('../components/SdkInstallCard', () => ({ SdkInstallCard: () => createElement('div', { 'data-testid': 'sdk-install-card' }) }))
vi.mock('../components/BackendDiagnostics', () => ({ BackendDiagnostics: () => null }))

import { OnboardingPage } from './OnboardingPage'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let latest = { search: '', hash: '' }
function LocationSpy() {
  latest = useLocation()
  return null
}

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  latest = { search: '', hash: '' }
  Object.assign(state, { hasApp: true, hasKey: true, operator: false, id: 'p-1', name: 'Demo app', newKey: 'mushi_live_new', refuseKeys: false, reported: false, goal: null })
  state.remember.mockClear()
  Element.prototype.scrollIntoView ??= () => {}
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
        createElement(LocationSpy),
        createElement(OnboardingPage),
      ),
    )
  })
}

const row = (step: string) => host.querySelector<HTMLButtonElement>(`[data-step="${step}"] > button`)!
/** The open step; the page shows one at a time. */
function openStep(): string | null {
  const open = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="setup-steps"] > li')).filter((li) => li.querySelector('button')?.getAttribute('aria-expanded') === 'true')
  expect(open.length).toBeLessThanOrEqual(1)
  return open[0]?.dataset.step ?? null
}
function remountAt(entry: string) {
  act(() => root.unmount())
  root = createRoot(host)
  mountAt(entry)
}

describe('Set up opened from the terminal', () => {
  // mushi-report: 7ee25d2d-23ab-4fa0-b57d-1180f8623be8
  it('opens and keeps any step while setup=cli is active', () => {
    mountAt('/onboarding?tab=steps&setup=cli')
    expect(openStep()).toBe('project')
    for (const step of ['sdk', 'report', 'key', 'project']) {
      act(() => row(step).click())
      expect(openStep()).toBe(step)
    }
    expect(new URLSearchParams(latest.search).get('setup')).toBe('cli')
  })

  // mushi-report: 7ee25d2d-23ab-4fa0-b57d-1180f8623be8
  it('lands on the app name with no tab param, under one note that the terminal waits', () => {
    mountAt('/onboarding?setup=cli')
    expect(openStep()).toBe('project')
    expect(host.querySelector('#onboarding-create-form')).not.toBeNull()
    expect(host.querySelectorAll('[data-testid="onboarding-cli-setup-banner"]').length).toBe(1)
  })
})

async function addApp(name: string) {
  const input = host.querySelector<HTMLInputElement>('#onboarding-create-form input, [data-testid="onboarding-first-run"] input')!
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, name)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Create')!.click())
}

describe('Adding an app on Set up', () => {
  it('goes on to the report button with the new key already in the code', async () => {
    state.hasApp = false
    mountAt('/onboarding?view=all')
    expect(openStep()).toBe('project')
    await addApp('New app')
    expect(openStep()).toBe('sdk')
    expect(host.querySelector('#setup-step-sdk-body')?.textContent).toContain('mushi_live_new')
    // Shown once by the server, so it stays readable here for as long as the page is open.
    act(() => row('key').click())
    expect(host.querySelector('[data-testid="setup-key-reveal"]')?.textContent).toContain('mushi_live_new')
  })

  it('without a key from the server, goes on to making one', async () => {
    Object.assign(state, { hasApp: false, newKey: null })
    mountAt('/onboarding?view=all')
    await addApp('New app')
    expect(openStep()).toBe('key')
  })

  it('from the terminal, stays on the ID, key and command to paste, also after opening another step', async () => {
    mountAt('/onboarding?setup=cli')
    await addApp('New app')
    expect(openStep()).toBe('project')
    const panel = () => host.querySelector('[data-testid="project-created-success"]')?.textContent ?? ''
    expect(panel()).toContain('p-2')
    act(() => row('sdk').click())
    act(() => row('project').click())
    expect(panel()).toContain('mushi_live_new')
  })
})

describe('What belongs to one app stays with it', () => {
  const body = (step: string) => host.querySelector(`#setup-step-${step}-body`)?.textContent ?? ''
  const press = (label: string) => act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label)!.click())
  const switchTo = (id: string, at: string) => {
    state.id = id
    mountAt(at)
  }

  it('a key made for one app is not shown for the next, and is back with its own', async () => {
    const at = '/onboarding?view=all'
    mountAt(at)
    await press('Make a key and show the code')
    expect(body('sdk')).toContain('mushi_key_of_p-1')
    switchTo('p-2', at)
    expect(host.textContent).not.toContain('mushi_key_of_p-1')
    act(() => row('key').click())
    expect(host.querySelector('[data-testid="setup-key-reveal"]')).toBeNull()
    switchTo('p-1', at)
    act(() => row('key').click())
    expect(body('key')).toContain('mushi_key_of_p-1')
  })

  it('the key of an app made from the terminal is not shown in step 1 of another', async () => {
    state.hasApp = false
    const at = '/onboarding?setup=cli'
    mountAt(at)
    await addApp('Blog')
    expect(host.textContent).toContain('mushi_live_new')
    switchTo('p-1', at)
    expect(host.textContent).not.toContain('mushi_live_new')
    switchTo('p-2', at)
    expect(host.textContent).toContain('mushi_live_new')
  })

  it('neither is a refused key, nor the answer to a test report', async () => {
    const at = '/onboarding?view=all'
    state.refuseKeys = true
    mountAt(at)
    await press('Make a key and show the code')
    expect(body('sdk')).toContain('No key for p-1')
    act(() => row('report').click())
    await press('Send a test report from here')
    expect(body('report')).toContain('Follow the test bug')
    switchTo('p-2', at)
    act(() => row('sdk').click())
    if (openStep() !== 'sdk') act(() => row('sdk').click())
    expect(body('sdk')).not.toContain('No key for p-1')
    act(() => row('report').click())
    expect(body('report')).toContain('Send a test report from here')
    expect(body('report')).not.toContain('Follow the test bug')
  })

  it('a test report sent in the first run of one app is not shown in the first run of the next', async () => {
    const send = () => host.querySelector<HTMLButtonElement>('[data-testid="first-diagnosis-send"]')!
    mountAt('/onboarding')
    await act(async () => send().click())
    expect(send().disabled).toBe(true)
    switchTo('p-2', '/onboarding')
    expect(send().disabled).toBe(false)
  })

  it.each([false, true])('first app created: the first-run screen stays, with no other page in between (its report there already: %s)', async (reported) => {
    Object.assign(state, { hasApp: false, hasKey: false })
    mountAt('/onboarding')
    expect(host.querySelector('[data-testid="onboarding-first-run"]')).not.toBeNull()
    let otherPage = false
    const isOther = (n: Node) => n instanceof HTMLElement && (n.matches('[data-testid="setup-steps"]') || n.querySelector('[data-testid="setup-steps"]') != null)
    const note = (records: MutationRecord[]) => { otherPage ||= records.some((r) => Array.from(r.addedNodes).some(isOther)) }
    const seen = new MutationObserver(note)
    seen.observe(host, { childList: true, subtree: true })
    state.reported = reported
    await addApp('New app')
    note(seen.takeRecords())
    seen.disconnect()
    expect(otherPage).toBe(false)
    expect(host.querySelector('[data-testid="onboarding-first-run"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="first-diagnosis-send"]')).not.toBeNull()
  })

  it('the first-run screens held for a new app do not follow to one that has reports', () => {
    mountAt('/onboarding')
    expect(host.querySelector('[data-testid="onboarding-first-run"]')).not.toBeNull()
    // Its first report arrives: the screen with the diagnosis stays.
    state.reported = true
    mountAt('/onboarding')
    expect(host.querySelector('[data-testid="onboarding-first-run"]')).not.toBeNull()
    switchTo('p-2', '/onboarding')
    expect(host.querySelector('[data-testid="onboarding-first-run"]')).toBeNull()
  })
})

describe('Links to the old tabs', () => {
  it('"Open Fix a problem" keeps the open step, whatever the link asked for', async () => {
    for (const entry of ['/onboarding?setup=cli', '/onboarding?tab=verify']) {
      remountAt(entry)
      act(() => row('sdk').click())
      await act(async () => [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Open Fix a problem')!.click())
      expect(latest.hash, entry).toBe('#fix-a-problem')
      expect(openStep(), entry).toBe('sdk')
    }
  })

  it('with no app, every link opens the first step', () => {
    state.hasApp = false
    for (const tab of ['sdk', 'verify', 'steps']) {
      remountAt(`/onboarding?view=all&tab=${tab}`)
      expect(openStep(), tab).toBe('project')
    }
  })

  it('tab=sdk opens the report button step with the full install guide', () => {
    mountAt('/onboarding?tab=sdk')
    expect(openStep()).toBe('sdk')
    expect(host.querySelector('[data-testid="sdk-install-card"]')).not.toBeNull()
  })

  // ADR 0170, 2026-12-30: the one address of the one prompt setup, also before the first report.
  it('tab=prompt opens the one prompt setup and scrolls to it, not the first-run screen', () => {
    mountAt('/onboarding?tab=prompt')
    expect(openStep()).toBe('sdk')
    expect(latest.hash).toBe('#one-prompt')
    expect(host.querySelector('#one-prompt [data-testid="agent-setup-offer"]')).not.toBeNull()
    expect(host.querySelector('[data-testid="onboarding-first-run"]')).toBeNull()
  })

  // The server's checklist sends two steps to tab=verify: the key, then the test report.
  it('tab=verify means the key while it is missing, and the test report after that', () => {
    state.hasKey = false
    mountAt('/onboarding?tab=verify')
    expect(openStep()).toBe('key')
    state.hasKey = true
    remountAt('/onboarding?tab=verify')
    expect(openStep()).toBe('report')
  })

  it('tab=steps goes to More to connect; tab=diagnose and tab=copilot open Fix a problem', async () => {
    mountAt('/onboarding?tab=steps')
    expect(latest.hash).toBe('#more-to-connect')
    expect(host.querySelector('[data-testid="copilot"]')).toBeNull()
    for (const tab of ['diagnose', 'copilot']) {
      remountAt(`/onboarding?tab=${tab}`)
      await act(async () => {})
      expect(latest.hash, tab).toBe('#fix-a-problem')
      expect(host.querySelector('[data-testid="copilot"]'), tab).not.toBeNull()
    }
  })
})

describe('OnboardingPage before the first report', () => {
  // mushi-report 9721ac60: /judge is staff only, so everyone else landed on "for the Mushi Mushi team".
  it('links to the judge scores for staff only', async () => {
    for (const operator of [false, true]) {
      state.operator = operator
      mountAt('/onboarding?tab=verify')
      const send = [...host.querySelectorAll('button')].find((b) => b.textContent?.includes('Send a test report from here'))!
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

describe('the starting point goes with the app the first run made (ADR 0128)', () => {
  const made = () => act(() => state.created!({ id: 'p-new', name: 'New app' }))

  it('applies to the new app at once, before Home has read it', () => {
    state.operator = true
    state.goal = 'mobile'
    state.hasApp = false
    mountAt('/onboarding')
    expect(state.remember).not.toHaveBeenCalled()
    made()
    expect(state.remember).toHaveBeenCalledWith('p-new', true)
  })

  it('says nothing where the question is not asked, or not answered', () => {
    state.goal = 'mobile'
    state.hasApp = false
    mountAt('/onboarding')
    made()
    expect(state.remember).not.toHaveBeenCalled()
  })
})
