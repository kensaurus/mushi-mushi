/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/onboarding/FirstDiagnosisScreen.test.tsx
 * PURPOSE: The first-diagnosis screen records the activation step
 *          `diagnosis_viewed` once the classified test report renders.
 *
 * Why (2026-09-22): the setup_funnel_events CHECK and the server's
 * FunnelEventName allowed `diagnosis_viewed` from 2026-09-21, but nothing
 * wrote it, so the onboarding funnel had a step that always read zero.
 *
 * 2026-10-02: the same render also emits the product event
 * `diagnosis_viewed` with `surface` and `sample: true` (lib/diagnosisViewed.ts).
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const api = vi.hoisted(() => ({ apiFetch: vi.fn(), invalidateApiCache: vi.fn() }))
const tracking = vi.hoisted(() => ({ trackSelf: vi.fn(), trackAdHoc: vi.fn() }))

vi.mock('../../lib/supabase', () => api)
vi.mock('../../lib/track', () => tracking)
vi.mock('../SdkInstallCard', () => ({ SdkInstallCard: () => null }))
vi.mock('../ClientConnectButton', () => ({ ClientConnectButton: () => null }))
vi.mock('../FirstRunTour', () => ({ startFirstRunTour: vi.fn() }))
vi.mock('@mushi-mushi/mcp/clients', () => ({ getMcpClient: () => ({ id: 'cursor' }) }))

import type { SetupProgress } from './SetupCount'
import { SAMPLE_DIAGNOSIS } from '../../lib/firstDiagnosis'
import { FirstDiagnosisInline, FirstDiagnosisScreen } from './FirstDiagnosisScreen'

const REPORT = '22222222-2222-4222-8222-222222222222'

/**
 * The per-page-load dedupe lives in module state, so each test uses its own
 * project id instead of re-importing the (heavy) component per test.
 */
let projectSeq = 0
let PROJECT = ''

function viewedPath(): string {
  return `/v1/admin/projects/${PROJECT}/setup-funnel/diagnosis-viewed`
}

type Call = [string, { method?: string; body?: string } | undefined]

function viewedCalls(): Call[] {
  return (api.apiFetch.mock.calls as Call[]).filter(([path]) => path === viewedPath())
}

/** Test report accepted, then the first poll returns a classified row. */
function serveDiagnosis(viewed: { ok: boolean } = { ok: true }) {
  api.apiFetch.mockImplementation(async (path: string) => {
    if (path.endsWith('/test-report')) return { ok: true, data: { reportId: REPORT, projectName: 'Demo' } }
    if (path.startsWith('/v1/admin/reports/')) {
      return {
        ok: true,
        data: { id: REPORT, title: 'Login fails on iPad Safari', summary: 'Session 401', severity: 'high' },
      }
    }
    if (path === viewedPath()) return viewed.ok ? { ok: true, data: { ok: true } } : { ok: false, error: { code: 'X' } }
    return { ok: false, error: { code: 'UNEXPECTED' } }
  })
}

async function flush(): Promise<void> {
  for (let i = 0; i < 5; i += 1) await Promise.resolve()
}

describe('FirstDiagnosisScreen — diagnosis_viewed', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    projectSeq += 1
    PROJECT = `11111111-1111-4111-8111-${String(projectSeq).padStart(12, '0')}`
    vi.useFakeTimers()
    api.apiFetch.mockReset()
    tracking.trackSelf.mockReset()
    tracking.trackAdHoc.mockReset()
    // The product-event dedup is per report per session; REPORT is shared.
    window.sessionStorage.clear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  function renderScreen(extra: { setupProgress?: SetupProgress; hasRealReport?: boolean; tourRetired?: boolean } = {}): void {
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(FirstDiagnosisScreen, { projectId: PROJECT, projectName: 'Demo', ...extra }),
        ),
      )
    })
  }

  async function sendAndDiagnose(): Promise<void> {
    const send = container.querySelector<HTMLButtonElement>('[data-testid="first-diagnosis-send"]')
    expect(send).toBeTruthy()
    await act(async () => {
      send!.click()
      await flush()
    })
    await act(async () => {
      vi.advanceTimersByTime(2_000)
      await flush()
    })
  }

  it('posts diagnosis_viewed once the diagnosis renders, with the report id', async () => {
    serveDiagnosis()
    renderScreen()
    expect(viewedCalls()).toHaveLength(0)

    await sendAndDiagnose()

    expect(container.querySelector('[data-testid="first-diagnosis-card"]')).toBeTruthy()
    expect(viewedCalls()).toHaveLength(1)
    const [, init] = viewedCalls()[0]!
    expect(init?.method).toBe('POST')
    expect(JSON.parse(init?.body ?? '{}')).toEqual({ reportId: REPORT })
    expect(tracking.trackSelf).toHaveBeenCalledWith('report_opened', expect.objectContaining({ report_id: REPORT }))
    expect(tracking.trackSelf).toHaveBeenCalledWith('diagnosis_viewed', {
      report_id: REPORT,
      project_id: PROJECT,
      surface: 'onboarding',
      sample: true,
    })
  })

  // ADR 0128 decision 7: where the starting point applies, the coach-mark tour is retired.
  it('offers the tour under the diagnosis, and not where the starting point retired it', async () => {
    serveDiagnosis()
    renderScreen()
    await sendAndDiagnose()
    const tourButton = () => Array.from(container.querySelectorAll('button')).find((b) => b.textContent === 'Take the 2-minute tour')
    expect(tourButton()).toBeTruthy()
    act(() => root.unmount())
    root = createRoot(container)
    serveDiagnosis()
    renderScreen({ tourRetired: true })
    await sendAndDiagnose()
    expect(container.querySelector('[data-testid="first-diagnosis-card"]')).toBeTruthy()
    expect(tourButton()).toBeUndefined()
  })

  it('the inline card reports the page that embeds it as the surface', async () => {
    serveDiagnosis()
    act(() => {
      root.render(
        createElement(
          MemoryRouter,
          null,
          createElement(FirstDiagnosisInline, { projectId: PROJECT, projectName: 'Demo', surface: 'reports' }),
        ),
      )
    })
    // The first page a new user sees has the drawing every other empty page has.
    expect(container.querySelector('[data-page-empty] [data-empty-kind="new"]')).not.toBeNull()
    expect(container.textContent).toContain('No reports yet')
    const send = Array.from(container.querySelectorAll('button')).find((b) => b.textContent?.includes('Send test report'))
    expect(send).toBeTruthy()
    await act(async () => {
      send!.click()
      await flush()
    })
    await act(async () => {
      vi.advanceTimersByTime(2_000)
      await flush()
    })
    expect(container.querySelector('[data-testid="first-diagnosis-card"]')).toBeTruthy()
    expect(tracking.trackSelf).toHaveBeenCalledWith(
      'diagnosis_viewed',
      expect.objectContaining({ report_id: REPORT, surface: 'reports', sample: true }),
    )
    expect(viewedCalls()).toHaveLength(1)
  })

  // Adoption research P1.2 (2026-12-06): after the sample, the screen asked for three tasks at once
  // (report button, GitHub, Cursor) and 0 outside teams ever went live. One next step now; GitHub
  // and Cursor wait for the first real report. ADR 0099: one solid button.
  const solids = () => [...container.querySelectorAll('button, a')].filter((b) => b.getAttribute('data-button-strength') === 'main').map((b) => b.textContent?.trim())

  it('asks for one thing at a time: Send test report, then only the report button', async () => {
    serveDiagnosis()
    renderScreen()
    expect(solids()).toEqual(['Send test report'])
    await sendAndDiagnose()
    expect(container.querySelector('[data-testid="first-diagnosis-card"]')).toBeTruthy()
    // The one next step: hand it to the coding agent (ADR 0170, amended 2026-12-29). Nothing else is solid.
    expect(solids()).toEqual(['Copy the request'])
    expect(container.textContent).toContain('Now get this for real bugs')
    expect(container.textContent).not.toContain('Connect GitHub')
    expect(container.querySelector('[data-testid="onboarding-cursor-card"]')).toBeNull()
    expect(container.querySelector('[data-testid="onboarding-after-first-report"]')?.textContent).toContain('After your first real report')
    expect(container.querySelector('h2')?.textContent).toBe('A sample diagnosis')
    // The answer is written in advance: the card must not pass it off as the person's own (2027-01-01).
    expect(container.querySelector('[data-testid="first-diagnosis-card"]')?.textContent).toMatch(/^Sample diagnosis/)
    expect(container.textContent).not.toMatch(/your first diagnosis/i)
  })

  it('an agent\'s plan that waits opens the install part with the plan as its one solid button', async () => {
    serveDiagnosis()
    const served = api.apiFetch.getMockImplementation()!
    api.apiFetch.mockImplementation(async (path: string, ...rest: unknown[]) => path.startsWith('/v1/admin/approvals')
      ? { ok: true, data: { approvals: [{
          id: 'plan-1', projectId: PROJECT, kind: 'settings_setup', summary: 's', status: 'pending', requestedBy: { keyPrefix: 'mushi_1', userId: 'u', via: null },
          target: { wish: 'Bottom left', rows: [{ set: 'button.corner', what: 'Feedback button corner', was: 'bottom-right', to: 'bottom-left', why: '' }], notes: [] },
          approverUserId: null, decidedVia: null, reason: null, result: null, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString(), decidedAt: null,
        }] } }
      : served(path, ...rest))
    renderScreen()
    await act(async () => { await flush(); await vi.advanceTimersByTimeAsync(50); await flush() })
    expect(container.textContent).toContain('Bottom left')
    expect(solids()).toEqual(['Change 1 setting'])
    expect(container.querySelector('[data-testid="agent-setup-offer"]')).toBeNull()
  })

  it('copies a request an agent without Mushi Mushi tools can follow, for this app and with no key', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    serveDiagnosis()
    renderScreen()
    await sendAndDiagnose()
    await act(async () => {
      container.querySelector<HTMLButtonElement>('[data-testid="agent-setup-copy"]')!.click()
      await flush()
    })
    const text = writeText.mock.calls[0]![0] as string
    expect(text).toContain(`npx mushi-mushi --yes --project-id ${PROJECT}`)
    expect(text.indexOf('setup --ide claude')).toBeGreaterThan(text.indexOf('--project-id'))
    expect(text.indexOf('propose_setup')).toBeGreaterThan(text.indexOf('restart you'))
    expect(text).not.toMatch(/mushi_[a-z0-9]|--api-key/)
  })

  // The step line said "Add the report button" while the screen said "See a sample": two answers to "what now?".
  it('says why the example comes before the button, and shows it, marked as made up', () => {
    serveDiagnosis()
    renderScreen({ setupProgress: { done: 2, total: 4, steps: [{ id: 'sdk', label: 'Add the report button', status: 'waiting', word: 'Next' }] } })
    expect(container.querySelector('h2')?.textContent).toBe('Before you add the button: see what a diagnosis looks like')
    const sample = container.querySelector('[data-testid="sample-diagnosis"]')!.textContent!
    expect(sample).toMatch(/^Made-up example.*What broke.*Why.*Where the fix starts/)
  })

  it('the example is the diagnosis the test report brings, word for word', () => {
    const fixtures = JSON.parse(readFileSync(resolve(__dirname, '../../../../../packages/server/supabase/functions/_shared/demo-report-fixtures.json'), 'utf8')) as Array<{ id: string; diagnosis?: Record<string, unknown> }>
    expect(fixtures.find((f) => f.id === 'ipad-safari-login')!.diagnosis).toMatchObject(SAMPLE_DIAGNOSIS)
  })

  it('links the first real report when it arrives, also before the sample was tried', async () => {
    api.apiFetch.mockResolvedValue({ ok: true, data: { keyMintedAt: null, firstDiagnosisAt: null, ms: null, firstReportId: REPORT } })
    renderScreen()
    expect(container.querySelector('[data-testid="onboarding-first-real-report"]')).toBeNull()
    renderScreen({ hasRealReport: true })
    await act(flush)
    const link = container.querySelector('[data-testid="onboarding-first-real-report"] a')
    expect(link?.getAttribute('href')).toContain(`/reports/${REPORT}`)
    expect(link?.textContent).toBe('Open it')
  })

  it('offers GitHub and the editor once a real report has arrived', async () => {
    serveDiagnosis()
    renderScreen({ hasRealReport: true })
    await sendAndDiagnose()
    expect(container.querySelector('[data-testid="onboarding-cursor-card"]')).toBeTruthy()
    expect(container.querySelector('[data-testid="onboarding-after-first-report"]')).toBeNull()
  })

  it('does not post before a diagnosis exists', async () => {
    serveDiagnosis()
    renderScreen()
    const send = container.querySelector<HTMLButtonElement>('[data-testid="first-diagnosis-send"]')
    await act(async () => {
      send!.click()
      await flush()
    })
    // Sent, still polling: no diagnosis yet.
    expect(viewedCalls()).toHaveLength(0)
  })

  it('sends once per project per page load, even when the screen remounts', async () => {
    serveDiagnosis()
    renderScreen()
    await sendAndDiagnose()
    act(() => root.unmount())
    root = createRoot(container)
    renderScreen()
    await sendAndDiagnose()
    expect(viewedCalls()).toHaveLength(1)
    const views = tracking.trackSelf.mock.calls.filter(([name]) => name === 'diagnosis_viewed')
    expect(views).toHaveLength(1)
  })

  it('retries on the next diagnosis when the post failed', async () => {
    serveDiagnosis({ ok: false })
    renderScreen()
    await sendAndDiagnose()
    await act(async () => {
      await flush()
    })
    serveDiagnosis({ ok: true })
    act(() => root.unmount())
    root = createRoot(container)
    renderScreen()
    await sendAndDiagnose()
    expect(viewedCalls()).toHaveLength(2)
  })

  it('records the install-first branch as an ad-hoc event, not a funnel step', async () => {
    serveDiagnosis()
    renderScreen()
    const installFirst = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Install the SDK first instead'),
    )
    expect(installFirst).toBeTruthy()
    act(() => installFirst!.click())
    expect(tracking.trackAdHoc).toHaveBeenCalledWith('onboarding_install_first_clicked', { project_id: PROJECT })
    expect(tracking.trackSelf).not.toHaveBeenCalled()
  })

  // It said "Step 2 of 2" while the sidebar and Home counted 4 setup steps (feedback 2026-11-22).
  it('counts the same four setup steps as the sidebar, and says the SDK comes next', () => {
    serveDiagnosis()
    renderScreen({ setupProgress: { done: 2, total: 4 } })
    const text = container.textContent ?? ''
    expect(text).toContain('2 of 4 done')
    // Under the "Set up" page title the count does not say "Set up" again (2026-12-05).
    expect(text).not.toContain('Set up · ')
    expect(text).not.toMatch(/Step \d of 2/)
    expect(text).toContain('Nothing to install yet: connecting your app comes next.')
    expect(text).not.toContain('Nothing to install for this step')
  })
})
