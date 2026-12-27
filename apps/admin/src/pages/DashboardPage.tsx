/**
 * FILE: apps/admin/src/pages/DashboardPage.tsx
 * PURPOSE: Home: one list of next actions (ADR 0069) under one picture (ADR 0168).
 *          The picture says the first thing to do, with the page's one filled
 *          button, and where this app's bugs are. Under it, in the wide column,
 *          what else needs me, one button each, and whether the app is up,
 *          erroring or slow; in the quiet column beside it, the numbers about the
 *          app itself. Each card only once it has something to show. No view tabs:
 *          the views Home used to carry live under Apps (/portfolio), and
 *          `/dashboard?view=<id>` redirects there.
 *
 *          One call (GET /v1/admin/projects/:id/home) feeds every section;
 *          a section whose read failed says so on its own, and one that is
 *          not connected says how to connect it. Page-level orchestration
 *          only; each section is a component in components/home/*.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useMemo } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { usePageData } from '../lib/usePageData'
import { useRealtimeReload } from '../lib/realtime'
import { usePublishPageContext, type PageLead } from '../lib/pageContext'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useToast } from '../lib/toast'
import { useMilestoneCelebration } from '../lib/useMilestoneCelebration'
import { useEntitlements } from '../lib/useEntitlements'
import { useAuth } from '../lib/auth'
import { firstMergedFixMilestone, firstMergedFixSignal } from '../components/dashboard/firstMergedFix'
import { Confetti } from '../components/Confetti'
import { FreshnessPill, RefreshIconButton } from '../components/ui'
import { PageLoadError } from '../components/PageLoadError'
import { PAGE_CONTENT_STACK } from '../lib/pageLayout'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { PageState } from '../components/PageState'
import { PagePosture, POSTURE_PRIORITY } from '../components/PagePosture'
import { SetupChecklist } from '../components/SetupChecklist'
import { CONNECTIONS_VIEW_HREF, ConnectionsAttentionLink, useConnectionsAttention } from '../components/connections/ConnectionsView'
import { FirstReportHero } from '../components/dashboard/FirstReportHero'
import { AllAppsHome } from '../components/home/AllAppsHome'
import { AppCard, AppCardSkeleton } from '../components/home/AppCard'
import { HealthStrip } from '../components/home/HealthStrip'
import { homeLead } from '../lib/homeFirst'
import { usePagePurpose } from '../lib/pageNotes'
import { NeedsYouCard, NeedsYouSkeleton, keyEndLine } from '../components/home/NeedsYouCard'
import { AllowanceRow } from '../components/home/AllowanceRow'
import { NoticeOffer } from '../components/home/NoticeOffer'
import { RunDone } from '../components/home/RunDone'
import { needsYouWithoutSetupStep } from '../lib/homeSetupFocus'
import { useOtherAppsRow } from '../lib/otherAppsNeedYou'
import { waitingDecisionsGate } from '../lib/delegatedDecisions'
import { heldShipsGate, ownerGateRows } from '../lib/homeOwnerGates'
import { useSignOffCounts } from '../lib/useSignOffCounts'
import { SignOffHero } from '../components/home/SignOffHero'
import { SecurityLine, useSecurityLine } from '../components/home/SecurityLine'
import { securityNeeds } from '../lib/securityLine'
import { plainSetupSteps } from '../lib/setupStepWords'
import { VoiceBar } from '../components/home/VoiceBar'
import { OnTheWay } from '../components/home/OnTheWay'
import { HomeGround } from '../components/ground/HomeGround'
import { GROUND_BLEED } from '../components/ground/GroundBand'
import { PromiseTiles, usePromiseTileReads } from '../components/home/PromiseTiles'
import { isMushiSelfProject } from '../lib/projectMushiEnv'
import { ReleaseCard } from '../components/home/ReleaseCard'
import { SitemapCard } from '../components/home/SitemapCard'
import { WeekCard } from '../components/home/WeekCard'
import { ActivityCard } from '../components/home/ActivityCard'
import { AccessCard } from '../components/home/AccessCard'
import { ScreensCard } from '../components/home/ScreensCard'
import { FlowBreaksCard } from '../components/home/FlowBreaksCard'
import { HowThisWorks } from '../components/home/HowThisWorks'
import { ActivationChecklist } from '../components/home/ActivationChecklist'
import { activationChecklist } from '../lib/activationChecklist'
import { firstStepsChecklist } from '../lib/firstStepsCopy'
import { rememberGoalFirstStepDone, rememberStartingPointFlag, setStartingPoint, useStartingPoint } from '../lib/startingPoint'
import type { NeedsYouItem, ProjectHome } from '../lib/projectHome'
import { usePhone } from '../lib/phone'
import { useShowsAllApps } from '../lib/allAppsNeedYou'
import { ctaTarget, dedupeHomeSections, healthWithoutRepeatedConnects, homeCardsWithContent } from '../lib/homeView'
import { homeViewRedirect } from '../lib/pageHubs'
import { usePageCopy } from '../lib/copy'
import type { PageFlowLink } from '../lib/pageLinks'
import { HOME_RELOAD_TABLES, HOME_RELOAD_TIMING } from '../lib/homeRealtime'

/** No "Related:" row on a new app's Home: To-do, Bugs and Fixes are in the sidebar (ADR 0069). */
const NO_RELATED_LINKS: PageFlowLink[] = []

export function DashboardPage() {
  const { search } = useLocation()
  const moved = homeViewRedirect(search)
  if (moved) return <Navigate to={moved} replace />
  return <HomeOfOneOrAll />
}

function HomeOfOneOrAll() {
  return useShowsAllApps() ? <AllAppsHome /> : <HomeToday />
}

function HomeToday() {
  const activeProjectId = useActiveProjectId()
  const setup = useSetupStatus(activeProjectId)
  // The person's starting point rides on the Home read (ADR 0128): a new goal is a new read.
  const goal = useStartingPoint()
  const { data, loading, error, isValidating, lastFetchedAt, reload } = usePageData<ProjectHome>(
    activeProjectId ? `/v1/admin/projects/${activeProjectId}/home${goal ? `?goal=${goal}` : ''}` : null,
  )
  // Asked beside Home's own read, not after it: the tiles waited for both in a row (2026-12-17). An
  // app with no reports yet shows no tiles; its answer is dropped.
  const promiseReads = usePromiseTileReads(activeProjectId)
  const security = useSecurityLine(activeProjectId)
  const securityOpen = security.data?.open ?? 0
  // Whether the starting point applies to this app, as the server says (release flag
  // `starting_point`); pages that do not read Home follow what Home last read.
  const startingPointOn = data?.startingPoint === true
  const goalFirstDone = data?.firstSteps?.rows[0]?.done === true
  useEffect(() => {
    if (!activeProjectId || !data) return
    rememberStartingPointFlag(activeProjectId, startingPointOn)
    rememberGoalFirstStepDone(activeProjectId, goalFirstDone)
  }, [activeProjectId, data, startingPointOn, goalFirstDone])
  const activeGoal = startingPointOn ? goal : null
  // A goal that does not start with the report button (ADR 0128 decision 5): the open SDK and
  // first-report setup steps stop claiming Home; the setup checklist stays one click away.
  // `agent` starts with the editor, so it is free only until the editor is connected: the report
  // button is that goal's second step.
  const editorOpen = data?.firstSteps?.goal === 'agent' && data.firstSteps.rows.some((r) => r.id === 'editor' && !r.done)
  const sdkFree = activeGoal === 'pr_check' || activeGoal === 'self_host' || (activeGoal === 'agent' && editorOpen)
  const ent = useEntitlements()
  const toast = useToast()
  const navigate = useNavigate()
  const copy = usePageCopy('/dashboard')
  const { user } = useAuth()

  // A report, fix attempt or dispatch job of this app changes Home; not fix_events (lib/homeRealtime.ts).
  const { channelState } = useRealtimeReload(
    [...HOME_RELOAD_TABLES],
    reload,
    { ...HOME_RELOAD_TIMING, projectId: activeProjectId, enabled: !loading && !error && !!data },
  )

  // The first merged fix is the proof the loop closed. Only while the
  // account's merges across its apps total exactly 1, once per account
  // (components/dashboard/firstMergedFix.ts).
  const onFirstMergedFix = useCallback(() => {
    toast.success('Your first auto-fix was merged', 'Mushi Mushi fixed a bug end to end. Want to see the merged PR?', {
      label: 'View merged fixes',
      onClick: () => navigate('/fixes'),
    })
  }, [toast, navigate])
  const firstFixMilestone = firstMergedFixMilestone(user?.id)
  const { triggerKey: confettiKey } = useMilestoneCelebration(
    firstFixMilestone ?? 'first-merged-fix',
    firstFixMilestone ? firstMergedFixSignal(setup.data?.projects) : null,
    { onFire: onFirstMergedFix },
  )

  // One place per fact: a connect button or a count two sections both carried is kept once.
  const shown = useMemo(() => (data ? dedupeHomeSections(data) : null), [data])
  const projectName = setup.activeProject?.project_name ?? data?.app.data?.name ?? null
  // Review r7 S5: the person's own gates lead Needs you (lib/homeOwnerGates.ts): their authenticator
  // app (with Home), the fixes shipped past a hold (their own read, the counts Fixes › Shipped past
  // a hold shows; members who can act), and, for the platform operator on the Mushi Mushi app's own
  // Home only, Mushi Mushi's decisions waiting for an answer.
  // Members who can act: a known owner, admin or member (the server's canApprove). An unknown role
  // (entitlements still loading) asks nothing yet; a viewer never does.
  const canAct = ent.projectRole === 'owner' || ent.projectRole === 'admin' || ent.projectRole === 'member'
  // The counts Sign-offs and its sidebar badge show: one read, shared with Layout (useSignOffCounts).
  const held = useSignOffCounts(activeProjectId, canAct)
  const heldAsked = held.state.kind !== 'not_asked'
  // An answer without counts (an older server) is a failed read, never "nothing waiting".
  const heldFailed = held.state.kind === 'failed'
  // Not answered yet: Home never says "all clear" before the count is in (review r7 S1).
  const heldPending = held.state.kind === 'pending'
  const heldCounts = held.state.kind === 'ready' ? held.state.counts : null
  const gates = useMemo(
    () =>
      data
        ? ownerGateRows(
            data.ownerGates,
            // Only an answer to a read this person asked for: never a kept answer after the role changed.
            heldCounts && activeProjectId ? heldShipsGate({ counts: heldCounts }, activeProjectId) : null,
            canAct ? waitingDecisionsGate({ isOperator: ent.isOperator && isMushiSelfProject(activeProjectId) }) : null,
            // The authenticator row only while something here needs a fresh check (homeOwnerGates.ts).
            (data.needsYou.data ?? []).map((n) => n.id),
          )
        : [],
    [data, heldCounts, canAct, ent.isOperator, activeProjectId],
  )
  const phone = usePhone()
  const attention = useConnectionsAttention()
  const otherApps = useOtherAppsRow(phone, activeProjectId, setup.data?.projects ?? [])
  const partial = useMemo(() => [...(data?.partial ?? []), ...(heldFailed ? ['holds'] : []), ...(security.error && !security.data ? ['security'] : [])], [data?.partial, heldFailed, security.error, security.data])
  const needs = [...gates, ...(data?.needsYou.data ?? [])]
  const project = setup.activeProject
  const sdkInstalled = project ? !setup.isStepIncomplete('sdk_installed') : false
  const showFirstReportHero = ent.canEditProject && !sdkFree && !!project && sdkInstalled && project.report_count === 0
  const setupIncomplete = !!project && !setup.selectors.done && setup.selectors.required_complete < setup.selectors.required_total
  // While a required step is open the checklist leads the page and marks it
  // "Do this next" with its fix. A hero card above it named the same step with
  // the same button and a second count (owner, 2026-10-27: unnecessary
  // information), so the checklist is the one place.
  const openStep = setupIncomplete
    ? (project?.steps.find((s) => s.required && !s.complete && !(sdkFree && (s.id === 'sdk_installed' || s.id === 'first_report_received'))) ?? null)
    : null

  // The checklist owns the report-button step while it is open: Needs you and the health lights
  // drop their copies of it, and the release / pages / week cards (all empty on a new app) wait
  // until setup is done (fresh-account walk, 2026-11-24).
  const sdkStepOpen = openStep?.id === 'sdk_installed'
  const needsYouRows = data?.needsYou
  const needsYou = needsYouRows && sdkStepOpen ? needsYouWithoutSetupStep(needsYouRows) : needsYouRows
  const hasRootCauses = data?.fixFirst?.status === 'ok' && (data.fixFirst.data ?? []).length > 0
  // A light's connect button that Needs you (or another light) already carries is dropped.
  const health = data && needsYou ? healthWithoutRepeatedConnects(data.health, needsYou.status === 'ok' ? (needsYou.data ?? []) : []) : null
  const cards = data ? homeCardsWithContent(shown ?? data) : null
  const showPages = !openStep
  const showTrend = !openStep && !!cards?.week
  // While setup is open or the app has no data yet, Home drops what repeats the sidebar or the
  // header: the Related row, the empty logs links, the checklist's second refresh (ADR 0069).
  const hasFixes = (project?.fix_count ?? 0) > 0
  const hasVisits = (data?.week.data ?? []).some((w) => w.id === 'sessions' && w.thisWeek + w.lastWeek > 0)
  const sparse = !!openStep || !project || (project.report_count === 0 && !hasFixes)
  // The account's three first steps (ADR 0075 §10), only while one is open and no other
  // "do this next" (the setup checklist, the first-report card) holds the page.
  // With a starting point, its steps replace the three (ADR 0128 decision 5): never a second card.
  const otherNextStepShown = !!openStep || showFirstReportHero
  // A goal whose steps are all done shows nothing; the three come back only when the goal's
  // steps could not be read.
  const firstSteps = activeGoal && data?.firstSteps
    ? firstStepsChecklist(data.firstSteps, data.activation, { otherNextStepShown })
    : activationChecklist(data?.activation, { otherNextStepShown })
  // The security steps a person can take lead every other gate (owner's review r5, 2026-12-17). The tiles
  // above say how many and how sure; a row here says what to do about it, once (ADR 0147).
  const securityRows = activeProjectId ? securityNeeds(security.data, activeProjectId) : []
  // On a phone the header's actions wait behind "…", so what someone must see is a row, not a dot there.
  const attentionRow: NeedsYouItem | null = phone && attention && needsYou
    ? { id: 'gate_connections', impact: 90, text: attention, action: { label: 'Open Connections', to: CONNECTIONS_VIEW_HREF } }
    : null
  const shownGates = [...securityRows, ...gates, ...(attentionRow ? [attentionRow] : []), ...(otherApps ? [otherApps] : [])]
  // While a setup step or a security finding is open it is what needs you: an empty Needs you says
  // nothing more, and never "Nothing needs you right now" under open security findings.
  const needsRowEmpty = (!!openStep || securityOpen > 0) && !hasRootCauses && shownGates.length === 0 && needsYou?.status === 'ok' && (needsYou.data ?? []).length === 0
  const needsYouHasItems = shownGates.length > 0 || (needsYou?.status === 'ok' && (needsYou.data ?? []).length > 0)

  // What the picture says first (ADR 0168; the order is ADR 0167's), once every read it rests on has answered: a
  // security finding that arrives late must not push another task out of its place. While a setup step or the first
  // report leads the page, or the first-steps card holds the filled button, it says what this page is for and has no button.
  const roleKnown = !(ent.loading && ent.projectRole == null)
  const settled = !!data && !!needsYou && !heldPending && roleKnown && (!!setup.data || !!setup.error) && (!activeProjectId || !!security.data || !!security.error)
  const setupUnread = !setup.resolved && !!setup.error && !setup.loading
  const pageLeads = setupUnread || !!openStep || showFirstReportHero || !needsYou || needsYou.status !== 'ok'
  const said = settled && !pageLeads && activeProjectId
    ? homeLead({ gates: shownGates, causes: data.fixFirst?.status === 'ok' ? (data.fixFirst.data ?? []).slice(0, 3) : [], items: needsYou.data ?? [] }, activeProjectId, keyEndLine)
    : null
  // Counted, all of it: only then "nothing needs you".
  const nothingWaits = settled && !ent.error && !needsYouHasItems && !hasRootCauses && securityOpen === 0 && partial.length === 0
  const allClear = nothingWaits && !pageLeads && !firstSteps && !!project && project.report_count > 0
  /** Nothing waits in what answered, but not everything did: said, and never as a clear state (N4). */
  const clearInPart = settled && !pageLeads && !firstSteps && !needsYouHasItems && !hasRootCauses && securityOpen === 0 && !allClear && partial.length > 0
  const summary = useMemo(() => {
    if (!data) return loading ? 'Loading Home…' : undefined
    const bad = (data.health.data ?? []).filter((h) => h.light === 'bad').map((h) => h.label)
    // No count of rows here: "3 need you" beside the row "4 bugs need you" was two numbers
    // for one thing (ADR 0075 batch 2). The rows carry the counts.
    return [needsYouHasItems || hasRootCauses || securityOpen > 0 ? 'Something needs you. Start with the first one below.' : nothingWaits ? 'Nothing needs you.' : null, bad.length ? `Problem: ${bad.join(', ')}.` : null].filter(Boolean).join(' ')
  }, [data, loading, needsYouHasItems, hasRootCauses, nothingWaits, securityOpen])
  const purpose = usePagePurpose() ?? 'The one thing to do first, and where everything stands.'
  const lead: PageLead | null = said?.lead ??
    (allClear ? { headline: 'Nothing needs you right now.', facts: 'It shows here the moment something does.' }
    : openStep && settled ? { headline: `Next: ${plainSetupSteps([openStep])[0]!.label}.`, facts: 'How to do it is right below.' }
    : showFirstReportHero && settled ? { headline: 'Send your first bug report.', facts: 'The button for it is right below.' }
    : settled && needsYou.status !== 'ok' ? { headline: 'What needs you could not be read just now.', facts: 'Refresh Home to try again.' }
    : clearInPart ? { headline: 'Nothing needs you so far.', facts: 'Some checks did not answer. Refresh Home to ask them again.' }
    : null)
  usePublishPageContext({
    route: '/dashboard',
    title: projectName ? `Home · ${projectName}` : 'Home',
    summary,
    criticalCount: needs.length,
    questions: [
      needs[0] ? `Help me with: ${needs[0].text}` : 'Is my app healthy this week?',
      'What changed in the last 24 hours I should know about?',
      'Which page of my app has the most bugs?',
    ],
    actions: [{ id: 'reload-home', label: 'Refresh Home', hint: 'Re-read every Home section', run: () => void reload() }],
  })

  // A resolved "no projects" answer goes to the wizard; a failed setup read keeps the page.
  if (setup.resolved && !setup.hasAnyProject) return <Navigate to="/onboarding" replace />
  if (setupUnread) {
    return <PageState><PageLoadError error={setup.error} onRetry={setup.reload} resource="your setup status" endpoint="/v1/admin/setup" /></PageState>
  }

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-dashboard">
      <Confetti triggerKey={confettiKey} />
      <PageHeaderBar
        title={copy?.title ?? 'Home'}
        description={copy?.description ?? (projectName ? `How ${projectName} is doing right now` : undefined)}
        helpTitle={copy?.help?.title ?? 'About Home'}
        helpWhatIsIt={
          copy?.help?.whatIsIt ??
          'One page per app: is it up and healthy, what needs you, what is shipping, which pages have bugs, and who can reach it.'
        }
        helpUseCases={
          copy?.help?.useCases ?? [
            'Check the site is up and CI on your main branch is green before you start the day',
            'Clear the few things that need you, most costly first',
            'See how many bugs wait for a fix and how far the next release has got',
            'Compare this week with last week',
          ]
        }
        helpHowToUse={copy?.help?.howToUse ?? 'Every number opens the list it counts. Grey lights are not connected yet; their button says how to connect them.'}
        helpRelatedLinks={sparse ? NO_RELATED_LINKS : undefined}
      >
        {/* "1 app needs attention" across every app's connections (Apps, Connections); nothing when all work. */}
        {attention && !attentionRow ? <ConnectionsAttentionLink line={attention} /> : null}
        <FreshnessPill at={lastFetchedAt} isValidating={isValidating} channel={channelState} />
        {/* One refresh for the page: it re-reads the setup steps as well as Home. */}
        <RefreshIconButton
          onClick={() => {
            setup.reload()
            void reload()
            security.reload()
            if (heldAsked) held.reload()
          }}
          loading={isValidating}
          label="Refresh Home"
          showWord
        />
      </PageHeaderBar>

      {!activeProjectId || (error && !data) ? null : (
        <HomeGround
          className={GROUND_BLEED}
          lead={lead}
          reading={!settled}
          purpose={purpose}
          release={data?.release}
          promises={promiseReads.health.data ?? null}
          promisesRead={!!promiseReads.health.data || !!promiseReads.health.error}
          // An app that could not be read is not called new.
          watched={!project || project.report_count > 0}
          canEdit={ent.canEditProject}
          canPause={ent.projectRole === 'owner' || ent.projectRole === 'admin'}
          projectId={activeProjectId}
          ready={!!data && (!!promiseReads.health.data || !!promiseReads.health.error)}
        />
      )}
      <ReadOnlyLine />
      <PagePosture
        slots={[
          { id: 'quota', priority: POSTURE_PRIORITY.nudge, children: <AllowanceRow projectId={activeProjectId} /> },
          {
            id: 'first-report',
            priority: POSTURE_PRIORITY.recommended,
            show: showFirstReportHero,
            children: project ? (
              <FirstReportHero
                projectId={project.project_id}
                projectName={project.project_name}
                onReportSent={() => {
                  setup.reload()
                  void reload()
                }}
              />
            ) : null,
          },
        ]}
      />

      {/* The setup steps, with Fix it on the SDK step. Once the report button checks in, the
          first-report card above sends the test report in place and links the full guide: the
          checklist under it repeated "Send test report" for the same step (ADR 0069). */}
      {openStep && project && !showFirstReportHero && (
        // No refresh icon of its own: the page header's Refresh Home re-reads the steps too.
        <SetupChecklist project={project} mode="banner" adminEndpointHost={setup.data?.admin_endpoint_host} />
      )}

      {error && !data ? (
        <PageLoadError error={error} onRetry={reload} resource="Home" endpoint="/v1/admin/projects/:id/home" />
      ) : !activeProjectId && setup.resolved && !setup.loading ? (
        <NoAppState purpose="see how it is doing" />
      ) : !data || !activeProjectId ? (
        <HomeSkeleton />
      ) : (
        <>
          {firstSteps && (
            <ActivationChecklist
              view={firstSteps}
              quiet={needsYouHasItems || hasRootCauses}
              startingPoint={startingPointOn ? { goal, onChoose: (g) => void setStartingPoint(g, 'home') } : undefined}
            />
          )}
          {phone ? <RunDone /> : null}
          {/* The work in the wide column, the app itself in the quiet one (ADR 0168). On a phone, one after the other. */}
          <div className="ground-columns on-ground" data-testid="home-columns">
            <div className="flex min-w-0 flex-col gap-[var(--page-gap,1rem)]" data-testid="home-lead" data-first-section="">
              {/* Needs you (ADR 0069), one button per item. */}
              {needsYou && (!needsRowEmpty || attentionRow || otherApps) && (
                <div data-first-section="" data-testid="home-needs-row">
                  {!settled && !pageLeads ? <NeedsYouSkeleton /> : <NeedsYouCard
                    section={needsYou}
                    fixFirst={data.fixFirst}
                    gates={shownGates}
                    partial={partial}
                    pending={heldPending || (!!activeProjectId && !security.data && !security.error)}
                    hasReports={!!project && project.report_count > 0}
                    // One "do this next" on the page: the setup step wins while it is open.
                    primaryElsewhere={Boolean(openStep && project)}
                    saidAbove={said?.id ?? null}
                    clearAbove={allClear || clearInPart}
                    userId={user?.id ?? null}
                  />}
                </div>
              )}
              <HealthStrip section={health ?? data.health} hideSetupConnect={sdkStepOpen} projectId={activeProjectId} onChanged={reload} />
              {user?.id && canAct ? <NoticeOffer userId={user.id} newDevice={phone && hasFixes} /> : null}
              {showTrend && <WeekCard section={data.week} visitsOffFor={data.visitsOff ? activeProjectId : null} />}
              {/* The seven promises (spec §3.6 item 3), once the app has reports: on a new app they would
                  only say "not measured" beside the setup steps. */}
              {!sparse && <PromiseTiles projectId={activeProjectId} reads={promiseReads} />}
              {/* Where flow breaks (ADR 0131): area x how it broke, once the app has reports (spec §3.6 item 4). */}
              {!sparse && <FlowBreaksCard projectId={activeProjectId} />}
              {showPages && cards?.sitemap && <SitemapCard section={(shown ?? data).sitemap} visitsOffFor={data.visitsOff ? activeProjectId : null} />}
            </div>
            <aside aria-label="About this app" className="ground-aside" data-testid="home-aside">
              {/* A new app has no numbers yet: the security tile alone, if an audit already found something. */}
              {!sparse ? (
                <>
                  <SecurityLine read={security} projectId={activeProjectId} />
                  <SignOffHero state={held.state} projectId={activeProjectId} />
                  <VoiceBar />
                </>
              ) : securityOpen > 0 || (security.data?.unsorted ?? 0) > 0 || (security.error && !security.data) ? (
                <SecurityLine read={security} projectId={activeProjectId} />
              ) : null}
              {!sparse && <OnTheWay section={data.release} projectId={activeProjectId} />}
              {sparse && showPages && cards?.release ? <ReleaseCard section={data.release} projectId={activeProjectId} /> : null}
              <AppCard section={data.app} projectId={activeProjectId} />
              <AccessCard
                section={data.access}
                // The Activity log is on every plan now (ADR 0090); it stays one
                // click away under Team so Home keeps its control budget (ADR 0069).
                auditLog={false}
                showFixHistory={hasFixes || !sparse}
                showUserActivity={hasVisits || !sparse}
                sdkLinkElsewhere={(needsYou?.data ?? []).some((n) => ctaTarget(n.action.to) === '/connect')}
              />
              {/* The last Screens check in one line, with a link (re-check 2026-12-01, N12). No check yet: nothing. */}
              <ScreensCard projectId={activeProjectId} />
              {cards?.activity && <ActivityCard section={(shown ?? data).activity} />}
            </aside>
          </div>

          {/* The first steps say the same journey with a button, so the explainer waits until they are done. */}
          {!firstSteps && <HowThisWorks defaultOpen={!!project && project.report_count === 0} />}
        </>
      )}
    </div>
  )
}

/**
 * Loading Home: Needs you and the app card only (P1.9; ADR 0069 hides a card with no data, so
 * eight grey cards promised six that often never came).
 */
function HomeSkeleton() {
  return (
    <div className="space-y-3 [&>.layout-section:first-child]:border-t-0 [&>.layout-section:first-child]:pt-0" aria-busy="true" aria-label="Loading Home" data-testid="home-skeleton">
      <NeedsYouSkeleton />
      <div className="grid gap-3 lg:grid-cols-12 [&>*]:min-w-0">
        <div className="lg:col-span-5">
          <AppCardSkeleton />
        </div>
      </div>
    </div>
  )
}
