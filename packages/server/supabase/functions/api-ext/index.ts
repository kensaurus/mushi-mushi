/**
 * FILE: packages/server/supabase/functions/api-ext/index.ts
 * PURPOSE: The overflow half of the admin API.
 *
 *          Supabase refuses a function whose source is over its deployment
 *          size limit, and `api` crossed it on 2026-10-21 (HTTP 413). These
 *          self-contained route groups run here instead; `api` forwards their
 *          paths (`_shared/edge-proxy.ts`), so clients keep calling
 *          `/functions/v1/api/v1/...`. CORS stays in `api`, which answers the
 *          browser; every route here runs its own auth on the forwarded
 *          headers. The route files stay under `api/routes/` so the route
 *          manifest and the surface-parity check keep reading them.
 *
 *          Routes here: CI runners, placement and the real bill (Plan 022), CI cost fix PRs
 *          (ADR 0047) and their one-PR-per-repo bundles, inventory, Ask Mushi,
 *          verified fixes (Plan 024),
 *          the merge queue (ADR 0041; in api-repo since 2026-12-17), skill runs (ADR 0042), local review
 *          follow-ups for `mushi work` PRs (ADR 0032 amendment 2026-10-24),
 *          SDK health and its fix tasks, the pipeline view and its actions,
 *          the tester marketplace (tester portal, public marketplace and
 *          roadmap, submission and redemption review, Tremendous webhook),
 *          the per-app Home, setup gaps and the release batch (console ops
 *          plan P1), the Health check registry (plan-simplicity-2026-10 Phase 1),
 *          the public free Production Check and
 *          scoreboard (docs /check and /proof, GTM plan November 2026), and the
 *          cookieless landing page-view count with the daily GTM scorecard
 *          (landing-visits.ts),
 *          the org's accounts and domains register (accounts-register.ts, 2026-11-18),
 *          the Ops hub (ops.ts: app events, the Ops feed, the team's Slack
 *          bot commands and buttons, added 2026-11-17), the operator's
 *          Providers & AI routes proxy to kensaurus-ops (kensaurus-ops.ts, 2026-11-18),
 *          Connected apps (mcp-connections.ts, 2026-12-04),
 *          moved 2026-11-11 to make room in `api` for the runner push and the
 *          worker heartbeat, which `api` now serves itself (one invocation
 *          each instead of two). api-ext still registers those two routes for
 *          callers that reach it directly.
 *
 *          The loop's route groups (UX runs, fresh-eyes runs, the UX scorecard,
 *          timeline, captures, personas, security proof, release kits,
 *          fine-tuning) run in `api-loop` (2026-11-27,
 *          api-ext over the deployment size limit), and so do known holes in
 *          dependencies (ADR 0038) and repo clean-up (ADR 0051) since 2026-11-30.
 *          SDK upgrade PRs run in `api-repo` since 2026-12-09 (api-ext over its
 *          upload budget), and skill runs since 2026-12-16 (the same budget).
 *          Agent skills run in `api-work` since 2027-01-01 (the same budget).
 */

import { Hono } from 'npm:hono@4'
import type { Variables } from '../api/types.ts'
import { ensureSentry, sentryHonoErrorHandler } from '../_shared/sentry.ts'
import { requestLoggingMiddleware } from '../_shared/request-logging.ts'
import { wholeNumberPaging } from '../_shared/paging-params.ts'
import { retryAfterOnLimits } from '../_shared/retry-after.ts'
import { routeGuard } from '../_shared/route-guard.ts'
import { ROUTE_KEYS } from './route-keys.generated.ts'
import { stdioMcpUsage } from '../_shared/mcp-stdio-usage.ts'
import { defaultBodyLimit } from '../_shared/body-limit.ts'
import { answerAfterBody } from '../_shared/read-body-capped.ts'
import { proxyToFunction } from '../_shared/edge-proxy.ts'
import { decodeBody } from '../_shared/encoded-body.ts'
import { registerCiRoutes } from '../api/routes/ci.ts'
import { registerReportPipelineRoutes } from '../api/routes/report-pipeline.ts'
import { registerCiPlacementRoutes } from '../api/routes/ci-placement.ts'
import { registerCiBillRoutes } from '../api/routes/ci-bill.ts'
import { registerCiCostFixRoutes } from '../api/routes/ci-cost-fix.ts'
import { registerCiCostFixBundleRoutes } from '../api/routes/ci-cost-fix-bundle.ts'
import { registerInventoryRoutes } from '../api/routes/inventory.ts'
import { registerAskMushiRoutes } from '../api/routes/ask-mushi.ts'
import { registerFeatureBoardRoutes } from '../api/routes/feature-board.ts'
import { registerVerifyRoutes } from '../api/routes/verify.ts'
import { registerModernizationHealthSuperRoutes } from '../api/routes/modernization-health-super.ts'
import { registerAnthropicModelRoutes } from '../api/routes/anthropic-models.ts'
import { registerQaCoverageRoutes } from '../api/routes/qa-coverage.ts'
import { registerFullstackAuditRoutes } from '../api/routes/fullstack-audit.ts'
import { registerSiteAuditRoutes } from '../api/routes/site-audit.ts'
import { registerSearchRankRoutes } from '../api/routes/search-rank.ts'
import { registerLocalFollowupRoutes } from '../api/routes/local-followups.ts'
import { registerSdkHealthRoutes } from '../api/routes/sdk-health.ts'
import { registerPipelineRoutes } from '../api/routes/pipeline.ts'
import { registerReportSentryRoutes } from '../api/routes/report-sentry.ts'
import { registerSentryImportRoutes } from '../api/routes/sentry-import.ts'
import { registerSentryPolicyRoutes } from '../api/routes/sentry-policy.ts'
import { registerRecipeChangeRoutes } from '../api/routes/recipe-changes.ts'
import { registerEventsAdminRoutes } from '../api/routes/events-admin.ts'
import { registerPortfolioFunnelRoutes } from '../api/routes/portfolio-funnel.ts'
import { registerPushRoutes } from '../api/routes/push.ts'
import { registerPublishedAppsRoutes } from '../api/routes/published-apps.ts'
import { registerProjectHomeRoutes } from '../api/routes/project-home.ts'
import { registerSetupGapsRoutes } from '../api/routes/setup-gaps.ts'
import { registerHealthCheckRoutes } from '../api/routes/health-checks.ts'
import { registerDoctorRoutes } from '../api/routes/doctor.ts'
import { registerByokReviewFollowupRoutes } from '../api/routes/byok-review-followups.ts'
import { registerByokSpendDownRoutes } from '../api/routes/byok-spend-down.ts'
import { registerGithubConnectRoutes } from '../api/routes/github-connect.ts'
import { registerReleaseBatchRoutes } from '../api/routes/release-batch.ts'
import { registerPublicScoreboardRoutes } from '../api/routes/public-scoreboard.ts'
import { registerLandingVisitRoutes } from '../api/routes/landing-visits.ts'
import { registerBillingChangePlanRoutes } from '../api/routes/billing-change-plan.ts'
import { registerKensaurusOpsRoutes } from '../api/routes/kensaurus-ops.ts'
import { registerMcpConnectionRoutes } from '../api/routes/mcp-connections.ts'
import { registerSignalHeatRoutes } from '../api/routes/signal-heat.ts'
import { registerJourneyRoutes } from '../api/routes/journeys.ts'
import { registerNeedsYouCountsRoutes } from '../api/routes/needs-you-counts.ts'

ensureSentry('api-ext')

const app = new Hono<{ Variables: Variables }>().basePath('/api-ext')

app.onError(sentryHonoErrorHandler)
app.use('*', requestLoggingMiddleware())
// Deny by default: a route missing from the route manifest answers 404 (_shared/route-guard.ts).
app.use('*', routeGuard('/api-ext', ROUTE_KEYS))
app.use('*', retryAfterOnLimits())
app.use('*', wholeNumberPaging())
app.use('/v1/*', stdioMcpUsage())
app.use('/v1/*', decodeBody())
app.use('*', defaultBodyLimit())

registerAskMushiRoutes(app)
// Feature requests (a retired page): moved from `api` in review r5 (api upload budget).
registerFeatureBoardRoutes(app)
registerInventoryRoutes(app)
registerCiRoutes(app)
// One report's pipeline trail + stage retry (console UX overhaul 2026-11-19); api forwards it.
registerReportPipelineRoutes(app)
registerCiPlacementRoutes(app)
registerCiBillRoutes(app)
registerCiCostFixRoutes(app)
registerCiCostFixBundleRoutes(app)
registerVerifyRoutes(app)
registerModernizationHealthSuperRoutes(app)
registerAnthropicModelRoutes(app)
registerQaCoverageRoutes(app)
registerFullstackAuditRoutes(app)
registerSiteAuditRoutes(app)
registerSearchRankRoutes(app)
registerLocalFollowupRoutes(app)
registerSdkHealthRoutes(app)
registerPipelineRoutes(app)
registerReportSentryRoutes(app)
registerPublishedAppsRoutes(app)
registerProjectHomeRoutes(app)
registerSetupGapsRoutes(app)
registerHealthCheckRoutes(app)
registerDoctorRoutes(app)
registerByokReviewFollowupRoutes(app)
registerByokSpendDownRoutes(app)
registerGithubConnectRoutes(app)
registerReleaseBatchRoutes(app)
registerPublicScoreboardRoutes(app)
registerLandingVisitRoutes(app)
// Plan change for paying teams (forwarded from api; api size budget).
registerBillingChangePlanRoutes(app)
// The org's accounts and domains (accounts-register.ts), moved 2026-11-18 for the api size budget.
// The Ops hub moved to api-more on 2026-12-05 (ADR 0120 took api-ext past its upload budget).
// Providers & AI routes, Payments & revenue (operator only): proxy to the kensaurus-ops API on kenji.
registerKensaurusOpsRoutes(app)
// Connected apps: the user's MCP clients and one Remove each (forwarded from api; api size budget).
registerMcpConnectionRoutes(app)
// Sentry issue import and Sentry intake settings (ADR 0076), moved from api-loop for its size budget (2026-12-04).
registerSentryImportRoutes(app)
registerSentryPolicyRoutes(app)
// Recipe change jobs, portfolio changes, org releases and connector actions (recipe-changes.ts),
// moved from api for its upload budget (release 11).
registerRecipeChangeRoutes(app)
// Analytics reads, the portfolio funnel and browser notifications, moved from api for its upload budget (release 15).
registerEventsAdminRoutes(app)
registerPortfolioFunnelRoutes(app)
registerPushRoutes(app)
// The Signals tab's 30-day strip per screen (North Star spec 2026-12-14, §3.5), from api-more for its upload budget (2026-12-24).
registerSignalHeatRoutes(app)
// The Journey optimizer (ADR 0058), back from api-loop for its upload budget (2026-12-24).
registerJourneyRoutes(app)
// The app switcher's per-app Needs-you counts (r9), from api-more on 2026-12-24 (its upload budget).
registerNeedsYouCountsRoutes(app)

// SDK upgrade PRs moved to api-repo on 2026-12-09 for this function's upload budget. The previous `api`
// still sends them here: while a deploy runs (api goes last) and after a rollback of api alone.
// Remove after the release that follows ebt-r5.
for (const path of ['/v1/admin/projects/:pid/sdk-upgrade', '/v1/admin/projects/:pid/sdk-upgrade/*']) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-repo', c.req.path.replace(/^\/api-ext(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

// Skill runs (ADR 0042) moved to api-repo on 2026-12-16 for this function's upload budget (the read-only
// audit steps took it past). The previous `api` still sends them here while a deploy runs and after a
// rollback of api alone. Remove after the next release.
for (const path of ['/v1/admin/skill-runs', '/v1/admin/projects/:id/skill-runs', '/v1/admin/projects/:id/skill-runs/:runId/stop']) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-repo', c.req.path.replace(/^\/api-ext(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

// The operator digest moved to api-repo on 2026-12-16 (this function at its upload budget when the attention
// budget's gate joined dispatch.ts). The previous `api` still sends its paths here for one release.
for (const path of ['/v1/admin/orgs/:orgId/digest', '/v1/admin/orgs/:orgId/digest/settings', '/v1/admin/orgs/:orgId/digest/send']) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-repo', c.req.path.replace(/^\/api-ext(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

// The tester marketplace, the free Production Check and the org's bill imports moved to api-repo on 2026-12-22 for this
// function's upload budget. The previous `api` still sends them here while a deploy runs and after a
// rollback of api alone. Remove after the next release.
for (const path of [
  '/v1/public/marketplace/*',
  '/v1/public/roadmap/*',
  '/v1/me/tester-status',
  '/v1/tester/enroll',
  '/v1/tester/me',
  '/v1/tester/kyc',
  '/v1/tester/export',
  '/v1/tester/delete',
  '/v1/tester/wallet',
  '/v1/tester/wallet/*',
  '/v1/tester/apps',
  '/v1/tester/apps/*',
  '/v1/tester/submissions',
  '/v1/admin/tester-submissions',
  '/v1/admin/tester-submissions/*',
  '/v1/admin/tester-redemptions/*',
  '/v1/webhooks/tremendous',
  '/v1/public/production-check',
  '/v1/public/production-check/:id',
  '/v1/admin/orgs/:orgId/spend',
  '/v1/admin/orgs/:orgId/spend/imports',
  '/v1/admin/orgs/:orgId/spend/imports/:importId',
]) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-repo', c.req.path.replace(/^\/api-ext(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

// Agent skills moved to api-work on 2027-01-01 for this function's upload budget. The previous `api` still sends
// them here while a deploy runs and after a rollback of api alone. Remove after the next release.
for (const path of ['/v1/admin/skills', '/v1/admin/skills/*']) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-work', c.req.path.replace(/^\/api-ext(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

app.notFound((c) => c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No such route.' } }, 404))

Deno.serve(answerAfterBody((req) => app.fetch(req)))
