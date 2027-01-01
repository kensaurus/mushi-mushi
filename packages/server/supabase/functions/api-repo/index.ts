/**
 * FILE: packages/server/supabase/functions/api-repo/index.ts
 * PURPOSE: The fourth overflow half of the admin API (2026-12-09, release ebt-r5).
 *
 *          `api-ext` and `api-more` each went over their 4,540,000-byte upload
 *          budgets (about 22 KB over each), and `api-loop` had about 35 KB
 *          left, so moving groups between them only moved the problem. The
 *          route groups that read or change an app's connected repo run here,
 *          named for that like `api-loop` is named for the loop's groups:
 *            - the Codebase Atlas (codebase-understand.ts), from api-more;
 *            - the codebase diagram and its public page (repo-diagram.ts), from api-more;
 *            - the codebase digest (repo-digest.ts), from api-more;
 *            - SDK upgrade PRs (sdk-upgrade.ts), from api-ext;
 *            - UX runs (ux-runs.ts: a run's results, its fix PR and its merge), from
 *              api-loop on 2026-12-10, when the deploy timeline and the r3 batch took
 *              api-loop 44 KB past its budget. It freed about 156 KB there and added
 *              about 24 KB here (most of its imports already ship with this function).
 *            - Code health (code-health.ts: bundle sizes and god files), from api on
 *              2026-12-12, when the MCP breakdown words took api past its budget
 *              (it was 26 bytes under). It freed about 8 KB there.
 *            - Plugins and the plugin marketplace (plugins-marketplace.ts), from api on
 *              2026-12-14, when the money-path security fixes needed room in api
 *              (it had 303 bytes left).
 *            - AI keys (byok-keys.ts) and Research (research.ts), from api on
 *              2026-12-14, split out of settings-research.ts when api was 254
 *              bytes under its budget.
 *            - The fix role router's settings (fix-roles.ts, ADR 0140), from api-loop on
 *              2026-12-15, when the budgeted router took api-loop 13 KB past its budget.
 *          All four are rarely called and carry heavy imports no route left
 *          behind uses, so the move freed about 138 KB in api-ext and 264 KB
 *          in api-more.
 *
 *          Same contract as `api-ext`, `api-loop` and `api-more`: `api`
 *          forwards these paths (`_shared/edge-proxy.ts`) with the caller's
 *          headers and the signed caller IP, so clients keep calling
 *          `/functions/v1/api/v1/...`. CORS stays in `api`; every route here
 *          runs its own auth on the forwarded headers. The route files stay
 *          under `api/routes/` for the route manifest and the surface-parity
 *          check. Deploys put the functions `api` forwards to before `api`
 *          itself (scripts/edge-fns-affected.mjs deployOrder). Upload budgets
 *          are in scripts/deploy-edge-function.test.mjs.
 */

import { Hono } from 'npm:hono@4'
import type { Variables } from '../api/types.ts'
import { decodeBody } from '../_shared/encoded-body.ts'
import { ensureSentry, sentryHonoErrorHandler } from '../_shared/sentry.ts'
import { requestLoggingMiddleware } from '../_shared/request-logging.ts'
import { wholeNumberPaging } from '../_shared/paging-params.ts'
import { retryAfterOnLimits } from '../_shared/retry-after.ts'
import { routeGuard } from '../_shared/route-guard.ts'
import { ROUTE_KEYS } from './route-keys.generated.ts'
import { stdioMcpUsage } from '../_shared/mcp-stdio-usage.ts'
import { defaultBodyLimit } from '../_shared/body-limit.ts'
import { answerAfterBody } from '../_shared/read-body-capped.ts'
import { registerCodebaseUnderstandRoutes } from '../api/routes/codebase-understand.ts'
import { registerRepoDiagramRoutes } from '../api/routes/repo-diagram.ts'
import { registerRepoDigestRoutes } from '../api/routes/repo-digest.ts'
import { registerSdkUpgradeRoutes } from '../api/routes/sdk-upgrade.ts'
import { registerUxRunsRoutes } from '../api/routes/ux-runs.ts'
import { registerCodeHealthRoutes } from '../api/routes/code-health.ts'
import { registerPluginsMarketplaceRoutes } from '../api/routes/plugins-marketplace.ts'
import { registerByokKeysRoutes } from '../api/routes/byok-keys.ts'
import { registerResearchRoutes } from '../api/routes/research.ts'
import { registerFixRolesRoutes } from '../api/routes/fix-roles.ts'
import { registerAuditPipelineRoutes } from '../api/routes/audit-pipelines.ts'
import { registerPatchRunRoutes } from '../api/routes/patch-runs.ts'
import { registerSkillRunRoutes } from '../api/routes/skill-runs.ts'
import { registerPromiseHealthRoutes } from '../api/routes/promise-health.ts'
import { registerSecurityLineRoute } from '../api/routes/security-line.ts'
import { registerCreditBoughtRoute } from '../api/routes/credit-bought.ts'
import { registerDigestRoutes } from '../api/routes/digest.ts'
import { registerMergeQueueRoutes } from '../api/routes/merge-queue.ts'
import { registerFineTuningRoutes } from '../api/routes/fine-tuning.ts'
import { registerRedemptionSwitchRoutes } from '../api/routes/redemption-switch.ts'
import { registerReportFileRoutes } from '../api/routes/report-file.ts'
import { registerEvolutionRoutes } from '../api/routes/evolution.ts'
import { registerDbAdvisorsRoutes } from '../api/routes/db-advisors.ts'
import { registerGrowthRoutes } from '../api/routes/growth.ts'
import { registerSchemaRoutes } from '../api/routes/schemas.ts'
import { registerBackendRoutes } from '../api/routes/backend.ts'
import { registerPortfolioRoutes } from '../api/routes/portfolio.ts'
import { registerDsarActionRoutes } from '../api/routes/dsar-actions.ts'
import { registerTesterMarketplaceRoutes } from '../api/routes/tester-marketplace.ts'
import { registerProductionCheckRoutes } from '../api/routes/production-check.ts'
import { registerSpendLedgerRoutes } from '../api/routes/spend-ledger.ts'
import { registerPullRequestRoutes } from '../api/routes/pull-requests.ts'
import { registerOpenApiRoute } from '../api/routes/openapi.ts'
import { registerRecipeRoutes } from '../api/routes/recipe.ts'
import { registerFirecrawlAppsRoutes } from '../api/routes/firecrawl-apps.ts'
import { registerBugNoticeRoutes } from '../api/routes/bug-notices.ts'
import { registerCursorPayerRoutes } from '../api/routes/cursor-payers.ts'
import { registerFindingExplainRoutes } from '../api/routes/finding-explain.ts'

ensureSentry('api-repo')

const app = new Hono<{ Variables: Variables }>().basePath('/api-repo')

app.onError(sentryHonoErrorHandler)
app.use('*', requestLoggingMiddleware())
// Deny by default: a route missing from the route manifest answers 404 (_shared/route-guard.ts).
app.use('*', routeGuard('/api-repo', ROUTE_KEYS))
app.use('*', retryAfterOnLimits())
app.use('*', wholeNumberPaging())
app.use('/v1/*', stdioMcpUsage())
app.use('/v1/*', decodeBody())
app.use('*', defaultBodyLimit())

// Codebase Atlas (ask, tour, domains, knowledge, impact, wiki sources).
registerCodebaseUnderstandRoutes(app)
// The codebase diagram and its public page.
registerRepoDiagramRoutes(app)
// The codebase digest.
registerRepoDigestRoutes(app)
// SDK upgrade PRs: open one, watch it, merge it, sync its release status.
registerSdkUpgradeRoutes(app)
// UX runs (ADR 0020): a run's results and uploads, its fix PR, its merge, a finding filed as a report.
registerUxRunsRoutes(app)
// Code health (bundle sizes and god files from CI pushes).
registerCodeHealthRoutes(app)
// Plugins and the plugin marketplace (install, settings, test event, secret rotation, submissions, stats).
registerPluginsMarketplaceRoutes(app)
// AI keys and Research, from api on 2026-12-14 (api was 254 bytes under its upload budget). The key routes keep
// their order from settings-research.ts; Research shares no path with them, so it can follow.
registerByokKeysRoutes(app)
registerResearchRoutes(app)
// The models that plan, write and review an app's fixes (ADR 0140), here for its imports (the router).
registerFixRolesRoutes(app)
// Read-only audit pipelines (skill-audit-steps.ts): the payer and router modules are already here.
registerAuditPipelineRoutes(app)
// A saved Cursor account works on a public repo it has no access to, and hands back files.
registerPatchRunRoutes(app)
// Skill runs (ADR 0042), from api-ext on 2026-12-16 (its upload budget).
registerSkillRunRoutes(app)
// Home's security line (owner's review r5, 2026-12-17).
registerCreditBoughtRoute(app)
registerSecurityLineRoute(app)
// Promise health (Judge, Home's tiles, Promises), the owner's targets, the attention budget and its gate's
// internal verdict, from api-more on 2026-12-16 (api-more at its upload budget; the debt reads the held
// fixes through the quality gate's path rules).
registerPromiseHealthRoutes(app)
// The operator digest (ADR 0065), from api-ext on 2026-12-16 (api-ext at its upload budget).
registerDigestRoutes(app)
// The merge queue and an app's release settings (ADR 0041), from api-ext on 2026-12-17 (its upload budget).
registerMergeQueueRoutes(app)
// 2026-12-17, from api-loop (2.5 kB under its upload budget in batch 3): fine-tuning jobs and the OpenAI
// fine-tuning webhook.
registerFineTuningRoutes(app)
// 2026-12-17 (ADR 0146): whether testers may spend points, beside the setting guard it calls.
registerRedemptionSwitchRoutes(app)
// 2026-12-17, from api (1.8 kB over its upload budget after batch 2): filing a report and adding evidence.
registerReportFileRoutes(app)
// 2026-12-17, batch 5 upload budgets (8 KB kept free for the route guard): from api, privacy status and
// the judge's evolution history; from api-ext, database health.
registerEvolutionRoutes(app)
registerDbAdvisorsRoutes(app)
// 2026-12-17, from api-more (its upload budget, before the route guard joins it in batch 6): the growth
// funnel, the public JSON schemas and an app's backend view. All GET only.
registerGrowthRoutes(app)
registerSchemaRoutes(app)
registerBackendRoutes(app)
// 2026-12-18, from api (under the 8 KB kept free for the route guard, batch 7): the portfolio page's reads.
registerPortfolioRoutes(app)
// Export and erase for a data request (Compliance, G-14), from api-loop on 2026-12-17 (its upload budget).
registerDsarActionRoutes(app)
// The OpenAPI document, from api-loop on 2026-12-22 (complete schemas and examples took it past its upload budget).
// Moved from api-ext and api-more for their upload budgets (2026-12-22).
registerTesterMarketplaceRoutes(app)
registerProductionCheckRoutes(app)
registerSpendLedgerRoutes(app)
registerPullRequestRoutes(app)
registerOpenApiRoute(app)
// The App Recipe and the design plane, from api on 2026-12-23 (its upload budget): their imports already ship here.
registerRecipeRoutes(app)
// One read for the Firecrawl table on /credits (2026-12-24): api-ext, which serves the three reads it replaces, has little room left.
registerFirecrawlAppsRoutes(app)
// Who pays on the fix dialogs, from api-loop on 2026-12-24 (its upload budget): what it reads already ships here.
registerCursorPayerRoutes(app)
// One gate finding, explained, from api on 2026-12-25 (its upload budget): what it reads already ships here.
registerFindingExplainRoutes(app)
// One round of notices on phones, called by pg_cron: here because api-more had 25 kB left (2026-12-24).
registerBugNoticeRoutes(app)

app.notFound((c) => c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No such route.' } }, 404))

Deno.serve(answerAfterBody((req) => app.fetch(req)))
