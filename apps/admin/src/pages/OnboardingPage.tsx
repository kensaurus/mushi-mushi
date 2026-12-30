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

import { Suspense, lazy, useCallback, useEffect, useRef, useState } from 'react'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useLocation, useNavigate, useNavigationType, useSearchParams } from 'react-router-dom'
import { apiFetch } from '../lib/supabase'
import { useSendTestReport } from '../lib/useSendTestReport'
import { invalidateTimeToFirstDiagnosis } from '../lib/useTimeToFirstDiagnosis'
import { buildSetupRail, type SetupRailStepId } from '../lib/setupRail'
import { SetupCount, setupProgressOf } from '../components/onboarding/SetupCount'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Btn, Card, CopyButton, ErrorAlert, HelpBanner, Input, Loading, PanelGroup, Section } from '../components/ui'
import { SetupProgressRail } from '../components/onboarding/SetupProgressRail'
import { ONE_PROMPT_ID } from '../components/onboarding/SetupStepBodies'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { OnboardingSetupReadout } from '../components/onboarding/OnboardingSetupReadout'
import { SetupGapsSection } from '../components/onboarding/SetupGapsSection'
import { EMPTY_ONBOARDING_STATS, ONBOARDING_TAB_IDS, type OnboardingTabId } from '../components/onboarding/types'
import { usePublishPageContext } from '../lib/pageContext'
import { useScrollToHash } from '../lib/useScrollToHash'
import { useRealtimeReload } from '../lib/realtime'
import { OnboardingSkeleton } from '../components/skeletons/OnboardingSkeleton'
import { SetupChecklist, optionalLabel } from '../components/SetupChecklist'
import { useSetupStatus } from '../lib/useSetupStatus'
import { withSetupRequiredCounts } from '../lib/setupProgress'
import { useActivationStatus } from '../lib/useActivationStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useToast } from '../lib/toast'
import { PLAN_APP_LIMIT_TITLE, PLANS_HREF, useCreateProject } from '../lib/useCreateProject'
import { usePageCopy } from '../lib/copy'
import { restartFirstRunTour, tourFooterLabel } from '../components/FirstRunTour'
import { FirstDiagnosisScreen } from '../components/onboarding/FirstDiagnosisScreen'
import { MigrationsInProgressCard } from '../components/migrations/MigrationsInProgressCard'
import {
  ProjectCreatedSuccessPanel,
  type CreatedProjectInfo,
} from '../components/ProjectCreatedSuccessPanel'
import { CodeInline } from '../components/CodePanel'
import {
  isCliSetupMode,
  shouldFocusCreateForm,
  shouldShowOnboardingCreateForm,
} from '../lib/onboardingCliSetup'
import { clearStoredInstanceConfig, RESOLVED_API_URL } from '../lib/env'
import { useAuth } from '../lib/auth'
import { useEntitlements } from '../lib/useEntitlements'
import { rememberStartingPointFlag, setStartingPoint, startingPointPreview, suggestStartingPoint, useStartingPoint, useStartingPointOn } from '../lib/startingPoint'
import { StartingPointPicker } from '../components/onboarding/StartingPointPicker'
import { GoalFirstStep } from '../components/onboarding/GoalFirstStep'
import { signupCheckIdOf } from '../lib/signupAttribution'
import { loadClaimedCheck, suggestedAppName } from '../lib/claimedCheck'
import { ClaimedCheckCard } from '../components/onboarding/ClaimedCheckCard'
import { IsItLiveCard } from '../components/onboarding/IsItLiveCard'
import { IconClock } from '../components/icons'
import { PageLoadError } from '../components/PageLoadError'
import { Mascot } from '../components/mascot/Mascot'
import { FIRST_RUN_NAME_PROJECT, SETUP_GUIDE } from '../lib/fieldGuide'
import { HelpNote } from '../components/ui/HelpNote'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { LINK_ACCENT } from '../lib/chipTone'
import { cliCommand } from '../lib/cliSetupCommands'
import { newKeyLabel } from '../lib/keyLabel'

const SetupCopilotPage = lazy(() => import('./SetupCopilotPage').then((m) => ({ default: m.SetupCopilotPage })))

interface ApiKey {
  key: string
  prefix: string
}

/** The names of the page's old tabs (until 2026-12-24). Links from the server, the docs and other pages still use them. */
function isOnboardingTab(value: string | null): value is OnboardingTabId {
  return (ONBOARDING_TAB_IDS as readonly (string | null)[]).includes(value)
}

/** `?tab=copilot` was the Diagnose tab's id until 2026-10-27; old links still open it. */
function resolveTabParam(value: string | null): string | null {
  return value === 'copilot' ? 'diagnose' : value
}

/** Room below: optional tools to connect, and what to check when something is not working. */
const MORE_ID = 'more-to-connect'
const PROBLEM_ID = 'fix-a-problem'
/** What each link scrolls to; the other steps are at the top already. */
const SECTION_OF_TAB: Record<string, string> = { diagnose: PROBLEM_ID, steps: MORE_ID, prompt: ONE_PROMPT_ID }

/**
 * @internal Exported for tests. The step an old tab link means. `verify` was two steps in one tab:
 * the server's checklist sends both "Make an app key" and "Send a test report" there.
 */
export function stepForTab(tab: string | null, at: { cli: boolean; hasApp: boolean; hasKey: boolean }): SetupRailStepId | null {
  // Every other step only says it needs an app.
  if (!at.hasApp) return 'project'
  if (tab === 'sdk' || tab === 'prompt') return 'sdk'
  if (tab === 'verify') return at.hasKey ? 'report' : 'key'
  if (at.cli && (tab === null || tab === 'steps')) return 'project'
  return null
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

interface AppWork {
  apiKey: ApiKey | null
  generatingKey: boolean
  keyError: string | null
  testStatus: 'idle' | 'running' | 'pass' | 'fail'
  testRanAt: string | null
  testReportId: string | null
  testError: string | null
}

const NO_WORK: AppWork = { apiKey: null, generatingKey: false, keyError: null, testStatus: 'idle', testRanAt: null, testReportId: null, testError: null }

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

  const statsData = activation.stats
  const statsLoading = activation.loading
  const statsError = activation.error
  const reloadStats = activation.reload
  // Required counts and "ready" follow GET /v1/admin/setup (see withSetupRequiredCounts).
  const stats = withSetupRequiredCounts(statsData ?? EMPTY_ONBOARDING_STATS, legacySetup.activeProject)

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

  const [projectName, setProjectName] = useState('')
  // What was done here for each app: its new key, its test report and both errors. Kept per app, so
  // another app picked in the sidebar never shows them, and picking this one again does.
  const [workByApp, setWorkByApp] = useState<Record<string, AppWork>>({})
  const noteWork = useCallback((projectId: string, patch: Partial<AppWork>) => {
    setWorkByApp((all) => ({ ...all, [projectId]: { ...(all[projectId] ?? NO_WORK), ...patch } }))
  }, [])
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
  }, [setupCliMode, searchParams])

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
    },
  })

  // The steps come from /v1/admin/setup, like the rail, the sidebar and Home.
  // The activation payload marks the SDK step optional, so this page said
  // "You're set up, 3 of 3" under a rail saying 3 of 4 (first-time user
  // test, 2026-10-28). Step checks read the same source, and the page waits
  // for it, so the old count never flashes while it loads.
  const project = legacySetup.activeProject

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
  // The answer goes with the app this run just made, before Home has read it once: without this the
  // install card opened on the web script tag for someone who had picked "mobile app" (walk, 2026-12-24).
  const madeProjectId = createdProject?.id ?? null
  useEffect(() => {
    if (madeProjectId && runGoal) rememberStartingPointFlag(madeProjectId, true)
  }, [madeProjectId, runGoal])
  // Checking pull requests needs no report: the wizard lets go once GitHub is connected.
  const goalDoneWithoutReport = runGoal === 'pr_check' && project != null && !legacySetup.isStepIncomplete('github_connected')
  // Decided on a resolved setup answer only: while the fetch is pending or
  // failed the page used to read "no project" and latch the first-run
  // screen for the whole session, so a project with dozens of reports kept
  // showing "Step 2 of 2 · See your first diagnosis" (audit 2026-10-20, B5).
  const firstRunEligible =
    !setupCliMode &&
    setup.resolved &&
    // The quick start sends a test report: a viewer reads the steps instead.
    ent.canEditProject &&
    !goalDoneWithoutReport &&
    (!setup.hasAnyProject || (project != null && legacySetup.isStepIncomplete('first_report_received')))
  // Held for that app only. '' is the account's first app, not made yet: the hold goes on to it.
  const appId = project?.project_id ?? ''
  const [heldFor, setHeldFor] = useState<string | null>(null)
  const firstRunHeld = heldFor === appId || heldFor === ''
  useEffect(() => {
    if (viewParam !== 'all' && (firstRunEligible || firstRunHeld)) setHeldFor(appId)
  }, [firstRunEligible, firstRunHeld, viewParam, appId])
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
  const { apiKey, generatingKey, keyError, testStatus, testRanAt, testReportId, testError } = (project && workByApp[project.project_id]) ?? NO_WORK
  const freshKey = (project && createdProject?.id === project.project_id ? createdProject.apiKey : null) ?? apiKey?.key ?? null

  async function generateKey() {
    if (!project) return
    const madeFor = project.project_id
    noteWork(madeFor, { generatingKey: true, keyError: null })
    // Named "set-up, 1 Dec", not "default" (R16, 2026-12-01).
    const res = await apiFetch<ApiKey>(`/v1/admin/projects/${madeFor}/keys`, { method: 'POST', body: JSON.stringify({ label: newKeyLabel() }) })
    if (res.ok && res.data) {
      noteWork(madeFor, { generatingKey: false, apiKey: res.data })
      toast.success('API key generated', 'It is filled into the code for your app. Copy it now: it is not shown again.')
      setup.reload()
    } else {
      const msg = res.error?.message ?? 'Failed to generate API key'
      noteWork(madeFor, { generatingKey: false, keyError: msg })
      toast.error('Could not generate API key', msg)
    }
  }

  async function submitTestReport() {
    if (!project) return
    const sentFor = project.project_id
    noteWork(sentFor, { testStatus: 'running', testError: null })
    // Use the admin pipeline-test endpoint so we don't need the user to have
    // copied the key yet — we're already JWT-authenticated as the owner.
    // `test_report_sent` is emitted server-side by the test-report route
    // (dedup per report), so the console does not double-count it here.
    const res = await sendTestReport(sentFor)
    const testRanAt = new Date().toISOString()
    if (res.ok) {
      noteWork(sentFor, { testRanAt, testStatus: 'pass', testReportId: res.reportId })
      setup.reload()
      reloadStats()
    } else {
      noteWork(sentFor, { testRanAt, testStatus: 'fail', testError: res.message })
    }
  }

  // Render a "Setup complete" hero (instead of bouncing) when there's nothing
  // left for this project to do. Keeps the page useful as a permanent SDK
  // reference for fully onboarded users.
  const setupComplete = Boolean(project?.done && project.complete >= project.total)
  // The rail's "Your app is wired up": the server's four required steps.
  // The guide and the footer read this, not setupComplete (which also waits
  // on the optional extras).
  const wiredUp = Boolean(project && project.required_total > 0 && project.required_complete >= project.required_total)

  usePublishPageContext({
    route: '/onboarding',
    title: 'Set up',
    filters: { tab: tabParam ?? undefined, project_id: activeProjectId ?? undefined },
    criticalCount: stats.setupDone ? 0 : stats.requiredTotal - stats.requiredComplete,
  })

  // Where a link lands: one of the four steps, or one of the two sections under them.
  const location = useLocation()
  // A link asks for its step once per visit. The page's own rewrites of the address (a hash, the new
  // app's id) are replaces: they must not close the step the person has open.
  const navigationType = useNavigationType()
  const [visit, setVisit] = useState(location.key)
  if (navigationType !== 'REPLACE' && visit !== location.key) setVisit(location.key)
  const ready = !setup.loading && !legacySetup.loading && !(statsLoading && !statsData)
  const [problemOpen, setProblemOpen] = useState(false)
  useEffect(() => {
    if (!ready) return
    if (tabParam === 'diagnose') setProblemOpen(true)
    const section = tabParam === null || (tabParam === 'steps' && setupCliMode) ? undefined : SECTION_OF_TAB[tabParam]
    // The hash does the scrolling: useScrollToHash stays with the section while the parts above it load.
    if (section && !location.hash) navigate({ search: location.search, hash: section }, { replace: true })
  }, [ready, tabParam, setupCliMode, location.hash, location.search, navigate])
  useScrollToHash(ready)
  const openProblem = () => {
    setProblemOpen(true)
    navigate({ search: location.search, hash: PROBLEM_ID }, { replace: true })
  }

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
          <p className="mt-2 text-xs">
            A saved self-hosted URL may be wrong. Resetting clears local overrides and reloads
            against Mushi Mushi Cloud.
          </p>
        )}
      </ErrorAlert>
    )
  }
  if (load.kind === 'stats-error' && statsError) return <PageLoadError error={statsError} resource="setup stats" onRetry={reloadAll} />

  // Shared by step 1 and first-run S1 — one form, two homes.
  const createProjectForm = (
    <div className="space-y-3">
      <HelpNote
        lead={
          <h3 className="text-sm font-semibold text-fg">
            {setupCliMode && setup.hasAnyProject ? 'Add another app' : setupCliMode ? 'Add your app' : 'Add your first app'}
          </h3>
        }
      >
        Each app keeps its own bug reports, key and fixes (the sidebar lists them under Apps). Use your app's name.
      </HelpNote>
      <div className="flex max-w-xl items-end gap-2">
        <div className="min-w-0 flex-1">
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
    </div>
  )

  // Step 1's content while there is something to do in it: the name, or, for someone who came from
  // the terminal, what to paste there. Without a terminal the page goes on to the next step, with the
  // new app's key already in the code.
  // The new app is picked at once, before its set-up is read: another app picked later never shows its key.
  const createdHere = createdProject != null && (createdProject.id === activeProjectId || createdProject.id === project?.project_id)
  const nameApp = createdProject && setupCliMode && createdHere ? (
    <ProjectCreatedSuccessPanel
      project={createdProject}
      fromCliSetup
      onKeyChange={(k) => setCreatedProject((p) => (p ? { ...p, ...k } : p))}
      onDismiss={() => setCreatedProject(null)}
    />
  ) : createdProject && !project ? (
    <p role="status" className="text-sm text-fg-secondary">{createdProject.name} is added. Opening its next step…</p>
  ) : shouldShowOnboardingCreateForm(setupCliMode, setup.hasAnyProject, createdHere) ? (
    <div id="onboarding-create-form" ref={createFormRef}>
      {createProjectForm}
    </div>
  ) : null

  // First-run wizard: S1 (name the project) → S2 (see your first diagnosis).
  // The key is auto-minted by the create endpoint, so there is no key step.
  // Its count is the rail's four steps, the same as the sidebar and Home: it
  // said "Step 1 of 2" / "Step 2 of 2" beside a sidebar counting 4 (feedback 2026-11-22).
  const firstRunRail = buildSetupRail({ project: project ?? null, ttfd: null })
  const firstRunProgress = setupProgressOf(firstRunRail)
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
            <SetupCount progress={firstRunProgress} data-testid="onboarding-first-run-progress" />
            <h2 className="mt-3 text-base font-semibold text-fg">Name your app</h2>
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
            <Card className="p-4"><div ref={createFormRef}>{createProjectForm}</div></Card>
          )}
        </div>
      ) : runGoal === 'pr_check' || runGoal === 'self_host' ? (
        <GoalFirstStep goal={runGoal} projectName={project.project_name} setupProgress={firstRunProgress} />
      ) : (
        <FirstDiagnosisScreen
          // Another app starts over: its own report, its own answer.
          key={project.project_id}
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
      {project ? <IsItLiveCard key={`live-${project.project_id}`} projectId={project.project_id} quietUntilSeen /> : null}
      <p className="text-xs text-fg-faint">
        Prefer the full checklist (keys, integrations, every optional step)?{' '}
        <Btn
          variant="ghost"
          size="sm"
          onClick={() => setView('all')}
          className="inline border-0 bg-transparent shadow-none px-0 py-0 text-xs text-fg underline underline-offset-2"
        >
          Show all steps
        </Btn>
      </p>
    </div>
  )

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-onboarding">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={null}
        title={copy?.title ?? 'Set up'}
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
      </div>

      {refreshFailed ? (
        <p className="text-xs text-warn-foreground" role="status" data-testid="onboarding-refresh-failed">
          Couldn&apos;t refresh this page just now; what you see is from a moment ago.{' '}
          <Btn kind="bring" glyph="refresh" size="sm" variant="linkAccent" onClick={reloadAll}>
            Try again
          </Btn>
        </p>
      ) : null}
      <ReadOnlyLine />
      {firstRun ? firstRunWizard : (
      <>
      {/* The wizard was opened from the terminal, which waits for it. */}
      {setupCliMode && (
        <HelpBanner tone="info" title="Your terminal is waiting" icon={<IconClock className="size-4" />} data-testid="onboarding-cli-setup-banner">
          <p className="text-xs text-fg-secondary">
            Name {setup.hasAnyProject ? 'a new app' : 'your app'} in step 1, then approve. <code>npx mushi-mushi</code> goes on by itself.
          </p>
        </HelpBanner>
      )}

      {/* The field guide speaks before there is an app. After that the open step is the first thing on
          the page, and its line says what is next. */}
      {stats.hasAnyProject ? null : (
        <div className="phone:hidden">
          <Mascot {...SETUP_GUIDE} size="sm" data-testid="onboarding-guide" />
        </div>
      )}

      <PanelGroup data-testid="onboarding-steps-page">
        {/* The four steps to a wired-up app, one open at a time (Set up page intent). */}
        <PagePosture
          slots={[
            {
              id: 'setup-rail',
              priority: POSTURE_PRIORITY.status,
              children: (
                <SetupProgressRail
                  // Another app starts over on its own open step.
                  key={project?.project_id ?? 'new'}
                  project={project}
                  apiKey={freshKey}
                  asked={{
                    step: stepForTab(tabParam, { cli: setupCliMode, hasApp: project != null, hasKey: !legacySetup.isStepIncomplete('api_key_generated') }),
                    full: tabParam === 'sdk',
                    nonce: visit,
                  }}
                  nameApp={nameApp}
                  onMintKey={() => void generateKey()}
                  minting={generatingKey}
                  keyError={keyError}
                  onKeyMade={() => setup.reload()}
                  onSendTest={() => void submitTestReport()}
                  test={{ status: testStatus, at: testRanAt, reportId: testReportId, error: testError }}
                  operator={ent.isOperator}
                  onProblem={openProblem}
                />
              ),
            },
          ]}
        />

        {!stats.hasAnyProject && !setupCliMode ? (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 pt-3 text-xs text-fg-secondary" data-testid="onboarding-terminal">
            Or run this in your app's folder; it does all four with you:
            <span className="inline-flex items-center gap-1">
              <CodeInline>{cliCommand('npx mushi-mushi')}</CodeInline>
              <CopyButton value={cliCommand('npx mushi-mushi')} label="Copy the command" />
            </span>
          </p>
        ) : null}

        {/* Configuration that is missing or broken, before a button fails (console ops plan P1). */}
        {stats.hasAnyProject ? <SetupGapsSection projectId={activeProjectId ?? stats.projectId ?? null} next={wiredUp} /> : null}

        {project ? (
          <Section id={MORE_ID} title="More to connect" action={<span className="text-xs text-fg-secondary">{optionalLabel(project)}</span>}>
            <SetupChecklist
              project={project}
              mode="wizard"
              extrasOnly
              adminEndpointHost={setup.data?.admin_endpoint_host ?? null}
            />
          </Section>
        ) : null}

        {project ? (
          <Section
            id={PROBLEM_ID}
            title="Fix a problem"
            action={
              <Btn kind="open" glyph="down" size="sm" variant="ghost" aria-expanded={problemOpen} aria-controls={`${PROBLEM_ID}-body`} onClick={() => setProblemOpen((v) => !v)}>
                {problemOpen ? 'Hide' : 'Show the checks'}
              </Btn>
            }
          >
            <div id={`${PROBLEM_ID}-body`}>
              {problemOpen ? (
                <Suspense fallback={<Loading text="Loading…" />}>
                  <SetupCopilotPage embedded />
                </Suspense>
              ) : (
                <p className="text-sm text-fg-secondary">Reports not arriving, or a fix that will not start? Each check says what to do.</p>
              )}
            </div>
          </Section>
        ) : null}
      </PanelGroup>

      {setupComplete && <MigrationsInProgressCard />}
      </>
      )}

      {/* Where reports go: endpoint and host provenance, at the foot. Fix a
          problem carries its own readout (endpoints, project ref, signals):
          two "Developer details" bars stacked there. */}
      {!firstRun && !problemOpen ? (
        <OnboardingSetupReadout stats={stats} />
      ) : null}

      {/* With no app, Home sends the person straight back here, so neither way out is offered. */}
      {setup.hasAnyProject ? (
      <p className="flex flex-wrap items-center gap-3 phone:px-4" data-testid="onboarding-footer">
      {firstRunEligible && !firstRun ? (
        <>
          <button type="button" onClick={() => setView(null)} className={`text-sm ${LINK_ACCENT}`}>
            Back to the quick start
          </button>
          <span className="text-sm text-fg-faint" aria-hidden="true">·</span>
        </>
      ) : null}
      <Btn
        variant="ghost"
        size="sm"
        onClick={() => navigate('/dashboard')}
        className="border-0 bg-transparent shadow-none hover:bg-transparent px-0 py-0 text-sm text-fg-secondary hover:text-fg"
      >
        {wiredUp ? 'Go to Home' : 'Skip setup, go to Home'}
      </Btn>
      {/* The tour is retired where the starting point applies (ADR 0128 decision 7). */}
      {!gate.tourRetired && (
        <>
          <span className="text-sm text-fg-faint" aria-hidden="true">·</span>
          <Btn
            variant="ghost"
            size="sm"
            onClick={() => {
              restartFirstRunTour()
              navigate('/dashboard')
            }}
            className="border-0 bg-transparent shadow-none hover:bg-transparent px-0 py-0 text-sm text-fg-secondary hover:text-fg"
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
