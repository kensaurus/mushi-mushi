import type { Hono, Context } from 'npm:hono@4';
import type { Variables } from '../types.ts'
import { streamSSE } from 'npm:hono@4/streaming';

import { bodyTooLargeError, limitBody, withinBodyLimit } from '../../_shared/body-limit.ts';
import { toSseEvent, sanitizeSseString, sseHeartbeat } from '../../_shared/sse.ts';
import { AguiEmitter } from '../../_shared/agui.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { requireCiIngestKey } from '../../_shared/ci-ingest-key.ts';
import { reportColumnsFor } from '../../_shared/key-exposure.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { scrubText, scrubUrl } from '../../_shared/scrub-url.ts';
import { parseGithubRepoUrl, resolveProjectGithubToken } from '../../_shared/github.ts';
import { applyHeadCheckRollup, type HeadCheckDb } from '../../_shared/check-run-head.ts';
import { pickHighestVersion } from '../../_shared/sdk-version-compare.ts';
import { cachedLatestVersion } from '../../_shared/sdk-latest-cache.ts';

interface SdkVersionRow {
  package: string;
  version: string;
  deprecated: boolean | null;
  deprecation_message: string | null;
  released_at: string | null;
}

/** A failed sdk_versions read, carried out of the cache loader so it is not cached. */
class SdkVersionReadError extends Error {
  constructor(readonly dbError: { message?: string; code?: string; details?: string | null; hint?: string | null }) {
    super(dbError.message ?? 'sdk_versions read failed');
  }
}
import { unverifiedGithubInstallsAllowed } from '../../_shared/github-install-trust.ts';
import { authorizeUrl, openConnectState, readGithubAppConfig, signConnectState } from '../../_shared/github-connect.ts';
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
import { classifyIngestRateLimitError } from './ingest-rate-limit.ts';
import { claimSenderLimits } from './ingest-sender-limit.ts';
import { NOT_RECORDED, readCounting } from '../../_shared/count-visits.ts';
import { currentRegion, lookupProjectRegion, regionEndpoint } from '../../_shared/region.ts';
import { createWebhookMiddleware, ReplayAttackError, RateLimitError, replayCheckFailure } from '../../_shared/webhook-middleware.ts';
import { getStorageAdapter, invalidateStorageCache } from '../../_shared/storage.ts';
import { reportSubmissionSchema, discoveryEventSchema } from '../../_shared/schemas.ts';
import { cutText, REPORT_LIMITS } from '../../_shared/report-limits.ts';
import { checkAntiGaming, isOwnAutomationKey } from '../../_shared/anti-gaming.ts';
import { logAntiGamingEvent } from '../../_shared/telemetry.ts';
import { awardPoints, getReputation } from '../../_shared/reputation.ts';
import { createNotification, buildNotificationMessage, withdrawClosedNotices } from '../../_shared/notifications.ts';
import { awaitsReporterConfirmation } from '../../_shared/reporter-fix-notice.ts';
import { getBlastRadius } from '../../_shared/knowledge-graph.ts';
import { logAudit } from '../../_shared/audit.ts';
import { createExternalIssue } from '../../_shared/integrations.ts';
import { getActivePlugins, dispatchPluginEvent } from '../../_shared/plugins.ts';
import { getAvailableTags } from '../../_shared/ontology.ts';
import { executeNaturalLanguageQuery } from '../../_shared/nl-query.ts';
import { getPlan, listPlans } from '../../_shared/plans.ts';
import { ANTHROPIC_SONNET } from '../../_shared/models.ts';
import { parseUuidParam, dbError, ownedProjectIds, callerProjectIds } from '../shared.ts';
import {
  coerceSdkConfigUpdate,
  ingestReport,
  type IngestResult,
  invokeFixWorker,
  logReportRejected,
  normalizeSdkConfig,
  triggerClassification,
  type SdkConfigRow,
} from '../helpers.ts';
import { isMissingAccentColumn, widgetPauseFrom, withoutAccentColumn, type WidgetSwitchRow } from '../../_shared/sdk-config.ts';
import { safeParse, ApiReportBodySchema } from '../../_shared/validate.ts';
import { claimIngestBudget } from './ingest-budget.ts';
import { registerReporterFeatureBoardRoutes } from './reporter-feature-board.ts';
import { registerReporterInboxRoutes } from './reporter-inbox.ts';
import { ownNotifications, ownReport, reporterCaller, TOKEN_HASH_RE, type OwnedRow, type OwnNotification } from './reporter-own.ts';
import { registerReporterPrefsRoutes } from './reporter-prefs.ts';
import { emailProviderConfigured } from '../../_shared/email.ts';
import { getVapidConfig } from '../../_shared/web-push.ts';
import { commentWords, reporterSafePayload, type ReporterNotificationRow } from '../../_shared/reporter-copy.ts';
import {
  announceReporterReply,
  claimReporterReplySlot,
  REPORTER_REPLY_MAX_CHARS,
} from '../../_shared/reporter-reply-signals.ts';
import { runInBackground } from '../../_shared/background.ts';
import {
  createIndexerPushForwarder,
  githubSignatureMatches,
  routePatPushWebhook,
} from '../../_shared/github-push-forward.ts';
import { resolveReporterAuth } from './reporter-auth.ts';
import { sentryReporterKey } from '../../_shared/reporter-token.ts';
import { claimIpRateLimit, extractClientIp } from './cli-auth.ts';
import { unsubscribeSecret, verifyUnsubscribeToken } from '../../_shared/lifecycle-unsubscribe.ts';
import { brandFooterDefaultForProject } from '../../_shared/brand-footer.ts';
import { clientIpOf } from '../../_shared/edge-proxy.ts';

// Upper bound for reporter-supplied notes that feed `mushi_apply_reporter_feedback`
// (these can seed a reopened child report's description). Keeps a hostile or
// runaway client from creating oversized reports through the public routes.
const REPORTER_NOTE_MAX = 2000;

/**
 * Per-project burst rate limit for report ingest: default 120 reports/minute.
 * Reads the configurable cap from project_settings.report_ingest_max_per_minute
 * (null = use the default). The RPC raises P0001 on breach. supabase-js returns
 * RPC failures in `error` (it does not throw), so the breach must be read from
 * the result object.
 *
 * Fails CLOSED on unexpected RPC errors, matching claimIpRateLimit in
 * cli-auth.ts: ingest already needs this database for its real work, so
 * rejecting costs no availability a DB outage wouldn't already cost. The single
 * deliberate fail-open is Postgres 42883 (function missing during a migration
 * window).
 *
 * `reportCount` weights the claim by how many reports the call carries, so
 * POST /v1/reports/batch cannot buy 10× the budget of POST /v1/reports for the
 * same one claim. `report_ingest_rate_limit_claim` has no count/weight
 * argument and its underlying `scoped_rate_limit_claim` increments the counter
 * by exactly 1 per call, so N reports means N claims — issued sequentially and
 * stopped at the first breach, so a batch arriving with only k slots left burns
 * k, not all N. (Lowering the cap on a single call instead would move the
 * breach threshold but still consume one slot for N reports, leaving a pure
 * batch caller ~10× over budget.)
 *
 * Returns `null` when the caller is under the cap, otherwise the Retry-After
 * and message the route should send with its 429.
 */
/**
 * The 402 for an app over its quota. Anyone holding the app's public SDK key gets only the reason
 * code; the plan, the counts and the reset date are for the app's own tooling (a private key).
 */
function quotaExceededBody(quota: Awaited<ReturnType<typeof checkIngestQuota>>, ownKey: boolean) {
  if (!ownKey) {
    return { ok: false, error: { code: 'QUOTA_EXCEEDED', message: 'This app cannot take more reports right now.', reason: quota.reason } };
  }
  return {
    ok: false,
    error: {
      code: 'QUOTA_EXCEEDED',
      message: `${quota.plan.display_name} plan quota of ${quota.limit?.toLocaleString() ?? 'n/a'} reports/month exceeded. Upgrade or wait until ${quota.periodResetsAt}.`,
      used: quota.used,
      limit: quota.limit,
      plan: quota.plan,
      reason: quota.reason,
      periodResetsAt: quota.periodResetsAt,
    },
  };
}

/**
 * The 503 for a report we could not store just now. SDKs in use delete a saved report on the code
 * INGEST_ERROR or VALIDATION_ERROR and on the word "validation", whatever the status is, so none of
 * those may appear here.
 */
function notStoredNow(c: { header: (name: string, value: string) => void }) {
  c.header('Retry-After', '30');
  return { ok: false, error: { code: 'DB_ERROR', message: SAFE_NOT_STORED } };
}
const SAFE_NOT_STORED = 'The report could not be stored right now. Send it again in a moment.';

async function claimReportIngestBurst(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  reportCount: number,
): Promise<{ retryAfterSeconds: number; message: string } | null> {
  const { data: burstCap } = await db
    .from('project_settings')
    .select('report_ingest_max_per_minute')
    .eq('project_id', projectId)
    .maybeSingle();
  const cap = (burstCap as { report_ingest_max_per_minute?: number | null } | null)
    ?.report_ingest_max_per_minute ?? 120;

  const claims = Math.max(1, reportCount);
  for (let i = 0; i < claims; i++) {
    const { error: rateErr } = await db.rpc('report_ingest_rate_limit_claim', {
      p_project_id: projectId,
      p_max_per_minute: cap,
    });
    const rateOutcome = classifyIngestRateLimitError(rateErr);
    if (rateOutcome === 'breach') {
      return {
        retryAfterSeconds: 60,
        message: 'Report ingest rate limit exceeded. Retry in 60 seconds.',
      };
    }
    if (rateOutcome === 'fail-open') {
      // Migration window: the claim function isn't deployed yet. Log and
      // continue so SDK ingestion is not blocked by a missing migration.
      // Retrying the remaining claims would only repeat the same 42883.
      log.warn('report_ingest_rate_limit_claim missing (fail-open, migration window)', {
        err: errorForLog(rateErr),
      });
      return null;
    }
    if (rateOutcome === 'fail-closed') {
      log.error('report_ingest_rate_limit_claim failed — failing closed', {
        err: errorForLog(rateErr),
        pgCode: (rateErr as { code?: string } | null)?.code,
      });
      return {
        retryAfterSeconds: 30,
        message: 'Report ingest temporarily throttled. Retry in 30 seconds.',
      };
    }
  }
  return null;
}

/** The report a reopen makes belongs to the same person, so they still find it after a sign-out. */
async function linkReopened(db: ReturnType<typeof getServiceClient>, childId: string, endUserId: string | null): Promise<void> {
  if (!endUserId) return;
  const { error } = await db.from('reports').update({ end_user_id: endUserId }).eq('id', childId).is('end_user_id', null);
  if (error) log.warn('reopened_report_link_failed', { childId, error: errorForLog(error) });
}

export function registerPublicRoutes(app: Hono<{ Variables: Variables }>): void {
  // ============================================================
  // SDK ROUTES (API key auth)
  // ============================================================
  //
  // normalizeSdkConfig / coerceSdkConfigUpdate are intentionally NOT
  // redefined here — this file used to shadow the imported helpers.ts
  // versions with a local copy that had drifted (missing
  // reporterNotificationsEnabled, always-emitted defaults). Use the shared
  // exports from '../helpers.ts' imported above.
  //
  // canManageProjectSdkConfig is also intentionally NOT redefined here — this
  // file previously imported it AND shadowed it with an identical private
  // copy that no route in this file ever called (dead code masking the real
  // import). None of the routes below actually need it (they're API-key or
  // unauthenticated), so it isn't imported at all now. If a future route in
  // this file needs the write gate, import it from '../helpers.ts' like every
  // other route file (identity-secret.ts, sdk-assistant.ts,
  // settings-research.ts, etc.) does.

  // ============================================================
  // Lifecycle email unsubscribe — GET|POST /v1/public/email/unsubscribe?t=
  //
  // `t` = `<user_id>.<hmac>` signed by the lifecycle-emails cron with
  // LIFECYCLE_UNSUB_SECRET (_shared/lifecycle-unsubscribe.ts). The "a bug needs
  // you" emails (_shared/needs-you-mail-run.ts) carry the same link. GET serves
  // the link in the email footer and only CONFIRMS: it renders a one-button
  // form and writes nothing, because mail scanners and link previewers fetch
  // header and body URLs automatically (RFC 8058 §1), and a write on GET
  // would unsubscribe people who never clicked. POST — the button, or the
  // RFC 8058 one-click request mail clients send to the List-Unsubscribe URL —
  // writes lifecycle_email_optout. Fails closed (400) when the secret is
  // unset or the token does not verify — never a redirect, never a JSON blob
  // a mail client would render.
  // ============================================================
  const unsubscribePage = (title: string, body: string, formHtml = '') =>
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title></head><body style="font-family:-apple-system,Segoe UI,Helvetica,Arial,sans-serif;max-width:480px;margin:64px auto;padding:0 16px;color:#18181b;line-height:1.5"><h1 style="font-size:20px">${title}</h1><p>${body}</p>${formHtml}</body></html>`;
  const invalidUnsubscribeLink = (c: Context) =>
    c.html(
      unsubscribePage(
        'This unsubscribe link is not valid',
        'It may have been cut off by your mail client. You can also turn these emails off in the Mushi Mushi console under Settings.',
      ),
      400,
    );
  app.get('/v1/public/email/unsubscribe', async (c) => {
    const secret = unsubscribeSecret();
    const token = c.req.query('t');
    const userId = secret ? await verifyUnsubscribeToken(token, secret) : null;
    if (!userId || !token) return invalidUnsubscribeLink(c);
    const action = `?t=${encodeURIComponent(token)}`;
    return c.html(
      unsubscribePage(
        'Stop these emails?',
        'Mushi Mushi will stop sending setup tips and emails about bugs that need you. Account notices you asked for (usage alerts, team invites) still arrive.',
        `<form method="post" action="${action}"><button type="submit" style="font:inherit;padding:8px 16px;border-radius:6px;border:1px solid #18181b;background:#18181b;color:#fff;cursor:pointer">Unsubscribe</button></form>`,
      ),
    );
  });
  const unsubscribeHandler = async (c: Context) => {
    const secret = unsubscribeSecret();
    const userId = secret ? await verifyUnsubscribeToken(c.req.query('t'), secret) : null;
    if (!userId) return invalidUnsubscribeLink(c);
    const db = getServiceClient();
    const { error } = await db
      .from('lifecycle_email_optout')
      .upsert({ user_id: userId }, { onConflict: 'user_id', ignoreDuplicates: true });
    if (error) {
      log.warn('lifecycle unsubscribe write failed', { err: errorForLog(error) });
      return c.html(unsubscribePage('Something went wrong', 'Please try the link again in a minute.'), 500);
    }
    return c.html(
      unsubscribePage(
        "You're unsubscribed",
        'No more setup tips and no more emails about bugs that need you. Account notices you asked for (usage alerts, team invites) still arrive.',
      ),
    );
  };
  app.post('/v1/public/email/unsubscribe', unsubscribeHandler);

  app.get('/v1/sdk/latest-version', async (c) => {
    const packageName = c.req.query('package')?.trim();
    if (!packageName) {
      return c.json(
        { ok: false, error: { code: 'MISSING_PACKAGE', message: 'package query parameter is required' } },
        400,
      );
    }

    // Public catalogue data, the same for every caller: kept 5 min in the isolate (sdk-latest-cache.ts).
    let rows: SdkVersionRow[];
    try {
      rows = await cachedLatestVersion(packageName, async () => {
        const { data, error } = await getServiceClient()
          .from('sdk_versions')
          .select('package, version, deprecated, deprecation_message, released_at')
          .eq('package', packageName)
          .limit(500);
        if (error) throw new SdkVersionReadError(error);
        return (data ?? []) as SdkVersionRow[];
      });
    } catch (err) {
      if (err instanceof SdkVersionReadError) return dbError(c, err.dbError);
      throw err;
    }
    const data = pickHighestVersion(rows);
    c.header('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400');
    return c.json({
      ok: true,
      data: {
        package: packageName,
        latest: data?.version ?? null,
        deprecated: data?.deprecated ?? false,
        deprecationMessage: data?.deprecation_message ?? null,
        releasedAt: data?.released_at ?? null,
      },
    });
  });

  app.get('/v1/sdk/config', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const db = getServiceClient();
    const select =
      'sdk_config_enabled, sdk_widget_position, sdk_widget_theme, sdk_widget_trigger_text, sdk_widget_accent, ' +
      'sdk_widget_launcher, sdk_widget_attach_selector, sdk_banner_variant, sdk_banner_position, sdk_banner_bug_cta, sdk_banner_feature_cta, sdk_banner_message, sdk_banner_label, ' +
      'sdk_screenshot_sensitive_hint, ' +
      'sdk_capture_console, sdk_capture_network, sdk_capture_performance, sdk_capture_screenshot, ' +
      'sdk_capture_element_selector, sdk_native_trigger_mode, sdk_min_description_length, sdk_config_updated_at, ' +
      'reporter_notifications_enabled, widget_brand_footer, ' +
      'assistant_enabled, assistant_label, assistant_greeting, assistant_suggestions, ' +
      'reporter_email_enabled, reporter_push_enabled, ' +
      'journey_recording_until, journey_recording_sample';
    const readConfig = (columns: string) =>
      db.from('project_settings').select(columns).eq('project_id', projectId).maybeSingle();
    const first = await readConfig(select);
    // Until migration 20261122120000 is applied the accent column is missing;
    // every installed widget reads this route, so fall back instead of a 500.
    const { data, error } = isMissingAccentColumn(first.error) ? await readConfig(withoutAccentColumn(select)) : first;

    if (error) return dbError(c, error);
    // "Powered by Mushi" footer (growth loop, docs/plan-gtm.md → Workstream
    // C §6): project_settings.widget_brand_footer wins when set; otherwise
    // the plan decides (on for Free Cloud, off for paid / self-host). The
    // host's MIT `brandFooter` config remains a hard override on the client.
    const brandFooterDefault = await brandFooterDefaultForProject(db, projectId);
    // ADR 0122: the widget switch (this app's row and the platform row). Fails
    // open: a read error leaves `paused` out, so an outage never hides a widget.
    const switches = await db
      .from('automation_switches')
      .select('project_id, widget_paused, widget_paused_versions')
      .or(`project_id.is.null,project_id.eq.${projectId}`);
    if (switches.error) log.warn('widget switch unread; serving the widget', { projectId, code: switches.error.code });
    // Unread leaves it out: the server refuses the calls either way (count-visits.ts).
    const countVisits = (await readCounting(db, projectId)).visits !== 'off';
    const widgetPause = switches.error ? null : widgetPauseFrom(switches.data as WidgetSwitchRow[] | null);
    c.header('Cache-Control', 'private, max-age=60, stale-while-revalidate=300');
    c.header('Vary', 'Origin, X-Mushi-Project, X-Mushi-Api-Key');
    return c.json({
      ok: true,
      data: normalizeSdkConfig(data as SdkConfigRow | null, {
        brandFooterDefault,
        emailProviderConfigured: emailProviderConfigured(),
        vapidPublicKey: getVapidConfig()?.publicKey ?? null,
        widgetPause,
        countVisits,
      }),
    });
  });

  // ============================================================
  // POST /v1/sdk/discovery — Mushi v2.1 passive inventory discovery
  //
  // SDK clients with `discoverInventory: true` POST one event per
  // navigation (throttled per route to ≤1/min client-side). The
  // server validates with a tight Zod schema, soft-throttles per
  // (project, route, user) to ≤1/min, and inserts into discovery_events
  // for the proposer to consume.
  //
  // No quota gating: discovery events are 1-2 KB each, the table
  // self-prunes via pg_cron after 30 days, and gating them would
  // bias the proposer toward customers who happen to be on the
  // higher-priced plan.
  //
  // Privacy:
  //   - Reject anything where `dom_summary` exceeds 240 chars
  //   - Reject testid/api arrays larger than 200 entries each
  //   - Strip query strings and fragments from `route` on the way in
  // ============================================================
  app.post('/v1/sdk/discovery', apiKeyAuth, limitBody('sdk'), async (c) => {
    const projectId = c.get('projectId') as string;
    const db = getServiceClient();
    // "Count visits" off for the app, or unread: a found page says who opened what, so store nothing.
    if ((await readCounting(db, projectId)).visits !== 'on') return c.json({ ok: true, data: NOT_RECORDED });

    // Light per-(project, IP) rate limit. The per-(project, route, user)
    // throttle below only drops DUPLICATE routes — a client walking a synthetic route
    // per request (or a leaked SDK key in a loop) writes an unbounded row per
    // call, and this endpoint is deliberately quota-free. 60/min matches the
    // SDK's own client-side cap of 1 event per route per minute with plenty of
    // headroom for a real user navigating fast. Bucketed by project as well as
    // IP so one busy tenant behind a NAT can't starve another's budget.
    const discoveryBucketKey = `${projectId}:${extractClientIp(c)}`;
    const discoveryRateMiss = await claimIpRateLimit(db, discoveryBucketKey, 'sdk_discovery', 60, '1 minute');
    if (discoveryRateMiss) {
      c.header('Retry-After', String(discoveryRateMiss.retryAfterSeconds));
      return c.json(
        { ok: false, error: { code: 'RATE_LIMITED', message: 'Discovery event rate limit exceeded.' } },
        429,
      );
    }

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'JSON body required' } }, 400);
    }

    // Single Zod gate replaces the per-field manual coercion we used to do
    // inline. The schema lives in `_shared/schemas.ts` so it can be unit-
    // tested, kept greppable, and shared with any future MCP tool that
    // wants to ingest discovery events.
    const parsed = discoveryEventSchema.safeParse(raw);
    if (!parsed.success) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'INVALID_DISCOVERY_EVENT',
            message: parsed.error.issues[0]?.message ?? 'discovery event failed validation',
            issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          },
        },
        422,
      );
    }
    const event = parsed.data;

    // Soft per-(project, route, user) throttle: drop if a row already exists
    // for this minute. Cheap because we have an index on (project_id,
    // observed_at desc) and we only fetch one column. Keyed by user too:
    // per route alone, the first visitor of a minute dropped every other
    // user's event, so distinct_users / observation_count in
    // discovery_observed_inventory undercounted. Anonymous events (no
    // user_id_hash) still share one slot per route.
    const minuteAgo = new Date(Date.now() - 60_000).toISOString();
    let recentQuery = db
      .from('discovery_events')
      .select('id')
      .eq('project_id', projectId)
      .eq('route', event.route)
      .gte('observed_at', minuteAgo);
    recentQuery = event.user_id_hash
      ? recentQuery.eq('user_id_hash', event.user_id_hash)
      : recentQuery.is('user_id_hash', null);
    const { data: recent, error: recentErr } = await recentQuery.limit(1).maybeSingle();
    if (recentErr) {
      log.warn('discovery throttle check failed', { err: errorForLog(recentErr) });
    }
    if (recent) {
      // Idempotent acceptance — the client should not retry.
      return c.json({ ok: true, data: { accepted: false, reason: 'throttled' } });
    }

    const { error: insErr } = await db.from('discovery_events').insert({
      project_id: projectId,
      route: event.route,
      // Page text and request paths are scrubbed like a report: older SDKs send them as they are.
      page_title: event.page_title ? scrubText(event.page_title) : event.page_title,
      dom_summary: event.dom_summary ? scrubText(event.dom_summary) : event.dom_summary,
      testids: event.testids,
      network_paths: event.network_paths.map((p) => scrubUrl(p)),
      query_param_keys: event.query_param_keys,
      user_id_hash: event.user_id_hash,
      sdk_version: event.sdk_version,
    });
    if (insErr) {
      // Route through dbError so the failure ships pg_code-tagged Sentry
      // breadcrumbs + a canonical { code, ... } envelope, instead of echoing
      // the raw pg message back to the SDK (which may leak row hints).
      log.error('discovery insert failed', { err: errorForLog(insErr), projectId, route: event.route });
      return dbError(c, insErr);
    }
    return c.json({ ok: true, data: { accepted: true } });
  });

  app.post('/v1/reports', apiKeyAuth, limitBody('report'), async (c) => {
    try {
      const projectId = c.get('projectId') as string;
      // A body that is not JSON is the client's mistake: answer 400, and do
      // not log it as an unhandled server error (Sentry MUSHI-MUSHI-SERVER-4E).
      let body: Record<string, any>;
      try {
        body = await c.req.json();
      } catch {
        return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'Body must be valid JSON' } }, 400);
      }

      // Validate structure early — return 400 before any DB work on structurally
      // invalid payloads.  IMPORTANT: validate-only — pass original `body` (not
      // validation.data) to ingestReport so SDK fields not in the schema are preserved.
      const bodyValidation = safeParse(ApiReportBodySchema, body);
      if (bodyValidation instanceof Response) {
        logReportRejected(projectId, 'body', ApiReportBodySchema.safeParse(body).error?.issues ?? [], body);
        return bodyValidation;
      }

      if (
        typeof body?.projectId === 'string' &&
        body.projectId.length > 0 &&
        body.projectId !== projectId
      ) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'PROJECT_MISMATCH',
              message: 'Report projectId does not match the authenticated API key project.',
            },
          },
          400,
        );
      }

      const db = getServiceClient();
      const ipAddress = clientIpOf((n) => c.req.header(n)) ?? undefined;
      const userAgent = c.req.header('user-agent');
      // X-Mushi-User-Token: signed identity JWT forwarded by the SDK when
      // identifyWithToken() is used. Passed to ingestReport for verified linkage.
      const userToken = c.req.header('x-mushi-user-token') ?? undefined;

      // Per-project burst rate limit — see claimReportIngestBurst above for the
      // cap, the fail-open/fail-closed classification, and the weighting rule.
      const rateMiss =
        // One IP or one device can't use up the app's burst or its month (ingest-sender-limit.ts).
        // Claimed first: a refused sender must not take a slot of the app's burst.
        (await claimSenderLimits(db, projectId, ipAddress, [typeof body?.reporterToken === 'string' ? body.reporterToken : undefined])) ??
        (await claimReportIngestBurst(db, projectId, 1));
      if (rateMiss) {
        c.header('Retry-After', String(rateMiss.retryAfterSeconds));
        return c.json(
          { ok: false, error: { code: 'RATE_LIMITED', message: rateMiss.message } },
          429,
        );
      }

      const quota = await checkIngestQuota(db, projectId);
      if (!quota.allowed) {
        c.header('Retry-After', String(quota.retryAfterSeconds ?? 3600));
        return c.json(
          quotaExceededBody(quota, isOwnAutomationKey(c.get('apiKeyScopes') as string[] | undefined)),
          402,
        );
      }

      // A private (CLI/MCP) key is the owner's own tooling: Spam & abuse never flags it.
      const ownAutomationKey = isOwnAutomationKey(c.get('apiKeyScopes') as string[] | undefined);
      const result = await ingestReport(db, projectId, body, { ipAddress, userAgent, userToken, ownAutomationKey });
      if (!result.ok) {
        if (result.retry) return c.json(notStoredNow(c), 503);
        return c.json({ ok: false, error: { code: 'INGEST_ERROR', message: result.error } }, 400);
      }
      if (result.deduplicated) {
        return c.json(
          {
            ok: true,
            data: { reportId: result.reportId, status: 'deduplicated', deduplicated: true },
          },
          200,
        );
      }
      return c.json({ ok: true, data: { reportId: result.reportId, status: 'submitted' } }, 201);
    } catch (err) {
      // The detail stays in the server log; the caller gets a fixed message.
      log.error('Unhandled report submission error', { err: errorForLog(err) });
      return c.json({ ok: false, error: { code: 'INTERNAL_ERROR', message: 'The report could not be saved. Try again.' } }, 500);
    }
  });

  app.post('/v1/reports/batch', apiKeyAuth, limitBody('reportBatch'), async (c) => {
    const projectId = c.get('projectId') as string;
    let body: unknown;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'Body must be valid JSON' } }, 400);
    }
    // Valid JSON that is not an object (null, a number) is a validation error below.
    const reports = (body !== null && typeof body === 'object' ? (body as { reports?: unknown }).reports : undefined) as
      | Record<string, any>[]
      | undefined;

    if (!Array.isArray(reports) || reports.length === 0) {
      logReportRejected(projectId, 'batch', [{ path: ['reports'], code: Array.isArray(reports) ? 'too_small' : 'invalid_type' }]);
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: 'reports array required' } },
        400,
      );
    }

    const batch = reports.slice(0, 10);
    const db = getServiceClient();
    const ipAddress = clientIpOf((n) => c.req.header(n)) ?? undefined;
    const userAgent = c.req.header('user-agent');

    // Same per-project burst rate limit POST /v1/reports enforces, weighted by
    // the number of reports this call actually carries. Without it a client
    // could bypass the cap entirely by wrapping every report in a batch of one.
    // Claimed for the truncated `batch`, not `reports` — anything past the
    // first 10 is dropped, so it must not be charged.
    const rateMiss =
      // The same per-sender caps as a single report, one slot per report in the batch, and claimed first.
      (await claimSenderLimits(db, projectId, ipAddress, batch.map((r) => (typeof r?.reporterToken === 'string' ? r.reporterToken : undefined)))) ??
      (await claimReportIngestBurst(db, projectId, batch.length));
    if (rateMiss) {
      c.header('Retry-After', String(rateMiss.retryAfterSeconds));
      return c.json(
        { ok: false, error: { code: 'RATE_LIMITED', message: rateMiss.message } },
        429,
      );
    }

    const quota = await checkIngestQuota(db, projectId);
    if (!quota.allowed) {
      c.header('Retry-After', String(quota.retryAfterSeconds ?? 3600));
      return c.json(
        quotaExceededBody(quota, isOwnAutomationKey(c.get('apiKeyScopes') as string[] | undefined)),
        402,
      );
    }

    const results: IngestResult[] = [];

    const settled = await Promise.allSettled(
      batch.map((report) =>
        ingestReport(db, projectId, report, { ipAddress, userAgent, ownAutomationKey: isOwnAutomationKey(c.get('apiKeyScopes') as string[] | undefined) }),
      ),
    );
    for (const r of settled) {
      if (r.status === 'rejected') log.error('Unhandled batch report error', { projectId, err: errorForLog(r.reason) });
      results.push(r.status === 'fulfilled' ? r.value : { ok: false, error: SAFE_NOT_STORED, retry: true });
    }

    const sent = results.filter((r) => r.ok).length;
    const failed = results.filter((r) => !r.ok).length;

    const data = { sent, failed, results };
    // Nothing was stored, so 201 would be a lie. `data` stays for callers that read `results`.
    if (sent === 0) {
      if (results.some((r) => r.retry)) return c.json({ ...notStoredNow(c), data }, 503);
      return c.json({ ok: false, error: { code: 'INGEST_ERROR', message: `No report was stored. The first one: ${results[0]?.error}` }, data }, 400);
    }
    return c.json({ ok: true, data }, 201);
  });

  // ============================================================
  // SENTRY WEBHOOK
  // ============================================================

  /**
   * ADR 0120: a delivery that names no Sentry project is attributed by asking
   * Sentry which project the issue is in (the receiving app's own token), never
   * by the shared webhook URL it arrived at. Null without credentials.
   */
  function sentryIssueSlugLookup(db: ReturnType<typeof getServiceClient>, projectId: string) {
    return async (issueId: string): Promise<string | null> => {
      const { loadSentryCredentials } = await import('../../_shared/sentry-resolve-back.ts');
      const creds = await loadSentryCredentials(db as never, projectId);
      if (!creds) return null;
      const { getSentryIssue } = await import('../../_shared/sentry-api.ts');
      return (await getSentryIssue(creds.token, creds.orgSlug, issueId)).project?.slug ?? null;
    };
  }

  app.post('/v1/webhooks/sentry', limitBody('sentry'), async (c) => {
    const t0 = Date.now();
    const { audit, hasAcceptedDuplicate, checkRateLimit } = createWebhookMiddleware('sentry');
    const { readSentryHookHeaders, verifySentryDelivery } = await import('../../_shared/sentry-webhook-verify.ts');
    const hookHeaders = readSentryHookHeaders((name) => c.req.header(name));
    const body = await c.req.text();
    const sourceIp = clientIpOf((n) => c.req.header(n));

    const auditRow = await audit(c as never, body, hookHeaders.requestId);
    try {
      checkRateLimit(sourceIp);
    } catch (err) {
      if (err instanceof RateLimitError) {
        await auditRow.resolve('rejected_rate_limit', 429, Date.now() - t0, err.message);
        return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: err.message } }, 429);
      }
      throw err;
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(body);
    } catch {
      await auditRow.resolve('error', 400, Date.now() - t0, 'Invalid JSON body');
      return c.json({ ok: false, error: { code: 'BAD_JSON', message: 'Invalid JSON body' } }, 400);
    }

    // Sentry's webhook UI can't add custom headers, so accept the project id
    // as a query param too (same convention as /v1/webhooks/sentry/seer):
    //   <api>/v1/webhooks/sentry?projectId=<mushi-project-id>
    const projectId =
      c.req.query('projectId') ??
      ((payload?.data as Record<string, unknown>)?.project
        ? undefined
        : c.req.header('X-Mushi-Project'));

    if (!projectId) {
      await auditRow.resolve('error', 400, Date.now() - t0, 'Cannot determine project');
      return c.json({ ok: false, error: { code: 'NO_PROJECT', message: 'Cannot determine project' } }, 400);
    }

    const db = getServiceClient();
    // Stamp the audit row so the console's Sentry card can show a per-project
    // "last inbound delivery" receipt (proves the round trip end-to-end).
    void auditRow.setProject(projectId).catch(() => {});

    const { readProjectSecret, SECRET_READ_FAILED } = await import('../../_shared/settings-secrets.ts');
    const { secret: webhookSecret, failed: secretUnread, settings } = await readProjectSecret(db, projectId, 'sentry_webhook_secret', ['sentry_consume_user_feedback']);
    if (secretUnread) {
      await auditRow.resolve('error', 503, Date.now() - t0, SECRET_READ_FAILED.code);
      return c.json({ ok: false, error: SECRET_READ_FAILED }, 503);
    }

    let verdict: Awaited<ReturnType<typeof verifySentryDelivery>>;
    try {
      verdict = await verifySentryDelivery(
        { headers: hookHeaders, body, secret: webhookSecret, nowMs: Date.now() },
        {
          isReplay: ({ requestId, bodyHash }) =>
            hasAcceptedDuplicate(auditRow.id, { deliveryId: requestId, bodyHash }),
        },
      );
    } catch (err) {
      await auditRow.resolve('error', 500, Date.now() - t0, String(err).slice(0, 300));
      return c.json({ ok: false, error: { code: 'VERIFY_FAILED', message: 'Could not verify delivery' } }, 500);
    }
    if (!verdict.ok) {
      await auditRow.resolve(verdict.auditOutcome, verdict.status, Date.now() - t0, verdict.message);
      if (verdict.status === 200) return c.json({ ok: true, data: { action: 'duplicate' } });
      return c.json({ ok: false, error: { code: verdict.code, message: verdict.message } }, verdict.status);
    }

    const action = payload?.action;
    const pd = payload?.data as { feedback?: Record<string, unknown>; issue?: Record<string, unknown>; event?: Record<string, unknown>; seer_analysis?: unknown } | undefined;

    // ── Tenant guard (ADR 0076) ───────────────────────────────────────────
    // A Sentry internal integration posts every Sentry project's issues to
    // this URL, whatever projectId it names. File an issue only under the
    // Mushi project whose Sentry project it is: this one, or the one sibling
    // (same Mushi and Sentry organization) that lists it. Anything else is
    // answered 200 (so Sentry does not retry) and counted, never filed.
    const filing =
      (action === 'created' && (pd?.feedback || pd?.issue)) ||
      (action === 'triggered' && pd?.event) ||
      (action === 'resolved' && pd?.issue?.id != null);
    let targetProjectId: string = projectId;
    let sentryProjectSlug: string | null = null;
    if (filing) {
      const { guardSentryDelivery } = await import('../../_shared/sentry-tenant.ts');
      let guard: Awaited<ReturnType<typeof guardSentryDelivery>>;
      try {
        guard = await guardSentryDelivery(db, { projectId, payload, countable: action !== 'resolved', lookupSlug: sentryIssueSlugLookup(db, projectId) });
      } catch (err) {
        // Unsure where it belongs: let Sentry retry rather than misfile it.
        await auditRow.resolve('error', 503, Date.now() - t0, `Tenant check failed: ${String(err).slice(0, 200)}`);
        return c.json({ ok: false, error: { code: 'TENANT_CHECK_FAILED', message: 'Could not check which project this issue belongs to' } }, 503);
      }
      if (!guard.proceed) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, `Not filed: Sentry project "${guard.sentryProjectSlug}" is not this project's (${guard.reason})`);
        return c.json({ ok: true, data: { action: 'ignored_other_project', sentryProject: guard.sentryProjectSlug } });
      }
      targetProjectId = guard.targetProjectId;
      sentryProjectSlug = guard.sentryProjectSlug;
    }

    if (action === 'created' && pd?.feedback) {
      // The filing project's own setting decides (the target, when routed).
      // Default on; it was read and never applied before ADR 0076.
      const consume = targetProjectId === projectId
        ? settings?.sentry_consume_user_feedback
        : (await db.from('project_settings').select('sentry_consume_user_feedback').eq('project_id', targetProjectId).maybeSingle())
            .data?.sentry_consume_user_feedback;
      if (consume === false) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'User feedback intake is off for this project');
        return c.json({ ok: true, data: { action: 'ignored_feedback_off' } });
      }
      const feedback = pd.feedback;
      const reportId = crypto.randomUUID();

      const { error: insertError } = await db.from('reports').insert({
        id: reportId,
        project_id: targetProjectId,
        source: 'sentry',
        // Sentry's payload is not type-checked: only a string goes into a
        // text column.
        description: typeof feedback.message === 'string' ? cutText(feedback.message, REPORT_LIMITS.description) : '',
        user_category: 'other',
        category: 'other',
        status: 'new',
        reporter_token_hash: await sentryReporterKey(feedback.email),
        sentry_issue_url: (pd.issue as Record<string, unknown> | undefined)?.permalink as string | undefined,
        sentry_seer_analysis: pd.seer_analysis,
        custom_metadata: {
          source: 'sentry_webhook',
          sentryEventId: feedback.event_id,
          sentryIssueId: (pd.issue as Record<string, unknown> | undefined)?.id,
          userName: feedback.name,
          userEmail: feedback.email,
        },
        environment: {
          userAgent: 'sentry-webhook',
          platform: '',
          language: '',
          viewport: { width: 0, height: 0 },
          url: ((pd.issue as Record<string, unknown> | undefined)?.permalink as string) ?? '',
          referrer: '',
          timestamp: new Date().toISOString(),
          timezone: 'UTC',
        },
        created_at: new Date().toISOString(),
      });
      if (insertError) {
        await auditRow.resolve('error', 500, Date.now() - t0, insertError.message);
        return c.json({ ok: false, error: { code: 'INGEST_FAILED', message: 'Sentry ingest failed' } }, 500);
      }

      triggerClassification(reportId, targetProjectId);
      await auditRow.resolve('accepted', 200, Date.now() - t0);
      return c.json({ ok: true, data: { reportId, ...(targetProjectId !== projectId ? { routedTo: targetProjectId } : {}) } });
    }

    // ── Sentry error ingest (one-stop mediator) ───────────────────────────
    // event_alert resource: an issue-alert rule fired — data.event carries
    // the full error event. issue resource: data.issue carries the grouped
    // summary. Both become first-class Mushi reports (deduped per Sentry
    // issue via report_external_issues); a Sentry-side resolve closes the
    // linked report. The customer's own Sentry alert rules are the noise
    // filter — only alerts they routed at this webhook arrive here.
    if ((action === 'triggered' && pd?.event) || (action === 'created' && pd?.issue)) {
      const { ingestSentryError } = await import('../../_shared/sentry-ingest.ts');
      try {
        // An issue webhook carries no event (no stack, no extra, no location tags): a new report is
        // filled from the issue's latest event before it is classified (sentry-event-enrich.ts).
        const { classifyAfterEnrich, isIssueOnlyDelivery } = await import('../../_shared/sentry-event-enrich.ts');
        const classify = isIssueOnlyDelivery(pd?.event, pd?.issue)
          ? classifyAfterEnrich(db, pd!.issue as never, triggerClassification)
          : triggerClassification;
        const result = await ingestSentryError(db, {
          projectId: targetProjectId,
          event: (pd?.event ?? null) as never,
          issue: (pd?.issue ?? null) as never,
          triggerClassification: classify,
          sentryProjectSlug,
        });
        await auditRow.resolve('accepted', 200, Date.now() - t0);
        return c.json({
          ok: true,
          data: {
            action: result.outcome,
            reportId: result.reportId ?? null,
            ...(result.signalKind ? { signal: result.signalKind } : {}),
            ...(result.reason ? { reason: result.reason } : {}),
            ...(targetProjectId !== projectId ? { routedTo: targetProjectId } : {}),
          },
        });
      } catch (err) {
        await auditRow.resolve('error', 500, Date.now() - t0, String(err).slice(0, 300));
        return c.json({ ok: false, error: { code: 'INGEST_FAILED', message: 'Sentry ingest failed' } }, 500);
      }
    }

    if (action === 'resolved' && pd?.issue?.id != null) {
      // ADR 0120: whatever happens to the report, the Slack alert for this issue
      // turns resolved (only an open #alerts thread is touched). Before, a
      // resolve of an unlinked issue, of a report already closed in Mushi, or by
      // Sentry's age rule left the alert red: 19 of ~60 resolved issues edited.
      const { forwardSentryOps } = await import('../../_shared/ops-forward.ts');
      forwardSentryOps(targetProjectId, { outcome: 'resolved', issueId: String(pd.issue.id), title: typeof pd.issue.title === 'string' ? pd.issue.title : null });
      // Only a person's, commit's, PR's or release's resolve closes the report;
      // Sentry's auto-resolve by age means the bug went quiet, not that it was fixed.
      const { webhookResolveCounts } = await import('../../_shared/sentry-reconcile.ts');
      if (!(await webhookResolveCounts(db, targetProjectId, String(pd.issue.id)))) {
        await auditRow.resolve('accepted', 200, Date.now() - t0);
        return c.json({ ok: true, data: { action: 'ignored_not_a_fix' } });
      }
      const { resolveReportFromSentry } = await import('../../_shared/sentry-ingest.ts');
      const result = await resolveReportFromSentry(db, targetProjectId, String(pd.issue.id));
      await auditRow.resolve('accepted', 200, Date.now() - t0);
      return c.json({ ok: true, data: { action: result.outcome, reportId: result.reportId ?? null } });
    }

    await auditRow.resolve('accepted', 200, Date.now() - t0);
    return c.json({ ok: true, data: { action: 'ignored' } });
  });

  // ============================================================
  // SENTRY SEER WEBHOOK
  // ============================================================
  //
  // Configure in Sentry: Settings → Developer Settings → Internal Integration
  //   Webhook URL:   <api>/v1/webhooks/sentry/seer?projectId=<mushi-project-id>
  //   Webhook secret: same value as project_settings.sentry_webhook_secret
  //   Resources:     Issue (for seer-fixability changes)
  //
  // Auth: HMAC-SHA256 hex digest of the *raw* body, sent in
  // `Sentry-Hook-Signature`. We must verify before parsing JSON to avoid
  // re-encoding altering bytes. Project is identified via querystring
  // because Sentry doesn't propagate custom headers to internal integrations.

  app.post('/v1/webhooks/sentry/seer', limitBody('sentry'), async (c) => {
    const t0 = Date.now();
    const { parseIssueWebhookBody, parseSeerAutofixBody, applySeerAnalysis } = await import(
      '../../_shared/seer.ts'
    );
    const { readSentryHookHeaders, verifySentryDelivery } = await import('../../_shared/sentry-webhook-verify.ts');
    const { audit, hasAcceptedDuplicate, checkRateLimit } = createWebhookMiddleware('sentry_seer');
    const hookHeaders = readSentryHookHeaders((name) => c.req.header(name));
    const rawBody = await c.req.text();
    const sourceIp = clientIpOf((n) => c.req.header(n));

    const auditRow = await audit(c as never, rawBody, hookHeaders.requestId);
    // Every return after this point goes through `done` so the audit row is
    // resolved (a 2xx is recorded as accepted, which feeds the replay check).
    const done = async (res: Response, error?: string): Promise<Response> => {
      await auditRow.resolve(res.status < 400 ? 'accepted' : 'error', res.status, Date.now() - t0, error);
      return res;
    };
    try {
      checkRateLimit(sourceIp);
    } catch (err) {
      if (err instanceof RateLimitError) {
        await auditRow.resolve('rejected_rate_limit', 429, Date.now() - t0, err.message);
        return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: err.message } }, 429);
      }
      throw err;
    }

    const projectId = c.req.query('projectId') ?? c.req.header('X-Mushi-Project') ?? '';
    if (!projectId) {
      return done(
        c.json(
          {
            ok: false,
            error: {
              code: 'MISSING_PROJECT',
              message: 'projectId query param or X-Mushi-Project header is required',
            },
          },
          400,
        ),
        'Cannot determine project',
      );
    }
    void auditRow.setProject(projectId).catch(() => {});

    const db = getServiceClient();
    // Same Vault-backed secret and the same checks as /v1/webhooks/sentry:
    // signature, timestamp window, Request-ID + body replay.
    const { readProjectSecret, SECRET_READ_FAILED } = await import('../../_shared/settings-secrets.ts');
    const { secret: seerSecret, failed: secretUnread, settings } = await readProjectSecret(db, projectId, 'sentry_webhook_secret', ['sentry_seer_enabled']);
    if (secretUnread) return done(c.json({ ok: false, error: SECRET_READ_FAILED }, 503), SECRET_READ_FAILED.code);
    let verdict: Awaited<ReturnType<typeof verifySentryDelivery>>;
    try {
      verdict = await verifySentryDelivery(
        { headers: hookHeaders, body: rawBody, secret: seerSecret, nowMs: Date.now() },
        {
          isReplay: ({ requestId, bodyHash }) =>
            hasAcceptedDuplicate(auditRow.id, { deliveryId: requestId, bodyHash }),
        },
      );
    } catch (err) {
      await auditRow.resolve('error', 500, Date.now() - t0, String(err).slice(0, 300));
      return c.json({ ok: false, error: { code: 'VERIFY_FAILED', message: 'Could not verify delivery' } }, 500);
    }
    if (!verdict.ok) {
      await auditRow.resolve(verdict.auditOutcome, verdict.status, Date.now() - t0, verdict.message);
      if (verdict.status === 200) return c.json({ ok: true, data: { action: 'duplicate' } });
      return c.json({ ok: false, error: { code: verdict.code, message: verdict.message } }, verdict.status);
    }
    if (!settings?.sentry_seer_enabled) {
      return done(c.json({ ok: true, data: { ignored: 'seer_disabled' } }, 202));
    }

    let body: unknown;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return done(c.json({ ok: false, error: { code: 'BAD_JSON', message: 'The request body is not valid JSON.' } }, 400), 'Invalid JSON body');
    }

    const issue = parseIssueWebhookBody(body);
    if (!issue) {
      return done(c.json({ ok: true, data: { ignored: 'no_issue_in_payload' } }, 202));
    }

    // Tenant guard (ADR 0076): Seer analysis only lands on the reports of the
    // Mushi project whose Sentry project the issue is in.
    const { guardSentryDelivery } = await import('../../_shared/sentry-tenant.ts');
    let seerGuard: Awaited<ReturnType<typeof guardSentryDelivery>>;
    try {
      seerGuard = await guardSentryDelivery(db, { projectId, payload: body, countable: false, lookupSlug: sentryIssueSlugLookup(db, projectId) });
    } catch (err) {
      return done(
        c.json({ ok: false, error: { code: 'TENANT_CHECK_FAILED', message: 'Could not check which project this issue belongs to' } }, 503),
        `Tenant check failed: ${String(err).slice(0, 200)}`,
      );
    }
    if (!seerGuard.proceed) {
      return done(c.json({ ok: true, data: { ignored: 'other_project', sentryProject: seerGuard.sentryProjectSlug } }, 202));
    }
    const seerProjectId = seerGuard.targetProjectId;
    if (seerGuard.routed) {
      // Routed: the owning project's own Seer switch decides, not the receiver's.
      const { data: target } = await db.from('project_settings').select('sentry_seer_enabled').eq('project_id', seerProjectId).maybeSingle();
      if (!target?.sentry_seer_enabled) return done(c.json({ ok: true, data: { ignored: 'seer_disabled' } }, 202));
    }

    // Sentry sends two flavours of seer payload: (a) issue-event with the
    // analysis embedded under data.seer_analysis or data.autofix, (b) thin
    // notification with just the issue id, expecting us to pull. We try
    // (a) first to avoid an extra round-trip; fall back to (b) if missing.
    const dataObj = (body as Record<string, unknown>).data as Record<string, unknown> | undefined;
    let parsed = parseSeerAutofixBody(
      dataObj?.autofix ? dataObj : { autofix: dataObj?.seer_analysis },
    );
    if (!parsed && dataObj?.seer_analysis) {
      const sa = dataObj.seer_analysis as Record<string, unknown>;
      parsed = {
        rootCause: sa.rootCause ?? sa.root_cause ?? null,
        fixSuggestion: sa.fixSuggestion ?? sa.fix_suggestion ?? sa.solution ?? null,
      };
    }

    if (!parsed) {
      // Thin notification: enqueue a one-shot fetch via the existing poll fn.
      // Cheap fire-and-forget — if it fails the next 15-min cron will still
      // catch it. We don't await so the webhook response stays under Sentry's
      // 10s timeout budget.
      const supabaseUrl = Deno.env.get('SUPABASE_URL');
      const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
      if (supabaseUrl && serviceRoleKey) {
        void fetch(`${supabaseUrl}/functions/v1/sentry-seer-poll`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${serviceRoleKey}` },
          signal: AbortSignal.timeout(2_000),
        }).catch(() => {
          /* best-effort */
        });
      }
      return done(c.json({ ok: true, data: { issueId: issue.id, deferred: true } }, 202));
    }

    const result = await applySeerAnalysis(db, seerProjectId, {
      issueId: issue.id,
      shortId: issue.shortId,
      permalink: issue.permalink,
      rootCause: parsed.rootCause,
      fixSuggestion: parsed.fixSuggestion,
      fixabilityScore: issue.seerFixability?.fixabilityScore ?? null,
      fetchedAt: new Date().toISOString(),
      source: 'webhook',
    });

    return done(c.json({ ok: true, data: { issueId: issue.id, ...result } }));
  });

  // ============================================================
  // GITHUB REPO WEBHOOK: check runs (V5.3 §2.10, closes the PDCA loop)
  // and pushes for PAT-connected repos (gap #16b, push indexing)
  // ============================================================
  // Configure in GitHub: Settings → Webhooks → Add webhook
  //   Payload URL: <api>/v1/webhooks/github
  //   Content type: application/json
  //   Secret: the value project_settings.github_webhook_secret refers to in Vault
  //   Events: "Check runs" + "Check suites" + "Pushes"
  // A repo with the Mushi GitHub App installed gets pushes through the App
  // instead; this route skips those repos so nothing is indexed twice.

  app.post('/v1/webhooks/github', limitBody('github'), async (c) => {
    const t0 = Date.now();
    const { audit, checkReplay, hasAcceptedDuplicate, checkRateLimit } = createWebhookMiddleware('github');
    const event = c.req.header('X-GitHub-Event');
    const sig = c.req.header('X-Hub-Signature-256') ?? '';
    const deliveryId = c.req.header('X-GitHub-Delivery') ?? null;
    const body = await c.req.text();
    const sourceIp = clientIpOf((n) => c.req.header(n));

    const auditRow = await audit(c as never, body, deliveryId, sig);
    try {
      checkRateLimit(sourceIp);
      await checkReplay(auditRow.id, deliveryId);
      // The signature covers the body, not the delivery id.
      if (await hasAcceptedDuplicate(auditRow.id, { bodyHash: auditRow.bodyHash })) throw new ReplayAttackError('Body already processed');
    } catch (err) {
      if (err instanceof RateLimitError) {
        await auditRow.resolve('rejected_rate_limit', 429, Date.now() - t0, err.message);
        return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: err.message } }, 429);
      }
      if (err instanceof ReplayAttackError) {
        await auditRow.resolve('rejected_replay', 200, Date.now() - t0, err.message);
        return c.json({ ok: true, data: { action: 'duplicate' } });
      }
      const failure = replayCheckFailure(err);
      await auditRow.resolve('error', failure.status, Date.now() - t0, failure.message);
      throw err;
    }

    if (event === 'push') {
      let pushed;
      try {
        const db = getServiceClient();
        // Hands a verified push to webhooks-github-indexer's internal
        // `mode: 'push'` in the background (GitHub wants an answer in 10 s);
        // a failed hand-off is written to the repo's last_index_error.
        const forward = createIndexerPushForwarder({
          db,
          supabaseUrl: Deno.env.get('SUPABASE_URL'),
          internalSecret: Deno.env.get('MUSHI_INTERNAL_CALLER_SECRET') ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY'),
          background: runInBackground,
          log,
        });
        pushed = await routePatPushWebhook({ body, signature: sig, deliveryId }, { db, forward, log });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.error('PAT push routing failed', { error: message });
        await auditRow.resolve('error', 500, Date.now() - t0, message);
        return c.json({ ok: false, error: { code: 'PUSH_FORWARD_FAILED', message: 'Could not hand the push to the indexer' } }, 500);
      }
      // Lets the radar count accepted deliveries per project (webhook_never_delivered).
      if (pushed.projectIds[0]) await auditRow.setProject(pushed.projectIds[0]);
      await auditRow.resolve(
        pushed.outcome,
        pushed.status,
        Date.now() - t0,
        pushed.auditNote,
      );
      return c.json(pushed.body, pushed.status);
    }

    // Nothing below is verified until the signature matched, so no answer before
    // that is 'accepted': it would make the real delivery with this id a repeat.
    if (event !== 'check_run' && event !== 'check_suite') {
      await auditRow.resolve('rejected_signature', 200, Date.now() - t0, 'Not verified: an event this address does not handle');
      return c.json({ ok: true, data: { event, action: 'ignored' } });
    }

    let payload: Record<string, unknown>;
    try {
      payload = JSON.parse(body);
    } catch {
      await auditRow.resolve('error', 400, Date.now() - t0, 'Invalid JSON body');
      return c.json({ ok: false, error: { code: 'BAD_JSON', message: 'Invalid JSON body' } }, 400);
    }

    const repo = payload.repository as { full_name?: string } | undefined;
    const checkRun = (payload.check_run ?? payload.check_suite) as
      | { head_sha?: string; status?: string; conclusion?: string | null }
      | undefined;

    if (!repo?.full_name || !checkRun?.head_sha) {
      await auditRow.resolve('rejected_signature', 200, Date.now() - t0, 'Not verified: missing repo or sha');
      return c.json({ ok: true, data: { reason: 'missing repo or sha' } });
    }

    const db = getServiceClient();

    // Match by commit_sha — the fix-worker persists this on PR creation.
    const { data: candidates, error: candidatesError } = await db
      .from('fix_attempts')
      .select('id, project_id')
      .eq('commit_sha', checkRun.head_sha)
      .limit(5);
    if (candidatesError) {
      await auditRow.resolve('error', 500, Date.now() - t0, candidatesError.message);
      return dbError(c, candidatesError);
    }

    if (!candidates || candidates.length === 0) {
      await auditRow.resolve('rejected_signature', 200, Date.now() - t0, 'Not verified: no matching fix_attempt');
      return c.json({ ok: true, data: { reason: 'no matching fix_attempt' } });
    }

    // SEC (Wave S1 / D-11): verify against any matched project's secret.
    //
    // The previous behaviour accepted unverified events "as a dev fallback"
    // when no project had a secret configured, which let an attacker who
    // guessed a commit_sha in fix_attempts forge check-run status updates and
    // steer our dashboards (appearing to pass required CI). The correct
    // posture is FAIL CLOSED: if we can't verify the signature, we refuse the
    // write entirely. Operators must either configure a github_webhook_secret
    // per project or stop sending the webhook.
    const { readProjectSecret, SECRET_READ_FAILED } = await import('../../_shared/settings-secrets.ts');
    let secretUnread = false;
    let verified = false;
    let verifiedProjectId: string | null = null;
    for (const cand of candidates) {
      const { secret, failed } = await readProjectSecret(db, cand.project_id, 'github_webhook_secret');
      secretUnread ||= failed;
      if (!secret) continue;
      if (await githubSignatureMatches(sig, body, secret)) {
        verified = true;
        verifiedProjectId = cand.project_id;
        break;
      }
    }

    // Said after the work, so a project that did verify is up to date now.
    const askAgain = async () => {
      await auditRow.resolve('error', 503, Date.now() - t0, SECRET_READ_FAILED.code);
      return c.json({ ok: false, error: SECRET_READ_FAILED }, 503);
    };
    if (!verified && secretUnread) return askAgain();
    if (!verified) {
      await auditRow.resolve('rejected_signature', 401, Date.now() - t0, 'No matching github_webhook_secret');
      return c.json(
        {
          ok: false,
          error: {
            code: 'INVALID_SIGNATURE',
            message:
              'Webhook signature did not match any configured github_webhook_secret for the matched fix_attempts. Configure project_settings.github_webhook_secret per project.',
          },
        },
        401,
      );
    }

    // One delivery is one check. The report page reads the head's rollup:
    // an older failed run of the same workflow must not stick as "CI failed"
    // after GitHub's merge state is CLEAN (report 9e2ec6f0). A green rollup
    // (success, neutral, skipped) clears ci_infra so a stale infra flag
    // cannot survive after CI goes green.
    const ghRef = parseGithubRepoUrl(`https://github.com/${repo.full_name}`);
    const installationId = (payload.installation as { id?: unknown } | undefined)?.id;
    let token: string | null = null;
    if (ghRef && verifiedProjectId && checkRun.head_sha) {
      try {
        token = await resolveProjectGithubToken(
          db,
          verifiedProjectId,
          typeof installationId === 'number' ? installationId : null,
        );
      } catch (err) {
        log.warn('github webhook check rollup failed', { error: errorForLog(err) });
      }
    }

    const targetIds = verifiedProjectId
      ? candidates.filter((x) => x.project_id === verifiedProjectId).map((x) => x.id)
      : candidates.map((x) => x.id);

    await applyHeadCheckRollup(db as unknown as HeadCheckDb, targetIds, 'many', {
      eventStatus: checkRun.status ?? null,
      eventConclusion: checkRun.conclusion ?? null,
      token,
      ref: ghRef,
      sha: checkRun.head_sha,
      onRollupError: (err) => log.warn('github webhook check rollup failed', {
        error: errorForLog(err),
      }),
    });

    if (secretUnread) return askAgain();
    await auditRow.resolve('accepted', 200, Date.now() - t0);
    return c.json({ ok: true, data: { updated: targetIds.length, verified } });
  });

  // ============================================================
  // SDK STATUS
  // ============================================================

  // What a report is about goes only to a private agent key: the SDK's key is public.
  app.get('/v1/reports/:id/status', apiKeyAuth, async (c) => {
    const idParam = parseUuidParam(c);
    if (!idParam.ok) return idParam.error;
    const reportId = idParam.value;
    const projectId = c.get('projectId') as string;
    const db = getServiceClient();

    const { data, error } = await db
      .from('reports')
      .select(reportColumnsFor(c, ['status']))
      .eq('id', reportId)
      .eq('project_id', projectId)
      .single();

    if (error || !data) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    }
    return c.json({ ok: true, data });
  });

  /**
   * Wave G1 — bidirectional Sentry correlation endpoint.
   *
   * Exchanges a W3C trace id / Sentry trace id for the Mushi reports that
   * share it. Lets Sentry → Mushi deep-linking work (click "See user bug
   * reports for this event" and land on the right report) without exposing
   * the whole `reports` table. Auth is via the project api-key, so other
   * tenants can't enumerate a neighbour's traces.
   *
   * Query params:
   *   - traceId       W3C trace id (32-hex)
   *   - sentryTraceId Sentry trace id (32-hex)
   * One of the two must be provided.
   */
  app.get('/v1/reports/by-trace', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const traceId = c.req.query('traceId')?.toLowerCase();
    const sentryTraceId = c.req.query('sentryTraceId')?.toLowerCase();
    if (!traceId && !sentryTraceId) {
      return c.json(
        {
          ok: false,
          error: { code: 'MISSING_TRACE', message: 'traceId or sentryTraceId required' },
        },
        400,
      );
    }
    const hexRe = /^[0-9a-f]{32}$/;
    if ((traceId && !hexRe.test(traceId)) || (sentryTraceId && !hexRe.test(sentryTraceId))) {
      return c.json(
        { ok: false, error: { code: 'INVALID_TRACE', message: 'Trace id must be 32-char hex' } },
        400,
      );
    }

    const db = getServiceClient();
    let query = db
      .from('reports')
      .select(reportColumnsFor(c, ['id', 'status', 'created_at']))
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .limit(25);

    if (traceId)
      query = query
        .filter('environment->>traceContext', 'neq', null)
        .filter('environment->traceContext->>traceId', 'eq', traceId);
    if (sentryTraceId)
      query = query.filter('environment->traceContext->>sentryTraceId', 'eq', sentryTraceId);

    const { data, error } = await query;
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { reports: data ?? [] } });
  });

  // Reporter reputation. The token goes in a header (reporter-auth.ts); ?reporterToken= still works.
  app.get('/v1/reputation', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const db = getServiceClient();
    const budget = await claimIngestBudget(
      db,
      projectId,
      clientIpOf((n) => c.req.header(n)),
      { scope: 'sdk_reputation', perProjectPerMinute: 600, perIpPerMinute: 60 },
      (scope, err) => log.error('reputation_rate_limit_claim_failed', { projectId, scope, err: errorForLog(err) }),
    );
    if (budget === 'limited') {
      c.header('Retry-After', '60');
      return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many reputation requests. Retry in 60 seconds.' } }, 429);
    }
    const auth = await resolveReporterAuth(c, projectId);
    if (!auth.ok) return c.json({ ok: false, error: { code: auth.code, message: auth.message } }, auth.status as 400 | 401);

    return c.json({ ok: true, data: await getReputation(db, projectId, auth.tokenHash) });
  });

  // Reporter notifications
  //
  // Auth: signed digest (X-Reporter-Token-Hash + X-Reporter-Ts + X-Reporter-Hmac)
  // or the raw token for older SDKs; see reporter-auth.ts. Both resolve to the
  // one-way key the reporter tables store.
  const resolveReporterTokenHash = resolveReporterAuth;

  // GET /v1/reporter/reports, GET /v1/reporter/reports/:id, mark-read and
  // /v1/reporter/updates live in reporter-inbox.ts (Plan 018 §2.2–2.3).
  registerReporterInboxRoutes(app, resolveReporterTokenHash);
  // Email opt-in / unsubscribe and reporter Web Push (Plan 018 §4.1).
  registerReporterPrefsRoutes(app, resolveReporterTokenHash);

  app.get('/v1/reporter/reports/:id/comments', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const idParam = parseUuidParam(c);
    if (!idParam.ok) return idParam.error;
    const reportId = idParam.value;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok)
      return c.json(
        { ok: false, error: { code: auth.code, message: auth.message } },
        auth.status as 400 | 401,
      );

    const db = getServiceClient();
    const { report, error: reportError } = await ownReport<OwnedRow & { environment: unknown }>(db, await reporterCaller(db, c, projectId, auth.tokenHash), projectId, reportId, 'environment');
    if (reportError) return dbError(c, reportError);
    if (!report) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    const threadKey = report.reporter_token_hash ?? '';

    const { data: comments, error } = await db
      .from('report_comments')
      .select('id, author_kind, author_name, body, visible_to_reporter, feedback_signal, created_at')
      .eq('report_id', reportId)
      .or(`visible_to_reporter.eq.true${TOKEN_HASH_RE.test(threadKey) ? `,reporter_token_hash.eq.${threadKey}` : ''}`)
      .order('created_at', { ascending: true });
    if (error) return dbError(c, error);
    const shown = (comments ?? []).map((row) => ({ ...row, body: commentWords(row.body, report.environment) }));
    return c.json({ ok: true, data: { comments: shown } });
  });

  app.post('/v1/reporter/reports/:id/reply', apiKeyAuth, limitBody('sdk'), async (c) => {
    const projectId = c.get('projectId') as string;
    const idParam = parseUuidParam(c);
    if (!idParam.ok) return idParam.error;
    const reportId = idParam.value;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok)
      return c.json(
        { ok: false, error: { code: auth.code, message: auth.message } },
        auth.status as 400 | 401,
      );

    const body = await c.req.json().catch(() => ({}));
    const text = typeof body.body === 'string' ? body.body.trim() : '';
    // Loop-closure (deferred-4): the reporter SDK widget can attach a
    // structured chip via `feedback_signal`. Either field can be present
    // on its own — a chip-only reaction with no text is a valid 1-click
    // signal ("confirms"); a text-only reply is the legacy path. The DB
    // CHECK constraint enforces the enum; we additionally validate it
    // here so the API rejects obvious garbage with a 400 instead of
    // bouncing through Postgres for the error message.
    const FEEDBACK_SIGNALS = new Set([
      'confirms',
      'wrong_target',
      'agent_fixed_wrong_thing',
      'already_fixed',
      'noise',
      'not_fixed',
    ]);
    const rawSignal = typeof body.feedback_signal === 'string' ? body.feedback_signal : null;
    if (rawSignal && !FEEDBACK_SIGNALS.has(rawSignal)) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'INVALID_FEEDBACK_SIGNAL',
            message: `feedback_signal must be one of: ${[...FEEDBACK_SIGNALS].join(', ')}`,
          },
        },
        400,
      );
    }
    if (!text && !rawSignal) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'EMPTY_REPLY',
            message: 'Reply must include a body, a feedback_signal chip, or both.',
          },
        },
        400,
      );
    }
    if (text.length > REPORTER_REPLY_MAX_CHARS) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'REPLY_TOO_LONG',
            message: `Reply must be at most ${REPORTER_REPLY_MAX_CHARS} characters.`,
          },
        },
        400,
      );
    }

    const db = getServiceClient();
    // 10 replies per hour per reporter per project. Fails closed (429) on an
    // unexpected limiter error — see reporter-reply-signals.ts.
    const slot = await claimReporterReplySlot(db, projectId, auth.tokenHash);
    if (!slot.ok) {
      c.header('Retry-After', String(slot.retryAfterSeconds));
      return c.json(
        {
          ok: false,
          error: {
            code: 'RATE_LIMITED',
            message:
              slot.reason === 'limit'
                ? 'Too many replies on this report thread — try again later.'
                : 'Replies are briefly unavailable — try again in a moment.',
          },
        },
        429,
      );
    }

    const { report, error: reportError } = await ownReport<OwnedRow & { status: string; verified_at: string | null; custom_metadata: unknown; environment: unknown }>(
      db, await reporterCaller(db, c, projectId, auth.tokenHash), projectId, reportId, 'status, verified_at, custom_metadata, environment',
    );
    if (reportError) return dbError(c, reportError);
    if (!report?.reporter_token_hash) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    // The thread belongs to the report's own token, which is not this device's after a sign-out or on a new phone.
    const threadKey = report.reporter_token_hash;

    let feedbackOutcome: Record<string, unknown> | null = null;
    if (rawSignal) {
      const { data: outcome, error: rpcErr } = await db.rpc('mushi_apply_reporter_feedback', {
        p_report_id: reportId,
        p_signal: rawSignal,
        p_reporter_token_hash: threadKey,
        // `p_note` can seed a reopened child report's description. Cap it so a
        // huge reply body can't create an oversized report through this public
        // route (the comment body is capped separately at 10k below).
        p_note: text ? text.slice(0, REPORTER_NOTE_MAX) : null,
      });
      if (rpcErr) {
        log.warn('reporter_feedback_rpc_failed', { reportId, error: errorForLog(rpcErr) });
      } else if (outcome && typeof outcome === 'object') {
        feedbackOutcome = outcome as Record<string, unknown>;
        const code = typeof feedbackOutcome.code === 'string' ? feedbackOutcome.code : '';
        // An acceptance check or a quiet signal already moved it to verified (ADR 0139), so the RPC
        // answers ALREADY_APPLIED. The reporter's own "it works" still counts: stamp verified_at once
        // and thank them, as for a fixed report.
        const confirmsAutoVerified = code === 'ALREADY_APPLIED' && rawSignal === 'confirms' && awaitsReporterConfirmation(report);
        let stamped = false;
        if (confirmsAutoVerified) {
          const { data: moved, error: stampErr } = await db
            .from('reports')
            .update({ verified_at: new Date().toISOString(), updated_at: new Date().toISOString() })
            .eq('id', reportId)
            .eq('status', 'verified')
            .is('verified_at', null)
            .select('id');
          if (stampErr) log.warn('reporter_confirm_stamp_failed', { reportId, error: errorForLog(stampErr) });
          stamped = !stampErr && Array.isArray(moved) && moved.length > 0;
          if (stamped) feedbackOutcome = { ...feedbackOutcome, code: 'VERIFIED' };
        }
        if (code === 'VERIFIED' || stamped) {
          await createNotification(db, projectId, reportId, threadKey, 'verified', {
            message: buildNotificationMessage('verified', {}),
            reportId,
            byReporter: true,
          });
        } else if (code === 'REOPENED') {
          const childId = typeof feedbackOutcome.child_report_id === 'string'
            ? feedbackOutcome.child_report_id
            : reportId;
          await linkReopened(db, childId, report.end_user_id);
          await withdrawClosedNotices(db, reportId);
          await createNotification(db, projectId, childId, threadKey, 'reopened', {
            message: buildNotificationMessage('reopened', {}),
            reportId: childId,
            byReporter: true,
          });
        }
      }
    }

    const { data: comment, error } = await db
      .from('report_comments')
      .insert({
        report_id: reportId,
        project_id: projectId,
        author_kind: 'reporter',
        reporter_token_hash: threadKey,
        author_name: 'Reporter',
        // A one-press answer is stored as its code; commentWords gives each reader words.
        body: text || (rawSignal ? `[${rawSignal}]` : ''),
        visible_to_reporter: true,
        feedback_signal: rawSignal,
      })
      .select(
        'id, author_kind, author_name, body, visible_to_reporter, feedback_signal, created_at',
      )
      .single();
    if (error) return dbError(c, error);

    // The reporter answered: tell the people who can act on it (plugin event,
    // Slack thread, console push) and reopen a "couldn't reproduce" close.
    // The trigger already cleared awaiting_reporter_at.
    runInBackground(
      announceReporterReply(db, {
        projectId,
        reportId,
        commentId: (comment as { id: number }).id,
        body: commentWords((comment as { body: string }).body),
      }),
      'reporter_reply_signals',
    );

    const shown = { ...comment, body: commentWords((comment as { body: string }).body, report.environment) };
    return c.json({ ok: true, data: { comment: shown, feedback: feedbackOutcome } }, 201);
  });

  app.post('/v1/reporter/reports/:id/reopen', apiKeyAuth, limitBody('sdk'), async (c) => {
    const projectId = c.get('projectId') as string;
    const idParam = parseUuidParam(c);
    if (!idParam.ok) return idParam.error;
    const reportId = idParam.value;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok) {
      return c.json(
        { ok: false, error: { code: auth.code, message: auth.message } },
        auth.status as 400 | 401,
      );
    }

    const body = await c.req.json().catch(() => ({}));
    // Cap the note: it can become the reopened child report's description, so
    // an unbounded body would let this public route create oversized reports.
    const note = (typeof body.note === 'string' ? body.note.trim() : '').slice(0, REPORTER_NOTE_MAX);

    const db = getServiceClient();
    const { report, error: reportError } = await ownReport(db, await reporterCaller(db, c, projectId, auth.tokenHash), projectId, reportId);
    if (reportError) return dbError(c, reportError);
    if (!report?.reporter_token_hash) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found' } }, 404);
    }

    const { data: outcome, error: rpcErr } = await db.rpc('mushi_apply_reporter_feedback', {
      p_report_id: reportId,
      p_signal: 'not_fixed',
      p_reporter_token_hash: report.reporter_token_hash,
      p_note: note || 'Reporter reopened this report',
    });
    if (rpcErr) return dbError(c, rpcErr);

    const parsed = (outcome ?? {}) as Record<string, unknown>;
    const code = typeof parsed.code === 'string' ? parsed.code : '';

    // The RPC only spawns/links a reopen when the report is in a terminal
    // (fixed/resolved/verified) state. Any other code (e.g. SIGNAL_RECORDED)
    // means nothing was reopened — surface a 409 instead of silently claiming
    // success and firing a misleading "reopened" notification.
    if (code !== 'REOPENED' && code !== 'ALREADY_APPLIED') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'NOT_REOPENABLE',
            message: 'This report is not in a state that can be reopened.',
          },
        },
        409,
      );
    }

    const childId = typeof parsed.child_report_id === 'string' ? parsed.child_report_id : reportId;
    // Notify only on a fresh reopen. ALREADY_APPLIED means the child already
    // exists and was notified on the first reopen; createNotification is
    // idempotent per (report, type, channel), but gating avoids the redundant
    // write entirely.
    if (code === 'REOPENED') {
      await linkReopened(db, childId, report.end_user_id);
      await withdrawClosedNotices(db, reportId);
      await createNotification(db, projectId, childId, report.reporter_token_hash, 'reopened', {
        message: buildNotificationMessage('reopened', {}),
        reportId: childId,
        byReporter: true,
      });
    }

    return c.json({ ok: true, data: { outcome: parsed } }, 201);
  });

  app.get('/v1/notifications', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok)
      return c.json(
        { ok: false, error: { code: auth.code, message: auth.message } },
        auth.status as 400 | 401,
      );

    const sinceParam = c.req.query('since');
    const since =
      sinceParam && !Number.isNaN(Date.parse(sinceParam))
        ? new Date(sinceParam).toISOString()
        : null;
    const includeRead = c.req.query('includeRead') === '1';
    const limit = Math.min(Math.max(Number(c.req.query('limit') ?? '20'), 1), 100);

    const db = getServiceClient();
    const { rows: notifications, error } = await ownNotifications<ReporterNotificationRow & OwnNotification>(
      db,
      await reporterCaller(db, c, projectId, auth.tokenHash),
      projectId,
      'id, report_id, notification_type, payload, read_at, created_at, body_override',
      { includeRead, since, limit },
    );
    if (error) {
      return dbError(c, error);
    }

    c.header('Cache-Control', 'no-store');
    return c.json({
      ok: true,
      data: {
        // Payload text is re-rendered from templates on every read, so rows
        // written before Plan 018 ("classified as bug/high") never reach a
        // reporter, and category / severity are dropped.
        notifications: notifications.map((n) => ({
          id: n.id,
          // A followed report is named by the reporter's own id, never the other reporter's.
          report_id: n.ownId,
          notification_type: n.notification_type === 'classified' ? 'reviewing' : n.notification_type,
          payload: { ...reporterSafePayload(n), reportId: n.ownId },
          read_at: n.read_at ?? null,
          created_at: n.created_at,
        })),
        server_time: new Date().toISOString(),
      },
    });
  });

  // ── GitHub App installation OAuth callback (public — GitHub redirects here) ─
  // After a user clicks "Install" on the GitHub App, GitHub redirects to this
  // URL with ?installation_id=<id>&setup_action=install&state=<projectId>.
  // We store the installation ID on the repo and enable codebase indexing,
  // then redirect back to the console integrations page.
  app.get('/v1/webhooks/github/app-installation', async (c) => {
    const installationId = Number(c.req.query('installation_id'))
    const setupAction = c.req.query('setup_action') // 'install' | 'update' | 'request'
    const stateRaw = c.req.query('state') ?? ''
    const adminBase = Deno.env.get('ADMIN_BASE_URL')?.replace(/\/$/, '') ?? ''

    // Org installs that need admin approval come back as setup_action=request
    // with no installation_id — that's a pending request, not an error. GitHub
    // fires the callback again with setup_action=install once approved.
    if (setupAction === 'request') {
      log.info('installation requested, awaiting org admin approval', {
        scope: 'github-app-callback',
        projectId: stateRaw.trim() || null,
      })
      return c.redirect(`${adminBase}/integrations/config?github_pending_approval=1`, 302)
    }

    if (!installationId || !Number.isFinite(installationId) || installationId <= 0) {
      return c.redirect(`${adminBase}/integrations/config?github_error=missing_installation_id`, 302)
    }

    // A bare project id as state: old install links and hand-made URLs (the console no longer builds them)
    const projectId = stateRaw.trim()
    if (!projectId || projectId.length < 10) {
      // No project context — log the installation and redirect to the dashboard root
      log.info('installation received without project context', {
        scope: 'github-app-callback',
        installationId,
        setupAction,
      })
      return c.redirect(`${adminBase}/?github_installed=1`, 302)
    }

    // A state minted by "Connect GitHub" (api/routes/github-connect.ts) goes
    // on to GitHub's authorize page, which proves who installed: the
    // installation id here is never trusted on its own. `x` marks it as back
    // from install, so an empty installation list ends there, not in a loop.
    const connectCfg = readGithubAppConfig((name) => Deno.env.get(name))
    if (connectCfg.ok) {
      const opened = await openConnectState(connectCfg.config.secret, stateRaw, Math.floor(Date.now() / 1000))
      if (opened.ok) {
        const back = await signConnectState(connectCfg.config.secret, { ...opened.state, x: 1 })
        return c.redirect(authorizeUrl(connectCfg.config, back), 302)
      }
      if (opened.reason === 'expired') {
        return c.redirect(`${adminBase}/onboarding?github_error=state_expired`, 302)
      }
    }
    // Neither the installation id nor the state is authenticated here, so the
    // binding is refused unless this is a single-tenant install that opted in
    // (see _shared/github-install-trust.ts).
    if (!unverifiedGithubInstallsAllowed()) {
      log.warn('refused unverified GitHub App installation binding', {
        scope: 'github-app-callback',
        installationId,
        setupAction,
      })
      return c.redirect(`${adminBase}/integrations/config?github_error=install_unverified`, 302)
    }

    const db = getServiceClient()

    // Find the primary repo for this project and link the installation ID
    const { data: primaryRepo, error: repoLookupError } = await db
      .from('project_repos')
      .select('id, github_app_installation_id, repo_url')
      .eq('project_id', projectId)
      .eq('is_primary', true)
      .limit(1)
      .maybeSingle()

    if (repoLookupError) {
      log.error('primary repo lookup failed', {
        scope: 'github-app-callback',
        installationId,
        projectId,
        err: errorForLog(repoLookupError),
      })
      return c.redirect(`${adminBase}/integrations/config?github_error=link_failed`, 302)
    }

    if (primaryRepo) {
      const { error: linkError } = await db.from('project_repos').update({
        github_app_installation_id: installationId,
        indexing_enabled: true,
      }).eq('id', primaryRepo.id)
      if (linkError) {
        log.error('installation link failed', {
          scope: 'github-app-callback',
          installationId,
          repoId: primaryRepo.id,
          projectId,
          err: errorForLog(linkError),
        })
        return c.redirect(`${adminBase}/integrations/config?github_error=link_failed`, 302)
      }
      log.info('linked installation to repo', {
        scope: 'github-app-callback',
        installationId,
        repoId: primaryRepo.id,
        projectId,
      })
    } else {
      // No primary repo yet — store on project_settings; the codebase/enable
      // route promotes it onto the repo row when the user registers one.
      const { error: pendingError } = await db.from('project_settings').upsert({
        project_id: projectId,
        github_app_installation_id_pending: installationId,
      } as Record<string, unknown>, { onConflict: 'project_id' })
      if (pendingError) {
        log.error('pending installation store failed', {
          scope: 'github-app-callback',
          installationId,
          projectId,
          err: errorForLog(pendingError),
        })
        return c.redirect(`${adminBase}/integrations/config?github_error=link_failed`, 302)
      }
      log.info('no primary repo — stored pending installation', {
        scope: 'github-app-callback',
        installationId,
        projectId,
      })
    }

    // Auto-register the webhook on the repo using the installation token
    // (best-effort; skip if GitHub App credentials are not available server-side).
    // GITHUB_APP_PRIVATE_KEY is the canonical name (see _shared/github.ts);
    // GITHUB_APP_PRIVATE_KEY_PEM is accepted for envs configured before the rename.
    const appId = Deno.env.get('GITHUB_APP_ID')
    const privateKeyPem = Deno.env.get('GITHUB_APP_PRIVATE_KEY') ?? Deno.env.get('GITHUB_APP_PRIVATE_KEY_PEM')
    if (appId && privateKeyPem && primaryRepo?.repo_url) {
      void autoRegisterWebhook({ appId, privateKeyPem, installationId, repoUrl: primaryRepo.repo_url, adminBase })
        .catch((err: unknown) => log.warn('webhook auto-register failed (non-fatal)', {
          scope: 'github-app-callback',
          err: errorForLog(err),
        }))
    }

    return c.redirect(`${adminBase}/integrations/config?github_connected=1&installation_id=${installationId}`, 302)
  })

  app.post('/v1/notifications/:id/read', apiKeyAuth, async (c) => {
    const idParam = parseUuidParam(c);
    if (!idParam.ok) return idParam.error;
    const notifId = idParam.value;
    const projectId = c.get('projectId') as string;
    const auth = await resolveReporterTokenHash(c, projectId);
    if (!auth.ok)
      return c.json(
        { ok: false, error: { code: auth.code, message: auth.message } },
        auth.status as 400 | 401,
      );

    const db = getServiceClient();
    const unread = await ownNotifications(db, await reporterCaller(db, c, projectId, auth.tokenHash), projectId, 'id, report_id, created_at');
    if (unread.error) return dbError(c, unread.error);
    if (unread.rows.some((n) => String(n.id) === notifId)) {
      const { error } = await db.from('reporter_notifications').update({ read_at: new Date().toISOString() }).eq('id', notifId);
      if (error) return dbError(c, error);
    }
    return c.json({ ok: true });
  });

  registerReporterFeatureBoardRoutes(app, resolveReporterTokenHash);

  // ══════════════════════════════════════════════════════════════════════════
  // POST /v1/ingest/spans — OTel trace-context span ingest (Phase 4)
  //
  // Called by the mushi Node SDK middleware to store backend spans keyed by
  // the W3C trace_id propagated from the web SDK.  The admin console uses
  // these to correlate a bug-report's failed network entry ("500 from /api/foo")
  // with the backend span that handled that request.
  //
  // Auth: SDK API key (same key as POST /v1/reports).
  // Rate: hard-capped at 500 spans/minute per project; individual span objects
  //       must not exceed 8 KB.
  // PII: span_json is scrubbed of known PII fields before storage.
  // ══════════════════════════════════════════════════════════════════════════

  app.post('/v1/ingest/spans', apiKeyAuth, limitBody('ci'), async (c) => {
    const projectId = c.get('projectId') as string;
    const db = getServiceClient();

    // Burst cap: 500 spans/minute per project. supabase-js returns RPC
    // failures in { error } (it does not throw) — same classifier as
    // POST /v1/reports: breach → 429, missing function → fail-open during
    // the migration window, anything else → fail closed.
    {
      const { error: rateErr } = await db.rpc('report_ingest_rate_limit_claim', {
        p_project_id: projectId,
        p_max_per_minute: 500,
      });
      const rateOutcome = classifyIngestRateLimitError(rateErr);
      if (rateOutcome === 'breach') {
        c.header('Retry-After', '60');
        return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Span ingest rate limit exceeded.' } }, 429);
      }
      if (rateOutcome === 'fail-open') {
        log.warn('report_ingest_rate_limit_claim missing (fail-open, migration window)', { err: errorForLog(rateErr) });
      } else if (rateOutcome === 'fail-closed') {
        log.error('span ingest rate limit claim failed — failing closed', { err: errorForLog(rateErr) });
        c.header('Retry-After', '30');
        return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Span ingest temporarily unavailable. Retry shortly.' } }, 429);
      }
    }

    let body: Record<string, unknown>;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'Body must be valid JSON' } }, 400);
    }

    const spans = Array.isArray(body.spans) ? body.spans : [body];
    if (!spans.length || spans.length > 100) {
      return c.json({ ok: false, error: { code: 'INVALID_PAYLOAD', message: 'spans must be an array of 1–100 entries' } }, 400);
    }

    // Scrub common PII fields before storing.
    const PII_KEYS = ['password', 'token', 'authorization', 'cookie', 'email', 'phone', 'ssn'];
    function scrubSpan(span: Record<string, unknown>): Record<string, unknown> {
      const out = { ...span };
      if (out.attributes && typeof out.attributes === 'object') {
        const attrs = { ...(out.attributes as Record<string, unknown>) };
        for (const key of Object.keys(attrs)) {
          if (PII_KEYS.some((p) => key.toLowerCase().includes(p))) {
            attrs[key] = '[redacted]';
          }
        }
        out.attributes = attrs;
      }
      return out;
    }

    let inserted = 0;
    const MAX_SPAN_BYTES = 8 * 1024;
    for (const raw of spans) {
      const span = scrubSpan(raw as Record<string, unknown>);
      const spanBytes = new TextEncoder().encode(JSON.stringify(span)).length;
      if (spanBytes > MAX_SPAN_BYTES) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'SPAN_TOO_LARGE',
              message: `Each span must be ≤ ${MAX_SPAN_BYTES} bytes (got ${spanBytes}).`,
            },
          },
          413,
        );
      }
      const traceId = typeof span.traceId === 'string' ? span.traceId : null;
      if (!traceId || !/^[0-9a-f]{32}$/i.test(traceId)) continue;

      const sessionId = typeof span.sessionId === 'string' ? span.sessionId : null;
      const { error } = await db.from('backend_spans').insert({
        project_id: projectId,
        trace_id: traceId.toLowerCase(),
        session_id: sessionId,
        span_json: span,
      });
      if (!error) inserted++;
    }

    return c.json({ ok: true, data: { inserted, total: spans.length } }, 201);
  });

  // ── POST /v1/ingest/metrics — Code-health CI ingest ───────────────────────
  //
  // Called from host-app CI pipelines (e.g. yen-yen bundle-budget.yml) to push
  // bundle-size time-series data and god-file / bundle-regression findings.
  //
  // Auth: API key (same as all other SDK ingest endpoints).
  // Rate: 60 calls/minute per project — generous for CI but prevents abuse.
  // Storage:
  //   • metrics[] → metric_series rows (project_id, metric_name, dimension, value, ts)
  //   • findings[] → one gate_runs row (gate='code_health') + gate_findings rows
  //
  // The endpoint is intentionally append-only: each CI push creates a new
  // gate_run row. The admin console's /code-health page shows the latest run.
  app.post('/v1/ingest/metrics', apiKeyAuth, requireCiIngestKey(getServiceClient), limitBody('ci'), async (c) => {
    const projectId = c.get('projectId') as string;
    const db = getServiceClient();

    // Burst cap: 60 calls/minute per project.
    // supabase-js returns { data, error } and does NOT throw on PostgREST errors
    // unless .throwOnError() is used — so we check { error } directly via the
    // same classifier as POST /v1/reports (breach → 429, missing function →
    // fail-open during migration, anything else → fail closed).
    const { error: rateErr } = await db.rpc('report_ingest_rate_limit_claim', {
      p_project_id: projectId,
      p_max_per_minute: 60,
    });
    const rateOutcome = classifyIngestRateLimitError(rateErr);
    if (rateOutcome === 'breach') {
      c.header('Retry-After', '60');
      return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Metric ingest rate limit exceeded. Retry in 60 seconds.' } }, 429);
    }
    if (rateOutcome === 'fail-open') {
      log.warn('report_ingest_rate_limit_claim missing (fail-open, migration window)', { err: errorForLog(rateErr) });
    } else if (rateOutcome === 'fail-closed') {
      log.error('metric ingest rate limit claim failed — failing closed', { err: errorForLog(rateErr) });
      c.header('Retry-After', '30');
      return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Metric ingest temporarily unavailable. Retry shortly.' } }, 429);
    }

    let rawBody: unknown;
    try {
      rawBody = await c.req.json();
    } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'Body must be valid JSON' } }, 400);
    }

    // Runtime Zod validation (imported lazily to keep module parse time down).
    const { codeHealthIngestSchema } = await import('../../_shared/schemas.ts');
    const parsed = codeHealthIngestSchema.safeParse(rawBody);
    if (!parsed.success) {
      const first = parsed.error.issues[0];
      return c.json({
        ok: false,
        error: {
          code: 'INVALID_PAYLOAD',
          message: first ? `${first.path.join('.')}: ${first.message}` : 'Invalid payload',
        },
      }, 400);
    }

    const { metrics = [], findings = [] } = parsed.data;
    const now = new Date().toISOString();

    // ── 1. Insert metric_series rows ─────────────────────────────────────────
    let metricsInserted = 0;
    if (metrics.length > 0) {
      const rows = metrics.map((m) => ({
        project_id: projectId,
        metric_name: m.metric_name,
        dimension: m.dimension ?? null,
        value: m.value,
        ts: m.ts ?? now,
      }));
      const { error: metricErr } = await db.from('metric_series').insert(rows);
      if (metricErr) {
        log.warn('metric_series insert error (non-fatal)', { err: errorForLog(metricErr) });
      } else {
        metricsInserted = rows.length;
      }
    }

    // ── 2. Insert gate_run + gate_findings ────────────────────────────────────
    let findingsInserted = 0;
    let gateRunId: string | null = null;

    if (findings.length > 0) {
      // Derive gate_run status from the worst severity present.
      const hasError = findings.some((f) => f.severity === 'error');
      const hasWarn = findings.some((f) => f.severity === 'warn');
      const gateStatus = hasError ? 'fail' : hasWarn ? 'warn' : 'pass';

      const { data: runRow, error: runErr } = await db
        .from('gate_runs')
        .insert({
          project_id: projectId,
          gate: 'code_health',
          status: gateStatus,
          started_at: now,
          completed_at: now,
          findings_count: findings.length,
          triggered_by: 'ci_push',
        })
        .select('id')
        .single();

      if (runErr || !runRow) {
        log.warn('gate_runs insert error (non-fatal)', { err: errorForLog(runErr) });
      } else {
        gateRunId = runRow.id as string;

        const findingRows = findings.map((f) => ({
          gate_run_id: gateRunId,
          project_id: projectId,
          rule_id: f.rule_id,
          severity: f.severity,
          file_path: f.file_path ?? null,
          line: f.line ?? null,
          message: f.message,
          suggested_fix: f.suggested_fix ?? null,
        }));

        const { error: findErr } = await db.from('gate_findings').insert(findingRows);
        if (findErr) {
          log.warn('gate_findings insert error (non-fatal)', { err: errorForLog(findErr) });
        } else {
          findingsInserted = findingRows.length;
        }
      }
    }

    return c.json({
      ok: true,
      data: { metrics_inserted: metricsInserted, findings_inserted: findingsInserted, gate_run_id: gateRunId },
    }, 201);
  });

  // ══════════════════════════════════════════════════════════════════════════
  // Source-map records: which map files a release has. Nothing resolves a stack
  // with them (docs/BACKLOG.md BL-296).
  //
  // GET  /v1/sourcemaps?sha256=<hex>&release=<str>
  //   Idempotency probe: returns { exists: true|false } so the CLI can skip
  //   files already recorded for this release.
  //
  // POST /v1/sourcemaps  (multipart/form-data)
  //   Fields: filename (string), release (string), size_bytes? (whole number),
  //           file? (Blob; only its size is read, and wins over size_bytes),
  //           sha256 (string), debug_id? (string — UUID injected via --inject)
  //   Records name, hash, size and Debug ID; the file's content is not kept.
  // ══════════════════════════════════════════════════════════════════════════

  app.get('/v1/sourcemaps', apiKeyAuth, requireCiIngestKey(getServiceClient), async (c) => {
    const projectId = c.get('projectId') as string;
    const sha256 = c.req.query('sha256') ?? '';
    const release = c.req.query('release') ?? '';
    if (!sha256 || !release) {
      return c.json({ ok: false, error: { code: 'MISSING_PARAMS', message: 'sha256 and release are required' } }, 400);
    }
    const db = getServiceClient();
    const { data, error } = await db
      .from('sourcemaps')
      .select('id')
      .eq('project_id', projectId)
      .eq('release', release)
      .eq('sha256', sha256)
      .maybeSingle();
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { exists: data !== null } });
  });

  app.post('/v1/sourcemaps', apiKeyAuth, requireCiIngestKey(getServiceClient), async (c) => {
    const projectId = c.get('projectId') as string;
    const db = getServiceClient();

    // Per-(project, IP) upload rate limit. This route has no ingest quota — a
    // leaked CLI key can otherwise write `sourcemaps` rows in an unbounded
    // loop — and the claim runs BEFORE formData() so a hostile caller can't
    // make us buffer the multipart body first.
    //
    // The cap is deliberately generous: `mushi sourcemaps upload` POSTs one
    // file at a time, sequentially, for every .map in a build (a large app
    // ships hundreds), does NOT retry a 429, and exits non-zero if a single
    // file fails — so a tight cap would break real releases rather than harden
    // them. 300 per 10 minutes clears a full release upload while still
    // bounding a runaway loop. Raise this before lowering it.
    const sourcemapBucketKey = `${projectId}:${extractClientIp(c)}`;
    const sourcemapRateMiss = await claimIpRateLimit(db, sourcemapBucketKey, 'sourcemap_upload', 300, '10 minutes');
    if (sourcemapRateMiss) {
      c.header('Retry-After', String(sourcemapRateMiss.retryAfterSeconds));
      return c.json(
        { ok: false, error: { code: 'RATE_LIMITED', message: 'Source-map upload rate limit exceeded. Retry shortly.' } },
        429,
      );
    }

    const sized = await withinBodyLimit(c.req.raw, 'sourcemap');
    if (!sized) return c.json({ ok: false, error: bodyTooLargeError('sourcemap') }, 413);
    let form: FormData;
    try {
      form = await sized.formData();
    } catch {
      return c.json({ ok: false, error: { code: 'INVALID_FORM', message: 'Expected multipart/form-data body' } }, 400);
    }
    const filename = form.get('filename');
    const release = form.get('release');
    const sha256 = form.get('sha256');
    const debugId = form.get('debug_id');
    const file = form.get('file');
    if (typeof filename !== 'string' || typeof release !== 'string' || typeof sha256 !== 'string') {
      return c.json({ ok: false, error: { code: 'MISSING_FIELDS', message: 'filename, release, and sha256 are required' } }, 400);
    }
    const statedSize = form.get('size_bytes');
    if (statedSize !== null && !(typeof statedSize === 'string' && /^\d{1,15}$/.test(statedSize))) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'size_bytes must be a whole number of bytes' } }, 400);
    }
    const sizeBytes = file instanceof File ? file.size : statedSize === null ? null : Number(statedSize);
    const { error } = await db.from('sourcemaps').upsert(
      {
        project_id: projectId,
        release,
        filename,
        sha256,
        debug_id: typeof debugId === 'string' && debugId.length > 0 ? debugId : null,
        size_bytes: sizeBytes,
      },
      { onConflict: 'project_id,release,sha256', ignoreDuplicates: true },
    );
    if (error) return dbError(c, error);
    return c.json({ ok: true }, 201);
  });
}

// ── GitHub App: auto-register repo webhook via installation token ────────────
// Called best-effort after the app-installation OAuth callback. Fetches a
// short-lived installation access token (JWT → token exchange) and uses it to
// create a webhook on the repository so check-run events flow back without
// requiring the user to manually add the webhook in GitHub settings.
async function autoRegisterWebhook(opts: {
  appId: string
  privateKeyPem: string
  installationId: number
  repoUrl: string
  adminBase: string
}): Promise<void> {
  // Parse owner/repo from the URL
  const match = opts.repoUrl.match(/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?$/)
  if (!match) throw new Error(`Unrecognisable repo URL: ${opts.repoUrl}`)
  const [, owner, repo] = match

  // Create a GitHub App JWT (RS256, 10-minute validity)
  const jwt = await createGitHubAppJwt(opts.appId, opts.privateKeyPem)

  // Exchange for an installation token
  const tokenRes = await fetch(
    `https://api.github.com/app/installations/${opts.installationId}/access_tokens`,
    { method: 'POST', headers: { Authorization: `Bearer ${jwt}`, Accept: 'application/vnd.github+json' } },
  )
  if (!tokenRes.ok) throw new Error(`Installation token exchange failed: ${tokenRes.status}`)
  const { token } = await tokenRes.json() as { token: string }

  // Create the webhook (idempotent — GitHub returns 422 if already exists; we ignore it)
  const hookUrl = `${opts.adminBase}/api/v1/webhooks/github`
  const hookRes = await fetch(`https://api.github.com/repos/${owner}/${repo}/hooks`, {
    method: 'POST',
    headers: { Authorization: `token ${token}`, Accept: 'application/vnd.github+json', 'Content-Type': 'application/json' },
    body: JSON.stringify({
      name: 'web',
      active: true,
      events: ['check_run', 'check_suite', 'push'],
      config: { url: hookUrl, content_type: 'json', insecure_ssl: '0' },
    }),
  })
  if (hookRes.status === 422) {
    log.info('webhook already exists on repo', { scope: 'autoRegisterWebhook', owner, repo })
    return
  }
  if (!hookRes.ok) throw new Error(`Create webhook failed: ${hookRes.status}`)
  log.info('webhook registered', { scope: 'autoRegisterWebhook', owner, repo, hookUrl })
}

async function createGitHubAppJwt(appId: string, pemKey: string): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'RS256', typ: 'JWT' }
  const payload = { iat: now - 60, exp: now + 600, iss: appId }

  const encode = (obj: unknown) =>
    btoa(JSON.stringify(obj)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

  const signingInput = `${encode(header)}.${encode(payload)}`

  // Import the PEM private key
  const pemBody = pemKey.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '')
  const keyBytes = Uint8Array.from(atob(pemBody), (c) => c.charCodeAt(0))
  const key = await crypto.subtle.importKey(
    'pkcs8', keyBytes,
    { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
    false, ['sign'],
  )
  const sig = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(signingInput))
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return `${signingInput}.${sigB64}`
}
