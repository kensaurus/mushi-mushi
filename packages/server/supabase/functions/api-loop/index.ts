/**
 * FILE: packages/server/supabase/functions/api-loop/index.ts
 * PURPOSE: The second overflow half of the admin API.
 *
 *          `api-ext` (the first overflow half) reached Supabase's deployment
 *          size limit on 2026-11-27 (HTTP 413 at 4,752.7 KiB compacted), so
 *          the route groups of the improvement loop run here instead: UX
 *          runs, first-time user tests (fresh eyes, ADR 0053), the UX
 *          scorecard (ADR 0067), the iteration timeline (ADR 0072), UX captures from any driver and
 *          project personas with test accounts (ADR 0073), CI security
 *          results, a release's security proof and its release kit with store
 *          media uploads (ADR 0074), and fine-tuning jobs with the OpenAI
 *          fine-tuning webhook.
 *
 *          Since 2026-11-30 (api and api-ext over their upload budgets) it
 *          also serves rarely called groups from both: from `api` the live-site
 *          watch, store review and store reviews as reports and recipe
 *          connectors (the Sentry groups went to `api-ext` on 2026-12-04, for
 *          this function's own budget); from `api-ext` known holes in
 *          dependencies (ADR 0038) and repo clean-up (ADR 0051).
 *
 *          Since 2026-12-01: "Use the same GitHub access as <app>"
 *          (github-share.ts) and Connections for every app (connections.ts).
 *          Since 2026-12-02: the break-even card (break-even.ts, ADR 0098).
 *          Since 2026-12-04: who fixes each app and who pays (who-fixes.ts).
 *
 *          Since 2026-12-02 (native config checks, ADR 0086): local workers
 *          (`mushi work --daemon`, ADR 0048) from `api-ext`; contributor
 *          rewards and release notes from `api`.
 *          Later that day the safety stop view and controls (ADR 0092) from `api`.
 *
 *          Same contract as `api-ext`: `api` forwards these paths
 *          (`_shared/edge-proxy.ts`), so clients keep calling
 *          `/functions/v1/api/v1/...`. CORS stays in `api`; every route here
 *          runs its own auth on the forwarded headers. The route files stay
 *          under `api/routes/` for the route manifest and the surface-parity
 *          check. Upload budgets for api, api-ext and api-loop are in
 *          scripts/deploy-edge-function.test.mjs.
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
import { requireServiceRoleAuth } from '../_shared/auth.ts'
import { proxyToFunction } from '../_shared/edge-proxy.ts'
import { decodeBody } from '../_shared/encoded-body.ts'
import { registerUxCloudRoutes } from '../api/routes/ux-cloud.ts'
import { registerFreshEyesRoutes } from '../api/routes/fresh-eyes.ts'
import { registerUxScorecardRoutes } from '../api/routes/ux-scorecard.ts'
import { registerUxTimelineRoutes } from '../api/routes/ux-timeline.ts'
import { registerUxCaptureRoutes } from '../api/routes/ux-captures.ts'
import { registerUxSiteCheckRoutes } from '../api/routes/ux-site-check.ts'
import { registerUxUploadReviewRoutes } from '../api/routes/ux-upload-review.ts'
import { registerUxCaptureSetupRoutes } from '../api/routes/ux-capture-setup.ts'
import { registerUxCaptureSignedInRoutes } from '../api/routes/ux-capture-signed-in.ts'
import { registerUxCaptureCoverageRoutes } from '../api/routes/ux-capture-coverage.ts'
import { registerUxCaptureBuildRoutes } from '../api/routes/ux-capture-build.ts'
import { registerPersonaRoutes } from '../api/routes/personas.ts'
import { registerSecurityProofRoutes } from '../api/routes/security-proof.ts'
import { registerReleaseKitRoutes } from '../api/routes/release-kits.ts'
import { registerProjectVideoRoutes } from '../api/routes/project-videos.ts'
import { registerSiteWatchRoutes } from '../api/routes/site-watch.ts'
import { registerFixAskRoutes } from '../api/routes/fix-ask.ts'
import { registerFixTogetherRoutes } from '../api/routes/fix-together.ts'
import { registerFixAgentRoutes } from '../api/routes/fix-agent.ts'
import { registerStoreOpsRoutes } from '../api/routes/store-ops.ts'
import { registerStoreReviewIntakeRoutes } from '../api/routes/store-review-intake.ts'
import { registerConnectorRoutes } from '../api/routes/connectors.ts'
import { registerVulnerabilityRoutes } from '../api/routes/vulnerabilities.ts'
import { registerRepoHousekeepingRoutes } from '../api/routes/repo-housekeeping.ts'
import { registerReporterAdminRoutes } from '../api/routes/reporter-admin.ts'
import { registerGithubShareRoutes } from '../api/routes/github-share.ts'
import { registerConnectionsRoutes } from '../api/routes/connections.ts'
import { registerBugTrailRoutes } from '../api/routes/bug-trail.ts'
import { registerRewardsRoutes } from '../api/routes/rewards.ts'
import { registerReleasesRoutes } from '../api/routes/releases.ts'
import { registerReleaseDeploysRoutes } from '../api/routes/release-deploys.ts'
import { registerPromptGovernanceRoutes } from '../api/routes/prompt-lab-governance.ts'
import { registerSlackLinkRoutes } from '../api/routes/slack-link.ts'
import { registerIdentityRoutes } from '../api/routes/identity.ts'
import { registerSafetyRoutes } from '../api/routes/safety.ts'
import { registerBreakEvenRoutes } from '../api/routes/break-even.ts'
import { registerWhoFixesRoutes } from '../api/routes/who-fixes.ts'
import { registerLessonsRoutes } from '../api/routes/lessons.ts'
import { registerExperienceHeatRoutes } from '../api/routes/experience-heat.ts'
import { registerAccountsRegisterRoutes } from '../api/routes/accounts-register.ts'

ensureSentry('api-loop')

const app = new Hono<{ Variables: Variables }>().basePath('/api-loop')

app.onError(sentryHonoErrorHandler)
app.use('*', requestLoggingMiddleware())
// Deny by default: a route missing from the route manifest answers 404 (_shared/route-guard.ts).
app.use('*', routeGuard('/api-loop', ROUTE_KEYS))
app.use('*', retryAfterOnLimits())
app.use('*', wholeNumberPaging())
app.use('/v1/*', stdioMcpUsage())
app.use('/v1/*', decodeBody())
app.use('*', defaultBodyLimit())

// First-time user tests (ADR 0053), the UX scorecard (ADR 0067). UX runs (ADR 0020) moved to api-repo on
// 2026-12-10, when the deploy timeline and the r3 batch took api-loop 44 KB past its upload budget.
registerFreshEyesRoutes(app)
registerUxScorecardRoutes(app)
// The iteration timeline (ADR 0072).
registerUxTimelineRoutes(app)
// UX captures from any driver and project personas with test accounts (ADR 0073).
registerUxCaptureRoutes(app)
// Screens' "Check my site": a public web app captured from its address (ux-site-check.ts).
registerUxSiteCheckRoutes(app)
// A dropped folder of screenshots, reviewed by the server (ux-upload-review.ts).
registerUxUploadReviewRoutes(app)
// Screens' "Set up automatic captures": a capture workflow PR and Capture now (ux-capture-setup.ts).
registerUxCaptureSetupRoutes(app)
// Screens' "Check signed-in pages": a computer of the person's signs in and takes them (ux-capture-signed-in.ts, ADR 0110).
registerUxCaptureSignedInRoutes(app)
// Screens' coverage map (ADR 0137, operators' feature screens_explore): an explore run's upload and the console's read.
registerUxCaptureCoverageRoutes(app)
// The capture workflow's "build ready": a computer of the person's takes the screens (ADR 0079).
registerUxCaptureBuildRoutes(app)
registerPersonaRoutes(app)
// Security proof and release kits (Plan 025 P4-P6, ADR 0074): CI scan results, a release's proof,
// its kit for a product video, and store media uploads as approval requests.
registerSecurityProofRoutes(app)
registerReleaseKitRoutes(app)
// App videos (ADR 0074, 2026-12-22): finished videos kept with the app, no release needed.
registerProjectVideoRoutes(app)
// Rarely called groups moved for the api and api-ext upload budgets (2026-11-30); api forwards them.
registerSiteWatchRoutes(app)
registerStoreOpsRoutes(app)
registerStoreReviewIntakeRoutes(app)
registerConnectorRoutes(app)
registerVulnerabilityRoutes(app)
registerRepoHousekeepingRoutes(app)
registerReporterAdminRoutes(app)
// Where dismissed bugs and signals went: Progress's three dismissed figures and the Signals trail (2026-12-02).
registerBugTrailRoutes(app)
// "Use the same GitHub access as <app>" and Connections for every app (owner, 2026-12-01).
registerGithubShareRoutes(app)
registerConnectionsRoutes(app)
// 2026-12-02: rewards, releases and the OpenAPI document moved from api (upload budget). work.ts was
// here from 2026-12-02 until release 8 (2026-12-06), when it moved to api-more (api-loop's budget).
registerRewardsRoutes(app)
// The deploy timeline (2026-12-10): before releases.ts, so "deploys" is never read as a release id.
registerReleaseDeploysRoutes(app)
registerReleasesRoutes(app)
// Prompt Lab golden-set checks, approvals, proposals and drift (ADR 0089, 2026-12-02).
registerPromptGovernanceRoutes(app)
// ADR 0093: link a Slack user to your Mushi account.
registerSlackLinkRoutes(app)
// ADR 0093: team sign-in rules and SSO domain proof.
registerIdentityRoutes(app)
// Safety stops, switches and thresholds (ADR 0092), moved from api for its upload budget.
registerSafetyRoutes(app)
// Each app's paying-customer target from its cost lines (ADR 0098, 2026-12-02).
registerBreakEvenRoutes(app)
// Who fixes each app's bugs, in order, and which account pays (/credits, 2026-12-04).
registerWhoFixesRoutes(app)
// Fix together, Start over and Ask for changes (ADR 0111, MB-007), from api-more for its upload budget (2026-12-07).
registerFixTogetherRoutes(app)
registerFixAskRoutes(app)
// Who writes an app's fixes and Who pays, beside the dialogs that use them; from api-more for its upload
// budget (release 16).
registerFixAgentRoutes(app)
// A UX run in the cloud, moved from api for its upload budget (release 15).
registerUxCloudRoutes(app)
// Lessons and clusters (+ /v1/sync/lessons), from api-more (its upload budget, 2026-12-07).
registerLessonsRoutes(app)
registerExperienceHeatRoutes(app)
registerAccountsRegisterRoutes(app)

// UX runs moved to api-repo on 2026-12-10 for this function's upload budget. The previous `api` still
// sends them here: while a deploy runs (api goes last) and after a rollback of api alone. Registered
// last, so the cloud start (ux-cloud.ts, above) keeps /ux-runs/cloud. Remove after the next release.
for (const path of [
  '/v1/admin/projects/:pid/ux-runs',
  '/v1/admin/projects/:pid/ux-runs/:runId',
  '/v1/admin/projects/:pid/ux-runs/:runId/merge',
  '/v1/admin/projects/:pid/ux-runs/:runId/pull-request',
  '/v1/admin/projects/:pid/ux-runs/:runId/surfaces/:key/report',
  '/v1/admin/projects/:pid/ux-runs/:runId/uploads',
  // Export and erase for a data request, moved to api-repo on 2026-12-17 the same way.
  '/v1/admin/compliance/dsars/:id/export',
  '/v1/admin/compliance/dsars/:id/erase',
  // The OpenAPI document, moved to api-repo on 2026-12-22 the same way.
  '/openapi.json',
  '/v1/openapi.json',
  // Who pays, moved to api-repo on 2026-12-24 the same way.
  '/v1/admin/projects/:id/cursor-payers',
]) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-repo', c.req.path.replace(/^\/api-loop(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

// The Journey optimizer moved back to api-ext on 2026-12-24 for this function's upload budget. The previous
// `api` still sends it here while a deploy runs and after a rollback of api alone. Remove after the next release.
for (const path of ['/v1/admin/projects/:id/journeys', '/v1/admin/projects/:id/journeys/scan', '/v1/admin/projects/:id/journeys/recording']) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-ext', c.req.path.replace(/^\/api-loop(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

// The Ops alert rules sweep (ADR 0120) moved to api-more on 2026-12-24 for this function's upload budget.
// pg_cron (mushi-ops-sweep, 20261205600000) posts here every 5 minutes: keep this until a migration points
// the job at api-more. Without the job's sign-in it is refused here, as before, and nothing is passed on.
for (const path of ['/v1/internal/ops/sweep']) {
  app.all(path, (c) => requireServiceRoleAuth(c.req.raw) ??
    proxyToFunction(c.req.raw, 'api-more', c.req.path.replace(/^\/api-loop(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

app.notFound((c) => c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No such route.' } }, 404))

Deno.serve(answerAfterBody((req) => app.fetch(req)))
