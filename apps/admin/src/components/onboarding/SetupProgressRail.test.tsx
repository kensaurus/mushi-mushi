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

const state = vi.hoisted(() => ({
  ttfd: null as unknown,
  stack: null as unknown,
  // The fix preflight Set up reads once reports are wired up (the report page's list).
  preflight: { loading: true, error: null, checks: [] } as { loading: boolean; error: string | null; checks: unknown[] },
}))

vi.mock('../../lib/useDispatchPreflight', () => ({
  useDispatchPreflight: (projectId: string | null) =>
    projectId ? { ...state.preflight, ready: false, failing: [], reload: vi.fn(), repoUrl: null } : { loading: false, ready: false, checks: [], failing: [], error: null, reload: vi.fn(), repoUrl: null },
}))

vi.mock('../../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({
    data: path?.endsWith('/github/stack') ? state.stack : state.ttfd,
    loading: false, error: null, isValidating: false, reload: vi.fn(), lastFetchedAt: null,
  }),
}))

import { SetupProgressRail } from './SetupProgressRail'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

let host: HTMLDivElement
let root: Root

beforeEach(() => {
  state.ttfd = null
  state.stack = null
  state.preflight = { loading: true, error: null, checks: [] }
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

function render(p: SetupProject, handlers: Partial<{ onMintKey: () => void; onSendTest: () => void; onTab: () => void }> = {}, compact = false, apiKey: string | null = null) {
  act(() => {
    root.render(
      createElement(
        MemoryRouter,
        null,
        createElement(SetupProgressRail, {
          project: p,
          apiKey,
          onTab: handlers.onTab ?? vi.fn(),
          onMintKey: handlers.onMintKey ?? vi.fn(),
          minting: false,
          onSendTest: handlers.onSendTest ?? vi.fn(),
          testing: false,
          compact,
        }),
      ),
    )
  })
}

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
    render(project(false, false), {}, false, 'mushi_live_abc123')
    const step = host.querySelector('[data-testid="setup-next-step"]')?.textContent ?? ''
    expect(step).toContain('mushi_live_abc123')
    expect(step).not.toContain('YOUR_SDK_KEY')
    expect(button('Copy snippet')).toBeTruthy()
  })

  // The snippet carried apiKey: 'mushi_xxx' and sent people to another tab for
  // a key they could no longer see (2026-10-28).
  it('with a key made earlier, leads with one press that makes a key, not code with a placeholder', () => {
    const onMintKey = vi.fn()
    render(project(true, false), { onMintKey })
    const step = () => host.querySelector('[data-testid="setup-next-step"]')?.textContent ?? ''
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
    render(project(true, false), {}, false, 'mushi_live_abc123')
    expect(host.querySelector('[data-testid="setup-next-step"]')?.textContent).toContain('mushi_live_abc123')
    expect(button('Copy snippet')).toBeTruthy()
    expect(button('Make a key and show the code')).toBeUndefined()
  })

  it('reads the key from .env.local when the connected repo is React on Vite, like Connect does', () => {
    state.stack = { repo: 'kensaurus/kensaur.us', packageJson: JSON.stringify({ dependencies: { react: '19.0.0' }, devDependencies: { vite: '7.0.0' } }) }
    render(project(true, false), {}, false, 'mushi_live_abc123')
    const step = host.querySelector('[data-testid="setup-next-step"]')?.textContent ?? ''
    expect(step).toContain('import.meta.env.VITE_MUSHI_API_KEY')
    expect(step).toContain('Matched to kensaurus/kensaur.us')
  })

  it('after a check-in with no report yet, the last step is a report from the app', () => {
    const onSendTest = vi.fn()
    render(project(true, true), { onSendTest })
    expect(host.textContent).toContain('3 of 4 done. Next: send a test report')
    expect(host.querySelector('[data-testid="setup-heartbeat"]')?.textContent).toContain('from https://app.example.com')
    expect(host.querySelector('[data-testid="setup-next-step"] h3')?.textContent).toBe('Report something now from your app')
    act(() => button('Send a test report from here')!.click())
    expect(onSendTest).toHaveBeenCalled()
  })

  it('a test report counts like the sidebar counts it, and the flow ends on reporting from the app', () => {
    state.ttfd = { keyMintedAt: null, firstDiagnosisAt: null, ms: null, testDiagnosisAt: new Date().toISOString() }
    render(project(true, true, true))
    expect(host.textContent).toContain('Your app is wired up')
    expect(host.querySelector('[data-testid="setup-next-step"] h3')?.textContent).toBe('Report something now from your app')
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
    const marks = Array.from(host.querySelectorAll('ol > li')).map((li) => (li.textContent ?? '').trim().charAt(0))
    expect(marks).toEqual(['✓', '✓', '3', '4'])
    expect(host.textContent).toContain('A report arrived. This ticks once your app checks in.')
  })

  // Re-check 2026-12-01 (R17, B8): the Script tag is HTML, with no "# No install needed" inside it,
  // "load any page" appears once, and the section ends with what happens next and how to check.
  it('the Script tag reads as html with no install line, and the section ends with next and check', () => {
    render(project(true, false), {}, false, 'mushi_live_abc123')
    const step = host.querySelector('[data-testid="setup-next-step"]')?.textContent ?? ''
    expect(step).toContain('<script async')
    expect(step).not.toContain('No install needed')
    expect(step).toContain('html')
    expect(step).not.toMatch(/\btsx\b/)
    expect((host.textContent ?? '').match(/load any page/gi)?.length).toBe(1)
    const next = host.querySelector('[data-testid="setup-snippet-next"]')?.textContent ?? ''
    expect(next).toMatch(/Step 3 above then ticks/)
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

  it('done: opens the first report from the app', () => {
    state.ttfd = { keyMintedAt: null, firstDiagnosisAt: new Date().toISOString(), ms: 60_000, firstReportId: 'r-123' }
    render(project(true, true, true))
    expect(host.textContent).toContain('Your app is wired up')
    const link = Array.from(host.querySelectorAll('a')).find((a) => a.textContent === 'Open first report')
    expect(link?.getAttribute('href')).toBe('/reports/r-123')
  })

  it('compact (other tabs) shows the rail only, and a step opens its tab', () => {
    const onTab = vi.fn()
    render(project(false, false), { onTab }, true)
    expect(host.querySelector('[data-testid="setup-next-step"]')).toBeNull()
    act(() => (host.querySelector('[aria-current="step"]') as HTMLButtonElement).click())
    expect(onTab).toHaveBeenCalledWith('sdk')
  })
})
