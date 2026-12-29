/**
 * FILE: apps/admin/src/pages/ConnectPage.tsx
 * PURPOSE: Connect, one step at a time (ADR 0069): 1. the report button,
 *          2. the editor, 3. GitHub. The steps are stations on a line
 *          (components/signal/Stations). Only the step to do now is open; done
 *          steps offer "Change", later ones open too. The Update center and SDK health show once the app has
 *          checked in, as one line while all is well.
 *
 *          Links into the page keep working: #connect-sdk, #connect-studio and
 *          #connect-github open their step, and #connect-sdk-health opens the
 *          report button step until there is an SDK to check.
 */

import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { mayManageActiveOrg } from '../lib/orgPermissions'
import { useEntitlements } from '../lib/useEntitlements'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { humanizeApiError } from '../lib/humanizeApiError'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useActiveGoal, type GoalId } from '../lib/startingPoint'
import { connectStepsFor, type StepKey } from '../lib/connectSteps'
import {
  ACTIVE_PROJECT_QUERY_PARAM,
  setActiveProjectIdSnapshot,
} from '../lib/activeProject'
import { usePageData } from '../lib/usePageData'
import { Section, Card, Btn, HelpBanner } from '../components/ui'
import { NumbersUnread } from '../components/ui/numbers-unread'
import { PanelGroup } from '../components/ui/page-layout'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { Stations } from '../components/signal/Stations'
import { usePageCopy } from '../lib/copy'
import { SdkInstallCard } from '../components/SdkInstallCard'
import { SdkNativeConnectivityCard } from '../components/SdkNativeConnectivityCard'
import { SdkHealthPanel } from '../components/SdkHealthPanel'
import { SDK_HEALTH_ANCHOR, type SdkHealthPayload } from '../lib/sdkHealth'
import { EMPTY_MCP_STATS, type McpStats } from '../components/mcp/types'
import { ConnectStudio } from '../components/connect/ConnectStudio'
import { connectPills, sdkIsBehind, connectStepState, connectStepVerb, nextConnectStep } from '../components/connect/ConnectStatusPills'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { GithubConnectionCard, useGithubConnection } from '../components/connect/GithubConnectionCard'
import { UpdateCenter } from '../components/connect/UpdateCenter'
import { githubReadyForUpgrade } from '../lib/updateCenterView'
import { McpStatusBanner } from '../components/mcp/McpStatusBanner'
import { StatusMark, type RunStatus } from '../components/signal/StatusMark'
import { LINK_ACCENT } from '../lib/chipTone'
import { useDispatchPreflight } from '../lib/useDispatchPreflight'
import { usePublishPageContext } from '../lib/pageContext'
import { IconAlertTriangle } from '../components/icons'
import type { SdkStatus } from '../components/SdkVersionBadge'
import { isSdkKeyScopes, latestHeartbeatAt } from '../lib/heartbeat'
import { mintMcpKeyHref } from '../components/mcp/McpStatusBanner'
import { useScrollToHash } from '../lib/useScrollToHash'
import { Mascot } from '../components/mascot/Mascot'
import { editorConnectGuide } from '../lib/fieldGuide'
import { connectedEditor } from '../lib/connectEditor'
import { HelpNote } from '../components/ui/HelpNote'
import { NoAppState } from '../components/NoAppState'

interface ProjectRepoLite {
  repo_url: string | null
  github_app_connected?: boolean
}

interface ProjectRow {
  id: string
  name: string
  slug: string
  sdk_package?: string | null
  sdk_version?: string | null
  sdk_latest_version?: string | null
  sdk_status?: SdkStatus | null
  primary_repo?: ProjectRepoLite | null
  api_keys?: Array<{
    is_active: boolean
    last_seen_at?: string | null
    scopes?: string[] | null
  }>
}

/** A React Native / Expo app (by its SDK package, never its name: ADR 0072) whose keys have never checked in. */
export function isExpoReporterNeverConnected(project: Pick<ProjectRow, 'sdk_package' | 'api_keys'>): boolean {
  if (!/react-native/.test(project.sdk_package ?? '')) return false
  const active = (project.api_keys ?? []).filter((k) => k.is_active)
  if (active.length === 0) return false
  return active.every((k) => !k.last_seen_at)
}

interface ProjectsPayload {
  projects: ProjectRow[]
}

/** The step a link opens. SDK health links land on the report button until there is an SDK to check. */
function stepForHash(hash: string, sdkHealthShown: boolean): StepKey | null {
  const id = hash.replace(/^#/, '')
  if (id === 'connect-sdk' || (id === SDK_HEALTH_ANCHOR && !sdkHealthShown)) return 'sdk'
  if (id === 'connect-studio' || id === 'connect-client-picker') return 'editor'
  if (id === 'connect-github') return 'github'
  return null
}

function repoSlug(url: string | null): string | null {
  if (!url) return null
  return url.replace(/^https?:\/\/(www\.)?github\.com\//, '').replace(/\.git$/, '')
}

function resolveProjectFallback(opts: {
  pending: boolean
  missing: boolean
  hasError: boolean
}): { text: string; busy: boolean } {
  if (opts.pending) return { text: 'Loading app…', busy: true }
  if (opts.hasError) return { text: "Couldn't load your apps — use Retry above.", busy: false }
  if (opts.missing) {
    return {
      text: "That project isn't in your account (or hasn't loaded). Pick one from the project switcher above.",
      busy: false,
    }
  }
  return { text: 'Pick an app above.', busy: false }
}

function ProjectFallbackNote({
  pending,
  missing,
  hasError,
  card,
}: {
  pending: boolean
  missing: boolean
  hasError: boolean
  card?: boolean
}) {
  const { text, busy } = resolveProjectFallback({ pending, missing, hasError })
  const note = (
    <p className={`text-sm text-fg-muted${card ? ' p-4' : ''}`} {...(busy ? { 'aria-busy': true } : {})}>
      {text}
    </p>
  )
  return card ? <Card>{note}</Card> : note
}

function isNativeProject(project: ProjectRow | null): boolean {
  const nativePkgs = ['@mushi-mushi/react-native', '@mushi-mushi/capacitor']
  return Boolean(project?.sdk_package && nativePkgs.some((p) => project.sdk_package?.includes(p)))
}

/**
 * A Capacitor app reports as `@mushi-mushi/web`, so its SDK package cannot say it is a phone app:
 * the person's own "mobile app" answer does (ADR 0128), and Home's "Set up phone builds" lands here.
 */
function NativeCiSection({
  project,
  goal,
}: {
  project: ProjectRow | null
  goal: GoalId | null
}) {
  if (!project || (!isNativeProject(project) && goal !== 'mobile')) return null

  return (
    <div id="connect-native-ci" className="scroll-mt-chrome">
      <Section title="Native app CI secrets">
        <SdkNativeConnectivityCard projectId={project.id} projectSlug={project.slug} />
      </Section>
    </div>
  )
}

/** A step whose state could not be read: neither done nor missing. */
const NOT_READ = 'Could not be read'

export function ConnectPage() {
  const copy = usePageCopy('/connect')
  usePublishPageContext({
    route: '/connect',
    title: 'Connect',
  })
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const location = useLocation()
  const activeProjectId = useActiveProjectId()
  const projectsFeed = usePageData<ProjectsPayload>('/v1/admin/projects')
  const mcpStatsQuery = usePageData<McpStats>('/v1/admin/mcp/stats')
  const mcpStats = mcpStatsQuery.data ?? EMPTY_MCP_STATS
  const preflight = useDispatchPreflight(activeProjectId)
  const goal = useActiveGoal(activeProjectId)
  const steps = connectStepsFor(goal)
  const mayMakeKeys = mayManageActiveOrg(useEntitlements().projectRole)

  useEffect(() => {
    if (searchParams.get('section') === 'mcp') {
      const project = searchParams.get(ACTIVE_PROJECT_QUERY_PARAM)
      navigate(project ? `/mcp?${ACTIVE_PROJECT_QUERY_PARAM}=${project}` : '/mcp', { replace: true })
    }
  }, [searchParams, navigate])

  useEffect(() => {
    const fromUrl = searchParams.get(ACTIVE_PROJECT_QUERY_PARAM)
    if (fromUrl) setActiveProjectIdSnapshot(fromUrl)
  }, [searchParams])

  const project = activeProjectId
    ? projectsFeed.data?.projects.find((p) => p.id === activeProjectId) ?? null
    : null
  const projectPending =
    Boolean(activeProjectId) && projectsFeed.loading && project == null
  const projectMissing =
    Boolean(activeProjectId) && !projectsFeed.loading && !projectsFeed.error && project == null
  const feedError = projectsFeed.error
  // Plain English, never "Request failed (NETWORK_ERROR)" (QA bug 262).
  const feedErrorText = useMemo(() => {
    const h = humanizeApiError(feedError)
    return h ? `${h.title} ${h.hint}` : null
  }, [feedError])

  const fallbackGithubRepoUrl = project?.primary_repo?.repo_url ?? null
  const github = useGithubConnection(activeProjectId, preflight, fallbackGithubRepoUrl)
  // SDK keys only: an MCP or CLI key's heartbeat is not the app checking in.
  const sdkLastSeenAt = latestHeartbeatAt(project?.api_keys?.filter((k) => isSdkKeyScopes(k.scopes)))
  const stepsLoading = (projectsFeed.loading && !project) || mcpStatsQuery.loading
  const editor = mcpStatsQuery.data ? connectedEditor(mcpStats) : null
  // An app that only has SDK keys is set up correctly; MCP is an optional extra for the editor.
  const mcpOptional = mcpStats.topPriority === 'report_only_keys' || mcpStats.topPriority === 'no_mcp_key'
  const pills = connectPills({
    sdkLastSeenAt,
    sdkVersion: project?.sdk_version ?? null,
    sdkLatestVersion: project?.sdk_latest_version ?? null,
    sdkStatus: project?.sdk_status ?? null,
    mcpStats,
  })
  const pillValue = (id: 'heartbeat' | 'editor') => pills.find((p) => p.id === id)?.value ?? ''

  // The Update center and SDK health need an SDK to look at: until the app checks in, the report
  // button step is the whole story (fresh-account walk, 2026-11-24: 44 tabs on a brand-new app).
  const sdkCheckedIn = Boolean(project) && Boolean(sdkLastSeenAt)
  const done: Record<StepKey, boolean> = {
    sdk: Boolean(sdkLastSeenAt),
    editor: Boolean(editor),
    github: github.hasGithub,
  }
  // A connected step that has been silent for over a week keeps its row open as a warning, not a tick.
  const silent: Record<StepKey, boolean> = {
    sdk: connectStepState(done.sdk, sdkLastSeenAt) === 'silent',
    editor: connectStepState(done.editor, editor?.lastSeenAt) === 'silent',
    github: false,
  }
  const guide = activeProjectId && mcpStatsQuery.data && !mcpStatsQuery.loading
    ? editorConnectGuide(mcpStats.topPriority, { appCheckedIn: Boolean(sdkLastSeenAt), appSilent: silent.sdk })
    : null
  // A step whose state is still being read is neither done nor next (Screens check r8: "Start" on load).
  // The same for a state that could not be read: "not connected" would be an answer nobody gave.
  const unread: Record<StepKey, boolean> = {
    sdk: Boolean(feedError) && !project,
    editor: mcpStatsQuery.error != null && !mcpStatsQuery.data,
    github: preflight.error != null && !github.repoUrl,
  }
  const checking: Record<StepKey, boolean> = {
    sdk: unread.sdk || (Boolean(activeProjectId) && projectsFeed.loading && !project),
    editor: unread.editor || stepsLoading,
    github: unread.github || github.loading,
  }
  const firstOpen = nextConnectStep(steps, done, checking)
  const hashStep = stepForHash(location.hash, sdkCheckedIn)
  // A click opens or closes a step until the next navigation; a link's #hash wins over the
  // default, which is the first step not done yet (none once all three are).
  const [choice, setChoice] = useState<{ nav: string; step: StepKey | null } | null>(null)
  const chosen = choice && choice.nav === location.key ? choice.step : undefined
  const expanded = chosen !== undefined ? chosen : hashStep ?? (stepsLoading ? null : firstOpen)

  // A fresh load of /connect#connect-sdk-health ran the layout's hash scroll
  // before the sections above had their height, and stayed at the top.
  useScrollToHash(!projectsFeed.loading && !mcpStatsQuery.loading)

  const fallback = (
    <ProjectFallbackNote pending={projectPending} missing={projectMissing} hasError={Boolean(feedError)} />
  )

  const summary: Record<StepKey, string> = {
    sdk: unread.sdk ? NOT_READ : checking.sdk ? 'Checking…' : done.sdk ? `App checked in ${pillValue('heartbeat')}` : 'Lets users report bugs in one tap',
    editor: unread.editor ? NOT_READ : stepsLoading
      ? 'Checking…'
      : done.editor
        ? pillValue('editor')
        : 'Lets your editor read each bug',
    github: unread.github ? NOT_READ : github.loading
      ? 'Checking…'
      : done.github
        ? repoSlug(github.repoUrl) ?? 'Connected'
        : 'Lets fixes open pull requests',
  }

  const body: Record<StepKey, ReactNode> = {
    sdk: (
      <>
        {project && isExpoReporterNeverConnected(project) ? (
          <HelpBanner
            tone="warn"
            title="Your store builds have not checked in yet"
            icon={<IconAlertTriangle className="h-5 w-5 text-warn-foreground" />}
            className="mb-3"
          >
            {/* Text walls round 3 regression: the setup step stays on screen as one line. */}
            <div className="flex items-center gap-1.5 text-xs">
              <span>
                Set <code className="font-mono text-2xs">EXPO_PUBLIC_MUSHI_*</code> in your env file and GitHub repo
                variables, then run a store build.
              </span>
              <HelpNote label="Why a store build">
                Keys exist but no store build has checked in. Set the variables as GitHub repo variables or secrets too:
                an OTA update cannot add build-time env.
              </HelpNote>
            </div>
            <Link
              to={`/onboarding?tab=diagnose&project=${project.id}`}
              className={`mt-2 inline-block text-xs ${LINK_ACCENT}`}
            >
              Open Setup Copilot → CI &amp; store builds
            </Link>
          </HelpBanner>
        ) : null}
        {project ? (
          // Embedded: the step is the one frame; the SDK card and the key box
          // inside it drew two more (fresh-eyes 2026-11-18).
          <SdkInstallCard key={project.id} projectId={project.id} projectSlug={project.slug} compact embedded />
        ) : (
          fallback
        )}
      </>
    ),
    editor: (
      <>
        <ConnectStudio
          projectId={project?.id ?? activeProjectId}
          projectName={project?.name}
          connectedEditor={editor}
        />
        {/* One line: Kenji above already says why (round-3 review, 2026-11-19). */}
        {mcpOptional && project ? (
          <p className="mt-2 text-xs text-fg-muted" data-testid="connect-mcp-optional">
            <Link
              to={mayMakeKeys ? mintMcpKeyHref(project.id) : '/mcp?tab=setup#mcp-account-key'}
              className={LINK_ACCENT}
              title="Optional. An MCP key with mcp:read lets your editor's coding agent read this app's reports. Your SDK key only sends bug reports, which is all the app needs."
            >
              {mayMakeKeys ? 'Add an MCP key' : 'Add an account key'}
            </Link>{' '}
            (optional) so your editor can read these reports.
          </p>
        ) : null}
      </>
    ),
    github: (
      <>
        <GithubConnectionCard projectId={activeProjectId} preflight={preflight} fallbackRepoUrl={fallbackGithubRepoUrl} />
      </>
    ),
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-connect">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={null}
        title={copy?.title ?? 'Connect'}
        description={
          copy?.description ??
          'Connect your app, one step at a time.'
        }
        helpTitle={copy?.help?.title ?? 'About Connect'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'Where your app connects to Mushi Mushi: the report button in your app, your editor, and your GitHub repo. Once the app checks in, it also keeps the SDK current.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'First-time setup: add the report button, then connect Cursor or Claude Code, then GitHub',
            'Upgrade path: "Create Upgrade PR" bumps @mushi-mushi/* to latest npm',
            'Check why bug reports stopped arriving: SDK health lists each problem with a fix',
          ]
        }
        helpHowToUse={
          copy?.help?.howToUse ??
          'Do the open step; the next one opens when it is done. Press Change on a done step to redo it. A step that has not called Mushi Mushi for a week shows as silent.'
        }
      />
      </div>

      <ReadOnlyLine />

      <PagePosture
        slots={[
          {
            id: 'connect-mcp-problem',
            priority: POSTURE_PRIORITY.heroOrSnapshot,
            show: mcpStats.topPriority === 'endpoint_mismatch' || mcpStats.topPriority === 'never_connected',
            children: <McpStatusBanner stats={mcpStats} mayMakeKey={mayMakeKeys} />,
          },
        ]}
      />

      {/* The field guide's next step, once the MCP state is known. With no app the no-app state
          below is the one next step, so the guide's "Pick or create an app first" stands down. */}
      {guide ? (
        <div className="phone:hidden">
          <Mascot {...guide} size="sm" data-testid="connect-editor-guide" />
        </div>
      ) : null}

      {feedError && (
        <HelpBanner
          tone="danger"
          role="alert"
          title="Couldn't load your apps"
          icon={<IconAlertTriangle className="h-4 w-4 text-danger-foreground" />}
        >
          <p className="text-xs">{feedErrorText}</p>
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" className="mt-2" onClick={() => projectsFeed.reload()}>
            Retry
          </Btn>
        </HelpBanner>
      )}

      {activeProjectId && !feedError && (unread.editor || unread.github) ? (
        <NumbersUnread what="which steps are done" failed onRetry={() => { mcpStatsQuery.reload(); preflight.reload() }} />
      ) : null}

      {/* Every step connects to an app. With none picked, the page sent a person with no app to the
          switcher and left GitHub on "Checking…", with no way to add one (Screens check r8, run
          b8b5a817): now the shared no-app state, whose one action adds the first app. */}
      {!activeProjectId ? <NoAppState purpose="connect its report button, your editor and GitHub" /> : null}

      {activeProjectId ? (
      <Card>
        <Stations
          label="Connect your app"
          data-testid="connect-steps"
          stations={steps.map((step) => {
            const open = expanded === step.key
            const isDone = done[step.key]
            const isNext = !isDone && firstOpen === step.key
            const status: RunStatus = silent[step.key] ? 'slow' : isDone ? 'passed' : isNext ? 'waiting' : 'idle'
            return {
              id: step.id,
              step: step.key,
              label: step.label,
              summary: silent[step.key] ? `Silent for over a week: ${summary[step.key]}` : summary[step.key],
              status,
              verb: connectStepVerb({ open, done: isDone, next: isNext, checking: checking[step.key], verbObject: step.verbObject }),
              open,
              done: isDone,
              current: isNext,
              onToggle: () => setChoice({ nav: location.key, step: open ? null : step.key }),
              // SDK health links land here until there is an SDK to check.
              alsoAt: step.key === 'sdk' && !sdkCheckedIn ? SDK_HEALTH_ANCHOR : undefined,
              body: () => body[step.key],
            }
          })}
        />
      </Card>
      ) : null}

      {project && sdkCheckedIn ? (
        <SdkUpkeep project={project} preflight={preflight} leads={expanded == null} />
      ) : null}

      <NativeCiSection project={project} goal={goal} />
    </div>
  )
}

/**
 * The Update center and SDK health, once the app has checked in. When the SDK
 * is current and nothing is wrong this is one line, with the detail a click
 * away (ADR 0069); otherwise both sections show, in one panel.
 */
function SdkUpkeep({
  project,
  preflight,
  leads,
}: {
  project: ProjectRow
  preflight: ReturnType<typeof useDispatchPreflight>
  /** No connect step is open above, so the update has the page's filled button. */
  leads: boolean
}) {
  const [details, setDetails] = useState(false)
  const health = usePageData<SdkHealthPayload>(`/v1/admin/projects/${project.id}/sdk-health`)
  const behind = sdkIsBehind({
    sdkVersion: project.sdk_version ?? null,
    sdkLatestVersion: project.sdk_latest_version ?? null,
    sdkStatus: project.sdk_status ?? null,
  })
  const healthy =
    Boolean(project.sdk_version) &&
    !behind &&
    Boolean(health.data) &&
    (health.data?.problems.length ?? 0) === 0 &&
    (health.data?.notes.length ?? 0) === 0

  if (healthy && !details) {
    return (
      <div
        id={SDK_HEALTH_ANCHOR}
        className="layout-section scroll-mt-chrome flex flex-wrap items-center gap-x-2 gap-y-1"
        data-testid="connect-sdk-ok"
      >
        <StatusMark status="passed" />
        <span className="min-w-0 flex-1 text-sm text-fg-secondary">
          <span className="font-semibold text-fg">SDK {project.sdk_version}</span> is up to date. Nothing is stopping bug reports.
        </span>
        <button
          type="button"
          aria-expanded={false}
          onClick={() => setDetails(true)}
          className="text-xs font-medium text-link hover:underline"
        >
          Details
        </button>
      </div>
    )
  }

  return (
    <PanelGroup>
      <Section title="Update center" id="connect-update" className="scroll-mt-chrome">
        <UpdateCenter project={project} preflight={preflight} leads={leads} />
      </Section>
      <Section title="SDK health" id={SDK_HEALTH_ANCHOR} className="scroll-mt-chrome">
        <SdkHealthPanel projectId={project.id} nativeApp={isNativeProject(project)} updateShown={behind && githubReadyForUpgrade(preflight)} bare />
      </Section>
    </PanelGroup>
  )
}
