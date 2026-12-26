import { legacyHubRoutes } from './lib/pageHubs'
import { ConsoleRootRedirect } from './lib/consoleRootRedirect'
import { FirstRunGate } from './components/FirstRunGate'
import { OperatorRoute } from './components/OperatorRoute'
import { HubRedirect } from './components/PageHubView'
import { lazy, Suspense, useEffect } from 'react'
import { Routes, Route, Navigate, useLocation, useParams } from 'react-router-dom'
import { AuthProvider, useAuth } from './lib/auth'
import { Layout } from './components/Layout'
import { TesterLayout } from './components/tester/TesterLayout'
import { LoginPage } from './pages/LoginPage'
import { AuthConfirmPage } from './pages/AuthConfirmPage'
import { ResetPasswordPage } from './pages/ResetPasswordPage'
import { SetupGatePage } from './pages/SetupGatePage'
import { checkEnv } from './lib/env'
import type { ReactNode } from 'react'
import { Loading } from './components/ui'
import { ErrorBoundary, RouteErrorBoundary } from './components/ErrorBoundary'
import { EditorialErrorState } from './components/EditorialErrorState'
import { NOT_FOUND_GUIDE } from './lib/fieldGuide'
import { ToastProvider } from './lib/toast'
import { UpgradePromptHost } from './components/billing/UpgradePrompt'
import { CheckoutReturnRedirect } from './components/CheckoutReturnRedirect'
import { SignOutFailedHost } from './components/security/SignOutFailedHost'
import { TwoStepRequiredHost } from './components/security/TwoStepRequiredHost'
import { SecondStepGate, SignInSecondStepHost } from './components/security/SignInSecondStepHost'
import { loginPathForLocation } from './lib/authRedirect'
import { PAYOUT_SETUP_PATHS } from './lib/payoutSetupReturn'
import { mcpManualRedirectTarget } from './lib/mcpManualRedirect'
import { OfflineBanner } from './components/OfflineBanner'
import { NewVersionBanner } from './components/NewVersionBanner'
import { useIconNumber } from './lib/useIconNumber'
import { useSessionWatcher } from './lib/sessionWatcher'
import { initMushiSelf } from './lib/mushi-self'
import { recordRouteView } from './lib/routeViews'
import { setupCopilotRedirectTarget } from './lib/setupCopilotView'
import { RetiredPageRedirect } from './lib/retiredPages'

// SentryRoutes = Routes (no wrapper).
//
// withSentryReactRouterV7Routing(Routes) causes a React hooks-order violation
// in React 19 + StrictMode (double-render): "Previous useContext, Next useRef".
// This triggers "Internal React error: Expected static flag was missing" and
// random SPA navigations (the component tree re-mounts mid-session).
//
// Route-transaction names are parameterised via reactRouterV7BrowserTracingIntegration
// (createRoutesFromChildren + matchRoutes) in lib/sentry.ts. Full parametrised
// naming via createBrowserRouter is deferred — the Sentry wrapper triggers a
// React 19 StrictMode hooks-order violation with the current Routes setup.
const SentryRoutes = Routes

const envStatus = checkEnv()

const ContentQualityPage = lazy(() => import('./pages/ContentQualityPage').then(m => ({ default: m.ContentQualityPage })))
const ReportsPage = lazy(() => import('./pages/ReportsPage').then(m => ({ default: m.ReportsPage })))
const SignalsPage = lazy(() => import('./pages/SignalsPage').then(m => ({ default: m.SignalsPage })))
const ReportDetailPage = lazy(() => import('./pages/ReportDetailPage').then(m => ({ default: m.ReportDetailPage })))
const SettingsPage = lazy(() => import('./pages/SettingsPage').then(m => ({ default: m.SettingsPage })))
const ProjectsPage = lazy(() => import('./pages/ProjectsPage').then(m => ({ default: m.ProjectsPage })))
const DLQPage = lazy(() => import('./pages/DLQPage').then(m => ({ default: m.DLQPage })))
const GraphPage = lazy(() => import('./pages/GraphPage').then(m => ({ default: m.GraphPage })))
const InventoryPage = lazy(() => import('./pages/InventoryPage').then(m => ({ default: m.InventoryPage })))
const JudgePage = lazy(() => import('./pages/JudgePage').then(m => ({ default: m.JudgePage })))
const QueryPage = lazy(() => import('./pages/QueryPage').then(m => ({ default: m.QueryPage })))
const ResearchPage = lazy(() => import('./pages/ResearchPage').then(m => ({ default: m.ResearchPage })))
// Fixes is the one merge queue (ADR 0075 batch 2): Pipeline, Pull requests and
// Timeline are its views now, and /pipeline, /repo, /timeline redirect there.
const FixesHubPage = lazy(() => import('./pages/FixesHubPage').then(m => ({ default: m.FixesHubPage })))
const FixesHeldPage = lazy(() => import('./pages/FixesHeldPage').then(m => ({ default: m.FixesHeldPage })))
const PromisesPage = lazy(() => import('./pages/PromisesPage').then(m => ({ default: m.PromisesPage })))
const VoicePage = lazy(() => import('./pages/VoicePage').then(m => ({ default: m.VoicePage })))
const SlackLinkPage = lazy(() => import('./pages/SlackLinkPage').then(m => ({ default: m.SlackLinkPage })))
const FullStackAuditPage = lazy(() => import('./pages/FullStackAuditPage').then(m => ({ default: m.FullStackAuditPage })))
const ChecksPage = lazy(() => import('./pages/ChecksPage').then(m => ({ default: m.ChecksPage })))
const ApprovalsPage = lazy(() => import('./pages/ApprovalsPage').then(m => ({ default: m.ApprovalsPage })))
const RecipePage = lazy(() => import('./pages/RecipePage').then(m => ({ default: m.RecipePage })))
const CiPage = lazy(() => import('./pages/CiPage').then(m => ({ default: m.CiPage })))
const OpsPage = lazy(() => import('./pages/OpsPage').then(m => ({ default: m.OpsPage })))
const ProvidersPage = lazy(() => import('./pages/ProvidersPage').then(m => ({ default: m.ProvidersPage })))
const RevenuePage = lazy(() => import('./pages/RevenuePage').then(m => ({ default: m.RevenuePage })))
const CreditsPage = lazy(() => import('./pages/CreditsPage').then(m => ({ default: m.CreditsPage })))
const DesignPage = lazy(() => import('./pages/DesignPage').then(m => ({ default: m.DesignPage })))
const TeamPage = lazy(() => import('./pages/TeamPage').then(m => ({ default: m.TeamPage })))
const DashboardPage = lazy(() => import('./pages/DashboardPage').then(m => ({ default: m.DashboardPage })))
const UxRunsPage = lazy(() => import('./pages/UxRunsPage').then(m => ({ default: m.UxRunsPage })))
const ScreensPage = lazy(() => import('./pages/ScreensPage').then(m => ({ default: m.ScreensPage })))
const SecurityPage = lazy(() => import('./pages/SecurityPage').then(m => ({ default: m.SecurityPage })))
const FirstUserTestPage = lazy(() => import('./pages/FirstUserTestPage').then(m => ({ default: m.FirstUserTestPage })))
const PersonasPage = lazy(() => import('./pages/PersonasPage').then(m => ({ default: m.PersonasPage })))
const JourneysPage = lazy(() => import('./pages/JourneysPage').then(m => ({ default: m.JourneysPage })))
const AppsPage = lazy(() => import('./pages/AppsPage').then(m => ({ default: m.AppsPage })))
const PromptLabPage = lazy(() => import('./pages/PromptLabPage').then(m => ({ default: m.PromptLabPage })))
const IntegrationsPage = lazy(() => import('./pages/IntegrationsPage').then(m => ({ default: m.IntegrationsPage })))
import { IntegrationsRouteGate } from './pages/IntegrationsRouteGate'
import { IconRewards } from './components/icons'
const ConnectPage = lazy(() => import('./pages/ConnectPage').then(m => ({ default: m.ConnectPage })))
const McpPage = lazy(() => import('./pages/McpPage').then(m => ({ default: m.McpPage })))
const OnboardingPage = lazy(() => import('./pages/OnboardingPage').then(m => ({ default: m.OnboardingPage })))
const FeedbackPage = lazy(() => import('./pages/FeedbackPage').then(m => ({ default: m.FeedbackPage })))
const HealthPage = lazy(() => import('./pages/HealthPage').then(m => ({ default: m.HealthPage })))
const QaCoveragePage = lazy(() => import('./pages/QaCoveragePage').then(m => ({ default: m.QaCoveragePage })))
const AntiGamingPage = lazy(() => import('./pages/AntiGamingPage').then(m => ({ default: m.AntiGamingPage })))
const RewardsPage = lazy(() => import('./pages/RewardsPage').then(m => ({ default: m.RewardsPage })))
const TesterSubmissionsReviewPage = lazy(() =>
  import('./pages/TesterSubmissionsReviewPage').then(m => ({ default: m.TesterSubmissionsReviewPage })),
)
const LessonsPage = lazy(() => import('./pages/LessonsPage').then(m => ({ default: m.LessonsPage })))
const ReleasesPage = lazy(() => import('./pages/ReleasesPage').then(m => ({ default: m.ReleasesPage })))
const IteratePage = lazy(() => import('./pages/IteratePage').then(m => ({ default: m.IteratePage })))
const SkillPipelinesPage = lazy(() => import('./pages/SkillPipelinesPage').then(m => ({ default: m.SkillPipelinesPage })))
const NotificationsPage = lazy(() => import('./pages/NotificationsPage').then(m => ({ default: m.NotificationsPage })))
const OrganizationSettingsPage = lazy(() => import('./pages/OrganizationSettingsPage').then(m => ({ default: m.OrganizationSettingsPage })))
const AcceptInvitePage = lazy(() => import('./pages/AcceptInvitePage').then(m => ({ default: m.AcceptInvitePage })))
const ReporterEmailLinkPage = lazy(() => import('./pages/ReporterEmailLinkPage').then(m => ({ default: m.ReporterEmailLinkPage })))
const PayoutSetupReturnPage = lazy(() => import('./pages/PayoutSetupReturnPage').then(m => ({ default: m.PayoutSetupReturnPage })))
const CliAuthPage = lazy(() => import('./pages/CliAuthPage').then(m => ({ default: m.CliAuthPage })))
const McpAuthPage = lazy(() => import('./pages/McpAuthPage').then(m => ({ default: m.McpAuthPage })))
// Phase 2c (2026-04-27) — operator-only signup directory. Lazy-loaded
// like every other route so the bundle cost is zero for non-operators.
// The page itself re-checks `isSuperAdmin` and renders an opaque "Page
// not found" if a non-operator deep-links here.
const UsersPage = lazy(() => import('./pages/UsersPage').then(m => ({ default: m.UsersPage })))
// Migration Hub Phase 2 (2026-04-29) — popup target used by the docs site
// (apps/docs/lib/migrationProgress.ts → openAdminAuthBridge) to forward a
// short-lived access token via postMessage. Mounted INSIDE ProtectedRoute
// so unauthenticated callers go through /login first, then come back here.
const DocsBridgePage = lazy(() => import('./pages/DocsBridgePage').then(m => ({ default: m.DocsBridgePage })))
const ExplorePage = lazy(() => import('./pages/ExplorePage').then(m => ({ default: m.ExplorePage })))

// Mushi Bounties — tester portal pages (lazy, separate chunk so devs never load them)
const TesterHomePage = lazy(() => import('./pages/tester/TesterHomePage').then(m => ({ default: m.TesterHomePage })))
const TesterAppsPage = lazy(() => import('./pages/tester/TesterAppsPage').then(m => ({ default: m.TesterAppsPage })))
const TesterWalletPage = lazy(() => import('./pages/tester/TesterWalletPage').then(m => ({ default: m.TesterWalletPage })))
const TesterSettingsPage = lazy(() => import('./pages/tester/TesterSettingsPage').then(m => ({ default: m.TesterSettingsPage })))
const TesterLearnPage = lazy(() => import('./pages/tester/TesterLearnPage').then(m => ({ default: m.TesterLearnPage })))
const TesterSubmissionsPage = lazy(() => import('./pages/tester/TesterSubmissionsPage').then(m => ({ default: m.TesterSubmissionsPage })))

/**
 * NotFoundPage — rendered for any unknown route the SPA's React Router
 * matches. Uses the editorial fallback so the visitor's experience is
 * consistent whether the page is missing or crashed. Echoes the path
 * they typed back so they can see the typo without opening devtools.
 *
 * Auth-state aware: signed-in visitors are sent to `/dashboard` (their
 * actual home); anon visitors are sent to `/` (the public landing). We
 * deliberately do not redirect — the visitor stays on the wrong URL so
 * the address bar reflects the truth and the back button works.
 */
function NotFoundPage() {
  const { pathname } = useLocation()
  const { session } = useAuth()
  const home = session
    ? { href: '/dashboard', label: 'Back to dashboard' }
    : { href: '/', label: 'Back to home' }
  // In the current routing tree, NotFoundPage is mounted under the
  // `/*` protected route (after ProtectedRoute → Layout), so anonymous
  // visitors are typically bounced to /login before they ever reach
  // this component. We still keep the `session`-aware copy/links as a
  // defensive fallback in case the routing changes or auth state is
  // transient on first paint. Either way, this renders INSIDE Layout's
  // `<main id="main-content">`, so EditorialErrorState's default wrapper
  // (`<section>`) is what we want — using `<main>` here would create
  // the nested-main landmark the Copilot review flagged.
  return (
    <EditorialErrorState
      eyebrow="404 · not found"
      mascot={NOT_FOUND_GUIDE}
      headline={
        <>
          We can't find <em>that page</em>.
        </>
      }
      lead={
        session
          ? "No page of the console has this address. It may have moved or been renamed."
          : "No page here has this address. It may have moved or been renamed."
      }
      detail={
        <code className="break-all rounded bg-surface-overlay px-1.5 py-0.5">
          {pathname}
        </code>
      }
      primary={home}
      secondary={{
        href: 'https://kensaur.us/mushi-mushi/docs/',
        label: 'Open docs',
        external: true,
      }}
    />
  )
}

function SetupCopilotRedirect() {
  const { search } = useLocation()
  return <Navigate to={setupCopilotRedirectTarget(search)} replace />
}

/**
 * McpManualRedirect — legacy alias from Connect unification; canonical MCP
 * console lives at /mcp (sidebar "Agent help"). "Manual" is the copy-paste
 * config, so it opens the Setup tab, not Summary.
 */
function McpManualRedirect() {
  const { search } = useLocation()
  return <Navigate to={mcpManualRedirectTarget(search)} replace />
}
/**
 * QaCoverageRedirect — handles legacy Slack notification URLs that used the
 * old path format `/projects/:pid/qa-coverage/:storyId`. Slack notifications
 * sent before Jun 11 2026 used this format; we now redirect to the canonical
 * query-param deep-link `/qa-coverage?project=:pid&story=:storyId` so the
 * QA Coverage page can auto-switch the project and open the story drawer.
 */
function QaCoverageRedirect() {
  const { pid, storyId } = useParams<{ pid: string; storyId: string }>()
  const query = new URLSearchParams({
    project: pid ?? '',
    story: storyId ?? '',
  }).toString()
  return (
    <Navigate
      to={`/qa-coverage?${query}`}
      replace
    />
  )
}

/** A content check had a page of its own until 2026-12-24: old links open it beside its list. */
function ContentIssueRedirect() {
  const { id = '' } = useParams<{ id: string }>()
  const { search } = useLocation()
  const query = new URLSearchParams(search)
  query.set('issue', id)
  return <Navigate to={`/content?${query}`} replace />
}

/** The marketplace's "Join to test" comes back here after sign-in: the Apps page, at that app. */
function TesterAppRedirect() {
  const { slug = '' } = useParams<{ slug: string }>()
  return <Navigate to={`/tester/apps?highlight=${encodeURIComponent(slug)}`} replace />
}

function PasswordRecoveryGate({ children }: { children: ReactNode }) {
  const { isPasswordRecovery } = useAuth()
  const { pathname } = useLocation()
  // Allow /reset-password through so the destination route can actually mount.
  // Without this, the gate redirects in a loop and ResetPasswordPage never renders.
  if (isPasswordRecovery && pathname !== '/reset-password') {
    return <Navigate to="/reset-password" replace />
  }
  return <>{children}</>
}

function PageLoading() {
  return <div className="flex h-full min-h-0 items-center justify-center"><Loading text="Loading…" /></div>
}

function ProtectedRoute({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth()
  const location = useLocation()
  if (loading) return <PageLoading />
  if (!session) return <Navigate to={loginPathForLocation(location)} replace state={{ from: location }} />
  return <SecondStepGate fallback={<PageLoading />}>{children}</SecondStepGate>
}

/**
 * TesterRoute — like ProtectedRoute but:
 *   1. Redirects unauthenticated visitors to /login?as=tester
 *   2. Wave 9: Self-hosted instances see an upgrade CTA instead of the tester portal.
 *      The marketplace is cloud-only (per plan spec).
 */
function TesterRoute({ children }: { children: ReactNode }) {
  const { session, loading } = useAuth()
  const location = useLocation()
  if (loading) return <PageLoading />
  // Wave 9 self-host gate: marketplace is cloud-only.
  if (envStatus.mode === 'self-hosted') {
    return (
      <div className="flex h-full min-h-0 items-center-safe justify-center overflow-y-auto p-8">
        <div className="max-w-md text-center space-y-4">
          <IconRewards className="mx-auto size-6 text-fg-secondary" />
          <h1 className="text-lg font-semibold">Mushi Mushi Bounties requires Mushi Mushi Cloud</h1>
          <p className="text-sm text-fg-muted">Needs a Mushi Mushi Cloud account on Studio or higher.</p>
          <a
            href="https://kensaur.us/mushi-mushi/pricing"
            className="inline-block rounded-md bg-brand px-4 py-2 text-sm font-medium text-brand-fg hover:bg-brand-hover motion-safe:transition-opacity"
          >
            Upgrade to Mushi Mushi Cloud →
          </a>
        </div>
      </div>
    )
  }
  if (!session) return <Navigate to={`/login?as=tester&next=${encodeURIComponent(location.pathname + location.search)}`} replace />
  return <SecondStepGate fallback={<PageLoading />}>{children}</SecondStepGate>
}

function ResilienceLayer() {
  useSessionWatcher()
  useIconNumber()
  return (
    <>
      <OfflineBanner />
      <NewVersionBanner />
    </>
  )
}

/** Lazy-initialises the Mushi self-dogfood SDK.
 *  Init is NOT gated on the session: the SDK authenticates with its own
 *  project API key, and a logged-out visitor hitting a broken login page is
 *  exactly who must still be able to report a bug (red-team #12 — reports
 *  used to be silently discarded pre-login). The session effect only
 *  attributes reports once the user is known. */
function MushiSelfMount() {
  const { session } = useAuth()
  useEffect(() => {
    void initMushiSelf(session ? { userId: session.user.id } : undefined)
  }, [session?.user?.id])
  return null
}

/** One `route_viewed` per console page per day, signed-in people only (lib/routeViews.ts). */
function RouteViewTracker() {
  const { session } = useAuth()
  const { pathname } = useLocation()
  const signedIn = Boolean(session)
  useEffect(() => {
    if (signedIn) recordRouteView(pathname)
  }, [pathname, signedIn])
  return null
}

export function App() {
  if (envStatus.mode === 'self-hosted' && !envStatus.ready) {
    return <SetupGatePage env={envStatus} />
  }

  return (
    <AuthProvider>
      <ToastProvider>
      {/* App shell — one viewport, one primary scroll surface, so we never
          get body + <main> double scrollbars. */}
      <div className="flex h-dvh min-h-0 flex-col overflow-hidden">
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
      <ResilienceLayer />
      <MushiSelfMount />
      <UpgradePromptHost />
      <TwoStepRequiredHost />
      <SignOutFailedHost />
      <SignInSecondStepHost>
      <SecondStepGate><RouteViewTracker /></SecondStepGate>
      <PasswordRecoveryGate>
      {/* Outer ErrorBoundary — catches render errors on PUBLIC pages too
          (PublicHomePage, LoginPage, ResetPasswordPage, the invite-accept
          flow). Without this, a crash in one of those routes would render
          a blank screen to a visitor who hasn't even authenticated yet —
          worst impression possible. The inner boundary inside
          ProtectedRoute still catches lazy-chunk crashes per-page so the
          editorial fallback can render inside the Layout chrome and offer
          "back to dashboard" instead of "back to home". */}
      <ErrorBoundary source="app-shell">
      <Routes>
        {/* The marketing landing lives at the product root (kensaur.us/mushi-mushi/),
            served by the docs static export via the CloudFront internal rewrite
            (scripts/cloudfront-mushi-spa-router.js). The admin SPA root
            (/mushi-mushi/admin/) is the app itself, so `/` bounces to /reports
            and keeps the query (`?project=`) and hash. ProtectedRoute redirects
            to /login when unauthenticated.
            (Retired PublicHomePage so the noindex admin shell no longer duplicates
            the indexable landing.) */}
        <Route path="/" element={<ConsoleRootRedirect />} />
        <Route path="/login" element={<LoginPage />} />
        {/* Bare /signup lands directly on the signup form instead of bouncing
            through ProtectedRoute -> /login (see docs/pricing.mdx CTA and
            LoginPage's pathname-based initial mode). */}
        <Route path="/signup" element={<LoginPage />} />
        <Route path="/reset-password" element={<ResetPasswordPage />} />
        {/* Public: the confirmation email links here (token hash, own domain). */}
        <Route path="/auth/confirm" element={<AuthConfirmPage />} />
        {/* Public: an app's end user confirms or stops report-update emails
            (Plan 018). The token in the link is the credential. */}
        <Route
          path="/email/reporter"
          element={
            <Suspense fallback={<Loading text="Loading…" />}>
              <ReporterEmailLinkPage />
            </Suspense>
          }
        />
        {/* Public: Stripe Connect sends an app's end user back here after payout setup, or when
            the setup link ran out (POST /v1/sdk/me/payout/onboard). Not console members. */}
        <Route
          path={PAYOUT_SETUP_PATHS.done}
          element={
            <Suspense fallback={<Loading text="Loading…" />}>
              <PayoutSetupReturnPage state="done" />
            </Suspense>
          }
        />
        <Route
          path={PAYOUT_SETUP_PATHS.expired}
          element={
            <Suspense fallback={<Loading text="Loading…" />}>
              <PayoutSetupReturnPage state="expired" />
            </Suspense>
          }
        />
        <Route
          path="/invite/accept"
          element={
            <SecondStepGate fallback={<PageLoading />}>
              <Suspense fallback={<Loading text="Loading invite..." />}>
                <AcceptInvitePage />
              </Suspense>
            </SecondStepGate>
          }
        />
        {/* Public marketing page — not auth-gated; takes precedence over the
            auth-gated /integrations route inside ProtectedRoute because React
            Router v6 picks the more-specific match over `/*`. The admin
            integration config is available at /integrations/config. */}
        <Route path="/integrations" element={<SecondStepGate fallback={<PageLoading />}><IntegrationsRouteGate /></SecondStepGate>} />
        {/* Mushi Bounties — tester portal shell mirrors admin Layout; purple portal theme. */}
        <Route
          path="/tester"
          element={
            <TesterRoute>
              <ErrorBoundary source="tester-portal">
                <TesterLayout />
              </ErrorBoundary>
            </TesterRoute>
          }
        >
          <Route index element={<TesterHomePage />} />
          <Route path="apps" element={<TesterAppsPage />} />
          <Route path="apps/:slug" element={<TesterAppRedirect />} />
          <Route path="wallet" element={<TesterWalletPage />} />
          <Route path="learn" element={<TesterLearnPage />} />
          <Route path="settings" element={<TesterSettingsPage />} />
          <Route path="submissions" element={<TesterSubmissionsPage />} />
          <Route path="*" element={<Navigate to="/tester" replace />} />
        </Route>
        <Route
          path="/*"
          element={
            <ProtectedRoute>
              <Layout>
                {/* Route-keyed: a crash on one page must not brick every
                    later route. Before this, IteratePage throwing left
                    /dashboard and /reports on the fallback until a reload. */}
                <RouteErrorBoundary source="protected-route">
                <Suspense fallback={<Loading text="Loading…" />}>
                <SentryRoutes>
                  {/* Plan 021: pages that are views of Apps, Mushi health or Team now
                      (lib/pageHubs.ts) redirect there with the query kept. */}
                  {legacyHubRoutes().map(({ path, hub, viewId }) => (
                    <Route key={path} path={path} element={<HubRedirect hub={hub} viewId={viewId} />} />
                  ))}
                  <Route path="/team" element={<TeamPage />} />
                  {/* Stripe Checkout returns here (STRIPE_SUCCESS_URL / STRIPE_CANCEL_URL defaults); lib/billingFunnel.ts. */}
                  <Route path="/billing/success" element={<CheckoutReturnRedirect outcome="success" />} />
                  <Route path="/billing/cancel" element={<CheckoutReturnRedirect outcome="cancelled" />} />
                  <Route path="/dashboard" element={<FirstRunGate><DashboardPage /></FirstRunGate>} />
                  <Route path="/console" element={<Navigate to="/dashboard" replace />} />
                  {/* The list and the bug opened from it are one page: the list stays mounted beside the bug.
                      FirstRunGate acts on /reports only (lib/firstRun): a link to one bug always opens it. */}
                  <Route path="/reports" element={<FirstRunGate><ReportsPage /></FirstRunGate>}>
                    <Route path=":id" element={<ReportDetailPage />} />
                  </Route>
                  {/* Review r4 P2-11b: Signals is a page of its own, not the Bugs page's ?view=signals. */}
                  <Route path="/signals" element={<FirstRunGate><SignalsPage /></FirstRunGate>} />
                  <Route path="/content" element={<ContentQualityPage />} />
                  <Route path="/content/:id" element={<ContentIssueRedirect />} />
                  <Route path="/projects" element={<ProjectsPage />} />
                  <Route path="/settings" element={<SettingsPage />} />
                  <Route path="/queue" element={<OperatorRoute><DLQPage /></OperatorRoute>} />
                  <Route path="/graph" element={<GraphPage />} />
                  <Route path="/inventory" element={<InventoryPage />} />
                  <Route path="/judge" element={<OperatorRoute><JudgePage /></OperatorRoute>} />
                  <Route path="/query" element={<OperatorRoute><QueryPage /></OperatorRoute>} />
                  <Route path="/research" element={<ResearchPage />} />
                  <Route path="/fixes" element={<FixesHubPage />} />
                  {/* Sign-offs and Promises (owner's North Star UI spec, 2026-12-14, §3.2, §3.4). */}
                  <Route path="/sign-offs" element={<FixesHeldPage />} />
                  <Route path="/promises" element={<PromisesPage />} />
                  {/* Merges and fixes an API key asked for, waiting for a person (ADR 0088). */}
                  <Route path="/approvals" element={<ApprovalsPage />} />
                  <Route path="/voice" element={<VoicePage />} />
                  <Route path="/fullstack-audit" element={<FullStackAuditPage />} />
                  <Route path="/checks" element={<ChecksPage />} />
                  <Route path="/recipe" element={<RecipePage />} />
                  <Route path="/ci" element={<CiPage />} />
                  <Route path="/providers" element={<OperatorRoute><ProvidersPage /></OperatorRoute>} />
                  <Route path="/revenue" element={<OperatorRoute><RevenuePage /></OperatorRoute>} />
                  <Route path="/ops" element={<OpsPage />} />
                  <Route path="/credits" element={<CreditsPage />} />
                  <Route path="/design" element={<DesignPage />} />
                  <Route path="/ux-runs" element={<UxRunsPage />} />
                  <Route path="/screens" element={<ScreensPage />} />
                  <Route path="/security" element={<SecurityPage />} />
                  <Route path="/first-user-test" element={<FirstUserTestPage />} />
                  <Route path="/personas" element={<PersonasPage />} />
                  <Route path="/journeys" element={<JourneysPage />} />
                  <Route path="/portfolio" element={<AppsPage />} />
                  <Route path="/prompt-lab" element={<OperatorRoute><PromptLabPage /></OperatorRoute>} />
                  <Route path="/fine-tuning" element={<Navigate to="/prompt-lab?tab=fine-tuning" replace />} />
                  <Route path="/marketplace" element={<RetiredPageRedirect path="/marketplace" />} />
                  <Route path="/integrations/config" element={<IntegrationsPage />} />
                  <Route path="/mcp" element={<McpPage />} />
                  <Route path="/mcp/manual" element={<McpManualRedirect />} />
                  <Route path="/connect" element={<ConnectPage />} />
                  <Route path="/onboarding" element={<OnboardingPage />} />
                  <Route
                    path="/cli-auth"
                    element={
                      <Suspense fallback={<Loading text="Loading…" />}>
                        <CliAuthPage />
                      </Suspense>
                    }
                  />
                  {/* OAuth consent page for MCP client login (claude mcp login, Cursor, VS Code) */}
                  <Route
                    path="/mcp-auth"
                    element={
                      <Suspense fallback={<Loading text="Loading…" />}>
                        <McpAuthPage />
                      </Suspense>
                    }
                  />
                  {/* One setup path (Plan 021): Setup Copilot is the Diagnose tab of /onboarding. */}
                  <Route path="/setup-copilot" element={<SetupCopilotRedirect />} />
                  <Route path="/feedback" element={<FeedbackPage />} />
                  <Route path="/feature-board" element={<RetiredPageRedirect path="/feature-board" />} />
                  <Route path="/health" element={<HealthPage />} />
                  <Route path="/qa-coverage" element={<QaCoveragePage />} />
                  {/* Legacy Slack notification link format → redirect to query-param deep-link */}
                  <Route path="/projects/:pid/qa-coverage/:storyId" element={<QaCoverageRedirect />} />
                  <Route path="/anti-gaming" element={<AntiGamingPage />} />
                  <Route path="/rewards" element={<RewardsPage />} />
                  <Route path="/rewards/tester-review" element={<TesterSubmissionsReviewPage />} />
                  <Route path="/lessons" element={<LessonsPage />} />
                  <Route path="/releases" element={<ReleasesPage />} />
                  <Route path="/iterate" element={<IteratePage />} />
                  <Route path="/skills" element={<SkillPipelinesPage />} />
                  <Route path="/experiments" element={<RetiredPageRedirect path="/experiments" />} />
                  <Route path="/notifications" element={<NotificationsPage />} />
                  {/* ADR 0093: finish linking a Slack user to your account (one-time link from a Slack button). */}
                  <Route path="/slack/link" element={<SlackLinkPage />} />
                  <Route path="/org/:slug/settings/*" element={<OrganizationSettingsPage />} />
                  {/* To-do (/inbox, /todo) retired into the Fixes queue (ADR 0075 batch 2): legacyHubRoutes redirects them with the query kept. */}
                  <Route path="/explore" element={<ExplorePage />} />
                  <Route path="/users" element={<UsersPage />} />
                  <Route path="/docs-bridge" element={<DocsBridgePage />} />
                  <Route path="*" element={<NotFoundPage />} />
                </SentryRoutes>
                </Suspense>
                </RouteErrorBoundary>
              </Layout>
            </ProtectedRoute>
          }
        />
      </Routes>
      </ErrorBoundary>
      </PasswordRecoveryGate>
      </SignInSecondStepHost>
      </div>
      </div>
      </ToastProvider>
    </AuthProvider>
  )
}
