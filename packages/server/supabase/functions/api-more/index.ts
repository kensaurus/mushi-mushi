/**
 * FILE: packages/server/supabase/functions/api-more/index.ts
 * PURPOSE: The third overflow half of the admin API (release 2026-12-04 r2).
 *
 *          `api`, `api-ext` and `api-loop` were each within 60 KB of their
 *          4,540,000-byte upload budgets with more Security page work coming,
 *          so moving groups between them only moved the problem. The Security
 *          page's three route groups run here, where they can grow:
 *            - the security check for Supabase apps (ADR 0095), from api-loop;
 *            - the AI and agents scan (ADR 0101), from api-loop;
 *            - endpoint probes (ADR 0107), from api-ext.
 *          Also groups moved for the same budgets: the quality gate (ADR 0102,
 *          from api-ext), content quality (from api; lessons moved on to api-loop 2026-12-07),
 *          the Codebase Atlas (from api-ext) and the Costs page (from api), 2026-12-05.
 *          the design CI push and recipe drift (recipe-ingest.ts, from api-ext,
 *          2026-12-05). Release 8 (2026-12-06): local workers (work.ts) from
 *          api-loop, the radar and migration progress from api.
 *          2026-12-09 (over this function's upload budget): the Codebase Atlas,
 *          the codebase diagram and the codebase digest moved on to `api-repo`.
 *
 *          Same contract as `api-ext` and `api-loop`: `api` forwards these
 *          paths (`_shared/edge-proxy.ts`) with the caller's headers and the
 *          signed caller IP, so clients keep calling `/functions/v1/api/v1/...`.
 *          CORS stays in `api`; every route here runs its own auth on the
 *          forwarded headers. The route files stay under `api/routes/` for the
 *          route manifest and the surface-parity check. Deploys put the
 *          functions `api` forwards to before `api` itself
 *          (scripts/edge-fns-affected.mjs deployOrder), so a moved path never
 *          404s between two uploads. Upload budgets are in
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
import { proxyToFunction } from '../_shared/edge-proxy.ts'
import { decodeBody } from '../_shared/encoded-body.ts'
import { stdioMcpUsage } from '../_shared/mcp-stdio-usage.ts'
import { defaultBodyLimit } from '../_shared/body-limit.ts'
import { answerAfterBody } from '../_shared/read-body-capped.ts'
import { registerSecurityCheckRoutes } from '../api/routes/security-check.ts'
import { registerAiScanRoutes } from '../api/routes/ai-scan.ts'
import { registerAiProbeRoutes } from '../api/routes/ai-probes.ts'
import { registerContentQualityRoutes } from '../api/routes/content-quality.ts'
import { registerQualityGateRoutes } from '../api/routes/quality-gate.ts'
import { registerBugGuardRoutes } from '../api/routes/bug-guards.ts'
import { registerByokUsageMeterRoutes } from '../api/routes/byok-usage-meter.ts'
import { registerSupabaseTokenReuseRoutes } from '../api/routes/supabase-token-reuse.ts'
import { registerCostsRoutes } from '../api/routes/costs.ts'
import { registerPrCheckRoutes } from '../api/routes/pr-checks.ts'
import { registerFixAttentionRoutes } from '../api/routes/fix-attention.ts'
import { registerOpsRoutes } from '../api/routes/ops.ts'
import { registerRecipeIngestRoutes } from '../api/routes/recipe-ingest.ts'
import { registerWorkRoutes } from '../api/routes/work.ts'
import { registerRadarRoutes } from '../api/routes/radar.ts'
import { registerMigrationProgressRoutes } from '../api/routes/migration-progress.ts'
import { registerPqReadinessRoutes } from '../api/routes/pq-readiness.ts'
import { registerMcpAdminRoutes } from '../api/routes/mcp-admin.ts'
import { registerSdkAssistantRoutes } from '../api/routes/sdk-assistant.ts'
import { registerUxScorecardBudgetRoutes } from '../api/routes/ux-scorecard-budget.ts'
import { registerOrgByokKeyRoutes } from '../api/routes/org-byok-keys.ts'
import { registerTelegramAdminRoutes } from '../api/routes/telegram-admin.ts'
import { registerA2ATaskRoutes } from '../api/routes/a2a-tasks.ts'
import { registerCursorTurnsRoutes } from '../api/routes/cursor-turns.ts'
import { registerAcceptanceCheckRoutes } from '../api/routes/acceptance-checks.ts'
import { registerBreakdownLabelRoutes } from '../api/routes/breakdown-labels.ts'
import { registerHeldFixesRoutes } from '../api/routes/held-fixes.ts'
import { registerPersonProofRoutes } from '../api/routes/person-proof.ts'
import { registerProjectGroupRoutes } from '../api/routes/project-groups.ts'
import { registerNeedsYouCountsRoutes } from '../api/routes/needs-you-counts.ts'
import { registerCommunityRoutes } from '../api/routes/community.ts'
import { registerAiStageRoutes } from '../api/routes/ai-stages.ts'

ensureSentry('api-more')

const app = new Hono<{ Variables: Variables }>().basePath('/api-more')

app.onError(sentryHonoErrorHandler)
app.use('*', requestLoggingMiddleware())
// Deny by default: a route missing from the route manifest answers 404 (_shared/route-guard.ts).
app.use('*', routeGuard('/api-more', ROUTE_KEYS))
app.use('*', retryAfterOnLimits())
app.use('*', wholeNumberPaging())
app.use('/v1/*', stdioMcpUsage())
app.use('/v1/*', decodeBody())
app.use('*', defaultBodyLimit())

// The security check for Supabase apps (ADR 0095).
registerSecurityCheckRoutes(app)
// The AI and agents scan (ADR 0101).
registerAiScanRoutes(app)
// Endpoint probes (ADR 0107).
registerAiProbeRoutes(app)
// The quality gate and rollback for AI-made fixes and releases (ADR 0102): api-ext was at its upload budget.
registerQualityGateRoutes(app)
// Bug guards (ADR 0129): coverage, a report's guards, retire one, the guard policy.
registerBugGuardRoutes(app)

// Moved from api for its upload budget (2026-12-04 r2): content quality. Lessons and clusters
// moved on to api-loop (MB-106 batch, 2026-12-07): api-more needed room.
registerContentQualityRoutes(app)

// Reading a Cursor key's usage meter on or off (ADR 0109).
registerByokUsageMeterRoutes(app)
// Use the Supabase token saved for another app in this workspace (ADR 0115).
registerSupabaseTokenReuseRoutes(app)

// The Ops hub (docs/execplans/ops-hub-slack.md, ADR 0120): app events, the console feed and settings,
// the ops key and the team's Slack bot. Moved from api-ext on 2026-12-05 for its upload budget.
registerOpsRoutes(app)
// The Costs page: moved from api at its upload budget (2026-12-05).
registerCostsRoutes(app)
// The Costs page's AI stage table and local-model shadow policy (local models P0, release 9).
registerAiStageRoutes(app)

// "Mushi check" on every pull request (ADR 0116).
registerPrCheckRoutes(app)
registerFixAttentionRoutes(app)

// The design CI push, portfolio resources and recipe drift: moved from api-ext at its upload budget (2026-12-05).
registerRecipeIngestRoutes(app)

// Moved from api at its upload budget (2026-12-05): MCP usage and org keys, the in-app assistant.
registerMcpAdminRoutes(app)
registerSdkAssistantRoutes(app)
// Screens' "Score the rest" (g17): more AI budget for a check whose budget ran out. api and api-loop are at their budgets.
registerUxScorecardBudgetRoutes(app)
// An organization's AI keys without an app, and removing another owner's dead key (lead, 2026-12-05).
// Moved from api-loop when release 7 took it 242 B over its upload budget.
registerOrgByokKeyRoutes(app)
// Release 8 (2026-12-06), upload budgets: local workers (work.ts) from api-loop; the radar and
// migration progress from api.
registerWorkRoutes(app)
registerRadarRoutes(app)
registerMigrationProgressRoutes(app)
// Security › Encryption: post-quantum readiness by layer (ADR 0136, release flag pq_readiness).
registerPqReadinessRoutes(app)
// Release 7.2 (2026-12-06), api upload budget: binding a Telegram chat and an organization's app
// groups (both rarely called).
registerTelegramAdminRoutes(app)
registerProjectGroupRoutes(app)
// The app switcher's per-app Needs-you counts (r9): one batch over every app, the sidebar's rule.
registerNeedsYouCountsRoutes(app)
// The tester program (community.ts), moved from api at its upload budget (release 9).
registerCommunityRoutes(app)
// Release 8 (2026-12-06), api upload budget: open pull requests and merging one; an app's
// backend spans, functions, logs and schema.

// Release 8 (2026-12-06), api upload budget: the A2A Tasks surface (external agents only).
registerA2ATaskRoutes(app)
// Blind breakdown labels on the Judge page (ADR 0138) and the bug page's acceptance check (D20),
// 2026-12-09: api and api-loop at their upload budgets.
registerBreakdownLabelRoutes(app)
registerAcceptanceCheckRoutes(app)
// Shipped past a hold (Fixes) and a person's decision on a held fix (review r3 P0-2, D22), 2026-12-10.
registerHeldFixesRoutes(app)
// A person's passkeys as proof of their console decisions, and new-factor alerts (R4-2), 2026-12-10.
registerPersonProofRoutes(app)
// The public JSON schemas, moved from api at its upload budget (release 9).
// Which Cursor accounts take turns (cursor-turns); it uses the key guards in byok-key-guards.ts.
registerCursorTurnsRoutes(app)
// The Codebase Atlas, the codebase diagram and the codebase digest moved to api-repo on 2026-12-09
// (this function over its upload budget).

// Who writes the fixes and Who pays (fix-agent, cursor-payers) moved to api-loop in release
// 16 for this function's upload budget. The release 15 `api` still sends them here: while a deploy runs
// (api goes last) and after a rollback of api alone. Remove after release 16. (Release 15's pass-through
// for Fix together and Start over is gone: release 15's api sends those to api-loop itself.)
for (const path of ['/v1/admin/projects/:id/fix-agent', '/v1/admin/projects/:id/cursor-payers']) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-loop', c.req.path.replace(/^\/api-more(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

// Promise health (Judge, Home, Promises) moved to api-repo on 2026-12-16 with the attention budget, this
// function at its upload budget. The previous `api` still sends its paths here for one release.
for (const path of ['/v1/admin/projects/:id/promise-health', '/v1/admin/projects/:id/promise-targets', '/v1/admin/projects/:id/attention-budget', '/v1/admin/projects/:id/north-star-baseline', '/v1/admin/projects/:id/promise-owner', '/v1/admin/projects/:id/setting-marks', '/v1/admin/projects/:id/detectors']) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-repo', c.req.path.replace(/^\/api-more(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

// The previous `api` still sends the codebase groups here (see above): while a deploy runs and after a
// rollback of api alone. Remove after the release that follows ebt-r5.
for (const path of [
  '/v1/admin/projects/:id/codebase/analyze',
  '/v1/admin/projects/:id/codebase/analyze/:jobId',
  '/v1/admin/projects/:id/codebase/chat',
  '/v1/admin/projects/:id/codebase/chat/stream',
  '/v1/admin/projects/:id/codebase/chat/threads',
  '/v1/admin/projects/:id/codebase/chat/threads/:threadId',
  '/v1/admin/projects/:id/codebase/chat/threads/:threadId/messages',
  '/v1/admin/projects/:id/codebase/domains',
  '/v1/admin/projects/:id/codebase/impact',
  '/v1/admin/projects/:id/codebase/knowledge/graph',
  '/v1/admin/projects/:id/codebase/settings',
  '/v1/admin/projects/:id/codebase/summary',
  '/v1/admin/projects/:id/codebase/tour',
  '/v1/admin/projects/:id/codebase/wiki/sources',
  '/v1/admin/projects/:id/codebase/wiki/sources/:sourceId/retry',
  '/v1/admin/projects/:id/codebase/digest',
  '/v1/admin/projects/:id/codebase/diagram',
  '/v1/admin/projects/:id/codebase/diagram/overlay',
  '/v1/admin/projects/:id/codebase/diagram/publish-preview',
  '/v1/admin/projects/:id/codebase/diagram/publish',
  '/v1/public/diagrams/:owner/:repo',
]) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-repo', c.req.path.replace(/^\/api-more(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

// An app's open pull requests moved to api-repo on 2026-12-22 for this
// function's upload budget. The previous `api` still sends them here while a deploy runs and after a
// rollback of api alone. Remove after the next release.
for (const path of [
  '/v1/admin/projects/:pid/pull-requests',
  '/v1/admin/projects/:pid/pull-requests/:owner/:repo/:number/merge',
]) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-repo', c.req.path.replace(/^\/api-more(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

// The Signals tab's strip per screen moved to api-ext on 2026-12-24 for this function's upload budget. The
// previous `api` still sends it here while a deploy runs and after a rollback of api alone. Remove after
// the next release.
for (const path of ['/v1/admin/signals/heat']) {
  app.all(path, (c) =>
    proxyToFunction(c.req.raw, 'api-ext', c.req.path.replace(/^\/api-more(?=\/)/, ''), {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
      clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
    }),
  )
}

app.notFound((c) => c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No such route.' } }, 404))

Deno.serve(answerAfterBody((req) => app.fetch(req)))
