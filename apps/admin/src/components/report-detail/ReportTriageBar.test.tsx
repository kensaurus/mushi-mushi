/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/components/report-detail/ReportTriageBar.test.tsx
 * PURPOSE: The "Repo" select beside Dispatch fix shows only for a project
 *          with more than one linked repo, starts on the primary, and the
 *          confirm names the repo the PR will open against. The confirm is
 *          the page's (useConfirmedDispatch), shared with the recommendation
 *          card, so the harness renders the bar with that hook. "Sync to N
 *          destinations" counts the server's syncDestinations (#84).
 */

import { act, createElement, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { DispatchTargetRepo } from '../../lib/useDispatchTargetRepo'

type LinkedRepo = DispatchTargetRepo['repos'][number]
import type { ReportDetail } from './types'

const { pageData, apiFetch, toast } = vi.hoisted(() => ({
  pageData: { current: { integrations: [] as unknown[], syncDestinations: undefined as string[] | undefined } },
  apiFetch: vi.fn(),
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn(), push: vi.fn(), warn: vi.fn() },
}))
vi.mock('../../lib/usePageData', () => ({ usePageData: () => ({ data: pageData.current }) }))
vi.mock('../../lib/supabase', () => ({ apiFetch }))
vi.mock('../../lib/toast', () => ({ useToast: () => toast }))

import { ReportTriageBar } from './ReportTriageBar'
import { useConfirmedDispatch } from './useConfirmedDispatch'
import type { PreflightState } from '../../lib/useDispatchPreflight'
import type { DispatchState } from '../../lib/dispatchFix'
import type { FixGate } from '../../lib/fixGate'

const FRONTEND: LinkedRepo = { id: 'repo-front', repo_url: 'https://github.com/acme/solo-boss-cloud', default_branch: 'main', is_primary: true }
const BACKEND: LinkedRepo = { id: 'repo-back', repo_url: 'https://github.com/acme/solo-boss-cloud_backend', default_branch: 'develop', is_primary: false }

const REPORT = { id: 'report-1', project_id: 'project-1', status: 'classified', severity: 'high' } as unknown as ReportDetail

function choice(repos: LinkedRepo[], targetRepoId: string, setTargetRepoId = vi.fn()): DispatchTargetRepo {
  return {
    repos,
    targetRepoId,
    setTargetRepoId,
    target: repos.find((r) => r.id === targetRepoId) ?? null,
    dispatchTargetRepoId: repos.length > 1 && targetRepoId ? targetRepoId : undefined,
  }
}

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  pageData.current = { integrations: [], syncDestinations: undefined }
  apiFetch.mockReset().mockResolvedValue({ ok: true, data: { cursor: false, accounts: [], auto: true, note: null } })
  toast.info.mockReset()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

/** The bar as the page mounts it: gate + confirm from useConfirmedDispatch. */
function Harness(props: {
  repoChoice: DispatchTargetRepo
  onDispatch: () => void
  report?: ReportDetail
  preflight?: PreflightState
  hasCodeLocation?: boolean
  offerFix?: boolean
  showDispatch?: boolean
  dispatchState?: DispatchState
  reasonInHeader?: boolean
  fixGate?: FixGate
}) {
  const report = props.report ?? REPORT
  const confirmed = useConfirmedDispatch({
    report,
    preflight: props.preflight,
    repoChoice: props.repoChoice,
    busy: false,
    dispatch: props.onDispatch,
  })
  return createElement(
    'div',
    null,
    createElement(ReportTriageBar, {
      report,
      onTriage: vi.fn(async () => {}),
      saving: false,
      savedAt: null,
      dispatchState: props.dispatchState ?? { status: 'idle' },
      onRequestDispatch: confirmed.request,
      dispatchBlock: confirmed.block,
      isDispatchBusy: false,
      repoChoice: props.repoChoice,
      hasCodeLocation: props.hasCodeLocation,
      offerFix: props.offerFix,
      showDispatch: props.showDispatch,
      reasonInHeader: props.reasonInHeader,
      fixGate: props.fixGate,
    }),
    confirmed.dialog,
  )
}

async function render(
  repoChoice: DispatchTargetRepo,
  onDispatch = vi.fn(),
  extra: { report?: ReportDetail; preflight?: PreflightState; hasCodeLocation?: boolean; offerFix?: boolean; showDispatch?: boolean; dispatchState?: DispatchState; reasonInHeader?: boolean; fixGate?: FixGate } = {},
): Promise<void> {
  await act(async () => {
    root.render(createElement(Harness, { repoChoice, onDispatch, ...extra }))
  })
}

function repoSelect(): HTMLSelectElement | null {
  const label = Array.from(container.querySelectorAll('label')).find((l) => l.textContent?.startsWith('Repo'))
  return label?.querySelector('select') ?? null
}

function buttonByText(text: string): HTMLButtonElement | undefined {
  return Array.from(document.body.querySelectorAll('button')).find((b) => (b.textContent ?? '').trim() === text)
}

describe('ReportTriageBar Repo select', () => {
  it('is hidden for a project with one linked repo', async () => {
    await render(choice([FRONTEND], 'repo-front'))
    expect(repoSelect()).toBeNull()
  })

  it('lists every linked repo, starts on the primary, and reports a change', async () => {
    const setTargetRepoId = vi.fn()
    await render(choice([FRONTEND, BACKEND], 'repo-front', setTargetRepoId))
    const select = repoSelect()
    expect(select).not.toBeNull()
    expect(select!.value).toBe('repo-front')
    expect(Array.from(select!.options).map((o) => o.textContent)).toEqual([
      'acme/solo-boss-cloud (primary)',
      'acme/solo-boss-cloud_backend',
    ])
    await act(async () => {
      select!.value = 'repo-back'
      select!.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(setTargetRepoId).toHaveBeenCalledWith('repo-back')
  })

  it('names the chosen repo and its base branch in the confirm, then dispatches', async () => {
    const onDispatch = vi.fn()
    await render(choice([FRONTEND, BACKEND], 'repo-back'), onDispatch)
    await act(async () => buttonByText('Start a fix')?.click())
    const dialog = document.body.querySelector('[role="dialog"], [role="alertdialog"]')
    expect(dialog?.textContent).toContain('acme/solo-boss-cloud_backend')
    expect(dialog?.textContent).toContain('the develop branch')
    const confirm = Array.from(dialog!.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Start a fix')
    await act(async () => confirm?.click())
    expect(onDispatch).toHaveBeenCalledTimes(1)
  })
})

// User-walk 2026-12-06: "Start a fix" had nowhere to say what the person wanted.
describe('Start a fix instructions', () => {
  it('sends what the person typed with the fix, and nothing when it is left empty', async () => {
    const onDispatch = vi.fn()
    await render(choice([FRONTEND], 'repo-front'), onDispatch)
    await act(async () => buttonByText('Start a fix')?.click())
    const field = document.body.querySelector('[data-testid="dispatch-instructions"]') as HTMLTextAreaElement
    expect(field).not.toBeNull()
    expect(field.value).toBe('')
    // MB-007: up to 8,000 characters, refused when longer and never cut, so the box has no maxLength.
    expect(field.hasAttribute('maxlength')).toBe(false)
    expect(document.body.querySelector('[data-testid="words-count"]')!.textContent).toMatch(/^0\/8000\./)
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!
      set.call(field, '  Keep the public API.  ')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const dialog = document.body.querySelector('[role="dialog"], [role="alertdialog"]')
    await act(async () => Array.from(dialog!.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Start a fix')?.click())
    expect(onDispatch).toHaveBeenCalledWith({ instructions: 'Keep the public API.' })

    // Opened again: the field starts empty and an empty field sends no note.
    await act(async () => buttonByText('Start a fix')?.click())
    const again = document.body.querySelector('[data-testid="dispatch-instructions"]') as HTMLTextAreaElement
    expect(again.value).toBe('')
    const dialog2 = document.body.querySelector('[role="dialog"], [role="alertdialog"]')
    await act(async () => Array.from(dialog2!.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Start a fix')?.click())
    expect(onDispatch).toHaveBeenLastCalledWith({})
  })
})

describe('ReportTriageBar dispatch gate (#19)', () => {
  it('is disabled with the reason when preflight fails, and never dispatches', async () => {
    const onDispatch = vi.fn()
    await render(choice([FRONTEND], 'repo-front'), onDispatch, {
      preflight: {
        loading: false,
        ready: false,
        checks: [],
        failing: [{ key: 'autofix', label: 'Autofix enabled', ready: false }],
        error: null,
        repoUrl: null,
        baseBranch: null,
      } as unknown as PreflightState,
    })
    const btn = buttonByText('Start a fix')
    expect(btn?.disabled).toBe(true)
    // F29: the dial's own words; a fix you ask for never needs automatic fixes.
    expect(btn?.title).toBe('Set up first: Fixes allowed when you ask.')
    expect(onDispatch).not.toHaveBeenCalled()
  })

  // A new user's first report: a disabled button and a tooltip only on hover (feedback 2026-11-22).
  it('says what to set up under the button, with links and a count, and keeps the hover text reachable', async () => {
    const check = (key: string, label: string, ready: boolean, fixHref: string) => ({ key, label, ready, hint: '', fixHref })
    const checks = [
      check('github', 'GitHub repo connected', false, '/integrations/config#platform-card-github'),
      check('codebase', 'Codebase indexed', false, '/integrations/config#integrations-codebase'),
      check('agent', 'AI key for writing fixes', true, '/settings/keys'),
      check('autofix', 'Autofix enabled', false, '/integrations/config#integrations-codebase'),
    ]
    await render(choice([FRONTEND], 'repo-front'), vi.fn(), {
      preflight: {
        loading: false,
        ready: false,
        checks,
        failing: checks.filter((c) => !c.ready),
        error: null,
        repoUrl: null,
        baseBranch: null,
        reload: () => {},
      } as unknown as PreflightState,
    })
    const btn = buttonByText('Start a fix')
    expect(btn?.disabled).toBe(true)
    const line = container.querySelector('[data-testid="report-dispatch-setup"]')
    expect(line?.textContent).toBe('To start a fix: Connect GitHub, · Index your code, · Allow fixes when you ask (1 of 4 done)')
    expect(Array.from(line!.querySelectorAll('a')).map((a) => [a.textContent, a.getAttribute('href')])).toEqual([
      ['Connect GitHub', '/integrations/config#platform-card-github'],
      ['Index your code', '/integrations/config#integrations-codebase'],
      ['Allow fixes when you ask', '/settings?tab=general#autofix-mode'],
    ])
    expect(btn?.getAttribute('aria-describedby')).toBe(line?.id)
    // The disabled Btn takes no pointer events; its wrapper carries the hover text.
    expect(container.querySelector('[data-testid="report-dispatch-wrap"]')?.getAttribute('title')).toBe(
      'Set up first: GitHub repo connected, Codebase indexed, Fixes allowed when you ask.',
    )
  })

  it('shows no setup line when the setup is done', async () => {
    await render(choice([FRONTEND], 'repo-front'))
    expect(container.querySelector('[data-testid="report-dispatch-setup"]')).toBeNull()
    expect(container.querySelector('[data-testid="report-dispatch-wrap"]')?.getAttribute('title')).toBeNull()
  })

  it('cancel in the confirm sends nothing', async () => {
    const onDispatch = vi.fn()
    await render(choice([FRONTEND], 'repo-front'), onDispatch)
    await act(async () => buttonByText('Start a fix')?.click())
    await act(async () => buttonByText('Cancel')?.click())
    expect(onDispatch).not.toHaveBeenCalled()
  })
})

describe('Sync to destinations (#84)', () => {
  it('counts Linear connected from the console (no routing row)', async () => {
    pageData.current = { integrations: [], syncDestinations: ['linear'] }
    await render(choice([FRONTEND], 'repo-front'))
    expect(buttonByText('Sync to 1 destination')).toBeDefined()
  })

  it('calls the server instead of stopping at "none active"', async () => {
    pageData.current = { integrations: [], syncDestinations: ['linear'] }
    apiFetch.mockResolvedValue({ ok: true, data: { synced: [{ externalId: 'L-1', url: 'u', provider: 'linear' }] } })
    await render(choice([FRONTEND], 'repo-front'))
    await act(async () => buttonByText('Sync to 1 destination')?.click())
    expect(apiFetch).toHaveBeenCalledWith('/v1/admin/integrations/sync/report-1', { method: 'POST' })
    expect(toast.info).not.toHaveBeenCalled()
  })

  it('a refused sync says why', async () => {
    toast.error.mockReset()
    pageData.current = { integrations: [], syncDestinations: ['linear'] }
    apiFetch.mockResolvedValue({ ok: false, error: { code: 'ARCHIVED', message: 'This app is archived, so nothing was sent.' } })
    await render(choice([FRONTEND], 'repo-front'))
    await act(async () => buttonByText('Sync to 1 destination')?.click())
    expect(toast.error).toHaveBeenCalledWith('Sync failed', 'This app is archived, so nothing was sent.')
  })
})

describe('No sync destination (sweep 2026-11-18)', () => {
  it('offers "Connect a destination" instead of a "Sync to 0 destinations" button', async () => {
    pageData.current = { integrations: [], syncDestinations: [] }
    await render(choice([FRONTEND], 'repo-front'))
    expect(buttonByText('Sync to 0 destinations')).toBeUndefined()
    const link = document.querySelector('[data-testid="triage-connect-destination"]')
    expect(link?.textContent).toContain('Connect a destination')
    expect(link?.getAttribute('href')).toMatch(/integrations$/)
  })
})

// mushi-report: e25e66ef-f0d0-4b7d-b57e-7a009e234766
describe('Start a fix: who pays', () => {
  it('waits for the accounts of the chosen repo, then sends the one the person picks', async () => {
    let answer: (v: unknown) => void = () => {}
    apiFetch.mockReturnValue(new Promise((r) => { answer = r }))
    const onDispatch = vi.fn()
    await render(choice([FRONTEND, BACKEND], 'repo-back'), onDispatch)
    expect(apiFetch).not.toHaveBeenCalled()
    await act(async () => buttonByText('Start a fix')?.click())
    expect(apiFetch.mock.calls[0][0]).toBe('/v1/admin/projects/project-1/cursor-payers?agent=project&targetRepoId=repo-back')
    const dialog = document.body.querySelector('[role="dialog"], [role="alertdialog"]')!
    const confirm = () => Array.from(dialog.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Start a fix')!
    expect(confirm().disabled).toBe(true)
    await act(async () => answer({ ok: true, data: { cursor: true, auto: true, note: null, accounts: [{ id: 'k1', label: 'First', remaining: 80 }, { id: 'k2', label: 'Second', remaining: 12 }] } }))
    const select = dialog.querySelector('[data-testid="who-pays"]') as HTMLSelectElement
    expect(select.value).toBe('auto')
    await act(async () => {
      select.value = 'k2'
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => confirm().click())
    expect(onDispatch).toHaveBeenCalledWith({ cursorKeyId: 'k2' })
  })
})

describe('ReportTriageBar feature-request confirmation', () => {
  /** The page's triage loop: updates merge into the report, the gate re-reads it. */
  function StatefulHarness({ initial }: { initial: ReportDetail }) {
    const [report, setReport] = useState(initial)
    const confirmed = useConfirmedDispatch({
      report,
      repoChoice: { repos: [FRONTEND], targetRepoId: FRONTEND.id, setTargetRepoId: () => {}, loading: false } as unknown as DispatchTargetRepo,
      busy: false,
      dispatch: () => {},
    })
    return createElement(ReportTriageBar, {
      report,
      onTriage: async (updates: Record<string, string>) => setReport((r) => ({ ...r, ...updates })),
      saving: false,
      savedAt: null,
      dispatchState: { status: 'idle' },
      onRequestDispatch: confirmed.request,
      dispatchBlock: confirmed.block,
      isDispatchBusy: false,
      repoChoice: { repos: [FRONTEND], targetRepoId: FRONTEND.id, setTargetRepoId: () => {}, loading: false } as unknown as DispatchTargetRepo,
    })
  }

  it('confirming the classifier category unblocks Dispatch fix without a reload', async () => {
    const feature = {
      ...REPORT,
      status: 'classified',
      category: 'visual',
      user_category: 'other',
      user_intent: 'Feature request',
      stage2_analysis: { category: 'visual' },
    } as unknown as ReportDetail
    await act(async () => root.render(createElement(StatefulHarness, { initial: feature })))
    expect(buttonByText('Start a fix')?.disabled).toBe(true)
    const confirm = buttonByText("It's a bug: confirm Visual")
    expect(confirm).toBeDefined()
    await act(async () => confirm!.click())
    expect(buttonByText('Start a fix')?.disabled).toBe(false)
    expect(buttonByText("It's a bug: confirm Visual")).toBeUndefined()
  })
})

describe('ReportTriageBar Not a code bug', () => {
  it('opens the close picker preset to "works as intended" and closes with that reason', async () => {
    const onTriage = vi.fn(async () => {})
    await act(async () => {
      root.render(
        createElement(ReportTriageBar, {
          report: REPORT,
          onTriage,
          saving: false,
          savedAt: null,
          dispatchState: { status: 'idle' },
          onRequestDispatch: vi.fn(),
          dispatchBlock: { blocked: false, reason: null },
          isDispatchBusy: false,
          repoChoice: choice([FRONTEND], 'repo-front'),
        }),
      )
    })
    const open = buttonByText('Not a code bug')
    expect(open).toBeDefined()
    await act(async () => open!.click())
    const reason = Array.from(container.querySelectorAll('label'))
      .find((l) => l.textContent?.startsWith('Why close it?'))
      ?.querySelector('select')
    expect(reason?.value).toBe('working_as_intended')
    await act(async () => buttonByText('Close report')!.click())
    expect(onTriage).toHaveBeenCalledWith({ status: 'dismissed', closed_reason: 'working_as_intended' })
  })

  // Pentest re-test 2026-12-04 (ADR 0104): a dismissed report's worker run went on. The close
  // says a fix is running and that closing stops it; the server stops it.
  it('says a running fix stops when the report closes', async () => {
    const onTriage = vi.fn(async () => {})
    await openClosePicker('widget', onTriage, { lane: 'app-lane', started_at: '2026-12-04T01:30:00Z' })
    expect(container.querySelector('[data-testid="triage-running-fix"]')?.textContent).toBe('A fix is running on the app-lane worker right now. Closing stops it.')
    await act(async () => buttonByText('Close report and stop the fix')!.click())
    expect(onTriage).toHaveBeenCalledWith({ status: 'dismissed', closed_reason: 'working_as_intended' })
  })

  it('with no fix running, the close says nothing about one', async () => {
    await openClosePicker('widget')
    expect(container.querySelector('[data-testid="triage-running-fix"]')).toBeNull()
    expect(buttonByText('Close report')).toBeTruthy()
  })

  async function openClosePicker(source: string, onTriage = vi.fn(async () => {}), activeRun: ReportDetail['active_run'] = null) {
    await act(async () => {
      root.render(
        createElement(ReportTriageBar, {
          report: { ...REPORT, source, active_run: activeRun } as ReportDetail,
          onTriage,
          saving: false,
          savedAt: null,
          dispatchState: { status: 'idle' },
          onRequestDispatch: vi.fn(),
          dispatchBlock: { blocked: false, reason: null },
          isDispatchBusy: false,
          repoChoice: choice([FRONTEND], 'repo-front'),
        }),
      )
    })
    await act(async () => buttonByText('Not a code bug')!.click())
    return Array.from(container.querySelectorAll('label'))
      .find((l) => l.textContent?.startsWith('Why close it?'))
      ?.querySelector('select') as HTMLSelectElement
  }

  // Live walk 2026-12-05: saying why took a separate team note after the close.
  it('"Anything to add?" goes with the close as closed_note', async () => {
    const onTriage = vi.fn(async () => {})
    await openClosePicker('widget', onTriage)
    const field = container.querySelector('[data-testid="close-note"]') as HTMLInputElement
    expect(field).not.toBeNull()
    await act(async () => {
      const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      set.call(field, 'fine on the new layout')
      field.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => buttonByText('Close report')!.click())
    expect(onTriage).toHaveBeenCalledWith({ status: 'dismissed', closed_reason: 'working_as_intended', closed_note: 'fine on the new layout' })
  })

  it('a refused close keeps the form and the note; an accepted one puts it away', async () => {
    const onTriage = vi.fn(async (): Promise<unknown> => false)
    await openClosePicker('widget', onTriage as unknown as Parameters<typeof openClosePicker>[1])
    const field = () => container.querySelector('[data-testid="close-note"]') as HTMLInputElement | null
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), 'fine on the new layout')
      field()!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => buttonByText('Close report')!.click())
    expect(field()?.value).toBe('fine on the new layout')
    onTriage.mockResolvedValue(true)
    await act(async () => buttonByText('Close report')!.click())
    expect(field()).toBeNull()
  })

  // Triage 2026-12-05: the picker said "(group it first)" and nothing in the console could group a report.
  it('"Same as another report" asks which one and sends it as duplicate_of', async () => {
    const onTriage = vi.fn(async () => {})
    const reason = await openClosePicker('ux_scorecard', onTriage)
    const dup = Array.from(reason.options).find((o) => o.value === 'duplicate')!
    expect(dup.disabled).toBe(false)
    expect(dup.textContent).toBe('Same as another report')
    await act(async () => {
      reason.value = 'duplicate'
      reason.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const field = container.querySelector('[data-testid="close-same-as"]') as HTMLInputElement
    expect(field).not.toBeNull()
    const close = () => container.querySelector('[data-testid="triage-close-report"]') as HTMLButtonElement
    // Not grouped: the other report must be named first.
    expect(close().disabled).toBe(true)
    const type = async (text: string) => {
      await act(async () => {
        const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        set.call(field, text)
        field.dispatchEvent(new Event('input', { bubbles: true }))
      })
    }
    await type('13265c4d')
    expect(close().disabled).toBe(true)
    expect(container.querySelector('[data-testid="close-same-as-help"]')!.textContent).toBe('That is not a report link or id.')
    const other = '13265c4d-0000-4000-8000-000000000001'
    await type(`https://mushi.kensaur.us/reports/${other}`)
    expect(close().disabled).toBe(false)
    await act(async () => close().click())
    expect(onTriage).toHaveBeenCalledWith({ status: 'dismissed', closed_reason: 'duplicate', duplicate_of: other })
  })

  // Pentest re-test 2026-12-04: a tester's own SDK report had no fitting reason (ADR 0104).
  it('offers "Test or false alarm" on a widget report too', async () => {
    const reason = await openClosePicker('site_audit')
    expect(Array.from(reason.options).map((o) => o.value)).toContain('false_alarm')
  })

  it('closes a widget report as a test or false alarm', async () => {
    const onTriage = vi.fn(async () => {})
    const reason = await openClosePicker('widget', onTriage)
    expect(Array.from(reason.options).map((o) => o.value)).toContain('false_alarm')
    await act(async () => {
      reason.value = 'false_alarm'
      reason.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await act(async () => buttonByText('Close report')!.click())
    expect(onTriage).toHaveBeenCalledWith({ status: 'dismissed', closed_reason: 'false_alarm' })
  })
})

// BL-061: a report with no stack trace, file or failed request leads with
// "Not a code bug"; Dispatch stays available as the secondary action.
describe('ReportTriageBar with no code location', () => {
  const isPrimary = (b: HTMLButtonElement | undefined) => b?.getAttribute('data-button-strength') === 'main'

  it('leads with "Not a code bug", says why, and keeps "Dispatch anyway" working', async () => {
    const onDispatch = vi.fn()
    await render(choice([FRONTEND], 'repo-front'), onDispatch, { hasCodeLocation: false })
    expect(isPrimary(buttonByText('Not a code bug'))).toBe(true)
    const anyway = buttonByText('Start a fix anyway')
    expect(anyway).toBeDefined()
    expect(isPrimary(anyway)).toBe(false)
    expect(buttonByText('Start a fix')).toBeUndefined()
    expect(container.textContent).toContain(
      "This report has no stack trace or file to change, so a fix agent usually can't act on it.",
    )
    await act(async () => anyway!.click())
    const dialog = document.body.querySelector('[role="dialog"], [role="alertdialog"]')
    const confirm = Array.from(dialog!.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Start a fix')
    await act(async () => confirm?.click())
    expect(onDispatch).toHaveBeenCalledTimes(1)
  })

  // F16: the status bar on top already says why; the sentence shows once on the page.
  it('with the status bar on top, leaves the reason to it', async () => {
    await render(choice([FRONTEND], 'repo-front'), vi.fn(), { hasCodeLocation: false, reasonInHeader: true })
    expect(container.textContent).not.toContain('no stack trace or file to change')
    expect(buttonByText('Not a code bug')).toBeDefined()
  })

  // ADR 0069: Copy fix prompt (in the fix card) is the page's one primary; the bar stays secondary.
  it('with a code location, "Start a fix" is a secondary button and no reason shows', async () => {
    await render(choice([FRONTEND], 'repo-front'), vi.fn(), { hasCodeLocation: true })
    expect(buttonByText('Start a fix')).toBeDefined()
    expect(isPrimary(buttonByText('Start a fix'))).toBe(false)
    expect(isPrimary(buttonByText('Not a code bug'))).toBe(false)
    expect(buttonByText('Start a fix anyway')).toBeUndefined()
    expect(container.textContent).not.toContain('no stack trace or file to change')
  })
})

// Review B1 (2026-11-30): a machine guess under 80% does not offer "Start a fix".
describe('ReportTriageBar on a machine guess', () => {
  it('offers "Dispatch anyway" and says why, without a model\'s number (ADR 0133)', async () => {
    const report = { ...REPORT, source: 'sentry', confidence: 0.6 } as ReportDetail
    await render(choice([FRONTEND], 'repo-front'), vi.fn(), { report, hasCodeLocation: true, offerFix: false })
    expect(buttonByText('Start a fix')).toBeUndefined()
    expect(buttonByText('Start a fix anyway')).toBeDefined()
    expect(container.querySelector('[data-testid="triage-machine-guess"]')?.textContent).toBe(
      'No person reported this. Mushi Mushi found it on its own, so read the evidence before you send a fix.',
    )
  })
})

// ADR 0069: Autofix shows only once GitHub is connected; the page passes showDispatch.
describe('ReportTriageBar before GitHub is connected', () => {
  it('leaves Dispatch out and keeps the triage controls', async () => {
    const onDispatch = vi.fn()
    await render(choice([FRONTEND], 'repo-front'), onDispatch, { showDispatch: false })
    expect(buttonByText('Start a fix')).toBeUndefined()
    expect(container.querySelector('[data-testid="report-dispatch-wrap"]')).toBeNull()
    expect(buttonByText('Not a code bug')).toBeDefined()
    expect(Array.from(container.querySelectorAll('label')).some((l) => l.textContent?.startsWith('Status'))).toBe(true)
    expect(onDispatch).not.toHaveBeenCalled()
  })

  it('still shows a dispatch that is already under way', async () => {
    await render(choice([FRONTEND], 'repo-front'), vi.fn(), { showDispatch: false, dispatchState: { status: 'running' } as DispatchState })
    expect(buttonByText('Agent running…')).toBeDefined()
  })
})

// ADR 0075 §4, ADR 0131 live walk 2026-12-08 finding 2: the bug page showed "Fix failed" at the
// top and a "Status: Classified" select here, two statuses for one bug.
describe('ReportTriageBar with the status bar on the page', () => {
  const statusLabel = () => Array.from(container.querySelectorAll('label')).find((l) => l.textContent?.startsWith('Status'))

  it('shows no second status: the workflow step is not a select here', async () => {
    await render(choice([FRONTEND], 'repo-front'), vi.fn(), { reasonInHeader: true })
    expect(statusLabel()).toBeUndefined()
    expect(container.textContent).not.toContain('Sorted')
    // The real moves stay: close, and correcting severity or category (r4 P2-10c: behind one button,
    // since the strip already shows them).
    expect(buttonByText('Not a code bug')).toBeDefined()
    const labels = () => Array.from(container.querySelectorAll('label')).map((l) => l.textContent ?? '')
    expect(labels().some((t) => t.startsWith('Severity'))).toBe(false)
    await act(async () => buttonByText('Correct severity or category')!.click())
    expect(labels().some((t) => t.startsWith('Severity'))).toBe(true)
    expect(labels().some((t) => t.startsWith('Category'))).toBe(true)
  })

  it('keeps the Status select on a server too old to send bug_state', async () => {
    await render(choice([FRONTEND], 'repo-front'), vi.fn(), { reasonInHeader: false })
    expect(statusLabel()).toBeDefined()
  })
})

// Lead, 2026-12-18: a viewer is told who can start a fix, in the button's place; nothing while the role loads.
describe('ReportTriageBar for a viewer', () => {
  const line = () => container.querySelector('[data-testid="report-dispatch-viewer"]')
  it('an owner or a member gets Start a fix', async () => {
    await render(choice([FRONTEND], 'repo-front'), vi.fn(), { fixGate: 'can' })
    expect(buttonByText('Start a fix')).toBeDefined()
    expect(line()).toBeNull()
  })
  it('a viewer gets the line instead of the button', async () => {
    await render(choice([FRONTEND], 'repo-front'), vi.fn(), { fixGate: 'viewer' })
    expect(buttonByText('Start a fix')).toBeUndefined()
    expect(line()?.textContent).toBe('Only an owner or member can start a fix')
  })
  it('while the role loads: neither', async () => {
    await render(choice([FRONTEND], 'repo-front'), vi.fn(), { fixGate: 'loading' })
    expect(buttonByText('Start a fix')).toBeUndefined()
    expect(line()).toBeNull()
  })
  it('a fix already running stays on screen for a viewer too', async () => {
    await render(choice([FRONTEND], 'repo-front'), vi.fn(), { fixGate: 'viewer', dispatchState: { status: 'running' } as DispatchState })
    expect(buttonByText('Agent running…')).toBeDefined()
    expect(line()).toBeNull()
  })
})
