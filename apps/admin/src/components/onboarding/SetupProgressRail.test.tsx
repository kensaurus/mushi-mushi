/**
 * @vitest-environment jsdom
 *
 * Set up's progress rail shows the next step's one button: make the key (and
 * show the filled code), copy the code, report from the app, or open the
 * first report.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SetupProject } from '../../lib/useSetupStatus'
import type { AskedStep } from './SetupProgressRail'

const state = vi.hoisted(() => ({
  ttfd: null as unknown,
  stack: null as unknown,
  // Set up's questions (ADR 0170): today's settings, and the plans that wait.
  setup: null as unknown,
  approvals: null as unknown,
  // The fix preflight Set up reads once reports are wired up (the report page's list).
  preflight: { loading: true, error: null, checks: [] } as { loading: boolean; error: string | null; checks: unknown[] },
}))

vi.mock('../../lib/useDispatchPreflight', () => ({
  useDispatchPreflight: (projectId: string | null) =>
    projectId ? { ...state.preflight, ready: false, failing: [], reload: vi.fn(), repoUrl: null } : { loading: false, ready: false, checks: [], failing: [], error: null, reload: vi.fn(), repoUrl: null },
}))

vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path?.endsWith('/github/stack') ? state.stack : path?.endsWith('/setup') ? state.setup : path?.includes('/approvals') ? state.approvals : state.ttfd,
    loading: false, error: null, isValidating: false, reload: vi.fn(), lastFetchedAt: null,
  }),
}))

// The full install guide, the live check and the backend check read their own data.
vi.mock('../SdkInstallCard', () => ({ SdkInstallCard: (p: { agentOfferAbove?: boolean }) => createElement('div', { 'data-testid': 'sdk-install-card', 'data-offer-above': String(p.agentOfferAbove) }) }))
vi.mock('./IsItLiveCard', () => ({ IsItLiveCard: () => null }))
vi.mock('../BackendDiagnostics', () => ({ BackendDiagnostics: () => null }))

import { integrationToolForHash } from '../../lib/integrationAnchors'
import { SetupProgressRail } from './SetupProgressRail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  state.ttfd = null
  state.stack = null
  state.setup = null
  state.approvals = null
  localStorage.clear()
  state.preflight = { loading: true, error: null, checks: [] }
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: vi.fn(async () => {}) } })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})

afterEach(() => {
  act(() => root.unmount())
  host.remove()
})

function project(key: boolean, sdk: boolean, report = false): SetupProject {
  const step = (id: string, complete: boolean) => ({ id, label: id, description: '', complete, required: true, cta_to: '/', cta_label: 'Go' })
  return {
    project_id: 'p1',
    project_name: 'Demo',
    project_slug: 'demo',
    created_at: new Date().toISOString(),
    steps: [
      step('project_created', true),
      step('api_key_generated', key),
      {
        ...step('sdk_installed', sdk),
        diagnostic: {
          last_sdk_seen_at: sdk ? new Date().toISOString() : null,
          last_sdk_origin: sdk ? 'https://app.example.com' : null,
          last_sdk_user_agent: null,
          last_sdk_endpoint_host: null,
        },
      },
      step('first_report_received', report),
    ],
    required_total: 4,
    // The server counts in order (_shared/setup-steps.ts requiredStepsDone, R17).
    required_complete: !key ? 1 : !sdk ? 2 : !report ? 3 : 4,
    total: 8,
    complete: 1,
    done: false,
    report_count: 0,
    fix_count: 0,
    merged_fix_count: 0,
  } as SetupProject
}

interface Handlers { onMintKey: () => void; onSendTest: () => void; onProblem: () => void }

function render(p: SetupProject | null, handlers: Partial<Handlers> = {}, asked: Partial<AskedStep> = {}, apiKey: string | null = null) {
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(SetupProgressRail, {
          project: p,
          apiKey,
          asked: { step: null, full: false, nonce: 'visit-1', ...asked },
          nameApp: p ? null : createElement('div', { 'data-testid': 'name-app' }),
          onMintKey: handlers.onMintKey ?? vi.fn(),
          minting: false,
          keyError: null,
          onKeyMade: vi.fn(),
          onSendTest: handlers.onSendTest ?? vi.fn(),
          test: { status: 'idle', at: null, reportId: null, error: null },
          operator: false,
          onProblem: handlers.onProblem ?? vi.fn(),
        }),
      ),
    )
  })
}

/** The steps that are open; the page shows one at a time. */
function openSteps(): string[] {
  return Array.from(host.querySelectorAll<HTMLElement>('[data-testid="setup-steps"] > li'))
    .filter((li) => li.querySelector('button')?.getAttribute('aria-expanded') === 'true')
    .map((li) => li.dataset.step ?? '')
}

const row = (step: string) => host.querySelector<HTMLButtonElement>(`[data-step="${step}"] > button`)!
const bodyOf = (step: string) => host.querySelector(`#setup-step-${step}-body`)

function button(text: string): HTMLButtonElement | undefined {
  return Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.trim() === text)
}

describe('SetupProgressRail', () => {
  it('without a key, the one button makes it', () => {
    const onMintKey = vi.fn()
    render(project(false, false), { onMintKey })
    expect(host.textContent).toContain('1 of 4 done. Next: make an app key')
    act(() => button('Make the key and show the code')!.click())
    expect(onMintKey).toHaveBeenCalled()
  })

  // B8 (owner's walk, 2026-12-01): one press makes the key and shows the filled code in place.
  it('once the key is made, shows the filled code in place before the status catches up', () => {
    render(project(false, false))
    expect(openSteps()).toEqual(['key'])
    render(project(false, false), {}, {}, 'mushi_live_abc123')
    const step = bodyOf('sdk')?.textContent ?? ''
    expect(step).toContain('mushi_live_abc123')
    expect(step).not.toContain('YOUR_SDK_KEY')
    expect(button('Copy snippet')).toBeTruthy()
  })

  // The snippet carried apiKey: 'mushi_xxx' and sent people to another tab for
  // a key they could no longer see (2026-10-28).
  it('with a key made earlier, leads with one press that makes a key, not code with a placeholder', () => {
    const onMintKey = vi.fn()
    render(project(true, false), { onMintKey })
    const step = () => bodyOf('sdk')?.textContent ?? ''
    expect(step()).not.toContain('YOUR_SDK_KEY')
    expect(button('Copy without a key')).toBeUndefined()
    act(() => button('Make a key and show the code')!.click())
    expect(onMintKey).toHaveBeenCalled()
    expect(host.textContent).not.toMatch(/SDK tab/)
    // Before the app checks in, the snippet section ends with what happens next (B8), said once (R17).
    expect(host.querySelector('[data-testid="setup-heartbeat"]')).toBeNull()
    expect(host.querySelector('[data-testid="setup-snippet-next"]')?.textContent).toMatch(/^Next: Load any page of your app/)
    // Someone who already has their key can still open the code.
    act(() => button('I have my key: show the code')!.click())
    // An app with no connected repo gets the Script tag (works on every host, Lovable first; 2026-11-11).
    expect(step()).toContain('<script async')
    expect(button('Copy without a key')).toBeTruthy()
  })

  it('with the key just made, the snippet carries it and Copy snippet leads', () => {
    render(project(true, false), {}, {}, 'mushi_live_abc123')
    expect(bodyOf('sdk')?.textContent).toContain('mushi_live_abc123')
    expect(button('Copy snippet')).toBeTruthy()
    expect(button('Make a key and show the code')).toBeUndefined()
  })

  it('offers the coding agent first, as the only main button', () => {
    const mains = () => [...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent?.trim())
    render(project(true, false))
    expect(host.querySelector('[data-testid="agent-setup-offer"]')).toBeTruthy()
    expect(mains()).toEqual(['Copy the request'])
    render(project(true, false), {}, {}, 'mushi_just_made')
    expect(mains()).toEqual(['Copy the request'])
    // First setup asks the agent to install; there is no door to a second place yet.
    act(() => button('Copy the request')!.click())
    expect(vi.mocked(navigator.clipboard.writeText).mock.calls[0]![0]).toContain('It puts a bug report button in the app')
    expect(host.querySelector('[data-testid="setup-one-prompt-line"]')).toBeNull()
  })

  // Owner, 2026-12-30: "how do i access the one prompt configurator ... i dont see it anywhere". It hid after the check-in.
  describe('an app that has checked in', () => {
    const QUESTIONS = { settings: [{ id: 'button.label', now: '' }], alertChannels: [] }
    const door = () => host.querySelector<HTMLAnchorElement>('[data-testid="setup-one-prompt-line"] a')

    it('names the one prompt setup on Set up, with every step closed', () => {
      state.ttfd = { keyMintedAt: null, firstDiagnosisAt: new Date().toISOString(), ms: 60_000, firstReportId: 'r-123' }
      render(project(true, true, true))
      expect(openSteps()).toEqual([])
      expect(door()?.textContent).toBe('Set up or fix with one prompt')
      expect(door()?.getAttribute('href')).toBe('/onboarding?tab=prompt')
    })

    it('shows the request for a connected agent and the five questions, before the install guide', () => {
      state.setup = QUESTIONS
      render(project(true, true), {}, { step: 'sdk' })
      expect(door()).toBeNull()
      const [offer, questions, guide] = ['agent-setup-offer', 'setup-questions', 'sdk-install-card'].map((id) => host.querySelector(`[data-testid="${id}"]`)!)
      expect(offer!.compareDocumentPosition(questions!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(questions!.compareDocumentPosition(guide!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
      expect(host.querySelector('#one-prompt')?.contains(offer!)).toBe(true)
      // The guide under it has the same request and its own filled button: told to leave both out.
      expect(guide!.getAttribute('data-offer-above')).toBe('true')
      act(() => button('Copy the request')!.click())
      const copied = vi.mocked(navigator.clipboard.writeText).mock.calls[0]![0]
      // Somebody who is stuck gets the check first, then the settings.
      expect(copied.indexOf('diagnose_setup')).toBeGreaterThan(0)
      expect(copied.indexOf('setup_options')).toBeGreaterThan(copied.indexOf('diagnose_setup'))
      expect(copied).toContain('p1')
      expect(copied).not.toContain('It puts a bug report button in the app')
    })

    it('says how to connect the agent, and links what only a person connects', () => {
      render(project(true, true), {}, { step: 'sdk' })
      const links = Object.fromEntries([...host.querySelectorAll('[data-testid="agent-setup-offer"] a')].map((a) => [a.textContent?.trim(), a.getAttribute('href')]))
      expect(links).toEqual({
        'Connect it once': '/mcp?tab=setup',
        GitHub: '/integrations/config#platform-card-github',
        Linear: '/integrations/config#integrations-linear',
        Slack: '/integrations/config#integrations-slack',
        Discord: '/integrations/config#integrations-discord',
        Teams: '/integrations/config#integrations-teams',
      })
      // Each opens that tool's own drawer.
      for (const [name, to] of Object.entries(links)) if (name !== 'Connect it once') expect(integrationToolForHash(to!.split('#')[1]), name).toBe(name.toLowerCase())
    })

    it('a plan that waits comes first: no request, no door', () => {
      state.approvals = waitingPlan
      render(project(true, true))
      expect(door()).toBeNull()
      act(() => button('Look at them')!.click())
      expect(host.querySelector('[data-testid="agent-setup-offer"]')).toBeNull()
      expect([...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent?.trim())).toEqual(['Change 1 setting'])
    })

    it('a member sees none of it', () => {
      state.ttfd = { projectRole: 'member' } as never
      render(project(true, true), {}, { step: 'sdk' })
      for (const id of ['setup-one-prompt-line', 'agent-setup-offer', 'setup-questions', 'setup-questions-readonly']) expect(host.querySelector(`[data-testid="${id}"]`), id).toBeNull()
    })
  })

  const waitingPlan = {
    approvals: [{
      id: 'plan-1', projectId: 'p1', kind: 'settings_setup', summary: 's', status: 'pending', requestedBy: { keyPrefix: 'mushi_1', userId: 'u', via: null },
      target: { wish: 'Our blue', rows: [{ set: 'button.colour', what: 'Feedback button colour', was: 'auto', to: '#2b57c9', why: '' }], notes: [] }, // mushi-mushi-allowlist: a person's own colour
      approverUserId: null, decidedVia: null, reason: null, result: null, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), decidedAt: null,
    }],
  }

  it('asks its five questions between the request and the code, and stays one main button', () => {
    state.setup = { settings: [{ id: 'button.label', now: '' }], alertChannels: [] }
    render(project(true, false))
    const [offer, questions, code] = ['agent-setup-offer', 'setup-questions', 'setup-snippet'].map((id) => host.querySelector(`[data-testid="${id}"]`)!)
    expect(offer!.compareDocumentPosition(questions!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(questions!.compareDocumentPosition(code!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect([...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent?.trim())).toEqual(['Copy the request'])
    act(() => button('Go to the code')!.click())
    expect(document.activeElement?.id).toBe('setup-code')
  })

  it('an agent\'s plan that waits is the one main button here, in place of the request', () => {
    state.approvals = waitingPlan
    render(project(true, false))
    expect([...host.querySelectorAll('[data-button-strength="main"]')].map((b) => b.textContent?.trim())).toEqual(['Change 1 setting'])
    expect(host.querySelector('[data-testid="agent-setup-offer"]')).toBeNull()
  })

  it('after the check-in another step is open: a line leads to the plan', () => {
    state.approvals = waitingPlan
    render(project(true, true))
    expect(openSteps()).toEqual(['report'])
    act(() => button('Look at them')!.click())
    expect(openSteps()).toEqual(['sdk'])
    expect(button('Change 1 setting')).toBeTruthy()
    expect(host.querySelector('[data-testid="setup-plan-line"]')).toBeNull()
  })

  it('never tells somebody who may not press that a plan waits for their press', () => {
    state.approvals = waitingPlan
    // Every path the mock does not know answers this, the entitlements too.
    state.ttfd = { projectRole: 'member' } as never
    render(project(true, true))
    expect(host.querySelector('[data-testid="setup-plan-line"]')).toBeNull()
  })

  it('reads the key from .env.local when the connected repo is React on Vite, like Connect does', () => {
    state.stack = { repo: 'kensaurus/kensaur.us', packageJson: JSON.stringify({ dependencies: { react: '19.0.0' }, devDependencies: { vite: '7.0.0' } }) }
    render(project(true, false), {}, {}, 'mushi_live_abc123')
    const step = bodyOf('sdk')?.textContent ?? ''
    expect(step).toContain('import.meta.env.VITE_MUSHI_API_KEY')
    expect(step).toContain('Matched to kensaurus/kensaur.us')
  })

  it('after a check-in with no report yet, the last step is a report from the app', () => {
    const onSendTest = vi.fn()
    render(project(true, true), { onSendTest })
    expect(host.textContent).toContain('3 of 4 done. Next: send a test report')
    expect(openSteps()).toEqual(['report'])
    expect(bodyOf('report')?.querySelector('h3')?.textContent).toBe('Report something now from your app')
    act(() => button('Send a test report from here')!.click())
    expect(onSendTest).toHaveBeenCalled()
  })

  it('a test report counts like the sidebar counts it, and the flow ends on reporting from the app', () => {
    state.ttfd = { keyMintedAt: null, firstDiagnosisAt: null, ms: null, testDiagnosisAt: new Date().toISOString() }
    render(project(true, true, true))
    expect(host.textContent).toContain('Your app is wired up')
    expect(bodyOf('report')?.querySelector('h3')?.textContent).toBe('Report something now from your app')
    expect(host.textContent).toContain('Your test report arrived.')
    expect(host.textContent).not.toMatch(/has not heard from your app/)
  })

  // Owner's walk, 2026-12-01: step 4 ticked while step 3 was open; the re-check that night: still.
  it('a test report before the button: steps tick in order, step 3 is next and step 4 waits', () => {
    state.ttfd = { keyMintedAt: null, firstDiagnosisAt: null, ms: null, testDiagnosisAt: new Date().toISOString() }
    render(project(true, false, true))
    expect(host.textContent).toContain('2 of 4 done. Next: add the report button')
    const current = host.querySelector('[aria-current="step"]')
    expect(current?.textContent).toContain('Add the report button')
    const done = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="setup-steps"] > li')).map((li) => li.dataset.done === 'true')
    expect(done).toEqual([true, true, false, false])
    expect(host.textContent).toContain('A report arrived. This ticks once your app checks in.')
  })

  // Re-check 2026-12-01 (R17, B8): the Script tag is HTML, with no "# No install needed" inside it,
  // "load any page" appears once, and the section ends with what happens next and how to check.
  it('the Script tag reads as html with no install line, and the section ends with next and check', () => {
    render(project(true, false), {}, {}, 'mushi_live_abc123')
    const step = bodyOf('sdk')?.textContent ?? ''
    expect(step).toContain('<script async')
    expect(step).not.toContain('No install needed')
    expect(step).toContain('html')
    expect(step).not.toMatch(/\btsx\b/)
    expect((host.textContent ?? '').match(/load any page/gi)?.length).toBe(1)
    const next = host.querySelector('[data-testid="setup-snippet-next"]')?.textContent ?? ''
    expect(next).toMatch(/This step then ticks/)
    expect(next).toMatch(/look for the report button/)
    expect(next).toContain('Open Fix a problem')
  })

  it('once reports are wired up, names what is left before a fix can be sent (journey walk 2026-11-28)', () => {
    state.ttfd = { keyMintedAt: null, firstDiagnosisAt: new Date().toISOString(), ms: 60_000, firstReportId: 'r-123' }
    state.preflight = {
      loading: false,
      error: null,
      checks: [
        { key: 'github', ready: true, label: 'GitHub', hint: '', fixHref: '/connect' },
        { key: 'codebase', ready: false, label: 'Codebase indexed', hint: '', fixHref: '/explore?tab=index' },
      ],
    }
    render(project(true, true, true))
    const line = host.querySelector('[data-testid="setup-fix-steps"]')!
    expect(line.textContent).toContain('To get fixes too:')
    expect(line.textContent).toContain('Index your code')
    expect(line.textContent).toContain('(1 of 2 done)')
    expect(line.querySelector('a')?.getAttribute('href')).toBe('/explore?tab=index')
  })

  it('says fixes are ready too when every fix check passes', () => {
    state.ttfd = { keyMintedAt: null, firstDiagnosisAt: new Date().toISOString(), ms: 60_000, firstReportId: 'r-123' }
    state.preflight = { loading: false, error: null, checks: [{ key: 'github', ready: true, label: 'GitHub', hint: '', fixHref: '/connect' }] }
    render(project(true, true, true))
    expect(host.textContent).toContain('Your app is wired up, and fixes are ready')
    expect(host.querySelector('[data-testid="setup-fix-steps"]')).toBeNull()
  })

  it('done: every step is closed, and the last one opens the first report from the app', () => {
    state.ttfd = { keyMintedAt: null, firstDiagnosisAt: new Date().toISOString(), ms: 60_000, firstReportId: 'r-123' }
    render(project(true, true, true))
    expect(host.textContent).toContain('Your app is wired up')
    expect(openSteps()).toEqual([])
    act(() => row('report').click())
    const link = Array.from(host.querySelectorAll('a')).find((a) => a.textContent === 'Open first report')
    expect(link?.getAttribute('href')).toBe('/reports/r-123')
  })

  // One page, one step open at a time (2026-12-24; Set up had five tabs over the same four steps).
  it('lands on the open step, opens a finished one again, and shows the way on from there', () => {
    render(project(true, false))
    expect(openSteps()).toEqual(['sdk'])
    act(() => row('key').click())
    expect(openSteps()).toEqual(['key'])
    expect(bodyOf('key')?.textContent).toContain('Your app has a key')
    act(() => button('Next: add the report button')!.click())
    expect(openSteps()).toEqual(['sdk'])
    act(() => row('sdk').click())
    expect(openSteps()).toEqual([])
  })

  it('a reload that ticks the step does not close it while the person is using it', async () => {
    render(project(true, false), {}, {}, 'mushi_live_abc123')
    await act(async () => button('Copy snippet')!.click())
    render(project(true, true), {}, {}, 'mushi_live_abc123')
    expect(host.textContent).toContain('3 of 4 done')
    expect(openSteps()).toEqual(['sdk'])
  })

  it('a reload that ticks an untouched step moves on to the next one', () => {
    render(project(true, false))
    render(project(true, true))
    expect(openSteps()).toEqual(['report'])
  })

  it('opens the step a link asks for, the full guide with it, and the same link asks again', () => {
    render(project(true, false), {}, { step: 'sdk', full: true })
    expect(openSteps()).toEqual(['sdk'])
    expect(host.querySelector('[data-testid="sdk-install-card"]')).toBeTruthy()
    act(() => row('project').click())
    expect(openSteps()).toEqual(['project'])
    render(project(true, false), {}, { step: 'sdk', full: true, nonce: 'visit-2' })
    expect(openSteps()).toEqual(['sdk'])
  })

  it('without an app, step 1 asks its name and the others say they need one', () => {
    render(null)
    expect(openSteps()).toEqual(['project'])
    expect(host.querySelector('[data-testid="name-app"]')).toBeTruthy()
    act(() => row('sdk').click())
    expect(bodyOf('sdk')?.textContent).toContain('Name your app first')
  })

  it('"Open Fix a problem" goes to the checks further down', () => {
    const onProblem = vi.fn()
    render(project(true, false), { onProblem })
    act(() => button('Open Fix a problem')!.click())
    expect(onProblem).toHaveBeenCalled()
  })
})
