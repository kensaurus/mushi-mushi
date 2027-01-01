import { Hono } from 'npm:hono@4';
import { cors } from 'npm:hono@4/cors';
import { PUBLIC_CORS_MAX_AGE_SECONDS } from '../_shared/cors.ts';
import { adminOriginAllowlist, migrationsProgressOrigins, originEnvFromDeno, originMatcher } from './cors-origins.ts';
import type { Variables } from './types.ts';

import { ensureSentry, sentryHonoErrorHandler } from '../_shared/sentry.ts';
import { requestLoggingMiddleware } from '../_shared/request-logging.ts';
import { wholeNumberPaging } from '../_shared/paging-params.ts';
import { retryAfterOnLimits } from '../_shared/retry-after.ts';
import { routeGuard } from '../_shared/route-guard.ts';
import { ROUTE_KEYS } from './route-keys.generated.ts';
import { stdioMcpUsage } from '../_shared/mcp-stdio-usage.ts';
import { defaultBodyLimit } from '../_shared/body-limit.ts';
import { answerAfterBody } from '../_shared/read-body-capped.ts';
import { proxyToFunction } from '../_shared/edge-proxy.ts';
import { decodeBody } from '../_shared/encoded-body.ts';
import { registerConsoleKnowledgeRoutes } from './routes/console-knowledge.ts';
import { registerAdminOpsRoutes } from './routes/admin-ops.ts';
import { registerBillingProjectsQueueGraphRoutes } from './routes/billing-projects-queue-graph.ts';
import { registerCodebaseRoutes } from './routes/codebase.ts';
import {
  registerPreRegionDiscoveryRoutes,
  registerPostRegionDiscoveryRoutes,
} from './routes/discovery.ts';
import { registerEnterpriseIntegrationsRoutes } from './routes/enterprise-integrations.ts';
import { registerFixDispatchRoutes } from './routes/fix-dispatch.ts';
import { registerSetupRoutes } from './routes/setup.ts';
import { registerApprovalsRoutes } from './routes/approvals.ts';
import { registerOrganizationRoutes } from './routes/organizations.ts';
import { registerPublicRoutes } from './routes/public.ts';
import { registerQueryFixesRepoRoutes } from './routes/query-fixes-repo.ts';
import { registerReportsDashboardRoutes } from './routes/reports-dashboard.ts';
import { registerSettingsResearchRoutes } from './routes/settings-research.ts';
import { registerEraseSubjectRoutes } from './routes/erase-subject.ts';
import { registerCliAuthRoutes } from './routes/cli-auth.ts';
import { registerMcpOauthRoutes } from './routes/mcp-oauth.ts';
// ---------------------------------------------------------------------------
// Closed-loop evolution + experiment routes.
// middleware/ and _shared/auth.getOrgIdFromContext now exist — safe to import.
import { registerSyncRoutes } from './routes/sync.ts';
import { registerPdcaRoutes } from './routes/pdca.ts';
import { registerDriftRoutes } from './routes/drift.ts';
import { registerAnomaliesRoutes } from './routes/anomalies.ts';
import { registerGateFindingDismissRoutes } from './routes/gate-finding-dismiss.ts';
import { registerWorkspaceNavMetaRoutes } from './routes/workspace-nav-meta.ts';
import { registerActivationRoutes } from './routes/activation.ts';
import { registerBootstrapRoutes } from './routes/bootstrap.ts';
import { registerIdentitySecretRoutes } from './routes/identity-secret.ts';
import { registerSessionRoutes } from './routes/sessions.ts';
import { registerCountVisitsRoutes } from './routes/count-visits.ts';
import { registerEventRoutes } from './routes/events.ts';
import { forwardPageView } from './page-view-forward.ts';
import { registerLifecycleEmailRoutes } from './routes/lifecycle-emails.ts';
import { registerSlackEventsRoutes } from './routes/slack-events.ts';
import { registerIntakeVoiceRoutes } from './routes/intake-voice.ts';
import { registerReportDeleteRoute } from './routes/report-delete.ts';
import { registerAccountCloseRoutes } from './routes/account-close.ts';
import { registerRunnerIngestRoute } from './routes/ci-runner-ingest.ts';
import { registerWorkerHeartbeatRoute } from './routes/work-heartbeat.ts';
import { cleanText } from '../_shared/clean-text.ts';

ensureSentry('api');

// basePath('/api') is required by Supabase Edge Functions: the function name
// is included in the request URL path (https://supabase.com/docs/guides/functions/routing).
const app = new Hono<{ Variables: Variables }>().basePath('/api');

app.onError(sentryHonoErrorHandler);

// Route groups that run in the `api-ext` function (deploy size limit, see
// _shared/edge-proxy.ts). Registered where the groups used to be, so route
// order is unchanged; the public paths stay on `api`.
function forwardToApiExt(paths: string[]): void {
  forwardTo('api-ext', paths);
}
/**
 * The loop's route groups run in `api-loop` (api-ext reached the deployment size limit, 2026-11-27),
 * and so do a few rarely called groups moved out of `api` and `api-ext` for the same reason (2026-11-30).
 */
function forwardToApiLoop(paths: string[]): void {
  forwardTo('api-loop', paths);
}
/**
 * The Security page's route groups run in `api-more` (release 2026-12-04 r2): api, api-ext
 * and api-loop were each within 60 KB of their upload budgets with more of that work coming.
 */
function forwardToApiMore(paths: string[]): void {
  forwardTo('api-more', paths);
}
/**
 * The route groups that read or change an app's connected repo run in `api-repo` (2026-12-09): api-ext and
 * api-more were over their upload budgets and api-loop had about 35 KB left.
 */
function forwardToApiRepo(paths: string[], methods?: ForwardMethod[]): void {
  forwardTo('api-repo', paths, methods);
}
/** Work on a person's own machine runs in `api-work` (2026-12-25): api-more was at its upload budget. */
function forwardToApiWork(paths: string[]): void {
  forwardTo('api-work', paths);
}
type ForwardMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
/**
 * Forwards every method on `paths`, or only `methods` when given: a parameter path such as
 * `/v1/admin/byok/:provider` must not catch another method's route registered later in api.
 */
function forwardTo(fn: 'api-ext' | 'api-loop' | 'api-more' | 'api-repo' | 'api-work', paths: string[], methods?: ForwardMethod[]): void {
  for (const path of paths) {
    const forward = (c: { req: { raw: Request; path: string } }) =>
      proxyToFunction(c.req.raw, fn, c.req.path.replace(/^\/api(?=\/)/, ''), {
        supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
        // Signs the visitor's IP for per-IP limits (production-check.ts, landing-visits.ts).
        clientIpSecret: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined,
      });
    if (methods) app.on(methods, path, forward);
    else app.all(path, forward);
  }
}

app.use('*', requestLoggingMiddleware());
// Deny by default: a route missing from the route manifest answers 404 (_shared/route-guard.ts).
app.use('*', routeGuard('/api', ROUTE_KEYS));
// Records tool calls from the stdio MCP server (npx @mushi-mushi/mcp) after the
// route's own auth has run; a no-op for every other caller.
app.use('/v1/*', stdioMcpUsage());

// SEC (Wave S1 / D-18 + S-5): split CORS policy.
//
// SDK ingest endpoints (/v1/reports, /v1/region/*, /v1/webhooks/*, /.well-known/*)
// must accept any Origin — any host embedding the widget may post bugs.
//
// Admin endpoints (/v1/admin/**) carry a Supabase JWT and sensitive tenant
// data. `origin: '*'` + `credentials: true` is forbidden by the browser, and
// even without credentials a wildcard invites cross-origin XHR from anywhere
// to drain the admin JSON surface post-login via leaked tokens. We restrict
// those to an env-driven allowlist, defaulting to the console's own origin
// (ADR 0091; api/cors-origins.ts). localhost dev ports need an explicit
// MUSHI_ALLOW_LOCALHOST_ORIGINS=1; the shared kensaur.us origin is not trusted.
const CORS_ORIGIN_ENV = originEnvFromDeno();
const ADMIN_ORIGIN_ALLOWLIST = adminOriginAllowlist(CORS_ORIGIN_ENV);

// Public SDK / widget / webhook paths: Access-Control-Allow-Origin: *
// Note: 'baggage' and 'sentry-trace' are W3C / Sentry tracing headers emitted
// by every host app that instruments Sentry. Without them in allowHeaders the
// browser blocks all SDK preflight requests with a CORS error.
//
// X-Mushi-SDK-* + X-Mushi-User-Token are stamped on every authenticated SDK
// heartbeat (Jun 2026 sdk-observation). Omitting them breaks browser preflight
// when host apps call /v1/sdk/latest-version directly against the cloud API.
const SDK_OBSERVATION_HEADERS = [
  'X-Mushi-SDK-Version',
  'X-Mushi-SDK-Package',
  'X-Mushi-User-Token',
  // Host JWT proving the end user's identity on the privacy routes
  // (GET /v1/sdk/me/export, DELETE /v1/sdk/me) when the project verifies users.
  'X-Mushi-Host-Jwt',
] as const;

// The SDK does far more than GET here: the browser widget POSTs rewards
// activity (/v1/sdk/activity), passive discovery (/v1/sdk/discovery), the
// page-aware assistant (/v1/sdk/assistant), consent (/v1/sdk/me/consent),
// payout onboarding (/v1/sdk/me/payout/onboard) and experiment events, and
// DELETEs for GDPR erasure (/v1/sdk/me). A previous `['GET','OPTIONS']` list
// made every one of those fail the browser preflight (works on native, which
// doesn't enforce CORS — hence "broken on websites only"). Mirror the
// /v1/reports method set so any future SDK verb is covered without a regression
// hunt. Origin stays '*' because these are project-API-key authenticated.
// The console also reads the public /v1/sdk/latest-version through apiFetch,
// which stamps Authorization and X-Request-Id on every call: without them the
// preflight failed on every console page load ("x-request-id is not allowed",
// 2026-11-24) and the header's "Latest SDK" fell back to the build constant.
app.use(
  '/v1/sdk/*',
  cors({
    origin: '*',
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'X-Request-Id',
      'X-Mushi-Api-Key',
      'X-Mushi-Project',
      'X-Mushi-Internal',
      ...SDK_OBSERVATION_HEADERS,
      'baggage',
      'sentry-trace',
    ],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    maxAge: PUBLIC_CORS_MAX_AGE_SECONDS,
  }),
);
app.use(
  '/v1/reports',
  cors({
    origin: '*',
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'X-Mushi-Api-Key',
      'X-Mushi-Project',
      'X-Mushi-Internal',
      ...SDK_OBSERVATION_HEADERS,
      'X-Sentry-Hook-Signature',
      'baggage',
      'sentry-trace',
    ],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    maxAge: PUBLIC_CORS_MAX_AGE_SECONDS,
  }),
);
app.use(
  '/v1/reports/*',
  cors({
    origin: '*',
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'X-Mushi-Api-Key',
      'X-Mushi-Project',
      'X-Mushi-Internal',
      ...SDK_OBSERVATION_HEADERS,
      'X-Sentry-Hook-Signature',
      'baggage',
      'sentry-trace',
    ],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    maxAge: PUBLIC_CORS_MAX_AGE_SECONDS,
  }),
);
// Span ingest endpoint (OTel trace correlation). Accepts traceparent/tracestate
// so the node SDK can forward W3C headers along with span payloads.
app.use(
  '/v1/ingest/*',
  cors({
    origin: '*',
    allowHeaders: [
      'Content-Type',
      'X-Mushi-Api-Key',
      'X-Mushi-Project',
      'X-Mushi-Internal',
      ...SDK_OBSERVATION_HEADERS,
      'traceparent',
      'tracestate',
    ],
    allowMethods: ['POST', 'OPTIONS'],
    maxAge: PUBLIC_CORS_MAX_AGE_SECONDS,
  }),
);
app.use(
  '/v1/reporter/*',
  cors({
    origin: '*',
    allowHeaders: [
      'Content-Type',
      'X-Mushi-Api-Key',
      'X-Mushi-Project',
      'X-Mushi-Internal',
      ...SDK_OBSERVATION_HEADERS,
      'X-Reporter-Token',
      'X-Reporter-Token-Hash',
      'X-Reporter-Ts',
      'X-Reporter-Hmac',
      'baggage',
      'sentry-trace',
    ],
    // PUT / DELETE: notification prefs and push subscriptions (Plan 018 §4.1).
    allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    maxAge: PUBLIC_CORS_MAX_AGE_SECONDS,
  }),
);
app.use(
  '/v1/notifications/*',
  cors({
    origin: '*',
    allowHeaders: [
      'Content-Type',
      'X-Mushi-Api-Key',
      'X-Mushi-Project',
      'X-Mushi-Internal',
      ...SDK_OBSERVATION_HEADERS,
      'X-Reporter-Token',
      'X-Reporter-Token-Hash',
      'X-Reporter-Ts',
      'X-Reporter-Hmac',
      'baggage',
      'sentry-trace',
    ],
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    maxAge: PUBLIC_CORS_MAX_AGE_SECONDS,
  }),
);
app.use(
  '/v1/notifications',
  cors({
    origin: '*',
    allowHeaders: [
      'Content-Type',
      'X-Mushi-Api-Key',
      'X-Mushi-Project',
      'X-Mushi-Internal',
      ...SDK_OBSERVATION_HEADERS,
      'X-Reporter-Token',
      'X-Reporter-Token-Hash',
      'X-Reporter-Ts',
      'X-Reporter-Hmac',
      'baggage',
      'sentry-trace',
    ],
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    maxAge: PUBLIC_CORS_MAX_AGE_SECONDS,
  }),
);
app.use(
  '/v1/webhooks/*',
  cors({
    origin: '*',
    allowHeaders: [
      'Content-Type',
      'Authorization',
      'X-Mushi-Api-Key',
      'X-Mushi-Project',
      'X-Sentry-Hook-Signature',
      'X-GitHub-Event',
      'X-Hub-Signature-256',
      'Sentry-Hook-Signature',
    ],
    allowMethods: ['POST', 'OPTIONS'],
  }),
);
app.use('/v1/region/*', cors({ origin: '*' }));
app.use('/v1/public/*', cors({ origin: '*' }));
app.use('/.well-known/*', cors({ origin: '*' }));
app.use('/health', cors({ origin: '*' }));

// Every header apps/admin's apiFetch stamps on EVERY request (supabase.ts):
// the tenant scope pair, its legacy alias, the correlation id and the
// idempotency key. Browsers name all of them in the preflight, so any cors()
// entry a console page can reach must allow the whole set or the OPTIONS
// fails with "Request header field x-request-id is not allowed" — which the
// page only ever sees as `TypeError: Failed to fetch`, reading like an
// outage. Centralised here, above the FIRST cors() that needs it (the tester
// and /v1/me entries below are reached from the console's Tester portal), so
// a new admin-side header is added in one place instead of drifting across
// every entry.
const ADMIN_ALLOWED_HEADERS = [
  'Content-Type',
  'Authorization',
  'X-Mushi-Project-Id',
  'X-Mushi-Org-Id',
  // Legacy alias stamped alongside X-Mushi-Org-Id by apps/admin apiFetch.
  // Omitting it fails the whole OPTIONS with "x-org-id is not allowed" —
  // CLI device approve and every admin page went dark that way once.
  'x-org-id',
  'X-Request-Id',
  'Idempotency-Key',
];

/** Browser-visible response headers for admin apiFetch correlation. */
const ADMIN_EXPOSE_HEADERS = ['X-Request-Id'];

/**
 * Preflight cache lifetime for the console's entries. apiFetch's custom
 * headers force an OPTIONS before every console call; without a max-age
 * each one paid an extra edge round trip (egress audit, 2026-12-02).
 * Browsers cap it lower (Chrome: 2 h). The value matches the public one in
 * _shared/cors.ts; the origin policy stays separate.
 */
const ADMIN_CORS_MAX_AGE_SECONDS = 86_400;

/** Tracing headers the SDK widget adds on top of the console's set. */
const WIDGET_TRACE_HEADERS = ['baggage', 'sentry-trace'];

// Community tester endpoints: called directly from the SDK widget, which runs
// on arbitrary host app domains, AND from the console's own Tester portal
// (the Portal switch in the sidebar). Must be CORS-open so preflight
// succeeds, and must allow the console's headers: with only the widget's
// four listed, /v1/me/tester-status rejected the console's X-Request-Id
// preflight and every Tester page rendered "Could not load your tester
// profile — Failed to fetch". Auth is enforced per-route via jwtAuth
// middleware — CORS and auth are orthogonal.
app.use(
  '/v1/tester/*',
  cors({
    origin: '*',
    allowHeaders: [...ADMIN_ALLOWED_HEADERS, ...WIDGET_TRACE_HEADERS],
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    maxAge: ADMIN_CORS_MAX_AGE_SECONDS,
  }),
);
app.use(
  '/v1/me/*',
  cors({
    origin: '*',
    allowHeaders: [...ADMIN_ALLOWED_HEADERS, ...WIDGET_TRACE_HEADERS],
    allowMethods: ['GET', 'OPTIONS'],
    maxAge: ADMIN_CORS_MAX_AGE_SECONDS,
  }),
);

// Admin paths: allowlist. Hono's cors() already reflects the request Origin
// back as Access-Control-Allow-Origin when it matches; unknown origins get
// no ACAO header so the browser blocks the response.
//
// Migration Hub docs sync exception: /v1/admin/migrations/* is also reachable
// from the docs site (apps/docs) so logged-in users can sync their checklist
// progress across devices. We keep this BEFORE the general /v1/admin/*
// matcher (Hono evaluates middleware in registration order; first match
// wins) and use a strictly wider-but-still-allowlisted origin set, so the
// rest of the admin surface remains pinned to the admin allowlist.
// The docs site (kensaur.us) syncs migration checklists with a docs-only token.
const MIGRATIONS_PROGRESS_ORIGINS = migrationsProgressOrigins(CORS_ORIGIN_ENV);

// ADMIN_ALLOWED_HEADERS / ADMIN_EXPOSE_HEADERS are declared further up, above
// the /v1/tester and /v1/me entries — the first cors() entries the console's
// apiFetch reaches — so the whole file shares one list (and no TDZ pitfall).

app.use(
  '/v1/admin/migrations/*',
  cors({
    origin: originMatcher(MIGRATIONS_PROGRESS_ORIGINS),
    // The docs sync hook also sends X-Mushi-Project-Id when the user is
    // syncing project-scoped progress. The admin's apiFetch unconditionally
    // appends X-Mushi-Org-Id whenever an org is active (see
    // apps/admin/src/lib/supabase.ts) — without it on the allowlist the
    // browser drops every preflight from /projects (which mounts the
    // migration progress widget) and the page renders with a stale
    // "fetch-rejected" state. Adding it here is safe: the docs site never
    // sends this header, so the only callers exercising this entry are the
    // admin and the docs Migration Hub. Pulled from the shared
    // ADMIN_ALLOWED_HEADERS constant so a future header addition lands in
    // one place rather than drifting per-entry.
    allowHeaders: ADMIN_ALLOWED_HEADERS,
    exposeHeaders: ADMIN_EXPOSE_HEADERS,
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
    maxAge: ADMIN_CORS_MAX_AGE_SECONDS,
  }),
);

app.use(
  '/v1/admin/*',
  cors({
    origin: originMatcher(ADMIN_ORIGIN_ALLOWLIST),
    allowHeaders: ADMIN_ALLOWED_HEADERS,
    exposeHeaders: ADMIN_EXPOSE_HEADERS,
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
    maxAge: ADMIN_CORS_MAX_AGE_SECONDS,
  }),
);
// Super-admin diagnostic endpoints (e.g. /v1/super-admin/users) are JWT-authed
// and called from the admin console with the same header set as /v1/admin/*.
// Without this dedicated entry the route falls through to the wildcard
// catch-all and the preflight loses X-Mushi-Project-Id / X-Mushi-Org-Id,
// which dropped silently because no UI surface had exercised it yet.
app.use(
  '/v1/super-admin/*',
  cors({
    origin: originMatcher(ADMIN_ORIGIN_ALLOWLIST),
    allowHeaders: ADMIN_ALLOWED_HEADERS,
    exposeHeaders: ADMIN_EXPOSE_HEADERS,
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
    maxAge: ADMIN_CORS_MAX_AGE_SECONDS,
  }),
);
app.use(
  '/v1/org/*',
  cors({
    // apps/admin/src/lib/supabase.ts injects BOTH X-Mushi-Project-Id and
    // X-Mushi-Org-Id on every apiFetch call (so caches stay scoped per
    // org+project), even on /v1/org endpoints. Both must be in the
    // allowlist or the browser drops the preflight.
    origin: originMatcher(ADMIN_ORIGIN_ALLOWLIST),
    allowHeaders: ADMIN_ALLOWED_HEADERS,
    exposeHeaders: ADMIN_EXPOSE_HEADERS,
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
    maxAge: ADMIN_CORS_MAX_AGE_SECONDS,
  }),
);
app.use(
  '/v1/invitations/*',
  cors({
    origin: originMatcher(ADMIN_ORIGIN_ALLOWLIST),
    allowHeaders: ADMIN_ALLOWED_HEADERS,
    exposeHeaders: ADMIN_EXPOSE_HEADERS,
    // GET is for /v1/invitations/preview which resolves a token into the
    // org/inviter/role panel rendered before the user clicks Accept. The
    // route is unauthenticated (the token IS the bearer), but we still
    // gate CORS on the admin allowlist because the preview is only ever
    // rendered from the admin app.
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    credentials: true,
    maxAge: ADMIN_CORS_MAX_AGE_SECONDS,
  }),
);
// /v1/support/* is admin-surfaced (apps/admin renders the "Need help?" panel
// on /billing). The contact form submits to POST /v1/support/contact — note
// the path lives outside /v1/admin/* because anonymous self-hosters may
// later need to ping support without an admin JWT. Until then it's still
// JWT-authed, but the FE's apiFetch unconditionally adds X-Mushi-Project-Id
// + X-Mushi-Org-Id, so we need a dedicated CORS entry — without it the
// route falls through to the wildcard catch-all that lacks those headers
// and every "Send ticket" click failed with `TypeError: Failed to fetch`.
app.use(
  '/v1/support/*',
  cors({
    origin: originMatcher(ADMIN_ORIGIN_ALLOWLIST),
    allowHeaders: ADMIN_ALLOWED_HEADERS,
    exposeHeaders: ADMIN_EXPOSE_HEADERS,
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    credentials: true,
    maxAge: ADMIN_CORS_MAX_AGE_SECONDS,
  }),
);
// /v1/marketplace/* is admin-surfaced (apps/admin renders it on /marketplace)
// so the FE's apiFetch sends X-Mushi-Project-Id + X-Mushi-Org-Id. Without
// this dedicated entry the route falls through to the wildcard catch-all
// at the bottom, which only allows the SDK headers — every preflight from
// the admin then fails and /marketplace renders with a stale fetch-rejected
// state. Submissions endpoint is JWT-authed, listing endpoint is public read
// but still goes through the same preflight, so both share this CORS gate.
app.use(
  '/v1/marketplace/*',
  cors({
    origin: originMatcher(ADMIN_ORIGIN_ALLOWLIST),
    allowHeaders: ADMIN_ALLOWED_HEADERS,
    exposeHeaders: ADMIN_EXPOSE_HEADERS,
    allowMethods: ['GET', 'POST', 'OPTIONS'],
    credentials: true,
    maxAge: ADMIN_CORS_MAX_AGE_SECONDS,
  }),
);

// Fallback: anything we haven't classified (rare — mcp, internal future
// admin paths) gets the safer admin allowlist. Defense in depth: we also
// allow the admin header set here so a NEW JWT-authed admin route added
// without a dedicated cors() entry above doesn't silently break preflight
// (the failure mode that bit /v1/support/contact). Origin restriction stays
// strict so this can never widen access — only the headers grow. The legacy
// SDK headers (X-Mushi-Api-Key, X-Mushi-Project, X-Mushi-Internal) stay on
// the list so anything else falling through that the SDK might call still
// works without a regression hunt.
app.use(
  '*',
  cors({
    origin: originMatcher(ADMIN_ORIGIN_ALLOWLIST),
    allowHeaders: [
      ...ADMIN_ALLOWED_HEADERS,
      'X-Mushi-Api-Key',
      'X-Mushi-Project',
      'X-Mushi-Internal',
    ],
    allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    credentials: true,
    maxAge: ADMIN_CORS_MAX_AGE_SECONDS,
  }),
);

// After every cors() above, so its answers keep their CORS headers.
app.use('*', retryAfterOnLimits());
app.use('*', wholeNumberPaging());
app.use('/v1/*', decodeBody());
app.use('*', defaultBodyLimit());

registerPreRegionDiscoveryRoutes(app);

registerPostRegionDiscoveryRoutes(app);

registerPublicRoutes(app);

registerFixDispatchRoutes(app);

registerCodebaseRoutes(app);

// Codebase Atlas (codebase-understand.ts): api's deploy size limit 2026-10-22 -> api-ext; api-ext at its
// upload budget (2026-12-05) -> api-more, beside the codebase diagram; api-more over its budget (2026-12-09) -> api-repo.
forwardToApiRepo([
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
]);

// repo-digest.ts: served by api-repo beside the Atlas and the diagram (api upload budget, release 15; api-more's, 2026-12-09).
forwardToApiRepo(['/v1/admin/projects/:id/codebase/digest']);

// The codebase diagram and its public page (repo-diagram.ts): served by api-repo (api size budget 2026-12-01;
// moved from api-loop at its own budget, 2026-12-05; to api-repo at api-more's, 2026-12-09).
forwardToApiRepo([
  '/v1/admin/projects/:id/codebase/diagram',
  '/v1/admin/projects/:id/codebase/diagram/overlay',
  '/v1/admin/projects/:id/codebase/diagram/publish-preview',
  '/v1/admin/projects/:id/codebase/diagram/publish',
  '/v1/public/diagrams/:owner/:repo',
]);

// Bug guards (ADR 0129, bug-guards.ts): served by api-more, api is near its upload budget.
forwardToApiMore([
  '/v1/admin/projects/:id/guards',
  '/v1/admin/projects/:id/reports/:reportId/guards',
  '/v1/admin/projects/:id/guards/:guardId/retire',
  '/v1/admin/projects/:id/guards/policy',
]);

// Screens' "Score the rest" (g17, ux-scorecard-budget.ts): served by api-more, api and api-loop are at their budgets.
forwardToApiMore(['/v1/admin/projects/:pid/ux-scorecard/:runId/more-budget']);

// Prompt Lab governance (ADR 0089: golden-set checks, approvals, proposals, drift):
// served by api-loop, since the golden sets and eval core don't fit api's budget.
forwardToApiLoop([
  '/v1/admin/prompt-lab/prompts/:id/eval',
  '/v1/admin/prompt-lab/prompts/:id/approve',
  '/v1/admin/prompt-lab/governance',
  '/v1/admin/prompt-lab/proposals/:id/dismiss',
  '/v1/admin/prompt-lab/drift',
]);

registerReportsDashboardRoutes(app);

registerSettingsResearchRoutes(app);

// AI keys (byok-keys.ts) and Research (research.ts): served by api-repo since 2026-12-14, when api was 254 bytes
// under its upload budget. Registered where the groups used to be, so route order is unchanged. The legacy
// `:provider` slots forward only their own methods: `/v1/admin/byok/:provider` would otherwise catch
// GET /v1/admin/byok/spend-down and PATCH /v1/admin/byok/ai-provider, which api-ext serves below.
forwardToApiRepo([
  '/v1/admin/byok',
  '/v1/admin/byok/ai-privacy',
  '/v1/admin/byok/firecrawl',
  '/v1/admin/byok/firecrawl/test',
  '/v1/admin/byok/browserbase',
  '/v1/admin/byok/browserbase/test',
]);
forwardToApiRepo(['/v1/admin/byok/:provider'], ['PUT', 'DELETE']);
forwardToApiRepo(['/v1/admin/byok/:provider/test'], ['POST']);
forwardToApiRepo([
  '/v1/admin/research/search',
  '/v1/admin/research/stats',
  '/v1/admin/research/sessions',
  '/v1/admin/research/sessions/:id',
  '/v1/admin/research/snippets/:id/attach',
  '/v1/admin/byok/credits',
  '/v1/admin/byok/keys',
  '/v1/admin/byok/keys/:keyId/expiry',
  '/v1/admin/byok/keys/:keyId',
  '/v1/admin/byok/keys/:keyId/test',
  '/v1/admin/byok/keys/:keyId/scope',
  '/v1/admin/byok/health',
]);

forwardToApiExt([
  // Modernization, health history, entitlements, super-admin metrics
  // (modernization-health-super.ts); deploy size limit, 2026-10-22.
  '/v1/admin/entitlements',
  '/v1/admin/health/history',
  '/v1/admin/health/integration/:kind',
  '/v1/admin/modernization',
  '/v1/admin/modernization/:id/dismiss',
  '/v1/admin/modernization/:id/dispatch',
  '/v1/super-admin/metrics',
  '/v1/super-admin/users',
  '/v1/super-admin/users/:id',
]);

registerBillingProjectsQueueGraphRoutes(app);

registerActivationRoutes(app);

forwardToApiExt(['/v1/admin/ask-mushi', '/v1/admin/ask-mushi/*']);
registerConsoleKnowledgeRoutes(app);
// sdk-assistant.ts (the in-app assistant and its settings): served by api-more (api size budget,
// 2026-12-05). CORS stays here; the routes run their own auth on the forwarded headers.
forwardToApiMore(['/v1/sdk/assistant', '/v1/admin/projects/:id/assistant', '/v1/admin/projects/:id/assistant/logs']);

registerQueryFixesRepoRoutes(app);

// "Waiting for your OK": merges and fix dispatches a key asked for (ADR 0088).
registerApprovalsRoutes(app);
// One prompt setup: an agent proposes settings as one such request (ADR 0170).
registerSetupRoutes(app);

registerOrganizationRoutes(app);
// identity.ts (ADR 0093): team sign-in rules and SSO domain proof; api-loop (api size budget).
forwardToApiLoop(['/v1/org/:id/security', '/v1/admin/sso/domains', '/v1/admin/sso/domains/verify', '/v1/admin/sso/domains/:domain']);
// org-byok-keys.ts: an organization's AI keys without an app (lead, 2026-12-05); api-more (api and api-loop size budgets).
forwardToApiMore(['/v1/org/:id/byok/keys', '/v1/org/:id/byok/keys/:keyId']);

// plugins-marketplace.ts: served by api-repo (api upload budget, 2026-12-14: the money-path security fixes).
forwardToApiRepo([
  '/v1/admin/plugins',
  '/v1/admin/plugins/dispatch-log',
  '/v1/admin/plugins/:slug',
  '/v1/admin/plugins/:slug/test-event',
  '/v1/admin/plugins/:slug/rotate-secret',
  '/v1/marketplace/plugins',
  '/v1/marketplace/submissions',
  '/v1/admin/marketplace/stats',
]);
registerEnterpriseIntegrationsRoutes(app);

// migration-progress.ts: served by api-more (api upload budget, release 8, 2026-12-06).
forwardToApiMore(['/v1/admin/migrations/docs-token', '/v1/admin/migrations/progress', '/v1/admin/migrations/progress/:guide_slug']);

registerAdminOpsRoutes(app);

// Live-site watch: Firecrawl monitors that file broken pages as reports (ADR 0024).
// site-watch.ts: served by api-loop (api size budget, 2026-11-30).
forwardToApiLoop(['/v1/admin/projects/:id/site-watch', '/v1/admin/projects/:id/site-watch/run']);
// Spend-down, review follow-ups and the AI provider switch (ADR 0028, 0032, 0039): served by api-ext (api size budget).
forwardToApiExt([
  '/v1/admin/byok/spend-down',
  '/v1/admin/byok/spend-down/projects/:projectId/resume',
  '/v1/admin/byok/keys/:keyId/spend-down',
  '/v1/admin/byok/review-followups',
  '/v1/admin/byok/ai-provider',
  '/v1/admin/byok/cursor/models',
]);

// Verified "Connect GitHub" (GitHub App install + OAuth check + repo picker):
// served by api-ext (api size budget). The setup URL stays in public.ts.
forwardToApiExt([
  '/v1/admin/projects/:id/github/connect',
  '/v1/admin/projects/:id/github/repos',
  '/v1/admin/projects/:id/github/repo',
  '/v1/admin/projects/:id/github/stack',
  '/v1/webhooks/github/app-authorize',
]);

// In-app plan change (Builder ↔ Studio, monthly ↔ annual) for paying teams:
// served by api-ext (api size budget, 2026-11-11 team billing).
forwardToApiExt([
  '/v1/admin/billing/change-plan/preview',
  '/v1/admin/billing/change-plan',
]);

// Server doctor: served by api-ext with the Health check that reuses its checks (ADR 0054).
forwardToApiExt(['/v1/admin/doctor']);

forwardToApiExt(['/v1/admin/inventory', '/v1/admin/inventory/*']);

forwardToApiExt([
  // qa-coverage.ts; deploy size limit, 2026-10-22.
  '/v1/admin/projects/:pid/platform-rollup',
  '/v1/admin/projects/:pid/qa-coverage',
  '/v1/admin/projects/:pid/qa-coverage-summary',
  '/v1/admin/projects/:pid/qa-coverage/stats',
  '/v1/admin/projects/:pid/qa-stories',
  '/v1/admin/projects/:pid/qa-stories/:sid',
  '/v1/admin/projects/:pid/qa-stories/:sid/run',
  '/v1/admin/projects/:pid/qa-stories/:sid/runs',
  '/v1/admin/projects/:pid/qa-stories/:sid/runs/:rid/evidence',
]);

// rewards.ts (contributor rewards, the SDK's points, payouts and privacy routes): served by api-loop
// (api size budget, 2026-12-02). Exact paths: other /v1/sdk/* routes stay here.
forwardToApiLoop([
  '/v1/sdk/activity',
  '/v1/sdk/me/consent',
  '/v1/sdk/me/points',
  '/v1/sdk/me/tier',
  '/v1/sdk/me/history',
  '/v1/sdk/me/export',
  '/v1/sdk/me',
  '/v1/sdk/me/payout/onboard',
  '/v1/sdk/me/payout/status',
  '/v1/admin/rewards/stats',
  '/v1/admin/rewards/project-status',
  '/v1/admin/rewards/overview',
  '/v1/admin/rewards/rules',
  '/v1/admin/rewards/tiers',
  '/v1/admin/rewards/presets/apply',
  '/v1/sdk/hall-of-fame',
  '/v1/admin/rewards/activity',
  '/v1/admin/rewards/leaderboard',
  '/v1/admin/rewards/contributors/:id',
  '/v1/admin/rewards/webhooks',
  '/v1/admin/rewards/webhooks/:id',
  '/v1/admin/rewards/webhooks/test',
  '/v1/admin/rewards/quests',
  '/v1/admin/rewards/quests/:id',
  '/v1/admin/rewards/payouts',
  '/v1/admin/rewards/identity-providers',
  '/v1/admin/rewards/identity-providers/:id',
  '/v1/admin/rewards/bonus-points',
  '/v1/admin/rewards/set-tier',
  '/v1/admin/rewards/retention-impact',
  '/v1/admin/rewards/simulate',
  '/v1/admin/rewards/disputes',
  '/v1/admin/rewards/disputes/:id/resolve',
]);

// Host-backend account deletion: erase one end user's reports + reporter data.
// Erase-token auth (identity secret), not the SDK key. The /v1/sdk/* CORS
// policy above matches this path, but X-Mushi-Erase-Token is not in its
// allowHeaders, so a browser preflight fails: only host servers can call it.
registerEraseSubjectRoutes(app);
// Owner/admin export and erase for a DSAR (G-14) run in api-repo (api-loop's upload budget, 2026-12-17).
forwardToApiRepo(['/v1/admin/compliance/dsars/:id/export', '/v1/admin/compliance/dsars/:id/erase']);

// RFC 8628 device-auth (CLI login) + CLI-authenticated project endpoints.
registerCliAuthRoutes(app);

// OAuth 2.1 authorization-code (+ PKCE) flow for MCP client login
// (`claude mcp login`, Cursor, VS Code). The mcp function's /oauth/*
// endpoints delegate here.
registerMcpOauthRoutes(app);

// Closed-loop evolution + experiment routes. Lessons and clusters (lessons.ts) run in api-loop
// (api upload budget 2026-12-04 r2 -> api-more; api-more's 2026-12-07 -> api-loop); exact paths,
// so sync.ts's /v1/sync/lessons/:id stays here.
forwardToApiLoop([
  '/v1/admin/clusters', '/v1/admin/clusters/:id', '/v1/admin/clusters/:id/promote',
  '/v1/admin/lessons', '/v1/admin/lessons/:id', '/v1/admin/lessons/:id/approve', '/v1/admin/lessons/:id/reports',
  '/v1/admin/lessons/approve-many', '/v1/admin/lessons/reject-many', '/v1/admin/lessons/query', '/v1/admin/lessons/stats',
  '/v1/sync/lessons',
]);
registerSyncRoutes(app);
// releases.ts (release notes and the SDK's credits): served by api-loop (api size budget, 2026-12-02).
forwardToApiLoop([
  '/v1/admin/releases/stats',
  '/v1/admin/releases/deploys',
  '/v1/admin/releases',
  '/v1/admin/releases/auto-release',
  '/v1/admin/releases/draft',
  '/v1/admin/releases/:id',
  '/v1/admin/releases/:id/publish',
  '/v1/sdk/me/credits',
]);
// The quality gate and rollback (ADR 0102, quality-gate.ts): served by api-more (api, api-ext and
// api-loop upload budgets, 2026-12-04).
forwardToApiMore([
  '/v1/admin/fixes/:id/quality',
  '/v1/admin/fixes/:id/quality/recheck',
  '/v1/admin/fixes/:id/quality/approve',
  '/v1/admin/fixes/:id/quality/score-screens',
  '/v1/admin/fixes/:id/revert',
  '/v1/admin/releases/trains/:id/rollback',
  '/v1/admin/projects/:id/quality-policy',
  '/v1/admin/projects/:id/screens-scoring',
  '/v1/admin/projects/:id/release-freezes/:freezeId/lift',
  // The Security page's Ready to ship row reads the gate's newest verdicts here.
  '/v1/admin/quality/fixes',
  // "Mushi check" on every pull request (ADR 0116, pr-checks.ts).
  '/v1/admin/projects/:id/pr-checks',
  '/v1/admin/projects/:id/pr-checks/run',
  '/v1/admin/projects/:id/pr-checks/:checkId/screens',
  '/v1/admin/pr-checks/:id/recheck',
  '/v1/admin/pr-checks/:id/override',
  // Console views of a fix, as review attention (ADR 0124, fix-attention.ts).
  '/v1/admin/fixes/:id/attention',
  '/v1/admin/fixes/:id/expectation',
  '/v1/admin/fixes/:id/diff',
  // Keep the fix on a revert Mushi held for a person (ADR 0117).
  '/v1/admin/quality/held-reverts',
]);
// Reporter settings, info requests and the reporter outbox (reporter-admin.ts): served by api-loop
// (api size budget, 2026-12-01).
forwardToApiLoop([
  '/v1/admin/projects/:id/reporter-settings',
  '/v1/admin/reports/:id/request-info',
  '/v1/admin/reports/:id/reporter-view',
  '/v1/admin/reporter-outbox',
  '/v1/admin/reporter-outbox/:id',
  '/v1/admin/reporter-outbox/:id/release',
  '/v1/admin/reporter-outbox/:id/discard',
  '/v1/admin/reporter-updates-mode',
]);
registerPdcaRoutes(app);
// mcp-admin.ts (MCP usage, account overview, org keys): served by api-more (api size budget, 2026-12-05).
forwardToApiMore([
  '/v1/admin/mcp/stats',
  '/v1/admin/mcp/projects',
  '/v1/admin/mcp/account-overview',
  '/v1/admin/mcp/logs/:projectId',
  '/v1/admin/mcp/mint-org-key',
  '/v1/admin/mcp/account-keys',
  '/v1/admin/mcp/account-keys/:keyId',
  '/v1/admin/mcp/test-connection',
]);
// Connected apps (mcp-connections.ts): served by api-ext (api size budget, 2026-12-04).
forwardToApiExt(['/v1/admin/mcp/connections', '/v1/admin/mcp/connections/:clientId']);
registerDriftRoutes(app);
registerAnomaliesRoutes(app);
// Automatic safety stops and kill switches (ADR 0092): safety.ts is served by
// api-loop (api size budget, 2026-12-02). The stops themselves are read in
// _shared/safety-stops.ts, which every gated path here still imports.
forwardToApiLoop([
  '/v1/admin/projects/:pid/safety',
  '/v1/admin/projects/:pid/safety/stops/:id/reset',
  '/v1/admin/projects/:pid/safety/switches',
  '/v1/admin/projects/:pid/safety/settings',
  '/v1/admin/safety/platform',
  // ADR 0122: the widget switch.
  '/v1/admin/projects/:pid/safety/widget',
  '/v1/admin/safety/platform/widget',
  // ADR 0122: release rings.
  '/v1/admin/projects/:pid/safety/ring',
  '/v1/admin/safety/flags/:name',
]);
// The Costs page (costs.ts): served by api-more since 2026-12-05 (api's upload budget, release 5).
forwardToApiMore(['/v1/admin/costs', '/v1/admin/costs/*']);
// Privacy status and the judge's evolution history (evolution.ts): api-repo since 2026-12-17 (api's upload
// budget in batch 5, with the route guard).
forwardToApiRepo(['/v1/admin/projects/:id/privacy-status', '/v1/admin/privacy-status', '/v1/admin/projects/:id/evolution-history'], ['GET']);
// tester-marketplace.ts (tester portal, public marketplace and roadmap,
// submission and redemption review, Tremendous webhook); deploy size limit,
// 2026-10-26; api-repo since 2026-12-22 (api-ext's upload budget). Exact /v1/tester/* paths: community.ts serves others there.
forwardToApiRepo([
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
]);
// community.ts (the tester program: leaderboard, reports across apps, links, reputation): api-more
// since 2026-12-06 (api upload budget, release 9).
forwardToApiMore(['/v1/public/tester-leaderboard', '/v1/tester/cross-app-reports', '/v1/tester/link-reporter', '/v1/tester/magic-link', '/v1/tester/reputation']);
// published-apps.ts (marketplace listing, admin only): served by api-ext (api size budget, 2026-11-17).
forwardToApiExt([
  '/v1/admin/published-apps/:projectId',
  '/v1/admin/published-apps/:projectId/publish',
  '/v1/admin/published-apps/:projectId/pause',
  '/v1/admin/published-apps/:projectId/targeting',
  '/v1/admin/published-apps/:projectId/bounties',
  '/v1/admin/published-apps/:projectId/marketplace-settings',
  '/v1/admin/published-apps/:projectId/stats',
]);
// Database health (advisors + stats, _shared/db-health.ts): api-repo since 2026-12-17 (api-ext's upload
// budget in batch 5, with the route guard).
forwardToApiRepo(['/v1/admin/projects/:id/db-advisors'], ['GET']);
// Content quality (content-quality.ts): served by api-more (api upload budget, 2026-12-04 r2).
forwardToApiMore([
  '/v1/admin/content-quality', '/v1/admin/content-quality/:id', '/v1/admin/content-quality/:id/regen',
  '/v1/admin/content-quality/:id/resolve', '/v1/admin/content-quality/stats',
  '/v1/admin/projects/:pid/content-quality/dismiss', '/v1/content-quality', '/v1/content-quality/callback',
]);
// Feature requests (feature-board.ts, a retired page, MB-013): api-ext since review r5 (2026-12-10,
// api upload budget: the viewer read-only rule and guest teams).
forwardToApiExt(['/v1/admin/feature-board', '/v1/admin/feature-board/*']);
// backend.ts (an app's backend spans, functions, logs and schema): api-more since 2026-12-06 (api upload budget, release 8).
forwardToApiRepo(['/v1/admin/projects/:id/backend-spans', '/v1/admin/projects/:id/backend/functions', '/v1/admin/projects/:id/backend/logs', '/v1/admin/projects/:id/backend/schema'], ['GET']);
forwardToApiExt([
  // fullstack-audit.ts; deploy size limit, 2026-10-22.
  '/v1/admin/fullstack-audit/stats',
  '/v1/admin/projects/:id/audit',
]);
// site-audit.ts (ADR 0040); deploy size limit, 2026-10-23.
forwardToApiExt(['/v1/admin/projects/:id/site-audit', '/v1/admin/projects/:id/site-audit/run']);
// merge-queue.ts (ADR 0041): served by api-repo (api-ext's upload budget, 2026-12-17).
forwardToApiRepo(['/v1/admin/merge-queue', '/v1/admin/merge-queue/:id', '/v1/admin/merge-queue/:id/restore', '/v1/admin/projects/:id/release-settings']);
// pipeline.ts (console /pipeline); deploy size limit, 2026-10-26.
forwardToApiExt(['/v1/admin/pipeline', '/v1/admin/pipeline/actions', '/v1/admin/pipeline/fix/:id']);
// report-sentry.ts (close a closed report's Sentry issues from the report page); deploy size limit, 2026-10-30.
forwardToApiExt(['/v1/admin/reports/:id/sentry/close']);

forwardToApiExt(['/v1/admin/projects/:id/local-followups', '/v1/admin/fixes/:id/local-followup', '/v1/admin/fixes/:id/local-followup/done']);
// skill-runs.ts (ADR 0042): api-ext from 2026-10-23 (deploy size limit), api-repo since 2026-12-16 (api-ext's upload budget).
forwardToApiRepo(['/v1/admin/skill-runs', '/v1/admin/projects/:id/skill-runs', '/v1/admin/projects/:id/skill-runs/:runId/stop']);
// upkeep.ts (ADR 0161): api-work, beside the local workers, whose claims load the same modules.
forwardToApiWork([
  '/v1/admin/projects/:id/upkeep',
  '/v1/admin/projects/:id/upkeep/items',
  '/v1/admin/projects/:id/upkeep/next',
  '/v1/admin/projects/:id/upkeep/jobs/:jobId/send',
  '/v1/admin/projects/:id/upkeep/jobs/:jobId/prove',
  '/v1/admin/projects/:id/upkeep/jobs/:jobId/give-back',
  '/v1/admin/projects/:id/upkeep/settings',
  '/v1/admin/projects/:id/upkeep/close',
  '/v1/admin/projects/:id/upkeep/put-back',
  // ci-upkeep.ts (ADR 0162)
  '/v1/admin/projects/:id/ci-upkeep',
  '/v1/admin/projects/:id/ci-upkeep/look',
  '/v1/admin/projects/:id/ci-upkeep/settings',
  '/v1/admin/projects/:id/ci-upkeep/answers',
  '/v1/admin/projects/:id/ci-upkeep/rules/:rule/on',
  '/v1/admin/orgs/:orgId/ci-upkeep',
]);
// search-rank.ts; deploy size limit, 2026-10-23.
forwardToApiExt(['/v1/admin/projects/:id/search-ranks', '/v1/admin/projects/:id/search-ranks/run']);
// firecrawl-apps.ts: /credits reads every app's watch, audit and ranks in one request, 2026-12-23.
forwardToApiRepo(['/v1/admin/firecrawl/apps']);
// code-health.ts: served by api-repo (api upload budget, 2026-12-12: the MCP breakdown words took api past it).
forwardToApiRepo(['/v1/admin/code-health', '/v1/admin/code-health/stats']);
// recipe.ts (App Recipe and the design plane): api-repo since 2026-12-23 (api's upload budget). Exact paths:
// /recipe/drift, /recipe/changes and /recipe/sources are served by api-more and api-ext.
forwardToApiRepo([
  '/v1/admin/projects/:id/recipe',
  '/v1/admin/projects/:id/recipe/elements/:element',
  '/v1/admin/projects/:id/recipe/refresh',
  '/v1/admin/projects/:id/recipe/history',
  '/v1/admin/projects/:id/design',
  '/v1/admin/projects/:id/design/tokens',
  '/v1/admin/projects/:id/design/deviance',
  '/v1/admin/projects/:id/design/deviance/run',
  '/v1/admin/projects/:id/design/settings',
  '/v1/admin/projects/:id/design/dispatch-findings',
  '/v1/admin/projects/:id/design/excerpt',
  '/v1/admin/projects/:id/design/directions',
  '/v1/admin/projects/:id/design/changes',
  '/v1/design-assets/:projectId',
]);
// The portfolio page's two reads (portfolio.ts): api-repo since 2026-12-18 (api's upload budget in batch 7,
// with the route guard).
forwardToApiRepo(['/v1/admin/orgs/:orgId/portfolio', '/v1/admin/orgs/:orgId/portfolio/findings'], ['GET']);
// radar.ts: served by api-more (api upload budget, release 8, 2026-12-06).
forwardToApiMore(['/v1/admin/projects/:id/radar', '/v1/admin/projects/:id/radar/run', '/v1/admin/orgs/:orgId/radar', '/v1/ingest/radar']);
// pq-readiness.ts: Security › Encryption, post-quantum readiness by layer (ADR 0136); api-more.
forwardToApiMore(['/v1/admin/projects/:id/pq-readiness', '/v1/admin/projects/:id/pq-readiness/run']);
// The operator digest (_shared/operator-digest.ts): api-ext from 2026-11-21 (ADR 0065), api-repo since 2026-12-16.
forwardToApiRepo(['/v1/admin/orgs/:orgId/digest', '/v1/admin/orgs/:orgId/digest/settings', '/v1/admin/orgs/:orgId/digest/send']);
// Recipe connectors (connectors.ts, ADR 0017): served by api-loop (api size budget, 2026-11-30).
// Exact paths: connector-actions under the same org prefix stays here (recipe-changes.ts).
forwardToApiLoop([
  '/v1/admin/orgs/:orgId/connectors',
  '/v1/admin/orgs/:orgId/connectors/:id',
  '/v1/admin/orgs/:orgId/connectors/:id/probe',
  '/v1/admin/orgs/:orgId/monetization',
]);
// recipe-ingest.ts (design CI push, portfolio resources, recipe drift): served
// by api-ext from 2026-11-11 (api's budget), by api-more from 2026-12-05
// (api-ext's budget). Under ten calls a day, so the forward is cheap.
forwardToApiMore([
  '/v1/ingest/recipe',
  '/v1/ingest/recipe/events',
  '/v1/ingest/recipe/csv',
  '/v1/admin/orgs/:orgId/portfolio/resources',
  '/v1/admin/projects/:id/recipe/drift',
]);
// accounts-register.ts (the org's accounts and domains): served by api-loop (api size
// budget 2026-11-18, then api-ext's 2026-12-08); a few calls a day, and it alone pulls in the secret scanner.
forwardToApiLoop([
  '/v1/admin/orgs/:orgId/accounts',
  '/v1/admin/orgs/:orgId/accounts/export',
  '/v1/admin/orgs/:orgId/accounts/:id',
  '/v1/admin/orgs/:orgId/domains/:id',
]);
// recipe-changes.ts (recipe change jobs, portfolio changes, org releases, connector actions):
// served by api-ext (release 11, api upload budget). Exact paths, like the forwards around it.
forwardToApiExt([
  '/v1/admin/projects/:id/recipe/changes',
  '/v1/admin/projects/:id/recipe/sources',
  '/v1/admin/projects/:id/recipe/changes/:jobId',
  '/v1/admin/projects/:id/recipe/changes/:jobId/stream',
  '/v1/admin/orgs/:orgId/portfolio/changes',
  '/v1/admin/orgs/:orgId/releases',
  '/v1/admin/orgs/:orgId/connector-actions',
  '/v1/admin/orgs/:orgId/connector-actions/:actionId/approve',
  '/v1/admin/orgs/:orgId/connector-actions/:actionId/reject',
  '/v1/admin/orgs/:orgId/connector-actions/:actionId/execute',
]);
// Store review (store-ops.ts): served by api-loop (api size budget, 2026-11-30).
forwardToApiLoop(['/v1/admin/projects/:id/store', '/v1/admin/projects/:id/store/review']);
// Where dismissed bugs and signals went (bug-trail.ts): served by api-loop (api size budget, 2026-12-02).
forwardToApiLoop(['/v1/admin/bug-trail/dismissals', '/v1/admin/bug-trail/signals']);
// finding-explain.ts (one gate finding, explained): api-repo since 2026-12-25 (api's upload budget).
forwardToApiRepo(['/v1/admin/findings/:findingId']);
registerGateFindingDismissRoutes(app);
// portfolio-funnel.ts: served by api-ext, beside events-admin.ts (api upload budget, release 15).
forwardToApiExt(['/v1/admin/orgs/:orgId/funnel']);
// spend-ledger.ts (the org's bill imports): api-repo since 2026-12-22 (api-ext's upload budget); a few calls a day.
forwardToApiRepo(['/v1/admin/orgs/:orgId/spend', '/v1/admin/orgs/:orgId/spend/imports', '/v1/admin/orgs/:orgId/spend/imports/:importId']);
// break-even.ts (ADR 0098, each app's paying-customer target): served by api-loop (api size budget, 2026-12-02).
forwardToApiLoop([
  '/v1/admin/orgs/:orgId/break-even',
  '/v1/admin/orgs/:orgId/break-even/sources',
  '/v1/admin/orgs/:orgId/break-even/apps/:projectId',
  '/v1/admin/orgs/:orgId/break-even/team',
  '/v1/admin/orgs/:orgId/break-even/overrides',
  '/v1/admin/orgs/:orgId/break-even/lines',
]);
// who-fixes.ts (the console's "Who fixes your bugs, and who pays"): served by api-loop (api size budget, 2026-12-04).
forwardToApiLoop(['/v1/admin/who-fixes']);
// Store reviews as reports (store-review-intake.ts): served by api-loop (api size budget, 2026-11-30).
forwardToApiLoop([
  '/v1/admin/projects/:id/store/reviews',
  '/v1/admin/projects/:id/store/reviews/settings',
  '/v1/admin/projects/:id/store/reviews/pull',
]);
registerWorkspaceNavMetaRoutes(app);
// Agent skills (skills.ts): api-work since 2027-01-01 (api-ext was 810 bytes under its upload budget).
forwardToApiWork(['/v1/admin/skills', '/v1/admin/skills/*']);
// Claude models the app's Anthropic key can use (anthropic-models.ts), for the settings model pickers.
forwardToApiExt(['/v1/admin/byok/anthropic/models']);
// SDK upgrade PRs (sdk-upgrade.ts); api size budget, 2026-11-21 (hosted LLM order + Langfuse OTLP); api-ext's
// upload budget, 2026-12-09 -> api-repo.
forwardToApiRepo(['/v1/admin/projects/:pid/sdk-upgrade', '/v1/admin/projects/:pid/sdk-upgrade/*']);
// ux-cloud.ts: served by api-loop (api upload budget, release 15).
forwardToApiLoop(['/v1/admin/projects/:pid/ux-runs/cloud']);
// The cloud start above stays in api-loop and is matched first.
forwardToApiRepo([
  // ux-runs.ts; deploy size limit, 2026-10-22 (api-ext); api-loop since 2026-11-27; api-repo since 2026-12-10
  // (the api-loop upload budget).
  '/v1/admin/projects/:pid/ux-runs',
  '/v1/admin/projects/:pid/ux-runs/:runId',
  '/v1/admin/projects/:pid/ux-runs/:runId/merge',
  '/v1/admin/projects/:pid/ux-runs/:runId/pull-request',
  '/v1/admin/projects/:pid/ux-runs/:runId/surfaces/:key/report',
  '/v1/admin/projects/:pid/ux-runs/:runId/uploads',
]);
// Free Production Check (production-check.ts: api-repo since 2026-12-22, api-ext's upload budget) and the
// public scoreboard (public-scoreboard.ts): the docs /check and /proof pages.
forwardToApiRepo(['/v1/public/production-check', '/v1/public/production-check/:id']);
forwardToApiExt(['/v1/public/scoreboard']);
// Fresh-eyes runs (fresh-eyes.ts, ADR 0053).
forwardToApiLoop([
  '/v1/admin/fresh-eyes/test-account',
  '/v1/admin/projects/:pid/fresh-eyes',
  '/v1/admin/projects/:pid/fresh-eyes/:runId',
  '/v1/admin/projects/:pid/fresh-eyes/:runId/uploads',
  '/v1/admin/projects/:pid/fresh-eyes/:runId/findings',
  '/v1/admin/projects/:pid/fresh-eyes/:runId/cancel',
]);
// The UX scorecard (ux-scorecard.ts, ADR 0067).
forwardToApiLoop([
  '/v1/admin/projects/:pid/ux-scorecard',
  '/v1/admin/projects/:pid/ux-scorecard/:runId',
  '/v1/admin/projects/:pid/ux-scorecard/:runId/uploads',
  '/v1/admin/projects/:pid/ux-scorecard/:runId/score',
  '/v1/admin/projects/:pid/ux-scorecard/:runId/group',
  '/v1/admin/projects/:pid/ux-scorecard/:runId/file',
  '/v1/admin/projects/:pid/ux-scorecard/:runId/pictures',
  // Screens: your verdict on a finding, kept across checks (R5).
  '/v1/admin/projects/:pid/ux-scorecard-marks',
  // Screens' "Check my site" (ux-site-check.ts): it calls the scorecard routes in api-loop.
  '/v1/admin/projects/:pid/ux-site-check',
  '/v1/admin/projects/:pid/ux-site-check/:runId/advance',
  '/v1/admin/projects/:pid/ux-site-check/:runId/cancel',
  // "Check again after each deploy" (ADR 0110 amendment).
  '/v1/admin/projects/:pid/ux-site-check/after-deploy',
  // A folder dropped on Screens, reviewed by the server (ux-upload-review.ts).
  '/v1/admin/projects/:pid/ux-upload-review/:runId',
  '/v1/admin/projects/:pid/ux-upload-review/:runId/start',
  '/v1/admin/projects/:pid/ux-upload-review/:runId/stop',
  // Screens' "Set up automatic captures" (ux-capture-setup.ts).
  '/v1/admin/projects/:pid/ux-captures/automation',
  '/v1/admin/projects/:pid/ux-captures/automation/pr',
  '/v1/admin/projects/:pid/ux-captures/automation/run',
  '/v1/admin/projects/:pid/ux-captures/automation/setup',
  // Screens: "Check signed-in pages" (ux-capture-signed-in.ts, ADR 0110).
  '/v1/admin/projects/:pid/ux-captures/signed-in',
  // Screens coverage map (ux-capture-coverage.ts, ADR 0137): the console read.
  '/v1/admin/projects/:pid/ux-captures/coverage',
]);
// "Use the same GitHub access as <app>" (github-share.ts) and Connections for every app
// (connections.ts): served by api-loop (api size budget, 2026-12-01).
forwardToApiLoop([
  '/v1/admin/projects/:pid/github/share-candidates',
  '/v1/admin/projects/:pid/github/share-from',
  '/v1/admin/connections',
]);
// Ops alert rules sweep (ops-sweep.ts, ADR 0120): api-more since 2026-12-24. pg_cron posts to api-loop, which
// passes it on; kept forwarded here for parity.
forwardToApiMore(['/v1/internal/ops/sweep']);
// The iteration timeline (ux-timeline.ts, ADR 0072).
forwardToApiLoop([
  '/v1/admin/projects/:pid/timeline',
  '/v1/admin/projects/:pid/timeline/surfaces/:key',
  '/v1/admin/projects/:pid/timeline/baselines',
  '/v1/admin/projects/:pid/timeline/baselines/:id',
  '/v1/admin/projects/:pid/timeline/settings',
  '/v1/admin/projects/:pid/timeline/run-plan',
]);
// UX captures from any driver (ux-captures.ts, ADR 0073) and project personas and test
// accounts (personas.ts, ADR 0073).
forwardToApiLoop([
  '/v1/ux/captures',
  '/v1/ux/captures/build-ready',
  // The coverage map of an explore run, uploaded after its pictures (ux-capture-coverage.ts, ADR 0137).
  '/v1/ux/captures/:runId/coverage',
  '/v1/admin/projects/:pid/personas',
  '/v1/admin/projects/:pid/personas/:id',
  '/v1/admin/projects/:pid/test-accounts',
]);
// pull-requests.ts (open PRs, merge one): api-repo since 2026-12-22 (api-more's upload budget).
forwardToApiRepo(['/v1/admin/projects/:pid/pull-requests', '/v1/admin/projects/:pid/pull-requests/:owner/:repo/:number/merge']);
// project-groups.ts (an organization's app groups): api-more since 2026-12-06 (api upload budget, release 7.2).
forwardToApiMore(['/v1/admin/orgs/:orgId/project-groups', '/v1/admin/orgs/:orgId/project-groups/:gid', '/v1/admin/orgs/:orgId/project-groups/:gid/projects']);
registerBootstrapRoutes(app);
registerIdentitySecretRoutes(app);
registerSessionRoutes(app);
registerCountVisitsRoutes(app);
registerEventRoutes(app);
// growth.ts (the growth funnel): api-more since release 9 (api upload budget).
forwardToApiRepo(['/v1/admin/growth/funnel'], ['GET']);
// Daily GTM scorecard and the cookieless landing page-view beacon
// (landing-visits.ts in api-ext; api only hashes the visitor IP into the
// beacon's rate-limit bucket, page-view-forward.ts).
forwardToApiExt(['/v1/admin/growth/daily', '/v1/admin/kensaurus/ops', '/v1/admin/kensaurus/revenue']);
app.post('/v1/public/page-view', forwardPageView);
// events-admin.ts (Analytics): served by api-ext (api upload budget, release 15).
forwardToApiExt([
  '/v1/admin/events/summary',
  '/v1/admin/events/funnel',
  '/v1/admin/events/paths',
  '/v1/admin/events/people',
  '/v1/admin/events/retention',
]);
registerLifecycleEmailRoutes(app);
registerSlackEventsRoutes(app);
// needs-you-counts.ts: the app switcher's per-app Needs-you counts (r9): api-ext since 2026-12-24 (api-more upload budget).
forwardToApiExt(['/v1/admin/needs-you', '/v1/admin/needs-you/counts']);
// fix-agent.ts (who writes an app's fixes, r9): api-loop since release 16 (api-more upload budget).
forwardToApiLoop(['/v1/admin/projects/:id/fix-agent']);
// cursor-payers.ts (Who pays): api-repo since 2026-12-24 (api-loop upload budget).
forwardToApiRepo(['/v1/admin/projects/:id/cursor-payers']);
// bug-notices.ts (one round of notices on phones): pg_cron calls api-repo directly; forwarded for parity.
forwardToApiRepo(['/v1/internal/notices/tick']);
// fix-roles.ts (ADR 0140: the models that plan, write and review each fix): api-repo, the overflow with room.
forwardToApiRepo(['/v1/admin/projects/:id/fix-roles']);
// audit-pipelines.ts (read-only audit steps on the pool, routed like a plan step): api-repo, beside fix-roles.
forwardToApiRepo(['/v1/admin/projects/:id/audit-pipelines'], ['POST']);
forwardToApiRepo(['/v1/admin/projects/:id/audit-pipelines/:runId/not-filed'], ['GET']);
// patch-runs.ts (a saved Cursor account on a public repo it cannot see): api-repo, beside audit-pipelines.
forwardToApiRepo(['/v1/admin/projects/:id/patch-runs', '/v1/admin/projects/:id/patch-runs/read'], ['POST']);
// cursor-turns.ts (which accounts take turns) stays on api-more; its key guards are in byok-key-guards.ts.
forwardToApiMore(['/v1/admin/projects/:id/cursor-turns']);
// telegram-admin.ts (bind a Telegram chat): api-more since 2026-12-06 (api upload budget, release 7.2).
forwardToApiMore(['/v1/admin/telegram/bind-code', '/v1/admin/telegram/bindings/:chatId', '/v1/admin/telegram/setup', '/v1/admin/telegram/status']);
registerIntakeVoiceRoutes(app);
// push.ts (browser notifications): served by api-ext (api upload budget, release 15).
forwardToApiExt(['/v1/push/vapid-public-key', '/v1/push/subscriptions', '/v1/push/settings', '/v1/push/test']);
// Sentry issue import (sentry-import.ts): served by api-ext (api-loop size budget, 2026-12-04).
forwardToApiExt(['/v1/admin/projects/:id/sentry/import']);
// Sentry noise and verdict settings (sentry-policy.ts, ADR 0076): served by api-ext too.
forwardToApiExt(['/v1/admin/projects/:id/sentry/policy', '/v1/admin/sentry/verdict-backfill']);
// Filing a report from the console, MCP or an agent (report-file.ts, ADR 0143/0145): api-repo since
// 2026-12-17 (api's upload budget after batch 2).
forwardToApiRepo(['/v1/admin/projects/:id/reports'], ['POST']);
forwardToApiRepo(['/v1/admin/projects/:id/reports/:reportId/evidence'], ['PUT']);
registerReportDeleteRoute(app);
registerAccountCloseRoutes(app);
// CI runners you can see (Plan 022): CI overview, re-run tests, runner keys.
// The runner push (about one a minute per runner) is served here, not
// forwarded: a forward costs a second edge invocation (2026-11-11 audit).
registerRunnerIngestRoute(app);
forwardToApiExt(['/v1/admin/ci/*', '/v1/admin/fixes/:id/ci/rerun', '/v1/admin/projects/:id/runner-key']);
// A report's pipeline trail and its stage retry (report-pipeline.ts): served by api-ext so api
// stays under its upload budget (scripts/deploy-edge-function.test.mjs, 2026-11-19).
forwardToApiExt(['/v1/admin/reports/:id/pipeline', '/v1/admin/reports/:id/pipeline/retry', '/v1/admin/reports/:id/promote', '/v1/admin/report-id/:prefix']);
// Verified fixes (Plan 024, ADR 0035): settings, gates, re-check, the verify workflow.
forwardToApiExt([
  '/v1/admin/projects/:id/verify-settings',
  '/v1/admin/fixes/:id/verification',
  '/v1/admin/fixes/:id/verify',
  '/v1/admin/projects/:id/verify-workflow',
  '/v1/admin/projects/:id/verify-workflow/pr',
]);
// The Ops hub (ops.ts, docs/execplans/ops-hub-slack.md): app events (ops:write key), the console
// feed and settings, the ops key, and the team's Slack bot (slash command, buttons). Served by
// api-more since 2026-12-05 (api-ext's upload budget, ADR 0120); the Slack Request URLs stay
// /functions/v1/api/v1/ops/slack/*.
forwardToApiMore([
  '/v1/ops/events',
  '/v1/ops/slack/commands',
  '/v1/ops/slack/interactions',
  '/v1/admin/ops/events',
  '/v1/admin/ops/events/:id/ack',
  '/v1/admin/ops/coverage',
  '/v1/admin/ops/slack-settings',
  '/v1/admin/ops/slack-settings/test',
  // ADR 0120: "Run a test incident" (open → repeat → resolve, one message edited in place).
  '/v1/admin/ops/slack-settings/test-incident',
  '/v1/admin/projects/:id/ops-key',
  // Service role only; sentry-ingest posts straight to api-more, this keeps the paths aligned.
  '/v1/internal/ops/sentry',
]);
// Security proof and release kits (Plan 025 P4-P6, ADR 0074); api size budget.
forwardToApiLoop([
  '/v1/security/results',
  '/v1/admin/projects/:id/security-proof',
  '/v1/admin/projects/:id/security-workflow',
  '/v1/admin/projects/:id/security-workflow/pr',
  '/v1/admin/projects/:id/releases/:rid/*',
  // App videos (project-videos.ts, 2026-12-22): finished videos kept with the app.
  '/v1/admin/projects/:id/videos',
  '/v1/admin/projects/:id/videos/:vid',
  '/v1/admin/projects/:id/videos/:vid/finalize',
  // Compare voices.
  '/v1/admin/projects/:id/videos/voices',
  '/v1/admin/projects/:id/videos/voices/picks',
  '/v1/admin/projects/:id/videos/voices/pick',
]);
// Fine-tuning (fine-tuning.ts, its OpenAI webhook included); api size budget, 2026-11-27; api-repo since
// 2026-12-17 (api-loop's upload budget).
forwardToApiRepo(['/v1/admin/fine-tuning', '/v1/admin/fine-tuning/*', '/v1/webhooks/fine-tuning/openai']);
// The tester redemption switch (redemption-switch.ts, ADR 0146): beside the setting guard in api-repo.
forwardToApiRepo(['/v1/admin/rewards/redemptions']);
// Known holes in dependencies and the runtime (ADR 0038); api-loop since 2026-11-30 (api-ext size budget).
forwardToApiLoop(['/v1/admin/projects/:id/vulnerabilities', '/v1/admin/projects/:id/vulnerabilities/*']);
// The Security page's groups run in api-more (upload budgets, 2026-12-04 r2):
// the security check for Supabase apps (ADR 0095),
forwardToApiMore(['/v1/admin/projects/:id/security-check', '/v1/admin/projects/:id/security-check/*']);
// the AI and agents scan (ADR 0101): agent skills, MCP configs, model calls,
forwardToApiMore(['/v1/admin/projects/:id/ai-scan', '/v1/admin/projects/:id/ai-scan/*', '/v1/ingest/ai-scan']);
// and endpoint probes (ADR 0107): set up, prove ownership, agree, run.
forwardToApiMore(['/v1/admin/projects/:id/ai-probes', '/v1/admin/projects/:id/ai-probes/target', '/v1/admin/projects/:id/ai-probes/verify', '/v1/admin/projects/:id/ai-probes/run', '/v1/admin/projects/:id/ai-probes/qa-mailbox/code', '/v1/admin/projects/:id/ai-probes/no-tools']);
// Fix selected together (ADR 0111): several findings, one pull request; and Ask for changes on an open one.
// With Ask for changes that continues the pull request (MB-007): api-loop, for api-more's upload budget.
forwardToApiLoop(['/v1/admin/projects/:id/fixes/together', '/v1/admin/projects/:id/fixes/redo', '/v1/admin/projects/:id/fixes/ask', '/v1/admin/projects/:id/fixes/:fixId/ask-options']);
// Reading a Cursor key's usage meter on or off (ADR 0109); api-more for the api upload budget.
forwardToApiMore(['/v1/admin/byok/keys/:keyId/usage-meter']);
// Use the Supabase token saved for another app in this workspace (ADR 0115).
forwardToApiMore(['/v1/admin/projects/:id/supabase-token/reuse']);
// sdk-health.ts: SDK problems and their fix tasks; deploy size limit, 2026-10-26.
forwardToApiExt(['/v1/admin/projects/:id/sdk-health', '/v1/admin/projects/:id/sdk-health/tasks']);
// project-home.ts: the per-app Home in one call; deploy size limit, 2026-10-27.
forwardToApiExt(['/v1/admin/projects/:id/home', '/v1/admin/projects/:id/home/thumbnail', '/v1/admin/projects/:id/home/live-site']);
// experience-heat.ts: Home's "Where flow breaks" grid (ADR 0131); api's and api-ext's deploy size limits.
forwardToApiLoop(['/v1/admin/projects/:id/experience/heat']);
// promise-health.ts: Promise health, the owner's targets and the attention budget; api-repo since 2026-12-16 (api-more's upload budget).
forwardToApiRepo(['/v1/admin/projects/:id/promise-health', '/v1/admin/projects/:id/promise-targets', '/v1/admin/projects/:id/attention-budget', '/v1/admin/projects/:id/north-star-baseline', '/v1/admin/projects/:id/promise-owner', '/v1/admin/projects/:id/setting-marks', '/v1/admin/projects/:id/detectors']);
// security-line.ts: Home's open security findings and what is being done; api's upload budget.
forwardToApiRepo(['/v1/admin/projects/:id/security-line']);
// credit-bought.ts: Spend credits' "What the credit bought"; api's upload budget.
forwardToApiRepo(['/v1/admin/byok/credit-bought']);
// signal-heat.ts: the Signals tab's 30-day strip per screen (North Star spec 2026-12-14, §3.5); api-ext since 2026-12-24 (api-more's upload budget).
forwardToApiExt(['/v1/admin/signals/heat']);
// held-fixes.ts: Shipped past a hold and a person's decision on a held fix (review r3 P0-2, D22); api's upload budget.
forwardToApiMore(['/v1/admin/projects/:id/held-fixes', '/v1/admin/projects/:id/held-fixes/:attemptId/decide', '/v1/admin/projects/:id/held-fixes/decide-batch', '/v1/admin/projects/:id/held-fixes/sample', '/v1/admin/projects/:id/held-fixes/sample/:runId/accept']);
// person-proof.ts: a person's passkeys and their new-factor alerts (R4-2); api's upload budget.
forwardToApiMore(['/v1/admin/me/person-proof', '/v1/admin/me/person-proof/confirm', '/v1/admin/me/person-proof/batch', '/v1/admin/me/decisions', '/v1/admin/me/decisions/:id/confirm']);
// acceptance-checks.ts (D20: the bug page's acceptance check); api's and api-loop's upload budgets, 2026-12-09.
forwardToApiMore([
  '/v1/admin/projects/:id/reports/:reportId/acceptance-check',
  '/v1/admin/projects/:id/reports/:reportId/acceptance-check/approve',
  '/v1/admin/projects/:id/acceptance-checks/settings',
]);
// journeys.ts: the Journey optimizer (ADR 0058); deploy size limit, 2026-11-13. Served by
// api-ext again since 2026-12-24 (api-loop in between; its upload budget).
forwardToApiExt(['/v1/admin/projects/:id/journeys', '/v1/admin/projects/:id/journeys/scan', '/v1/admin/projects/:id/journeys/recording']);
// setup-gaps.ts and release-batch.ts (console ops plan P1, read-only); deploy size limit, 2026-10-27.
forwardToApiExt(['/v1/admin/setup-gaps', '/v1/admin/release-batch']);
// health-checks.ts: the Health check registry (plan-simplicity-2026-10 Phase 1, read-only); deploy size limit.
forwardToApiExt(['/v1/admin/health-checks']);
// work.ts: local workers (`mushi work --daemon`, ADR 0048); deploy size limit, 2026-10-27.
// The heartbeat (once a minute per daemon) is served here and registered
// before the /v1/worker/* forward, so it costs one edge invocation, not two.
registerWorkerHeartbeatRoute(app);
// api-loop since 2026-12-02: work.ts pulls in the native config checks (ADR 0086), past api-ext's upload budget;
// api-more since release 8 (2026-12-06), api-work since 2026-12-25, each for the upload budget of the one before.
forwardToApiWork(['/v1/worker/*', '/v1/admin/work/*']);
// repo-housekeeping.ts (ADR 0051, console ops plan P4): repo clean-up from /repo; deploy size limit, 2026-10-27;
// api-loop since 2026-11-30 (api-ext size budget).
forwardToApiLoop(['/v1/admin/projects/:id/repo-cleanup', '/v1/admin/projects/:id/repo-cleanup/*']);
// slack-link.ts (ADR 0093): link a Slack user to your Mushi account; api-loop (api size budget).
forwardToApiLoop(['/v1/admin/slack/link', '/v1/admin/slack/links', '/v1/admin/slack/links/:id']);

// a2a-tasks.ts (the A2A Tasks surface, its SSE subscribe included; external agents only): api-more
// since 2026-12-06 (api upload budget, release 8). The proxy streams the body, so SSE still flows.
forwardToApiMore(['/v1/a2a/tasks', '/v1/a2a/tasks/*']);

// openapi.ts (the static OpenAPI document): api-repo since 2026-12-22 (api-loop upload budget).
forwardToApiRepo([
  '/openapi.json',
  '/v1/openapi.json',
]);

// schemas.ts (the public JSON schemas): api-more since release 9 (api upload budget).
forwardToApiRepo(['/v1/schemas', '/v1/schemas/:name'], ['GET']);

function isStatusZeroRangeError(err: unknown): err is RangeError {
  return (
    err instanceof RangeError &&
    /status.*\(0\)|status.+not equal to 101/i.test(err.message)
  );
}

function clientAbortFallback(): Response {
  // 499 Client Closed Request (Nginx convention) — the connection is already
  // closed so this body is never read by the original requester. We still
  // return a well-formed Response so the Deno server doesn't surface a
  // protocol error in upstream logs.
  return new Response(
    JSON.stringify({
      ok: false,
      error: {
        code: 'CLIENT_CLOSED_REQUEST',
        message:
          'The client disconnected before the response could be written. The connection is already closed.',
      },
    }),
    {
      status: 499,
      headers: { 'Content-Type': 'application/json' },
    },
  );
}

/**
 * Boundary guard for the Deno.serve handler.
 *
 * Twin of `sentryHonoErrorHandler` (see `_shared/sentry.ts`) — that one runs
 * INSIDE Hono when compose throws; this one runs OUTSIDE Hono when the throw
 * escaped Hono entirely or when Hono returned a Response with `status === 0`.
 *
 * Status-0 inbound is the documented Deno/Supabase Edge Runtime client-abort
 * shape (see `_shared/sentry.ts`). It is NOT a server bug — log to Supabase
 * Logs only (no Sentry capture) so on-call is not paged for client disconnects.
 */
function logClientAbort(req: Request, extra?: Record<string, unknown>): void {
  const url = new URL(req.url);
  console.warn(
    JSON.stringify({
      ts: new Date().toISOString(),
      level: 'warn',
      scope: 'mushi:api-fetch-boundary',
      event: 'client_aborted_response',
      msg: 'client disconnected before response could be written',
      path: cleanText(url.pathname),
      method: req.method,
      client_abort: true,
      boundary: 'api-fetch',
      ...extra,
    }),
  );
}

async function fetchWithStatusZeroGuard(req: Request): Promise<Response> {
  try {
    const res = await app.fetch(req);

    if (res.status === 0) {
      logClientAbort(req);
      return clientAbortFallback();
    }

    return res;
  } catch (err) {
    if (!isStatusZeroRangeError(err)) throw err;

    logClientAbort(req, {
      range_error_status_0: true,
      url: `${new URL(req.url).origin}${new URL(req.url).pathname}`,
    });
    return clientAbortFallback();
  }
}

Deno.serve(answerAfterBody(fetchWithStatusZeroGuard));
