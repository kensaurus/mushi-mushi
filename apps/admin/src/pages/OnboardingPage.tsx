/**
 * FILE: apps/admin/src/pages/OnboardingPage.tsx
 * PURPOSE: Wizard-mode setup view. Renders the shared SetupChecklist primitive
 *          and adds the contextual UX needed for the very first project (create
 *          form + API key reveal + test report + SDK snippet).
 *
 *          State source-of-truth is `useSetupStatus()` (DB-backed). The wizard
 *          drives next-step focus off `activeProject.steps`, so progress survives
 *          across browsers/devices and stays in sync with what the rest of the
 *          admin sees.
 *
 *          The Verify card refetches time-to-first-diagnosis when a test report
 *          is sent or a report row changes, so it leaves "waiting" once that
 *          test report is classified (report 9b7624e6).
 */

import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { testReportHref, useSendTestReport } from '../lib/useSendTestReport'
import { invalidateTimeToFirstDiagnosis } from '../lib/useTimeToFirstDiagnosis'
import { buildSetupRail, setupProgressLabel } from '../lib/setupRail'
import { SETUP_STEP_NAMES } from '../lib/setupStepWords'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Card, Btn, Input, ErrorAlert, ResultChip, type ResultChipTone, CopyButton, SegmentedControl, HelpBanner, Loading } from '../components/ui'
import { SetupProgressRail } from '../components/onboarding/SetupProgressRail'
import { TimeToFirstDiagnosisCard } from '../components/onboarding/TimeToFirstDiagnosisCard'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { OnboardingSetupReadout } from '../components/onboarding/OnboardingSetupReadout'
import { SetupGapsSection } from '../components/onboarding/SetupGapsSection'
import { EMPTY_ONBOARDING_STATS, type OnboardingTabId } from '../components/onboarding/types'
import { usePublishPageContext } from '../lib/pageContext'
import { tabbedPageTitle } from '../lib/pageTitle'
import { useRealtimeReload } from '../lib/realtime'
import { ContainedBlock } from '../components/report-detail/ReportSurface'
import { OnboardingSkeleton } from '../components/skeletons/OnboardingSkeleton'
import { BackendDiagnostics } from '../components/BackendDiagnostics'
import { SetupChecklist } from '../components/SetupChecklist'
import { SdkInstallCard } from '../components/SdkInstallCard'
import { useSetupStatus } from '../lib/useSetupStatus'
import { withSetupRequiredCounts } from '../lib/setupProgress'
import { useActivationStatus } from '../lib/useActivationStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useToast } from '../lib/toast'
import { PLAN_APP_LIMIT_TITLE, PLANS_HREF, useCreateProject } from '../lib/useCreateProject'
import { usePageCopy } from '../lib/copy'
import { restartFirstRunTour, tourFooterLabel } from '../components/FirstRunTour'
import { ConfigHelp } from '../components/ConfigHelp'
import { FirstDiagnosisScreen } from '../components/onboarding/FirstDiagnosisScreen'
import { MigrationsInProgressCard } from '../components/migrations/MigrationsInProgressCard'
import {
  ProjectCreatedSuccessPanel,
  type CreatedProjectInfo,
} from '../components/ProjectCreatedSuccessPanel'
import { CliSetupGuide } from '../components/CliSetupGuide'
import {
  isCliSetupMode,
  nextOnboardingTabParams,
  resolveDefaultOnboardingTab,
  shouldFocusCreateForm,
  shouldShowOnboardingCreateForm,
} from '../lib/onboardingCliSetup'
import { clearStoredInstanceConfig, RESOLVED_API_URL } from '../lib/env'
import { useAuth } from '../lib/auth'
import { useEntitlements } from '../lib/useEntitlements'
import { setStartingPoint, startingPointPreview, suggestStartingPoint, useStartingPoint, useStartingPointOn } from '../lib/startingPoint'
import { StartingPointPicker } from '../components/onboarding/StartingPointPicker'
import { GoalFirstStep } from '../components/onboarding/GoalFirstStep'
import { signupCheckIdOf } from '../lib/signupAttribution'
import { loadClaimedCheck, suggestedAppName } from '../lib/claimedCheck'
import { ClaimedCheckCard } from '../components/onboarding/ClaimedCheckCard'
import { IsItLiveCard } from '../components/onboarding/IsItLiveCard'
import { IconBolt } from '../components/icons'
import { PageLoadError } from '../components/PageLoadError'
import { Mascot } from '../components/mascot/Mascot'
import { FIRST_RUN_NAME_PROJECT, onboardingTabGuide } from '../lib/fieldGuide'
import { HelpNote } from '../components/ui/HelpNote'
import { newKeyLabel } from '../lib/keyLabel'

const SetupCopilotPage = lazy(() => import('./SetupCopilotPage').then((m) => ({ default: m.SetupCopilotPage })))

interface ApiKey {
  key: string
  prefix: string
}

const ONBOARDING_TABS: Array<{ id: OnboardingTabId; label: string; description: string }> = [
  {
    id: 'overview',
    label: 'Overview',
    description: 'Setup posture, loop explainer, and what to do next on the active project.',
  },
  {
    id: 'steps',
    label: 'More to connect',
    description: 'Optional tools to connect once the app is set up.',
  },
  {
    id: 'verify',
    label: 'Test it',
    description: 'API key mint, connection probe, and admin test-report submission.',
  },
  {
    id: 'sdk',
    label: 'Install',
    description: 'Install snippet and init copy — bookmark this tab after setup completes.',
  },
  {
    id: 'diagnose',
    label: 'Fix a problem',
    description: 'Something not working? Check that your app checks in, its SDK version, and whether fixes start, with commands to copy.',
  },
]

function isOnboardingTab(value: string | null): value is OnboardingTabId {
  return ONBOARDING_TABS.some((t) => t.id === value)
}

/** `?tab=copilot` was the Diagnose tab's id until 2026-10-27; old links still open it. */
function resolveTabParam(value: string | null): string | null {
  return value === 'copilot' ? 'diagnose' : value
}

/**
 * @internal Exported for tests. What a failed read does to the page (UW-5, 2026-12-06): with nothing
 * loaded yet it is the page (an error with Retry); with data on screen it is one stale-data line.
 */
export function onboardingLoadOutcome(r: { setupError: string | null; hasSetup: boolean; statsError: string | null; hasStats: boolean }):
  | { kind: 'ok' }
  | { kind: 'setup-error' }
  | { kind: 'stats-error' }
  | { kind: 'stale'; error: string } {
  if (r.setupError && !r.hasSetup) return { kind: 'setup-error' }
  if (r.statsError && !r.hasStats) return { kind: 'stats-error' }
  const stale = r.setupError ?? r.statsError
  return stale ? { kind: 'stale', error: stale } : { kind: 'ok' }
}

/**
 * @internal Exported for tests. Where the starting point is asked (ADR 0128): an app whose release
 * flag is on, a new account once the flag reached everyone, an operator during ring 0, or a dev
 * build's preview walk. Wherever it can be asked the coach-mark tour is retired (decision 7), so
 * the walk shows operators what users will see: no "Start tour" beside the question.
 */
export function startingPointGate(g: { appFlag: boolean; everyone: boolean; operator: boolean; preview: boolean }): {
  asks: boolean
  tourRetired: boolean
} {
  const asks = g.appFlag || g.everyone || g.operator || g.preview
  return { asks, tourRetired: asks }
}

export function OnboardingPage() {
  const navigate = useNavigate()
  const toast = useToast()
  const sendTestReport = useSendTestReport()
  const activeProjectId = useActiveProjectId()
  const activation = useActivationStatus(activeProjectId)
  const legacySetup = useSetupStatus(activeProjectId)
  const setup = {
    data: activation.setup,
    loading: activation.loading,
    error: activation.error,
    reload: activation.reload,
    hasAnyProject: activation.hasAnyProject,
    resolved: activation.resolved,
    activeProject: activation.activeProject,
    selectors: activation.selectors,
    isStepIncomplete: activation.isStepIncomplete,
    getStep: activation.getStep,
  }
  const copy = usePageCopy('/onboarding')
  const [searchParams, setSearchParams] = useSearchParams()

  const tabParam = resolveTabParam(searchParams.get('tab'))
  const setupCliMode = isCliSetupMode(searchParams)
  const activeTab: OnboardingTabId = isOnboardingTab(tabParam) ? tabParam : resolveDefaultOnboardingTab(setupCliMode)

  const statsData = activation.stats
  const statsLoading = activation.loading
  const statsError = activation.error
  const reloadStats = activation.reload
  // Required counts and "ready" follow GET /v1/admin/setup (see withSetupRequiredCounts).
  const stats = withSetupRequiredCounts(statsData ?? EMPTY_ONBOARDING_STATS, legacySetup.activeProject)

  // In Quickstart mode the overview tab is hidden and the segmented control
  // shows "Create / Verify / Install" labels. Previously effectiveTab was hard-
  // locked to resolveQuickOnboardingTab(stats), making the segmented tabs
  // clickable but inert. Now an explicit URL param always wins so the user can
  // navigate freely; we only fall back to the computed default when no valid
  // param is present.
  const effectiveTab: OnboardingTabId = activeTab
  const activeTabMeta = ONBOARDING_TABS.find((t) => t.id === effectiveTab) ?? ONBOARDING_TABS[1]

  const reloadAll = useCallback(() => {
    reloadStats()
    setup.reload()
    // The Verify card and the rail read a route this reload used to skip, so a
    // classified test report left them on "waiting" (report 9b7624e6).
    invalidateTimeToFirstDiagnosis()
  }, [reloadStats, setup])

  // The app's own rows once there is one (P1.10); `projects` stays unfiltered (it has no
  // project_id) so a new app still shows up.
  useRealtimeReload([{ table: 'projects' }, 'project_api_keys', 'reports', 'fix_attempts'], reloadAll, { projectId: activeProjectId })

  const setActiveTab = useCallback(
    (id: OnboardingTabId) => {
      const next = nextOnboardingTabParams(searchParams, id, setupCliMode)
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams, setupCliMode],
  )

  const [projectName, setProjectName] = useState('')
  const [madeKey, setMadeKey] = useState<{ key: ApiKey; madeFor: string } | null>(null)
  const [generatingKey, setGeneratingKey] = useState(false)
  const [keyCopied, setKeyCopied] = useState(false)
  const [testStatus, setTestStatus] = useState<'idle' | 'running' | 'pass' | 'fail'>('idle')
  const [testRanAt, setTestRanAt] = useState<string | null>(null)
  const [testReportId, setTestReportId] = useState<string | null>(null)
  // Local "operational" error used by the API key / test-report cards that
  // don't have a hook of their own. Project creation has its own structured
  // error channel via `useCreateProject` below so its surface is
  // intentionally separate (the recovery affordances differ per code).
  const [error, setError] = useState('')
  const [createdProject, setCreatedProject] = useState<CreatedProjectInfo | null>(null)
  const createFormRef = useRef<HTMLDivElement | null>(null)
  // The free check this account signed up from (`/signup?check=<id>`): its
  // findings open the first run, and its address names the app (ADR 0075 §10).
  const { user } = useAuth()
  const signupCheckId = signupCheckIdOf(user)
  useEffect(() => {
    if (!signupCheckId) return
    let alive = true
    void loadClaimedCheck(RESOLVED_API_URL, signupCheckId).then((s) => {
      if (!alive || s.phase !== 'ready') return
      const name = suggestedAppName(s.check.url)
      if (name) setProjectName((current) => current || name)
    })
    return () => {
      alive = false
    }
  }, [signupCheckId])

  useEffect(() => {
    if (!shouldFocusCreateForm(searchParams)) return
    requestAnimationFrame(() => createFormRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
  }, [setupCliMode, searchParams, effectiveTab])

  // Must be called unconditionally on every render — the skeleton/error
  // early-returns below would otherwise produce a different hook count
  // between first (loading) and subsequent (loaded) renders.
  const {
    create: createProjectRaw,
    creating,
    error: createError,
    clearError: clearCreateError,
  } = useCreateProject({
    onCreated: (project) => {
      setProjectName('')
      setCreatedProject(project)
      setup.reload()
      if (setupCliMode) {
        setActiveTab('steps')
        return
      }

    },
  })

  // The steps come from /v1/admin/setup, like the rail, the sidebar and Home.
  // The activation payload marks the SDK step optional, so this page said
  // "You're set up, 3 of 3" under a rail saying 3 of 4 (first-time user
  // test, 2026-10-28). Step checks read the same source, and the page waits
  // for it, so the old count never flashes while it loads.
  const project = legacySetup.activeProject

  // What's the next required step? We use it to highlight the right card.
  const nextRequired = useMemo(
    () => project?.steps.find(s => s.required && !s.complete) ?? null,
    [project],
  )

  // ── First-run path (docs/plan-gtm.md, Workstream B §2b) ──────────────────
  // Two screens instead of the four-tab checklist while the project has no
  // report yet: S1 names the project (the create endpoint mints the key),
  // S2 sends a test report and renders the diagnosis inline. `?view=all`
  // reaches the full checklist so nothing existing is unreachable. Once S2
  // is on screen we hold it for the session — otherwise the setup refetch
  // that follows the first report would swap the diagnosis out from under
  // the user the moment it landed.
  const viewParam = searchParams.get('view')
  // The starting point (ADR 0128): asked once, as step 0, where it applies. That is an app whose
  // release flag is on (Home last read it), or a new account once the flag reached everyone.
  // During ring 0 operators get the first run too, and so does a dev build's preview walk.
  const ent = useEntitlements()
  const goal = useStartingPoint()
  const appStartingPoint = useStartingPointOn(project?.project_id)
  const gate = startingPointGate({
    appFlag: appStartingPoint,
    everyone: setup.data?.starting_point_everyone === true,
    operator: ent.isOperator,
    preview: startingPointPreview(),
  })
  const startingPointHere = gate.asks
  const runGoal = startingPointHere ? goal : null
  // Checking pull requests needs no report: the wizard lets go once GitHub is connected.
  const goalDoneWithoutReport = runGoal === 'pr_check' && project != null && !legacySetup.isStepIncomplete('github_connected')
  // Decided on a resolved setup answer only: while the fetch is pending or
  // failed the page used to read "no project" and latch the first-run
  // screen for the whole session, so a project with dozens of reports kept
  // showing "Step 2 of 2 · See your first diagnosis" (audit 2026-10-20, B5).
  const firstRunEligible =
    !setupCliMode &&
    setup.resolved &&
    !goalDoneWithoutReport &&
    (!setup.hasAnyProject || (project != null && legacySetup.isStepIncomplete('first_report_received')))
  const [firstRunHeld, setFirstRunHeld] = useState(false)
  useEffect(() => {
    if (firstRunEligible && viewParam !== 'all') setFirstRunHeld(true)
  }, [firstRunEligible, viewParam])
  // A link to one tab ("Add the report button" → ?tab=sdk) shows that tab, not the wizard. It needs
  // an app: without one there is only the first step, naming it.
  const tabAsked = isOnboardingTab(tabParam) && setup.hasAnyProject
  const firstRun = viewParam !== 'all' && !tabAsked && (firstRunEligible || firstRunHeld)
  const setView = useCallback(
    (view: 'all' | null) => {
      const next = new URLSearchParams(searchParams)
      if (view) next.set('view', view)
      else next.delete('view')
      setSearchParams(next, { replace: true, preventScrollReset: true })
    },
    [searchParams, setSearchParams],
  )

  // NOTE: We deliberately do NOT auto-redirect when the project is fully set
  // up. An earlier version bounced finished projects to `/`, which made the
  // SDK install snippet (Card 4) unreachable from the sidebar "Setup" link,
  // command palette, or any bookmark — the snippet existed nowhere else in
  // the app, so finished users had no way to look it up again. Instead we
  // render a "Setup complete" hero at the top so the page reads well in
  // both first-run and post-onboarding states.

  async function createProject() {
    setError('')
    // `useCreateProject` already populates `createError` on failure with a
    // structured `{ code, message }` payload, so the page no longer needs
    // a bare boolean "Failed to create project" duplicate — the inline
    // `<ErrorAlert>` below reads that structured channel and renders the
    // actual server message plus context-aware recovery actions.
    await createProjectRaw(projectName)
  }

  // Recovery actions for the project-create error card. Branches on the
  // stable error code from `useCreateProject` so a user who hits e.g.
  // `NO_ORGANIZATION` after signup gets a one-click path into the
  // organization-members screen (which is where the "+ New team" affordance
  // lives) rather than a dead-end danger banner. Keeping the branch table
  // co-located with the consumer keeps each page in control of its own
  // recovery copy without polluting the hook.
  const createErrorActions = (() => {
    if (!createError) return undefined
    switch (createError.code) {
      case 'PLAN_APP_LIMIT':
        return [
          { label: 'See plans', onClick: () => navigate(PLANS_HREF) },
          { label: 'Dismiss', onClick: clearCreateError },
        ]
      case 'NO_ORGANIZATION':
        return [
          {
            label: 'Open team settings',
            onClick: () => navigate('/organization/members'),
          },
          { label: 'Dismiss', onClick: clearCreateError },
        ]
      case 'FORBIDDEN':
        return [
          {
            label: 'Switch team',
            onClick: () => navigate('/organization/members'),
          },
          { label: 'Dismiss', onClick: clearCreateError },
        ]
      case 'NETWORK_ERROR':
        return [
          { label: 'Try again', onClick: () => void createProjectRaw(projectName) },
          { label: 'Dismiss', onClick: clearCreateError },
        ]
      default:
        return [{ label: 'Dismiss', onClick: clearCreateError }]
    }
  })()

  // Helper copy keyed by error code. Falls back to the raw server message
  // when we don't have a hand-tuned explanation. The goal is to translate
  // backend-shaped strings into "what does this mean for me, the user".
  const createErrorTitle = (() => {
    if (!createError) return undefined
    switch (createError.code) {
      case 'PLAN_APP_LIMIT':
        return PLAN_APP_LIMIT_TITLE
      case 'NO_ORGANIZATION':
        return 'No writable team found'
      case 'FORBIDDEN':
        return 'Not allowed in this team'
      case 'INVALID_NAME':
        return 'App name required'
      case 'NETWORK_ERROR':
        return 'Couldn\u2019t reach the server'
      default:
        return 'Couldn\u2019t create project'
    }
  })()

  // A key shown once belongs to the app it was made for: never shown or put in a snippet under another.
  const apiKey = project && madeKey?.madeFor === project.project_id ? madeKey.key : null
  const freshKey = (project && createdProject?.id === project.project_id ? createdProject.apiKey : null) ?? apiKey?.key ?? null

  async function generateKey() {
    if (!project) return
    const madeFor = project.project_id
    setGeneratingKey(true)
    setError('')
    // Named "set-up, 1 Dec", not "default" (R16, 2026-12-01).
    const res = await apiFetch<ApiKey>(`/v1/admin/projects/${madeFor}/keys`, { method: 'POST', body: JSON.stringify({ label: newKeyLabel() }) })
    setGeneratingKey(false)
    if (res.ok && res.data) {
      setMadeKey({ key: res.data, madeFor })
      toast.success('API key generated', 'Copy it now \u2014 it will not be shown again. Then submit a test report below to verify everything works.')
      setup.reload()
    } else {
      const msg = res.error?.message ?? 'Failed to generate API key'
      setError(msg)
      toast.error('Could not generate API key', msg)
    }
  }

  async function submitTestReport() {
    if (!project) return
    setTestStatus('running')
    setError('')
    // Use the admin pipeline-test endpoint so we don't need the user to have
    // copied the key yet — we're already JWT-authenticated as the owner.
    // `test_report_sent` is emitted server-side by the test-report route
    // (dedup per report), so the console does not double-count it here.
    const res = await sendTestReport(project.project_id)
    setTestRanAt(new Date().toISOString())
    setTestStatus(res.ok ? 'pass' : 'fail')
    if (res.ok) {
      setTestReportId(res.reportId)
      setup.reload()
      reloadStats()
    } else {
      setError(res.message)
    }
  }

  // Maps the local 4-state lifecycle to the shared ResultChip tone vocabulary.
  // Co-located with the consumer because the mapping is page-specific (idle is
  // suppressed at the call site so the chip never appears before first run).
  function testTone(status: 'idle' | 'running' | 'pass' | 'fail'): ResultChipTone {
    if (status === 'running') return 'running'
    if (status === 'pass') return 'success'
    if (status === 'fail') return 'error'
    return 'idle'
  }

  function copyToClipboard(text: string, setter: (v: boolean) => void) {
    navigator.clipboard.writeText(text).then(
      () => {
        setter(true)
        setTimeout(() => setter(false), 2000)
      },
      // A blocked clipboard used to fail silently (QA bug 260).
      () => toast.error('Clipboard blocked', 'Select the key and copy it by hand. It is shown above until you leave.'),
    )
  }

  // Render a "Setup complete" hero (instead of bouncing) when there's nothing
  // left for this project to do. Keeps the page useful as a permanent SDK
  // reference for fully onboarded users.
  const setupComplete = Boolean(project?.done && project.complete >= project.total)
  // The rail's "Your app is wired up": the server's four required steps.
  // The tab guide and the footer read this, not setupComplete (which also
  // waits on the optional extras), so the guide no longer said "The rail
  // above shows the next step" under a rail with every step done.
  const wiredUp = Boolean(project && project.required_total > 0 && project.required_complete >= project.required_total)

  usePublishPageContext({
    route: '/onboarding',
    title: tabbedPageTitle('Set up', activeTabMeta.label, activeTabMeta.id === ONBOARDING_TABS[0].id),
    filters: { tab: activeTab, project_id: activeProjectId ?? undefined },
    criticalCount: stats.setupDone ? 0 : stats.requiredTotal - stats.requiredComplete,
  })

  const tabOptions = useMemo(() => {
    const visibleTabs = ONBOARDING_TABS
    return visibleTabs.map((t) => {
      let count: number | undefined
      // No count on the extras tab: the rail above is the one place that
      // says how far setup is.
      if (t.id === 'verify') {
        count = stats.hasApiKey && stats.reportCount === 0 ? 1 : undefined
      }
      return {
        id: t.id,
        label: copy?.tabLabels?.[t.id] ?? t.label,
        count,
      }
    })
  }, [copy?.tabLabels, stats])

  if (setup.loading || legacySetup.loading || (statsLoading && !statsData)) return <OnboardingSkeleton />
  // UW-5 (user walk, 2026-12-06): a background refresh that failed replaced the loaded page (the
  // sample diagnosis and the install card) with "The server took too long to answer". With data
  // on screen, a failed refresh is one line with Retry; the page stays.
  const load = onboardingLoadOutcome({ setupError: setup.error, hasSetup: setup.data != null, statsError, hasStats: statsData != null })
  const refreshFailed = load.kind === 'stale' ? load.error : null
  if (load.kind === 'setup-error' && setup.error) {
    const isNetwork =
      setup.error.includes('Failed to fetch') ||
      setup.error.includes('NETWORK_ERROR') ||
      setup.error.includes('NetworkError')
    return (
      <ErrorAlert
        title={isNetwork ? 'Cannot reach the Mushi Mushi backend' : undefined}
        message={setup.error}
        onRetry={reloadAll}
        actions={
          isNetwork
            ? [{ label: 'Reset to Mushi Mushi Cloud', onClick: () => clearStoredInstanceConfig() }]
            : undefined
        }
      >
        {isNetwork && (
          <p className="text-xs text-danger/80 mt-2">
            A saved self-hosted URL may be wrong. Resetting clears local overrides and reloads
            against Mushi Mushi Cloud.
          </p>
        )}
      </ErrorAlert>
    )
  }
  if (load.kind === 'stats-error' && statsError) return <PageLoadError error={statsError} resource="setup stats" onRetry={reloadAll} />

  // Shared by the Steps tab and first-run S1 — one form, two homes.
  const createProjectForm = (
    <Card className="p-5 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-fg">
          {setupCliMode && setup.hasAnyProject
            ? 'Add another app'
            : setupCliMode
              ? 'Add your app'
              : 'Add your first app'}
        </h3>
        <ContainedBlock tone="muted" className="mt-2">
          <HelpNote>
            Each app keeps its own bug reports, key and fixes (the sidebar lists them under Apps). Use your app's name.
          </HelpNote>
        </ContainedBlock>
      </div>
      <div className="flex gap-2">
        <div className="flex-1">
          <Input
            label="App name"
            helpId="onboarding.project_name"
            placeholder="e.g. My SaaS App"
            value={projectName}
            onChange={(e) => {
              setProjectName(e.target.value)
              if (createError) clearCreateError()
            }}
            // Same guard as the Create button: a second Enter while the
            // first POST is in flight created a duplicate project (QA bug 137).
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !creating && projectName.trim()) void createProject()
            }}
            autoFocus
            aria-invalid={createError ? true : undefined}
            aria-describedby={createError ? 'onboarding-create-error' : undefined}
          />
        </div>
        <Btn kind="save" glyph="plus"
          onClick={createProject}
          loading={creating}
          disabled={creating || !projectName.trim()}
          title={!projectName.trim() ? 'Enter a project name to continue' : undefined}
        >
          Create
        </Btn>
      </div>
      {createError && (
        <div id="onboarding-create-error">
          <ErrorAlert
            title={createErrorTitle}
            message={createError.message}
            code={createError.code}
            actions={createErrorActions}
          />
        </div>
      )}
    </Card>
  )

  // First-run wizard: S1 (name the project) → S2 (see your first diagnosis).
  // The key is auto-minted by the create endpoint, so there is no key step.
  // Its count is the rail's four steps, the same as the sidebar and Home: it
  // said "Step 1 of 2" / "Step 2 of 2" beside a sidebar counting 4 (feedback 2026-11-22).
  const firstRunRail = buildSetupRail({ project: project ?? null, ttfd: null })
  const firstRunProgress = { done: firstRunRail.doneCount, total: firstRunRail.steps.length }
  const askGoal = startingPointHere && !goal
  const firstRunWizard = askGoal ? (
    <div className="space-y-4" data-testid="onboarding-first-run">
      <StartingPointPicker
        initial={suggestStartingPoint(user?.user_metadata as Record<string, unknown> | undefined)}
        onChoose={(g) => setStartingPoint(g, 'first_run', g === suggestStartingPoint(user?.user_metadata as Record<string, unknown> | undefined)).then(() => undefined)}
      />
    </div>
  ) : (
    <div className="space-y-4" data-testid="onboarding-first-run">
      {signupCheckId ? (
        <ClaimedCheckCard checkId={signupCheckId} apiBase={RESOLVED_API_URL} projectId={project?.project_id} />
      ) : null}
      {!project ? (
        <div className="space-y-4">
          <div>
            <p className="text-3xs font-semibold text-fg-secondary" data-testid="onboarding-first-run-progress">
              {setupProgressLabel(firstRunProgress)}
            </p>
            <h2 className="mt-0.5 text-base font-semibold text-fg">Name your app</h2>
          </div>
          {/* The field guide says what this step does: the name is the only
              input, and the report key is made for you. */}
          {!createdProject && (
            <Mascot {...FIRST_RUN_NAME_PROJECT} size="md" data-testid="onboarding-first-run-guide" />
          )}
          {createdProject ? (
            <Card className="p-4 border-ok/30 bg-ok/5">
              <p className="text-sm font-medium text-fg">
                <span>{createdProject.name}</span> is ready
              </p>
              <p className="mt-0.5 text-xs text-fg-muted">Preparing your first diagnosis…</p>
            </Card>
          ) : (
            <div ref={createFormRef}>{createProjectForm}</div>
          )}
        </div>
      ) : runGoal === 'pr_check' || runGoal === 'self_host' ? (
        <GoalFirstStep goal={runGoal} projectName={project.project_name} setupProgress={firstRunProgress} />
      ) : (
        <FirstDiagnosisScreen
          tourRetired={gate.tourRetired}
          projectId={project.project_id}
          projectName={project.project_name}
          projectSlug={project.project_slug}
          apiKey={freshKey}
          onDiagnosed={reloadAll}
          setupProgress={firstRunProgress}
          hasRealReport={project.steps.some((s) => s.id === 'first_report_received' && s.complete)}
        />
      )}
      {project ? <IsItLiveCard projectId={project.project_id} quietUntilSeen /> : null}
      <p className="text-xs text-fg-faint">
        Prefer the full checklist (keys, integrations, every optional step)?{' '}
        <Btn
          variant="ghost"
          size="sm"
          onClick={() => setView('all')}
          className="inline border-0 bg-transparent shadow-none px-0 py-0 text-2xs text-accent-foreground hover:text-accent underline underline-offset-2"
        >
          Show all steps
        </Btn>
      </p>
    </div>
  )

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-onboarding">
      <PageHeaderBar
        title={copy?.title ?? 'Set up'}
        icon={<IconBolt />}
        projectScope={stats.projectName ?? undefined}
        description={copy?.description ?? 'Add an app, make a key, install the SDK, and watch your first bug get a plain-English read — target: under 2 minutes.'}
        helpTitle={copy?.help?.title ?? 'About this wizard'}
        helpWhatIsIt={copy?.help?.whatIsIt ?? 'A guided checklist that creates your first project, generates an API key, sends a test report, and shows the SDK snippet. Progress saves across devices.'}
        helpUseCases={copy?.help?.useCases ?? [
          'Create the project that will receive bug reports from your app',
          'Generate and copy the API key that authenticates SDK requests',
          'Confirm reports arrive before shipping any code',
        ]}
        helpHowToUse={copy?.help?.howToUse ?? 'Complete the required steps in order. The API key is only shown once — copy it before continuing. You can rerun the test report any time from Settings.'}
      />

      {refreshFailed ? (
        <p className="text-xs text-warn-foreground" role="status" data-testid="onboarding-refresh-failed">
          Couldn&apos;t refresh this page just now; what you see is from a moment ago.{' '}
          <Btn kind="bring" glyph="refresh" size="sm" variant="linkAccent" onClick={reloadAll}>
            Try again
          </Btn>
        </p>
      ) : null}
      {firstRun ? firstRunWizard : (
      <>
      {firstRunEligible && (
        <p className="text-xs text-fg-faint">
          <Btn
            variant="ghost"
            size="sm"
            onClick={() => setView(null)}
            className="inline border-0 bg-transparent shadow-none px-0 py-0 text-2xs text-accent-foreground hover:text-accent underline underline-offset-2"
          >
            ← Back to the quick start
          </Btn>
        </p>
      )}

      {/* The four steps to a wired-up app, with the next one's button (Set up page intent). */}
      <PagePosture
        slots={[
          {
            id: 'setup-rail',
            priority: POSTURE_PRIORITY.status,
            show: stats.hasAnyProject,
            children: (
              <SetupProgressRail
                project={project}
                apiKey={freshKey}
                onTab={setActiveTab}
                onMintKey={() => void generateKey()}
                minting={generatingKey}
                onSendTest={() => void submitTestReport()}
                testing={testStatus === 'running'}
                compact={effectiveTab !== 'overview'}
              />
            ),
          },
        ]}
      />

      {/* Configuration that is missing or broken, before a button fails (console ops plan P1). */}
      {stats.hasAnyProject ? <SetupGapsSection projectId={activeProjectId ?? stats.projectId ?? null} /> : null}

      {/* CLI-waiting callout when wizard was opened from the terminal */}
      {setupCliMode && !stats.setupDone && (
        <Card  className="flex items-start gap-3 px-4 py-3">
          <span className="mt-0.5 text-brand text-sm" aria-hidden="true">⏳</span>
          <div>
            <p className="text-sm font-medium text-fg">Your terminal is waiting</p>
            <p className="mt-0.5 text-xs text-fg-muted">
              Complete the steps below, then switch back to your terminal — setup
              continues automatically once you approve.
            </p>
          </div>
        </Card>
      )}

      <SegmentedControl appearance="tabs"
        value={effectiveTab}
        onChange={setActiveTab}
        options={tabOptions}
        ariaLabel="Setup sections"
        size="sm"
        // Its own width, like the tabs on To-do and Settings, not a full-width bordered strip.
        className="self-start"
      />

      {/* One field-guide line for the open tab: what this step is for. On a wired-up Overview the
          rail's heading already says "Your app is wired up" (round-3 review, 2026-11-19). */}
      {effectiveTab === 'overview' && wiredUp ? null : (
        <Mascot
          {...onboardingTabGuide(effectiveTab, { hasProject: stats.hasAnyProject, complete: wiredUp })}
          size="sm"
          data-testid="onboarding-tab-guide"
        />
      )}

      {effectiveTab === 'overview' && (
        <>
      {!stats.hasAnyProject ? (
        <CliSetupGuide projectId={stats.projectId} className="mb-4" />
      ) : null}

      {/* An "all steps done" card used to sit here, between the rail ("Your
          app is wired up") and the steps strip below: the third progress
          block on the page, under setup gaps saying no fix would start
          (2026-10-28). The rail and the gaps say it once. */}
      {setupComplete && <MigrationsInProgressCard />}

      {/* The "How a bug gets fixed … You are here" stage strip sat here: a
          fourth progress tracker under the rail, setup gaps and the tabs
          (integrator's new-user walk, 2026-10-28). The rail says it once. */}
        </>
      )}

      {effectiveTab === 'steps' && (
        <>
      {setupCliMode && (
        <HelpBanner tone="info" title="Setting up from the CLI?" data-testid="onboarding-cli-setup-banner">
          <p className="text-xs text-fg-muted">
            {setup.hasAnyProject
              ? 'Create a new project below, then copy the Project ID and CLI commands from the success panel.'
              : 'Name your app below, then copy the Project ID and CLI commands from the success panel.'}{' '}
            Return to your terminal to paste credentials into <code>npx mushi-mushi</code>.
          </p>
        </HelpBanner>
      )}

      {createdProject && (
        <ProjectCreatedSuccessPanel
          project={createdProject}
          fromCliSetup={setupCliMode}
          onDismiss={() => setCreatedProject(null)}
        />
      )}

      {project && (
        <SetupChecklist
          project={project}
          mode="wizard"
          extrasOnly
          adminEndpointHost={setup.data?.admin_endpoint_host ?? null}
        />
      )}

      {shouldShowOnboardingCreateForm(setupCliMode, setup.hasAnyProject, Boolean(createdProject)) && (
        <div id="onboarding-create-form" ref={createFormRef}>
          {createProjectForm}
        </div>
      )}
        </>
      )}

      {effectiveTab === 'verify' && (
        <>
      {project && <IsItLiveCard projectId={project.project_id} />}
      {project && <TimeToFirstDiagnosisCard hasApiKey={stats.hasApiKey} onOpenSdk={() => setActiveTab('sdk')} />}

      {project && nextRequired?.id === 'api_key_generated' && (
        <Card className="p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-fg">{SETUP_STEP_NAMES.api_key_generated}</h3>
            <ContainedBlock tone="warn" className="mt-2">
              {/* Text walls round 3 regression: a secret shown once; the warning stays on screen as one line. */}
              <HelpNote lead={<>The full key is shown <strong>only once</strong>, so copy it before you leave this page.</>} className="text-xs text-fg-secondary" label="About this key">Your app sends bug reports with this key. It can only send reports.</HelpNote>
            </ContainedBlock>
          </div>
          {!apiKey ? (
            <>
              <div className="inline-flex items-center gap-1">
                <Btn kind="save" glyph="key" onClick={generateKey} loading={generatingKey} disabled={generatingKey}>
                  Make the key
                </Btn>
                <ConfigHelp helpId="onboarding.first_key_label" />
              </div>
              {error && <p className="text-xs text-danger">{error}</p>}
            </>
          ) : (
            <KeyReveal apiKey={apiKey} copied={keyCopied} onCopy={() => copyToClipboard(apiKey.key, setKeyCopied)} />
          )}
        </Card>
      )}

      {project && !legacySetup.isStepIncomplete('api_key_generated') && legacySetup.isStepIncomplete('first_report_received') && (
        <Card className="p-5 space-y-4">
          <div>
            <h3 className="text-sm font-semibold text-fg">{SETUP_STEP_NAMES.first_report_received}</h3>
            <ContainedBlock tone="muted" className="mt-2">
              <p className="text-xs text-fg-muted">
                Check that Mushi Mushi is reachable, then send a test report and watch it get a plain-English read.
              </p>
            </ContainedBlock>
          </div>
          <BackendDiagnostics />
          <div className="border-t border-edge-subtle pt-3">
            <ContainedBlock tone="muted" className="mb-2">
              <p className="text-xs text-fg-muted">Send a test report:</p>
            </ContainedBlock>
            <div className="flex items-center gap-3 flex-wrap">
              <Btn kind="run" glyph="plane"
                onClick={submitTestReport}
                loading={testStatus === 'running'}
                disabled={testStatus === 'running'}
                variant={testStatus === 'pass' ? 'ghost' : 'primary'}
              >
                {testStatus === 'pass' ? 'Send another' : 'Send a test report'}
              </Btn>
              {testStatus !== 'idle' && (
                <ResultChip
                  tone={testTone(testStatus)}
                  at={testStatus === 'pass' || testStatus === 'fail' ? testRanAt : null}
                >
                  {testStatus === 'running' && 'Sending the test report…'}
                  {testStatus === 'pass' && 'Mushi Mushi got it. It is on the Bugs page.'}
                  {testStatus === 'fail' && (error || 'Submission failed')}
                </ResultChip>
              )}
            </div>
          </div>
        </Card>
      )}

      {project && legacySetup.isStepIncomplete('api_key_generated') && (
        <Card className="p-4 border border-edge-subtle">
          <p className="text-xs text-fg-muted">Make an app key first: it is the second step at the top of this page.</p>
        </Card>
      )}

      {/* A test bug already arrived: the card above says so, this one only
          offers another test, so the tab is never empty for a returning user. */}
      {project && !legacySetup.isStepIncomplete('api_key_generated') && !legacySetup.isStepIncomplete('first_report_received') && testStatus !== 'pass' && (
        <Card className="p-5 space-y-4 border border-ok/20 bg-ok/5">
          <h3 className="text-sm font-semibold text-fg">Send another test report</h3>
          <BackendDiagnostics />
          <div className="border-t border-edge-subtle pt-3 flex items-center gap-3 flex-wrap">
            <Btn kind="run" glyph="plane"
              size="sm"
              onClick={submitTestReport}
              loading={testStatus === 'running'}
              disabled={testStatus === 'running'}
            >
              {testStatus === 'running' ? 'Submitting…' : 'Send another test'}
            </Btn>
            {testStatus === 'fail' && (
              <ResultChip tone="error" at={testRanAt}>{error || 'Submission failed'}</ResultChip>
            )}
            <Link to="/reports" className="text-xs text-fg-muted underline hover:no-underline">
              View your reports →
            </Link>
          </div>
        </Card>
      )}

      {/* Follow the test bug from report to fix once it has gone through.
          Available once the pipeline is verified (test report passes). */}
      {project && testStatus === 'pass' && (
        <Card className="p-5 space-y-3 border border-ok/30 bg-ok/4">
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-semibold text-fg">Follow your test bug to a fix</span>
              <span className="inline-flex items-center gap-1 text-2xs font-medium text-ok">
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-ok" />
                working
              </span>
            </div>
            <HelpNote className="mt-1">
              Mushi Mushi is working on your test bug. Follow it from report to diagnosis
              to fix to see what happens to a real user's bug.
            </HelpNote>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {/* /reports reads no `filter` param, so ?filter=test showed every
                report (QA bug 263). Open the test report itself. */}
            <Btn kind="open"
              to={testReportId ? testReportHref(testReportId, project.project_id) : `/reports?project=${project.project_id}`}
              size="sm"
              variant="primary"
            >
              Follow the test bug →
            </Btn>
            {/* /judge is staff only (OperatorRoute). */}
            {ent.isOperator ? (
              <Link to="/judge" className="text-xs text-fg-muted underline hover:no-underline">
                See judge scores
              </Link>
            ) : null}
            <Link to="/lessons" className="text-xs text-fg-muted underline hover:no-underline">
              See lesson library
            </Link>
          </div>
          <div className="grid grid-cols-5 gap-1 pt-1">
            {[
              { stage: 'Capture', desc: 'screenshot + logs', done: true },
              { stage: 'Classify', desc: 'Plain-English read', done: testStatus === 'pass' },
              { stage: 'Fix', desc: 'draft PR', done: false },
              { stage: 'Verify', desc: 'QA stories', done: false },
              { stage: 'Remember', desc: 'lesson library', done: false },
            ].map(({ stage, desc, done }) => (
              <div
                key={stage}
                className={`px-2 py-1.5 rounded-sm text-center text-2xs space-y-0.5 ${done ? 'bg-ok-muted/50 border border-ok/25' : 'bg-surface-raised border border-edge-subtle'}`}
              >
                <div className={`font-semibold ${done ? 'text-ok-foreground' : 'text-fg-muted'}`}>{stage}</div>
                <div className="text-fg-faint">{desc}</div>
              </div>
            ))}
          </div>
        </Card>
      )}
        </>
      )}

      {effectiveTab === 'diagnose' && (
        <Suspense fallback={<Loading text="Loading…" />}>
          <SetupCopilotPage embedded />
        </Suspense>
      )}

      {effectiveTab === 'sdk' && (
        <>
      {!project ? (
        <Card className="p-4 border border-info/30 bg-info/5">
          <p className="text-xs text-fg-muted">Add your app on the Steps tab first: the install snippet needs an app to bind to.</p>
          <Btn kind="open" size="sm" variant="ghost" className="mt-2" onClick={() => setActiveTab('steps')}>Go to Steps</Btn>
        </Card>
      ) : (
        <div className="space-y-3">
          {/* One press (owner's walk, 2026-12-01): the key panel inside
              SdkInstallCard makes the key and fills it into the code in place.
              A separate "Mint your API key / Generate API key" card sat above
              it, a second button for the same thing, and the code below read
              YOUR_SDK_KEY until a key was made; now the code waits for the key
              (codeAfterKey), and making one reloads the steps (onKeyMade). */}
          {/* A "Go to Dashboard" button sat here over the footer's "Skip setup —
              go to dashboard": one way out, at the foot. */}
          {/* The backend-reachable check only helps before the app has checked in. Once Setup gaps
              says "All 6 checks pass", "Not checked yet · Run check" under it was a contradiction
              (round-3 review, 2026-11-19). */}
          <SdkInstallCard
            key={project.project_id}
            projectId={project.project_id}
            projectSlug={project.project_slug}
            apiKey={freshKey ?? undefined}
            showConnectionStatus={!wiredUp}
            codeAfterKey
            onKeyMade={() => setup.reload()}
          />
        </div>
      )}
        </>
      )}
      </>
      )}

      {/* Where reports go: endpoint and host provenance, at the foot. Fix a
          problem carries its own readout (endpoints, project ref, signals):
          two "Developer details" bars stacked there. */}
      {!firstRun && effectiveTab !== 'diagnose' ? (
        <OnboardingSetupReadout stats={stats} />
      ) : null}

      {/* With no app, Home sends the person straight back here, so neither way out is offered. */}
      {setup.hasAnyProject ? (
      <p className="text-center flex items-center justify-center gap-3" data-testid="onboarding-footer">
      <Btn
        variant="ghost"
        size="sm"
        onClick={() => navigate('/dashboard')}
        className="border-0 bg-transparent shadow-none hover:bg-transparent px-0 py-0 text-2xs text-fg-faint hover:text-fg-muted"
      >
        {wiredUp ? 'Go to Home' : 'Skip setup — go to Home'}
      </Btn>
      {/* The tour is retired where the starting point applies (ADR 0128 decision 7). */}
      {!gate.tourRetired && (
        <>
          <span className="text-2xs text-fg-faint" aria-hidden="true">·</span>
          <Btn
            variant="ghost"
            size="sm"
            onClick={() => {
              restartFirstRunTour()
              navigate('/dashboard')
            }}
            className="border-0 bg-transparent shadow-none hover:bg-transparent px-0 py-0 text-2xs text-fg-faint hover:text-fg-muted"
          >
            {tourFooterLabel()}
          </Btn>
        </>
      )}
      </p>
      ) : null}
    </div>
  )
}

function KeyReveal({ apiKey, copied, onCopy }: { apiKey: ApiKey; copied: boolean; onCopy: () => void }) {
  return (
    <div className="space-y-3">
      <Card  className="px-3 py-2">
        <div className="flex items-center justify-between mb-1">
          <span className="text-2xs text-fg-secondary font-semibold">Your API Key</span>
          <CopyButton
            onCopy={onCopy}
            copied={copied}
            label="Copy API key to clipboard"
            copiedLabel="API key copied"
          />
        </div>
        <code className="text-sm font-mono text-ok wrap-anywhere select-all">{apiKey.key}</code>
      </Card>
      <HelpBanner tone="warn" className="rounded-sm">
        <p className="text-xs text-warn-foreground">
          Save this key securely. It will not be shown again after you leave this page.
        </p>
      </HelpBanner>
    </div>
  )
}
