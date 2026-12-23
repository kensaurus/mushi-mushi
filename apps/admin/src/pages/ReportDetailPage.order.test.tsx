/**
 * @vitest-environment jsdom
 */

/**
 * FILE: apps/admin/src/pages/ReportDetailPage.order.test.tsx
 * PURPOSE: North Star T9 (the owner's spec 2026-12-14): in the bug page's DOM, Felt · Broke · Saw
 *          comes before Severity, before Category and before every fix tool. R1 of the live walk:
 *          the strip sat below Severity, Category and the fix tools.
 *
 *          The page's own view renders here with its children stubbed to markers, except the strip,
 *          the derived labels and the Why card: the test is about the page's order and its wiring
 *          (the guards it reads once reach the strip's evidence rung), not about each child.
 */

import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type * as ReactModule from 'react'
import type { ReportDetail } from '../components/report-detail/types'

const stubs = vi.hoisted(
  () =>
    (React: typeof ReactModule, ...names: string[]) =>
      Object.fromEntries(names.map((n) => [n, (p: { children?: unknown }) => React.createElement('div', { 'data-stub': n }, p.children as never)])),
)

const reads = vi.hoisted(() => ({ guards: null as unknown }))

vi.mock('../lib/supabase', () => ({ apiFetch: vi.fn(async () => ({ ok: true, data: null })), apiFetchMutate: vi.fn(async () => ({ ok: true, data: null })) }))
vi.mock('../lib/track', () => ({ trackSelf: vi.fn() }))
vi.mock('../lib/toast', () => ({ useToast: () => ({ success: vi.fn(), error: vi.fn(), push: vi.fn() }) }))
vi.mock('../lib/usePageData', () => ({
  usePageData: (path: string | null) => ({ data: path?.endsWith('/guards') ? reads.guards : null, loading: false, error: null, reload: vi.fn() }),
}))
vi.mock('../lib/pageContext', () => ({ usePublishPageContext: vi.fn() }))
vi.mock('../lib/dispatchFix', () => ({ useDispatchFix: () => ({ state: { status: 'idle' }, dispatch: vi.fn() }) }))
vi.mock('../lib/useDispatchTargetRepo', () => ({ useDispatchTargetRepo: () => ({ dispatchTargetRepoId: null }) }))
vi.mock('../lib/usePlatformIntegrations', () => ({ usePlatformIntegrations: () => ({ traceUrl: () => null }) }))
vi.mock('../lib/useEntitlements', () => ({ useEntitlements: () => ({ isOperator: false, isSuperAdmin: false }) }))
vi.mock('../lib/reportComments', () => ({ useReportComments: () => ({ comments: [] }) }))
vi.mock('../lib/agentCredits', () => ({ useAgentCredits: () => ({ state: null }) }))
vi.mock('../lib/useDispatchPreflight', () => ({ useDispatchPreflight: () => ({ checks: [{ key: 'github', ready: true }] }) }))
vi.mock('../lib/promoteSignal', () => ({ usePromoteSignal: () => ({ promote: vi.fn(), busyId: null }) }))
vi.mock('../lib/useProjectSnapshots', () => ({ useProjectSnapshots: () => ({ byId: new Map() }) }))
vi.mock('../lib/useScrollToHash', () => ({ useScrollToHash: vi.fn() }))
vi.mock('../components/ProjectSwitcher', () => ({ useActiveProjectId: () => null }))
vi.mock('../components/report-detail/useConfirmedDispatch', () => ({ useConfirmedDispatch: () => ({ request: vi.fn(), block: { blocked: false }, dialog: null }) }))
vi.mock('../components/report-detail/useCopyFixPrompt', () => ({ useCopyFixPrompt: () => ({ copy: vi.fn(), copied: null }) }))

vi.mock('../components/PageHeaderBar', async () => stubs(await import('react'), 'PageHeaderBar'))
vi.mock('../components/PagePosture', async () => ({ ...stubs(await import('react'), 'PagePosture'), POSTURE_PRIORITY: { status: 1 } }))
vi.mock('../components/FixProgressStream', async () => stubs(await import('react'), 'FixProgressStream'))
vi.mock('../components/AgentCreditsOutCard', async () => stubs(await import('react'), 'AgentCreditsOutCard'))
vi.mock('../components/SdkUpgradeCTA', async () => stubs(await import('react'), 'SdkUpgradeCTA'))
vi.mock('../components/fixes/AskForChanges', async () => stubs(await import('react'), 'AskForChanges'))
vi.mock('../components/fixes/FixCiFeedback', async () => stubs(await import('react'), 'FixCiFeedback'))
vi.mock('../components/fixes/MergeAnyway', async () => stubs(await import('react'), 'MergeAnyway'))
vi.mock('../components/fixes/MergeFixPreflight', async () => stubs(await import('react'), 'MergeFixPreflight'))
vi.mock('../components/pipeline/SendToWorkerButton', async () => stubs(await import('react'), 'SendToWorkerButton'))
vi.mock('../components/reports/DispatchPreflightBanner', async () => stubs(await import('react'), 'DispatchPreflightBanner'))
vi.mock('../components/report-detail/AcceptanceCheckLine', async () => stubs(await import('react'), 'AcceptanceCheckLine'))
vi.mock('../components/report-detail/AgentTracePanel', async () => ({ ...stubs(await import('react'), 'AgentTracePanel'), agentTraceRows: () => [] }))
vi.mock('../components/report-detail/BeforeAfterCard', async () => stubs(await import('react'), 'BeforeAfterCard'))
vi.mock('../components/report-detail/BugGuardLine', async () => stubs(await import('react'), 'BugGuardLine'))
vi.mock('../components/report-detail/BugStateBar', async () => stubs(await import('react'), 'BugStateBar'))
vi.mock('../components/report-detail/CodeFramePanel', async () => stubs(await import('react'), 'CodeFramePanel'))
vi.mock('../components/report-detail/DiagnosisFixHero', async () => stubs(await import('react'), 'DiagnosisFixHero', 'Stage2AbsentNote'))
vi.mock('../components/report-detail/GenerateTestButton', async () => stubs(await import('react'), 'GenerateTestButton'))
vi.mock('../components/report-detail/KnownIssuesSection', async () => stubs(await import('react'), 'KnownIssuesSection'))
vi.mock('../components/report-detail/RecommendationDetails', async () => stubs(await import('react'), 'RecommendationDetails', 'MergeHoldNote'))
vi.mock('../components/report-detail/RegressionChain', async () => stubs(await import('react'), 'RegressionChain'))
vi.mock('../components/report-detail/RepairTrail', async () => stubs(await import('react'), 'RepairTrail'))
vi.mock('../components/report-detail/ReportBranchGraph', async () => stubs(await import('react'), 'ReportBranchGraph'))
vi.mock('../components/report-detail/ReportClassification', async () => stubs(await import('react'), 'ClassificationFields', 'ScreenshotHero'))
vi.mock('../components/report-detail/ReportComments', async () => stubs(await import('react'), 'ReportComments'))
// The status bar is a part of the title card, so the stub draws it.
vi.mock('../components/report-detail/ReportDetailHeader', async () => {
  const { createElement } = await import('react')
  return { ReportDetailHeader: (p: { state?: unknown }) => createElement('div', { 'data-stub': 'ReportDetailHeader' }, p.state as never) }
})
vi.mock('../components/report-detail/ReportDiagnosisGraph', async () => stubs(await import('react'), 'ReportDiagnosisGraph', 'DiagnosisVerdict'))
vi.mock('../components/report-detail/ReportEvidence', async () => stubs(await import('react'), 'PerformanceMetrics', 'ConsoleLogs', 'NetworkLogs', 'EnvironmentFields'))
vi.mock('../components/report-detail/ReportFixActions', async () => stubs(await import('react'), 'ReportFixActions'))
vi.mock('../components/report-detail/ReportPdcaStory', async () => stubs(await import('react'), 'ReportPdcaStory'))
vi.mock('../components/report-detail/ReportPipelineStrip', async () => stubs(await import('react'), 'ReportPipelineStrip'))
vi.mock('../components/report-detail/ReportRelatedFooter', async () => stubs(await import('react'), 'ReportRelatedFooter'))
vi.mock('../components/report-detail/ReportReplayPlayer', async () => stubs(await import('react'), 'ReportReplayPlayer'))
vi.mock('../components/report-detail/ReportShippedIn', async () => ({ ...stubs(await import('react'), 'ReportShippedIn'), foldMergedOf: () => null }))
vi.mock('../components/report-detail/ReportTriageBar', async () => stubs(await import('react'), 'ReportTriageBar'))
vi.mock('../components/report-detail/ReporterViewPanel', async () => stubs(await import('react'), 'ReporterViewPanel'))
vi.mock('../components/report-detail/SentryContextPanel', async () => ({ ...stubs(await import('react'), 'SentryContextPanel'), sentryContextShows: () => false, sentryStillOpen: () => false }))
vi.mock('../components/report-detail/TesterSubmissionCard', async () => stubs(await import('react'), 'TesterSubmissionCard'))
vi.mock('../components/report-detail/TimelineCard', async () => stubs(await import('react'), 'TimelineCard'))
vi.mock('../components/report-detail/TraceWaterfall', async () => stubs(await import('react'), 'TraceWaterfall'))
vi.mock('../components/report-detail/UnifiedTimelineCard', async () => stubs(await import('react'), 'UnifiedTimelineCard'))
vi.mock('../components/report-detail/WaitingOnOwnerControl', async () => stubs(await import('react'), 'WaitingOnOwnerControl'))
vi.mock('../components/report-detail/WorkflowStepOverride', async () => stubs(await import('react'), 'WorkflowStepOverride'))
vi.mock('../components/report-detail/BreakdownCorrection', async () => stubs(await import('react'), 'BreakdownCorrection'))

import { ReportDetailView } from './ReportDetailPage'
import { comprehensionProblems } from '../lib/comprehension'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const REPORT = {
  id: 'c0e99783-a48f-43bf-9fd9-84708dec1a3c',
  project_id: '11111111-1111-4111-8111-111111111111',
  description: 'The total is wrong after I save.',
  user_category: 'bug',
  user_intent: 'save my expense',
  screenshot_url: null,
  environment: {},
  console_logs: null,
  network_logs: null,
  performance_metrics: null,
  repro_timeline: null,
  stage1_classification: { category: 'confusing' },
  stage1_model: null,
  stage1_latency_ms: null,
  stage2_model: 'claude-sonnet',
  stage2_analysis: { rootCause: 'The list reads a replica that lags the write.' },
  category: 'confusing',
  severity: 'medium',
  summary: 'Total stale after save',
  component: null,
  confidence: null,
  status: 'fixing',
  source: 'widget',
  reporter_kind: 'end_user',
  reporter_token_hash: 'a'.repeat(64),
  session_id: null,
  end_user_id: null,
  created_at: '2026-12-10T00:00:00Z',
  classified_at: '2026-12-10T00:01:00Z',
  processing_error: null,
  eb_primary: 'reg',
  experience: {
    source: 'stage2',
    layer_trace: [{ layer: 'db', hypothesis: 'reads hit a lagging replica', predicts: 'the primary has the row', test: 'query both right after a save', test_result: 'supports' }],
  },
  fix_attempts: [
    { id: 'f1', status: 'completed', pr_url: 'https://github.com/o/r/pull/1442', pr_number: 1442, pr_state: 'open', merged_at: null, created_at: '2026-12-11T00:00:00Z' },
  ],
  bug_state: { state: 'ready_to_review', label: 'Ready to review', line: 'A fix PR is open.', action: { kind: 'review_pr', label: 'Review the fix' }, fix_offered: true },
} as unknown as ReportDetail

let container: HTMLDivElement
let root: Root
beforeEach(() => {
  reads.guards = null
  localStorage.clear()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

function render(report: ReportDetail = REPORT, url = '/reports/x') {
  act(() => {
    root.render(createElement(MemoryRouter, { initialEntries: [url] }, createElement(ReportDetailView, { report, onTriage: vi.fn(async () => {}), saving: false, savedAt: null, onReload: vi.fn() })))
  })
}

const el = (sel: string) => {
  const found = container.querySelector(sel)
  expect(found, sel).not.toBeNull()
  return found!
}
const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)

describe('bug page order (North Star T9)', () => {
  it('puts Felt · Broke · Saw before Severity, Category and every fix tool', () => {
    render()
    const strip = el('[data-testid="felt-broke-saw"]')
    // The title and, in its card, the bug's one status stay above it.
    expect(before(el('[data-stub="ReportDetailHeader"] [data-stub="BugStateBar"]'), strip)).toBe(true)
    expect(before(el('[data-stub="ReportDetailHeader"]'), strip)).toBe(true)
    // Severity and Category: the labels derived from the breakdown, the triage row and the classification
    // row of Evidence (folded for a classified report, so its always-present anchor; console review P1).
    for (const later of [
      '[data-testid="derived-severity"]',
      '[data-testid="derived-category"]',
      '[data-stub="ReportTriageBar"]',
      '#report-classification',
      '#report-fix-actions',
      '[data-stub="ReportFixActions"]',
      '[data-stub="DiagnosisFixHero"]',
      '[data-stub="RecommendationDetails"]',
      '[data-stub="ReportPipelineStrip"]',
    ]) {
      expect(before(strip, el(later)), later).toBe(true)
    }
    // "Why Mushi Mushi thinks this" follows the strip and the labels, ahead of the fix tools.
    expect(before(el('[data-testid="derived-labels"]'), el('#report-why-fold'))).toBe(true)
    expect(before(el('#report-why-fold'), el('#report-fix-actions'))).toBe(true)
    expect(el('[data-testid="why-claim"]').textContent).toContain('The list reads a replica that lags the write.')
  })

  it("reads the bug's guards once and gives them to the strip's evidence rung", () => {
    render()
    expect(el('[data-testid="fbs-rung"]').getAttribute('data-rung')).toBe('unreproduced')
    reads.guards = { guards: [{ id: 'g1', state: 'active', testPath: 'e2e/save.spec.ts' }] }
    render({ ...REPORT })
    expect(el('[data-testid="fbs-rung"]').getAttribute('data-rung')).toBe('proven')
  })
})

/** An Evidence row: whether it is open, and the words beside its name. */
const row = (id: string) => {
  const r = el(`[data-testid="evidence-${id}"]`)
  return { open: r.getAttribute('data-open') === 'true', note: r.querySelector('button')!.textContent ?? '' }
}

describe('bug page folds (console review 2026-12-18, P1)', () => {
  it('keeps the identifiers in a closed Developer details group, short and copyable when opened', () => {
    render()
    const show = el('[aria-label="Show Developer details"]')
    expect(show.getAttribute('aria-expanded')).toBe('false')
    expect(container.textContent).not.toContain('Report ID')
    act(() => (show as HTMLButtonElement).click())
    expect(el('[aria-label="Hide Developer details"]').getAttribute('aria-expanded')).toBe('true')
    expect(container.textContent).toContain('Report ID')
    expect(container.textContent).toContain('Project ID')
    // Inline and copyable, never the dark 13 px block ADR 0147 §2 removed.
    expect(container.querySelector('.mushi-code-block')).toBeNull()
    expect(container.querySelector('[aria-label^="Copy"]')).not.toBeNull()
  })

  it('folds a quiet source with its count, and never folds one that shows an error', () => {
    const quiet = {
      ...REPORT,
      screenshot_url: 'https://example.com/s.png',
      console_logs: [
        { level: 'log', message: 'saved', timestamp: 1 },
        { level: 'info', message: 'list loaded', timestamp: 2 },
      ],
      network_logs: [{ method: 'GET', url: '/api/list', status: 200, duration: 80, timestamp: 3 }],
    } as unknown as ReportDetail
    render(quiet)
    expect(row('console')).toEqual({ open: false, note: expect.stringContaining('2 lines') })
    expect(row('network')).toEqual({ open: false, note: expect.stringContaining('1 request') })
    expect(row('classification').open).toBe(false)
    expect(row('user-report').open).toBe(false)
    // What the reporter saw is needed to decide: open with content.
    expect(row('screenshot').open).toBe(true)
    expect(comprehensionProblems(container)).toEqual([])

    const failing = {
      ...quiet,
      status: 'new',
      classified_at: null,
      stage1_classification: null,
      stage2_analysis: null,
      processing_error: 'stage1 timeout',
      console_logs: [...(quiet.console_logs ?? []), { level: 'error', message: 'TypeError: total is undefined', timestamp: 4 }],
      network_logs: [{ method: 'POST', url: '/api/save', status: 500, duration: 120, timestamp: 5 }],
    } as unknown as ReportDetail
    render(failing)
    expect(row('console')).toEqual({ open: true, note: expect.stringContaining('1 error') })
    expect(row('network')).toEqual({ open: true, note: expect.stringContaining('1 failed request') })
    expect(row('classification').open).toBe(true)
    expect(el('[data-testid="report-classification-to-pipeline"]')).toBeTruthy()
    expect(comprehensionProblems(container)).toEqual([])

    // A metric above its normal range is a threshold crossed: that row starts open too.
    render({ ...quiet, performance_metrics: { lcp: 4000 }, anomalies: [{ metric_name: 'lcp', baseline_mean: 2000, baseline_std: 300, score: 6, threshold: 3, value: 4000, ts: '2026-12-10T00:00:00Z' }] } as unknown as ReportDetail)
    expect(row('performance')).toEqual({ open: true, note: expect.stringContaining('1 above normal') })
  })

  it('opens a closed row when a link points at it', () => {
    render({ ...REPORT, console_logs: [{ level: 'log', message: 'saved', timestamp: 1 }] } as unknown as ReportDetail, '/reports/x#report-console-logs')
    expect(row('console').open).toBe(true)
    expect(el('#report-console-logs [data-stub="ConsoleLogs"]')).toBeTruthy()
  })

  it('fills one button per top-level section (ADR 0130 §7): a skill row\'s Run pipeline is tinted', () => {
    render({
      ...REPORT,
      recommended_skills: [
        { slug: 'enhance-web-ux', title: 'Page UX', rationale: 'Heuristics on the report page' },
        { slug: 'audit-a11y', title: 'Accessibility', rationale: 'Contrast on the same page' },
      ],
    } as unknown as ReportDetail)
    const sections = Array.from(container.querySelectorAll('.layout-section'))
    expect(sections.length).toBeGreaterThan(3)
    expect(container.querySelectorAll('[data-testid^="skill-row-"] button').length).toBeGreaterThanOrEqual(2)
    for (const section of sections) {
      const filled = section.querySelectorAll('[data-button-strength="main"]')
      expect(filled.length, section.querySelector('h2, h3')?.textContent ?? section.className).toBeLessThanOrEqual(1)
    }
  })
})
