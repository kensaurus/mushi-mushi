import { PUBLIC_CORS_HEADERS } from '../../_shared/cors.ts'
import type { Hono, Context } from 'npm:hono@4';
import type { Variables } from '../types.ts'
import { streamSSE } from 'npm:hono@4/streaming';

import { toSseEvent, sanitizeSseString, sseHeartbeat } from '../../_shared/sse.ts';
import { AguiEmitter } from '../../_shared/agui.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { reportError } from '../../_shared/sentry.ts';
import { apiKeyAuth, jwtAuth, adminOrApiKey } from '../../_shared/auth.ts';
import {
  requireFeature,
  resolveActiveEntitlement,
  GATED_ROUTES,
  type FeatureFlag,
} from '../../_shared/entitlements.ts';
import { requireSuperAdmin } from '../../_shared/super-admin.ts';
import { checkIngestQuota } from '../../_shared/quota.ts';
import {
  currentRegion,
  lookupProjectRegion,
  regionEndpoint,
  regionRouter,
} from '../../_shared/region.ts';
import { getStorageAdapter, invalidateStorageCache } from '../../_shared/storage.ts';
import { claimIpRateLimit, extractClientIp } from './cli-auth.ts';
import { reportSubmissionSchema } from '../../_shared/schemas.ts';
import { checkAntiGaming } from '../../_shared/anti-gaming.ts';
import { logAntiGamingEvent } from '../../_shared/telemetry.ts';
import { awardPoints, getReputation } from '../../_shared/reputation.ts';
import { createNotification, buildNotificationMessage } from '../../_shared/notifications.ts';
import { getBlastRadius } from '../../_shared/knowledge-graph.ts';
import { logAudit } from '../../_shared/audit.ts';
import { createExternalIssue } from '../../_shared/integrations.ts';
import { getActivePlugins, dispatchPluginEvent } from '../../_shared/plugins.ts';
import { getAvailableTags } from '../../_shared/ontology.ts';
import { executeNaturalLanguageQuery } from '../../_shared/nl-query.ts';
import { getPlan, listPlans } from '../../_shared/plans.ts';
import { ANTHROPIC_SONNET } from '../../_shared/models.ts';
import { dbError, ownedProjectIds, callerProjectIds } from '../shared.ts';
import {
  canManageProjectSdkConfig,
  coerceSdkConfigUpdate,
  ingestReport,
  invokeFixWorker,
  normalizeSdkConfig,
  triggerClassification,
  type SdkConfigRow,
} from '../helpers.ts';
import { proxyToFunction } from '../../_shared/edge-proxy.ts';
import { DEPLOY_INFO } from '../../_shared/deploy-info.ts';
import { instanceMode } from '../../_shared/instance-mode.ts';
import { healthSignals } from '../../_shared/health-signals.ts';
import { SUPPORT_EMAIL } from '../../_shared/support.ts';
import { publicOrigin } from '../../_shared/public-origin.ts';

/** The public Mushi Mushi site on MUSHI_PUBLIC_ORIGIN (hosted default https://kensaur.us). */
const MUSHI_SITE = `${publicOrigin()}/mushi-mushi`;

export function registerPreRegionDiscoveryRoutes(app: Hono<{ Variables: Variables }>): void {
  // Liveness ping — it never waits on the DB for its verdict or checks
  // secrets (the two load signals below are cached and time-boxed). Uptime monitors, `scripts/smoke-prod-flow.mjs`, and the MCP
  // `diagnose_setup` tool's `endpoint_health` probe (mcp/index.ts) all treat
  // a 200 here as "the edge function is deployed and routing works" — none
  // of them expect it to reflect downstream Postgres health, so changing its
  // semantics would turn transient DB blips into false "the whole platform
  // is down" alarms. See `/health/ready` below for the readiness signal.
  // version = the commit the deploy script stamped into _shared/deploy-info.ts
  // ('dev' for local serve); it used to be a hardcoded '1.0.0' that never
  // changed. `region` is the data-routing label (currentRegion); the Supabase
  // runtime's own SB_REGION says where the function actually runs.
  // /v1/health is the path API clients guess first.
  // `mode` (hosted | self-hosted, _shared/instance-mode.ts) feeds the console
  // sidebar's build stamp, so the console reports what the server says it is.
  const health = () => ({
    status: 'ok',
    version: DEPLOY_INFO.sha,
    deployed_at: DEPLOY_INFO.deployedAt,
    mode: instanceMode(),
    region: currentRegion(),
    hosting_region: Deno.env.get('SB_REGION') ?? null,
  });
  // loadFreeze + dbMemory (_shared/health-signals.ts): the operator's load freeze and the
  // database memory level, each cached 60 s per isolate and time-boxed to 2 s, so this stays a
  // liveness ping (status 'ok' whatever they say). null = could not be read. The e2e suite
  // refuses a production target unless loadFreeze is false and dbMemory is 'ok'.
  const healthWithSignals = async () => ({ ...health(), ...(await healthSignals()) });
  app.get('/health', async (c) => c.json(await healthWithSignals()));
  app.get('/v1/health', async (c) => c.json(await healthWithSignals()));

  // Readiness check — Kubernetes-style liveness/readiness split. Answers "can
  // this instance actually serve a real request right now", not just "is the
  // process up". A Postgres outage or a missing critical secret shows up here
  // as 503 instead of staying invisible behind the always-green /health ping
  // above (the exact gap flagged in the production-readiness audit — every
  // health endpoint in this codebase was previously a `{ok:true}` liveness
  // stub with no downstream check).
  app.get('/health/ready', async (c) => {
    const startedAt = Date.now();
    const requiredEnv = ['SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY', 'SUPABASE_ANON_KEY'];
    const missingEnv = requiredEnv.filter((name) => !Deno.env.get(name));

    let dbOk = false;
    let dbErrorMessage: string | null = null;
    if (missingEnv.length === 0) {
      try {
        const db = getServiceClient();
        // Cheapest possible real round-trip: a `head`-only count against a
        // small, always-populated table. Confirms both network reachability
        // AND that the service-role key still has read grants — a revoked/
        // rotated key would 401 here just like it would on a real request.
        const dbCheck = db
          .from('pricing_plans')
          .select('id', { head: true, count: 'exact' });
        const timeout = new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('db_timeout_after_3000ms')), 3000),
        );
        const { error } = (await Promise.race([dbCheck, timeout])) as Awaited<typeof dbCheck>;
        dbOk = !error;
        dbErrorMessage = error?.message ?? null;
      } catch (err) {
        dbErrorMessage = err instanceof Error ? err.message : String(err);
      }
    }

    const ready = missingEnv.length === 0 && dbOk;
    return c.json(
      {
        status: ready ? 'ok' : 'degraded',
        checks: {
          env: missingEnv.length === 0 ? 'ok' : 'missing',
          ...(missingEnv.length > 0 ? { missingEnv } : {}),
          db: dbOk ? 'ok' : 'error',
          ...(dbErrorMessage ? { dbError: dbErrorMessage } : {}),
        },
        latencyMs: Date.now() - startedAt,
        region: currentRegion(),
      },
      ready ? 200 : 503,
    );
  });

  // C7: data residency — public lookup so SDKs can prime their region
  // cache before the first call. No auth required; only exposes the region tag.
  app.get('/v1/region/resolve', async (c) => {
    const projectId = c.req.query('project_id');
    if (!projectId) {
      return c.json({ ok: false, error: { code: 'MISSING_PROJECT_ID' } }, 400);
    }
    const region = (await lookupProjectRegion(projectId)) ?? currentRegion();
    const endpoint = region === 'self' ? '' : regionEndpoint(region);
    return c.json({ ok: true, region, endpoint, currentRegion: currentRegion() });
  });

  // C7: redirect cross-region calls before they hit project-scoped DB
  // queries. Bound to `/v1/*` so static endpoints (health, agent-card, region
  // resolve) keep working uniformly across all clusters.
  app.use('/v1/*', regionRouter);
}

export function registerPostRegionDiscoveryRoutes(app: Hono<{ Variables: Variables }>): void {
  // ============================================================
  // A2A Agent Card
  //
  // Public discovery document for the Mushi Mushi autofix agent, following the
  // Agent-to-Agent (A2A) 1.0 well-known path `/.well-known/agent-card.json`
  // (`/.well-known/agent-card` and `/v1/agent-card` stay as aliases for
  // 0.3-era clients and dotfile-stripping proxies). Returned schema mirrors
  // the A2A spec: identity, capabilities, supported skills, auth requirements,
  // and a link to the MCP transport. Clients send `A2A-Version: 1.0`; an
  // absent header means a 0.3 client, which we record on the card and answer
  // with the same document (the card is a superset of the 0.3 fields).
  // Cache-Control 1h matches the conservative end of A2A discovery guidance.
  // ============================================================
  const A2A_SERVED_VERSION = '1.0';
  /** MCP revisions the hosted server negotiates, newest first (Workstream B ladder). */
  const MCP_PROTOCOL_VERSIONS = ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

  function requestedA2AVersion(req: Request): string {
    const header = req.headers.get('A2A-Version')?.trim();
    // Empty / absent ⇒ pre-1.0 client (the header was introduced in 1.0).
    return header && header.length > 0 ? header : '0.3';
  }

  function buildAgentCard(req: Request): Record<string, unknown> {
    const url = new URL(req.url);
    // Behind the Supabase gateway the function sees http://. Trust
    // X-Forwarded-Proto and default to https for any non-loopback host so the
    // card never advertises a plaintext self-URL.
    const forwardedProto = req.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const isLoopback = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/.test(url.host);
    const scheme =
      forwardedProto === 'http' || forwardedProto === 'https'
        ? forwardedProto
        : isLoopback
          ? url.protocol.replace(':', '')
          : 'https';
    const origin = `${scheme}://${url.host}`;
    const apiBase = `${origin}/functions/v1/api`;
    const mcpBase = `${origin}/functions/v1/mcp`;
    const requestedVersion = requestedA2AVersion(req);

    return {
      schemaVersion: '1.0',
      // A2A 1.0 core fields (https://a2a-protocol.org/latest/specification/)
      protocolVersion: A2A_SERVED_VERSION,
      url: `${apiBase}/v1/a2a`,
      preferredTransport: 'HTTP+JSON',
      supportedInterfaces: [
        { url: `${apiBase}/v1/a2a`, transport: 'HTTP+JSON', protocolVersion: A2A_SERVED_VERSION },
      ],
      a2a: {
        servedVersion: A2A_SERVED_VERSION,
        requestedVersion,
        wellKnown: `${apiBase}/.well-known/agent-card.json`,
        aliases: [`${apiBase}/.well-known/agent-card`, `${apiBase}/v1/agent-card`],
      },
      spec: 'https://a2a-protocol.org/latest/specification/',
      id: 'dev.mushimushi.autofix',
      name: 'Mushi Mushi Autofix Agent',
      description:
        'LLM-driven bug intake, classification, and autofix agent. Accepts user-reported bugs, ' +
        'classifies them via a two-stage pipeline, and ships fixes through sandboxed agentic workflows.',
      version: '2.0.0',
      publisher: { name: 'Mushi Mushi', url: MUSHI_SITE },
      provider: { organization: 'Mushi Mushi', url: MUSHI_SITE },
      documentation: `${MUSHI_SITE}/docs/api/agent-card`,
      documentationUrl: `${MUSHI_SITE}/docs/api/agent-card`,
      defaultInputModes: ['application/json', 'text/plain'],
      defaultOutputModes: ['application/json', 'text/uri-list'],
      capabilities: {
        // A2A 1.0 capability flags
        pushNotifications: true,
        stateTransitionHistory: false,
        streaming: {
          protocol: 'agui',
          version: '0.4',
          endpoint: `${apiBase}/v1/admin/fixes/dispatch/:id/stream`,
          a2aSubscribe: `${apiBase}/v1/a2a/tasks/:id:subscribe`,
        },
        sse: { sanitization: 'CVE-2026-29085', lastEventId: true },
        mcp: {
          // Streamable HTTP — single endpoint, POST returns application/json
          // or text/event-stream as negotiated; GET opens an SSE stream for
          // server-pushed notifications. Replaces the deprecated HTTP+SSE
          // transport the agent card was advertising (and 404'ing) since
          // V5.3.2. The version ladder is the dual-era set the hosted
          // server negotiates via MCP-Protocol-Version.
          transport: 'streamable-http',
          endpoint: mcpBase,
          protocolVersions: MCP_PROTOCOL_VERSIONS,
        },
        auth: {
          schemes: ['bearer', 'mushi-api-key'],
          discovery: `${apiBase}/v1/admin/auth/manifest`,
          dynamicRegistration: `${apiBase}/v1/admin/auth/register`,
        },
        // A2A 1.0 task surface lives on the api function alongside the
        // existing fix dispatch routes — wraps fix_dispatch_jobs as A2A
        // Task resources (GET / cancel / subscribe). Push callbacks are
        // `StreamResponse { statusUpdate }` bodies with
        // Content-Type application/a2a+json (see a2a-push-notify).
        tasks: {
          spec: 'A2A-1.0',
          endpoint: `${apiBase}/v1/a2a/tasks`,
          pushNotificationConfig: 'configuration.taskPushNotificationConfig',
          pushCallbackContentType: 'application/a2a+json',
        },
        tracing: {
          standard: 'W3C-TraceContext',
          propagation: 'traceparent',
          otlp: 'OTEL_EXPORTER_OTLP_ENDPOINT',
        },
        webhooks: {
          standard: 'StandardWebhooks-1.0',
          legacyHeader: 'X-Mushi-Signature',
        },
        idempotency: { header: 'Idempotency-Key', standard: 'IETF-draft-idempotency-key' },
      },
      skills: [
        {
          id: 'classify_report',
          description: 'Two-stage LLM classification of an incoming bug report.',
        },
        {
          id: 'dispatch_fix',
          description: 'Plan, draft, sandbox, and PR a fix for an existing report.',
        },
        {
          id: 'judge_fix',
          description: 'LLM-as-Judge evaluation of a generated fix vs. the originating report.',
        },
        {
          id: 'intelligence_report',
          description: 'Generate a privacy-preserving weekly bug intelligence digest.',
        },
      ],
      transports: {
        rest: { base: apiBase, openapi: `${apiBase}/openapi.json` },
        mcp: { base: mcpBase },
      },
      // Public JSON Schemas for the agent contracts (FixContext / FixResult /
      // SandboxProvider / ExpectedOutcome). Lets non-TS orchestrators
      // (Python LangGraph, Go agents, A2A skill cards) implement the contract
      // without typing-by-hand. Whitepaper §2.10 spec-traceability + 2026-05-09
      // interop audit follow-up.
      schemas: {
        index: `${apiBase}/v1/schemas`,
        fixContext: `${apiBase}/v1/schemas/fix-context.json`,
        fixResult: `${apiBase}/v1/schemas/fix-result.json`,
        sandboxProvider: `${apiBase}/v1/schemas/sandbox-provider.json`,
        expectedOutcome: `${apiBase}/v1/schemas/expected-outcome.json`,
        inventory: 'https://kensaur.us/mushi-mushi/schemas/inventory-2.0.json',
      },
      contact: {
        email: SUPPORT_EMAIL,
        issues: 'https://github.com/kensaurus/mushi-mushi/issues',
      },
      license: { id: 'MIT', url: 'https://opensource.org/licenses/MIT' },
      generatedAt: new Date().toISOString(),
    };
  }

  const AGENT_CARD_HEADERS: Record<string, string> = {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'public, max-age=3600, s-maxage=3600',
    'A2A-Version': A2A_SERVED_VERSION,
    Vary: 'A2A-Version',
    ...PUBLIC_CORS_HEADERS,
  };

  function agentCardResponse(req: Request): Response {
    return new Response(JSON.stringify(buildAgentCard(req), null, 2), {
      status: 200,
      headers: AGENT_CARD_HEADERS,
    });
  }

  // A2A 1.0 canonical well-known path.
  app.get('/.well-known/agent-card.json', (c) => agentCardResponse(c.req.raw));

  // 0.3-era path, kept as an alias.
  app.get('/.well-known/agent-card', (c) => agentCardResponse(c.req.raw));

  // Smithery / SEP-1649 static metadata when hosted MCP scan is blocked by auth.
  // Served by the `mcp` function, which already bundles the tool catalog (about
  // 240 KB) and answers any GET whose path ends in server-card.json. Building it
  // here put that catalog in `api` past its upload budget (2026-12-02). The card
  // now names the hosted MCP OAuth issuer, the same as the hosted card.
  app.get('/.well-known/mcp/server-card.json', (c) =>
    proxyToFunction(c.req.raw, 'mcp', '/v1/.well-known/mcp/server-card.json', {
      supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
    }));

  // Convenience alias so consumers hitting `/v1/agent-card` (no leading dot) get
  // the same payload — useful for proxies that strip dotfiles.
  app.get('/v1/agent-card', (c) => agentCardResponse(c.req.raw));

  // Public auth-discovery manifest advertised by the A2A agent card under
  // `capabilities.auth.discovery`. Lets external agents enumerate the auth
  // schemes Mushi accepts without a JWT — they need this to know how to call
  // us in the first place. previously the agent card pointed
  // at a 404. Mirrors RFC 8414 (OAuth Authorization Server Metadata) shape
  // where it makes sense, but adapted to our two minimal schemes.
  app.get('/v1/admin/auth/manifest', (c) => {
    const url = new URL(c.req.raw.url);
    const apiBase = `${url.protocol}//${url.host}`;
    const manifest = {
      issuer: apiBase,
      schemes: [
        {
          id: 'bearer',
          type: 'bearer',
          description:
            'Supabase-issued JWT in the Authorization header. Use the project_id you own; ' +
            'enforced by row-level security and ownedProjectIds().',
          header: 'Authorization',
          format: 'Bearer <jwt>',
          token_endpoint: `${apiBase}/v1/admin/auth/token`,
          scopes: ['admin:reports', 'admin:fixes', 'admin:billing', 'admin:judge'],
        },
        {
          id: 'mushi-api-key',
          type: 'api_key',
          description:
            'Per-project ingestion key for the SDK. Restricted to /v1/reports and the ' +
            'public agent-card endpoints; cannot read admin data.',
          header: 'X-Mushi-Api-Key',
          format: 'mushi_<env>_<32-byte-hex>',
          rotation_endpoint: `${apiBase}/v1/admin/projects/:id/keys/rotate`,
          scopes: ['ingest:reports'],
        },
      ],
      documentation: `${MUSHI_SITE}/docs/api/auth`,
      generatedAt: new Date().toISOString(),
    };
    return new Response(JSON.stringify(manifest, null, 2), {
      status: 200,
      headers: AGENT_CARD_HEADERS,
    });
  });

  // Token endpoint advertised by the auth manifest above.: previously
  // the manifest pointed at this URL but no Hono route existed, so any external
  // A2A agent following the discovery doc hit a 404 immediately.
  //
  // Two modes, both following RFC 6749 conventions so generic OAuth clients can
  // talk to us without bespoke code:
  //
  //   1. Refresh exchange — POST { grant_type: 'refresh_token', refresh_token }
  //      Returns { access_token, token_type, expires_in, refresh_token }.
  //      Backed by Supabase's refresh-session RPC so JWT rotation rules and
  //      lockouts are inherited from Auth instead of duplicated here.
  //
  //   2. Introspection — POST with `Authorization: Bearer <jwt>` and no body.
  //      Returns { active, sub, email } — RFC 7662 shape minus claims an
  //      A2A agent doesn't need (aud, iss, scope are constant per cluster) and
  //      minus exp, which auth.getUser() does not expose (decode the JWT).
  //
  // Anything else returns 400 with a typed error so the agent can react.
  app.post('/v1/admin/auth/token', async (c) => {
    const db = getServiceClient();
    let body: Record<string, unknown> = {};
    // The introspection mode has no body, so an empty/invalid JSON parse is
    // expected — only fail loudly on a non-empty malformed payload.
    try {
      const raw = await c.req.text();
      if (raw.trim().length > 0) body = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return c.json(
        { ok: false, error: { code: 'INVALID_JSON', message: 'Body must be valid JSON' } },
        400,
      );
    }

    const grantType = typeof body.grant_type === 'string' ? body.grant_type : null;

    if (grantType === 'refresh_token') {
      // Public, unauthenticated grant. Throttle per-IP so a stolen or guessed
      // refresh token can't be exercised/rotated here without bound, and so the
      // endpoint can't be used to hammer Supabase Auth's refresh RPC.
      const ip = extractClientIp(c);
      const rateMiss = await claimIpRateLimit(db, ip, 'a2a_refresh_token', 30, '1 minute');
      if (rateMiss) {
        c.header('Retry-After', String(rateMiss.retryAfterSeconds));
        return c.json(
          { ok: false, error: { code: 'RATE_LIMITED', message: 'Too many token requests from this network. Try again shortly.' } },
          429,
        );
      }
      const refreshToken = typeof body.refresh_token === 'string' ? body.refresh_token : null;
      if (!refreshToken) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'MISSING_REFRESH_TOKEN',
              message: 'refresh_token is required for grant_type=refresh_token',
            },
          },
          400,
        );
      }
      const { data, error } = await db.auth.refreshSession({ refresh_token: refreshToken });
      if (error || !data.session) {
        return c.json(
          {
            ok: false,
            error: { code: 'INVALID_REFRESH_TOKEN', message: error?.message ?? 'Refresh failed' },
          },
          401,
        );
      }
      const session = data.session;
      return c.json({
        access_token: session.access_token,
        token_type: 'bearer',
        expires_in: session.expires_in,
        expires_at: session.expires_at,
        refresh_token: session.refresh_token,
      });
    }

    if (grantType !== null) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'UNSUPPORTED_GRANT_TYPE',
            message: `grant_type '${grantType}' is not supported`,
          },
        },
        400,
      );
    }

    // Introspection fallback: no grant_type → require Bearer and report claims.
    const authHeader = c.req.header('Authorization');
    if (!authHeader?.startsWith('Bearer ')) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'MISSING_AUTH',
            message: 'Provide grant_type or Authorization: Bearer <jwt>',
          },
        },
        401,
      );
    }
    const token = authHeader.slice('Bearer '.length);
    const {
      data: { user },
      error,
    } = await db.auth.getUser(token);
    if (error || !user) {
      return c.json({ active: false }, 200);
    }
    // Returning RFC 7662-shape claims minus `exp` — Supabase doesn't expose the
    // expiry from `auth.getUser()`, and callers can decode the JWT themselves
    // for that. `active` is the primary signal an A2A agent needs.
    return c.json({
      active: true,
      sub: user.id,
      email: user.email ?? null,
    });
  });
}
