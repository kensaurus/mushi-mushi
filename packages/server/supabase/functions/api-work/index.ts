/**
 * FILE: packages/server/supabase/functions/api-work/index.ts
 * PURPOSE: The fifth overflow half of the admin API (2026-12-25): work that runs on a
 *          person's own machine.
 *            - local workers (work.ts, with work-status.ts and work-collapse.ts:
 *              `/v1/worker/*` and `/v1/admin/work/*`), from api-more;
 *            - upkeep (upkeep.ts, ADR 0161: a tool's list in, one job out, its commit
 *              and its proof back), and what it finds in the CI by itself (ci-upkeep.ts,
 *              ADR 0162);
 *            - agent skills (skills.ts: the catalog, its sources and skill pipelines), from
 *              api-ext on 2027-01-01, when the code search took api-ext past its budget;
 *            - the portfolio funnel (portfolio-funnel.ts), from api-ext on 2027-01-01 (the same budget).
 *          `api-more` was at its 4,540,000-byte upload budget, and the upkeep modules
 *          that a worker's claim loads took it past. Both groups share those modules,
 *          so together they cost one copy, in a function with room.
 *
 *          Same contract as `api-ext`, `api-loop`, `api-more` and `api-repo`: `api`
 *          forwards these paths (`_shared/edge-proxy.ts`) with the caller's headers and
 *          the signed caller IP, so clients keep calling `/functions/v1/api/v1/...`.
 *          CORS stays in `api`; every route here runs its own auth on the forwarded
 *          headers. The worker heartbeat is answered by `api` itself and stays here for
 *          direct callers. Deploys put this function before `api-more` and `api`, which
 *          forward to it (scripts/edge-fns-affected.mjs deployOrder). Upload budgets are
 *          in scripts/deploy-edge-function.test.mjs.
 */

import { Hono } from 'npm:hono@4'
import type { Variables } from '../api/types.ts'
import { ensureSentry, sentryHonoErrorHandler } from '../_shared/sentry.ts'
import { requestLoggingMiddleware } from '../_shared/request-logging.ts'
import { wholeNumberPaging } from '../_shared/paging-params.ts'
import { retryAfterOnLimits } from '../_shared/retry-after.ts'
import { routeGuard } from '../_shared/route-guard.ts'
import { ROUTE_KEYS } from './route-keys.generated.ts'
import { decodeBody } from '../_shared/encoded-body.ts'
import { stdioMcpUsage } from '../_shared/mcp-stdio-usage.ts'
import { defaultBodyLimit } from '../_shared/body-limit.ts'
import { answerAfterBody } from '../_shared/read-body-capped.ts'
import { registerWorkRoutes } from '../api/routes/work.ts'
import { registerUpkeepRoutes } from '../api/routes/upkeep.ts'
import { registerCiUpkeepRoutes } from '../api/routes/ci-upkeep.ts'
import { registerSkillsRoutes } from '../api/routes/skills.ts'
import { registerPortfolioFunnelRoutes } from '../api/routes/portfolio-funnel.ts'

ensureSentry('api-work')

const app = new Hono<{ Variables: Variables }>().basePath('/api-work')

app.onError(sentryHonoErrorHandler)
app.use('*', requestLoggingMiddleware())
// Deny by default: a route missing from the route manifest answers 404 (_shared/route-guard.ts).
app.use('*', routeGuard('/api-work', ROUTE_KEYS))
app.use('*', retryAfterOnLimits())
app.use('*', wholeNumberPaging())
app.use('/v1/*', stdioMcpUsage())
app.use('/v1/*', decodeBody())
app.use('*', defaultBodyLimit())

// Local workers (`mushi work --daemon`, ADR 0048): machines, lanes, queues, claims.
registerWorkRoutes(app)
// Upkeep (ADR 0161): a tool's list in, one job out, its commit and its proof back.
registerUpkeepRoutes(app)
// What upkeep finds in the CI by itself (ADR 0162).
registerCiUpkeepRoutes(app)
// Agent skills: the catalog, its sources and skill pipelines.
registerSkillsRoutes(app)
// The portfolio funnel: each app's steps side by side.
registerPortfolioFunnelRoutes(app)

app.notFound((c) => c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'No such route.' } }, 404))

Deno.serve(answerAfterBody((req) => app.fetch(req)))
