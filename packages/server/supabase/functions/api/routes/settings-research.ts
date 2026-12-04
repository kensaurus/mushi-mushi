import { isNotificationWebhookField, validateNotificationWebhookUrl } from '../../_shared/notification-webhook-url.ts';
import type { Context, Hono } from 'npm:hono@4';
import { isSpendLimitField, SPEND_LIMIT_FIELDS, validateSpendLimit } from '../../_shared/autofix-budget.ts';
import type { Variables } from '../types.ts';
import { denyViewerWrite } from '../viewer-gate.ts';
import { requireOrgRole } from '../../_shared/org-role.ts';

import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { jwtAuth, adminOrApiKey, apiKeyAuth } from '../../_shared/auth.ts';
import { requireFeature } from '../../_shared/entitlements.ts';
import { logAudit } from '../../_shared/audit.ts';
import { requireAudit, auditableSettingChanges } from '../../_shared/audit-required.ts';
import { invalidateSetupGapsForKey, type KeyOwner as SetupGapKeyOwner } from '../../_shared/setup-gap-invalidate.ts';
import { brandFooterDefaultForProject } from '../../_shared/brand-footer.ts';
import {
  dbError,
  resolveOwnedProject,
  ownedProjectIds,
  callerProjectIds,
  requireProjectAdmin,
  callerCanAccessProject,
} from '../shared.ts';
import {
  isSecretSettingsColumn,
  maskSettingsRow,
  planSecretSettingWrite,
  SECRET_MASK,
  storeSettingsSecret,
} from '../../_shared/settings-secrets.ts';
import {
  canManageProjectSdkConfig,
  coerceSdkConfigUpdate,
  normalizeSdkConfig,
  type SdkConfigRow,
} from '../helpers.ts';
import {
  isMissingAccentColumn,
  SDK_CONFIG_CONSOLE_SELECT,
  sdkConfigUpdateErrors,
  withoutAccentColumn,
} from '../../_shared/sdk-config.ts';
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts';
import { validateFixBranchTemplate } from '../../_shared/github-pr.ts';
import { parseSupabaseProjectRefSetting } from '../../_shared/supabase-project-ref.ts';
import { parseSiteAddressSetting } from '../../_shared/site-address.ts';
import { assertSafeOutboundUrl } from '../../_shared/inventory-guards.ts';
import { parseSentryDsnSetting, sentrySelfHostedHosts } from '../../_shared/sentry-dsn.ts';
import { prepareByokSecret } from '../../_shared/byok-key-rules.ts';
import { parseByokExpiry } from '../../_shared/byok-expiry.ts';
import { loadCursorReach, reachSummary, refreshCursorReach } from '../../_shared/cursor-repo-reach.ts';
import { storedUsage } from '../../_shared/cursor-usage.ts';
import {
  canManageSharedKeys,
  keyOwnerFilter,
  keyOwnerForProject,
  mayMoveUniversalKey,
  ownKeysFirst,
  ownerUserColumnReady,
  rowScope,
  withOwnerUserColumn,
  universalKeyApplies,
  type KeyOwner,
  type KeyScope,
} from '../../_shared/byok-scope.ts';

/**
 * The rows this project uses: its own keys, its organization's (ADR 0023)
 * and the universal keys of its organization's owners (ADR 0031).
 */
function appKeyOwner(
  db: ReturnType<typeof getServiceClient>,
  project: { id: string; organization_id?: string | null },
): Promise<KeyOwner> {
  return keyOwnerForProject(db, project);
}

/**
 * The rows a caller may see and manage from this project: the app's rows,
 * plus the console user's own universal keys, so they can manage a universal
 * key from any app even where it does not serve that app. API keys (CLI, MCP)
 * see only the app's rows.
 */
async function manageKeyOwner(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  project: { id: string; organization_id?: string | null },
): Promise<KeyOwner> {
  const owner = await keyOwnerForProject(db, project);
  const userId = c.get('authMethod') === 'jwt' ? (c.get('userId') as string | undefined) : undefined;
  // Before migration 20261021051628 the filter must not name owner_user_id.
  if (userId && (await ownerUserColumnReady(db)) && !(owner.universalUserIds ?? []).includes(userId)) {
    owner.universalUserIds = [...(owner.universalUserIds ?? []), userId];
  }
  return owner;
}

/**
 * May the console user add a universal key from this app, so that it serves
 * this app? Only an owner of its organization (ADR 0031): a universal key
 * serves the organizations its owner owns. API keys never may.
 */
async function canAddUniversalKey(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  organizationId: string | null | undefined,
): Promise<boolean> {
  if (!organizationId || c.get('authMethod') !== 'jwt') return false;
  const userId = c.get('userId') as string | undefined;
  if (!userId) return false;
  const { data, error } = await db
    .from('organization_members')
    .select('role')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) return false;
  return universalKeyApplies((data?.role as string | undefined) ?? null);
}

function universalOwnerOnly(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'UNIVERSAL_KEY_OWNER_ONLY',
        message: 'This key belongs to another owner and serves all of their apps. Only they can change it, in the console.',
      },
    },
    403,
  );
}

function universalConsoleOnly(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'UNIVERSAL_KEY_CONSOLE_ONLY',
        message: 'A key for all your apps is added in the console (Settings → AI keys). The CLI and MCP add keys to one app.',
      },
    },
    403,
  );
}

function universalNotYours(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'UNIVERSAL_KEY_NOT_YOURS',
        message:
          'Someone else added this key, so it cannot become a key for all your apps. Add your own key and choose "All my apps".',
      },
    },
    409,
  );
}

function universalUnavailable(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'UNIVERSAL_KEYS_UNAVAILABLE',
        message: 'Keys for all your apps are not available yet. Add the key to this organization or this app for now.',
      },
    },
    503,
  );
}

function universalNeedsOwner(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'UNIVERSAL_KEY_NEEDS_OWNER',
        message:
          "A key for all your apps serves the organizations you own. You don't own this app's organization, so add the key to this app or this organization instead.",
      },
    },
    403,
  );
}

/**
 * May this caller add, move or change the organization's shared keys?
 * Read fresh from organization_members: `project.organization_role` is
 * 'owner' for a project-bound API key and for a project's creator via the
 * legacy owner_id fallback, neither of which is an org admin (review
 * 2026-10-10). API keys (CLI, MCP) never manage shared keys: sharing is a
 * console action (ADR 0023).
 */
async function canManageOrgKeys(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  organizationId: string | null | undefined,
): Promise<boolean> {
  if (!organizationId || c.get('authMethod') !== 'jwt') return false;
  const userId = c.get('userId') as string | undefined;
  if (!userId) return false;
  const { data, error } = await db
    .from('organization_members')
    .select('role')
    .eq('organization_id', organizationId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error) return false;
  return canManageSharedKeys((data?.role as string | undefined) ?? null);
}

/**
 * A Supabase access token reaches one Supabase account, and each app tests
 * it against its own Supabase project: shared, one app's failed test would
 * quarantine it for every app (review 2026-10-10). Add it to each app.
 */
function isShareableProvider(provider: unknown): boolean {
  return provider !== 'supabase';
}

function notShareable(c: Context): Response {
  return c.json(
    {
      ok: false,
      error: {
        code: 'NOT_SHAREABLE',
        message: 'A Supabase access token belongs to one Supabase account, so it cannot be shared. Add it to each app that uses it.',
      },
    },
    400,
  );
}

/**
 * Every per-key change (expiry, status, test, delete): viewers are read-only;
 * a shared key is used by every app in the organization, so only an owner or
 * admin may change, re-test or delete it. Answers 404 when the project cannot
 * see the key at all.
 */
async function sharedKeyWriteGuard(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  project: { id: string; organization_id?: string | null; organization_role?: string | null },
  keyId: string,
  owner: KeyOwner,
): Promise<Response | null> {
  const viewerDenied = denyViewerWrite(c, project.organization_role, 'change AI keys');
  if (viewerDenied) return viewerDenied;
  const { data, error } = await db
    .from('byok_keys')
    .select(withOwnerUserColumn('organization_id', await ownerUserColumnReady(db)))
    .eq('id', keyId)
    .or(keyOwnerFilter(owner))
    .maybeSingle();
  if (error) return dbError(c, error);
  if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);
  // A universal key serves every app of its owner (ADR 0031): only that
  // owner changes it, in the console. Co-owners see it read-only.
  const keyOwnerId = (data as { owner_user_id?: string | null }).owner_user_id;
  if (keyOwnerId) {
    const isOwner = c.get('authMethod') === 'jwt' && c.get('userId') === keyOwnerId;
    return isOwner ? null : universalOwnerOnly(c);
  }
  const keyOrgId = (data as { organization_id?: string | null }).organization_id;
  if (keyOrgId && !(await canManageOrgKeys(c, db, keyOrgId))) {
    return c.json(
      {
        ok: false,
        error: {
          code: 'SHARED_KEY_ADMIN_ONLY',
          message: 'This key is shared by every app in the organization. Only an owner or admin can change it.',
        },
      },
      403,
    );
  }
  return null;
}
import {
  countByokKeyHealth,
  countByokKeysNeedingAction,
  legacyKeyStatus,
  type ByokKeyHealthInput,
} from '../../_shared/byok-key-health.ts';
import {
  clearOpenRouterPrivacyCache,
  isLegacyByokProvider,
  LEGACY_BYOK_PROVIDERS,
  type LegacyByokProvider,
} from '../../_shared/byok.ts';
import { parseOpenRouterPrivacy } from '../../_shared/openrouter-privacy.ts';
import { isOperatorProject } from '../../_shared/operator-gate.ts';
import { fetchProviderCredits, isOpenRouterBaseUrl } from '../../_shared/provider-credits.ts';
import { providerFromModel } from '../../_shared/hosted-llm-billing.ts';
import { loadIntegrationSignals } from '../../_shared/setup-signals.ts';
import { parseClaudeModelSetting } from '../../_shared/project-models.ts';
import {
  BYOK_PROVIDERS as POOLED_BYOK_PROVIDERS,
  byokKeyIdSchema,
  type ByokProvider as PooledByokProvider,
  createByokKeySchema,
  isRunnableByokPoolState,
  patchByokKeySchema,
  probeByokKey,
  validateOpenAiBaseUrl,
} from '../../_shared/byok-validation.ts';

/**
 * The ref a Supabase BYOK token is probed against. Only loaded for the
 * supabase provider; a read failure probes with no ref, which keeps the token
 * quarantined with a "link the project first" detail instead of guessing.
 */
async function supabaseProbeOptions(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  provider: string,
): Promise<{ supabaseProjectRef?: string | null }> {
  if (provider !== 'supabase') return {};
  const { data } = await db
    .from('project_settings')
    .select('supabase_project_ref')
    .eq('project_id', projectId)
    .maybeSingle();
  return {
    supabaseProjectRef:
      ((data as { supabase_project_ref?: string | null } | null)?.supabase_project_ref ?? null),
  };
}

// ── Slack bot token per project ──────────────────────────────────────────────
// A project's own vaulted install (the "Add to Slack" OAuth flow) always wins.
// The env SLACK_BOT_TOKEN is the operator workspace's bot, so only projects the
// operator owns may fall back to it: for any other project it listed the
// operator's channels in the picker and posted test messages into the
// operator's channel.
async function resolveProjectSlackBot(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
): Promise<{ token: string; source: 'project' | 'operator' } | null> {
  const { data: ps } = await db
    .from('project_settings')
    .select('slack_bot_token_ref')
    .eq('project_id', projectId)
    .maybeSingle();
  const tokenRef = (ps as Record<string, unknown> | null)?.slack_bot_token_ref as string | null;
  if (tokenRef) {
    const { data } = await db.rpc('vault_get_secret', { secret_id: tokenRef });
    if (typeof data === 'string' && data) return { token: data, source: 'project' };
  }
  const envToken = Deno.env.get('SLACK_BOT_TOKEN');
  if (envToken && (await isOperatorProject(db, projectId))) {
    return { token: envToken, source: 'operator' };
  }
  return null;
}

/**
 * Store a notification-channel test send as a health row, the same table the
 * cron probes write. Without it a successful "Send test" left no evidence,
 * so the card could never say the channel works. A failed insert is logged,
 * never thrown: the test result itself still reaches the user.
 */
async function recordChannelTest(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  kind: 'slack' | 'discord' | 'teams',
  ok: boolean,
  message: string | null,
  startedAt: number,
): Promise<void> {
  const { error } = await db.from('integration_health_history').insert({
    project_id: projectId,
    kind,
    status: ok ? 'ok' : 'down',
    latency_ms: Math.max(0, Date.now() - startedAt),
    message: ok ? 'Test message delivered' : (message ?? 'Test message failed').slice(0, 300),
    source: 'manual',
  });
  if (error) log.error('channel test result not stored', { projectId, kind, err: error.message });
}

// ── Slack OAuth state signing ────────────────────────────────────────────────
// The OAuth `state` parameter is round-tripped through the user's browser and
// Slack, so it MUST be tamper-proof: without a signature an attacker could craft
// `state` carrying a victim's projectId and bind their own Slack workspace token
// to the victim's project (cross-tenant token write / notification hijack).
// We HMAC-sign `projectId:nonce:exp` and verify (constant-time) on callback.
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

function openAiCompatibleHostAllowlist(): string[] {
  return (Deno.env.get('MUSHI_OPENAI_BASE_URL_ALLOWLIST') ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
}

function b64urlEncode(bytes: Uint8Array): string {
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function b64urlDecode(s: string): Uint8Array {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function slackStateSecret(): string | null {
  // Dedicated secret if provided, else fall back to the OAuth client secret
  // (already required for the flow and never leaves the server).
  return Deno.env.get('SLACK_STATE_SECRET') ?? Deno.env.get('SLACK_CLIENT_SECRET') ?? null;
}

// The Slack OAuth callback lives on the `api` edge function (this router), so
// the redirect_uri must point at the Supabase functions host — NOT ADMIN_BASE_URL.
// It must be byte-identical at /authorize and at the token exchange, and must
// match the redirect URL registered in the Slack app manifest
// (…/functions/v1/api/v1/webhooks/slack/oauth-callback). Allow an explicit
// override for non-standard deployments (custom domains / regional hosts).
function slackRedirectUri(): string {
  const override = Deno.env.get('SLACK_REDIRECT_URI');
  if (override) return override;
  const base = Deno.env.get('SUPABASE_URL')?.replace(/\/$/, '') ?? '';
  return `${base}/functions/v1/api/v1/webhooks/slack/oauth-callback`;
}

// Webhook URL validation (SSRF guard) lives in _shared/notification-webhook-url.ts.

/** Settings that decide where alerts and inbound events go: owners and admins only. */
const ALERT_DESTINATION_KEYS: ReadonlySet<string> = new Set([
  'slack_webhook_url',
  'slack_channel_id',
  'slack_team_id',
  'discord_webhook_url',
  'teams_webhook_url',
  'sentry_webhook_secret',
]);

/** Names the console shows for settings columns, so errors never print a column name. */
const SETTING_LABELS: Record<string, string> = {
  slack_webhook_url: 'Slack webhook URL',
  discord_webhook_url: 'Discord webhook URL',
  teams_webhook_url: 'Teams webhook URL',
  telegram_bot_token_ref: 'Telegram bot token',
  github_user_token_ref: 'GitHub token',
  sentry_webhook_secret: 'Sentry webhook secret',
};

function settingLabel(key: string): string {
  return SETTING_LABELS[key] ?? key.replace(/_/g, ' ');
}

/**
 * Why a branch-name pattern was refused, in the words the Settings form uses.
 * The rule itself is `validateFixBranchTemplate` (_shared/github-pr.ts).
 */
const FIX_BRANCH_TEMPLATE_HELP =
  'Branch names must start with a type and the report: for example bugfix/MUSHI-{reportId}-{category}. ' +
  'Use bugfix/, feature/, hotfix/, refactor/, chore/, docs/, test/ or ci/, then MUSHI-{reportId}-, then lowercase words, ' +
  '{category}, {date} or {shortId}.';

async function hmacSign(payload: string, secret: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload));
  return new Uint8Array(sig);
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

async function signSlackState(projectId: string, secret: string): Promise<string> {
  const payload = `${projectId}:${crypto.randomUUID()}:${Date.now() + STATE_TTL_MS}`;
  const sig = await hmacSign(payload, secret);
  return `${b64urlEncode(new TextEncoder().encode(payload))}.${b64urlEncode(sig)}`;
}

async function verifySlackState(state: string, secret: string): Promise<string | null> {
  const dot = state.indexOf('.');
  if (dot < 0) return null;
  const payloadPart = state.slice(0, dot);
  const sigPart = state.slice(dot + 1);
  let payload: string;
  let providedSig: Uint8Array;
  try {
    payload = new TextDecoder().decode(b64urlDecode(payloadPart));
    providedSig = b64urlDecode(sigPart);
  } catch {
    return null;
  }
  const expectedSig = await hmacSign(payload, secret);
  if (!timingSafeEqual(providedSig, expectedSig)) return null;
  const [projectId, , expStr] = payload.split(':');
  const exp = Number(expStr);
  if (!projectId || !Number.isFinite(exp) || Date.now() > exp) return null;
  return projectId;
}

export function registerSettingsResearchRoutes(app: Hono<{ Variables: Variables }>): void {
  // Settings admin endpoints
  app.get('/v1/admin/settings', adminOrApiKey(), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: {} }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data, error } = await db
      .from('project_settings')
      .select('*')
      .eq('project_id', project.id)
      .maybeSingle();
    // A failed read is a 500, never `{}`: the console reads `{}` as "nothing
    // set" (Apply suggested caps would then overwrite caps that exist).
    if (error) return dbError(c, error);

    // mcp:read keys and the MCP project://settings resource read this route:
    // secrets come back as SECRET_MASK plus `<column>_set`, never the value
    // or its Vault ref.
    return c.json({ ok: true, data: data ? maskSettingsRow(data as Record<string, unknown>) : {} });
  });

  app.get('/v1/admin/settings/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      projectId: null as string | null,
      projectName: null as string | null,
      updatedAt: null as string | null,
      slackConfigured: false,
      slackCanPost: false,
      sentryConfigured: false,
      reporterNotificationsEnabled: false,
      stage2Model: null as string | null,
      sdkConfigEnabled: false,
      sdkConfigUpdatedAt: null as string | null,
      byokAnthropicConfigured: false,
      byokOpenaiConfigured: false,
      byokFirecrawlConfigured: false,
      byokKeysConfigured: 0,
      byokKeysPassing: 0,
      byokKeysFailing: 0,
      byokKeysUntested: 0,
      byokKeysExpiring: 0,
      githubRepoConfigured: false,
      autofixEnabled: false,
    };

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: empty }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const [{ data, error }, { data: poolKeys, error: poolError }, integrationSignals] = await Promise.all([
      db
        .from('project_settings')
        .select(
          'updated_at, slack_webhook_url, slack_channel_id, slack_bot_token_ref, slack_team_name, ' +
            'discord_webhook_url, teams_webhook_url, notification_prefs, sentry_dsn, reporter_notifications_enabled, stage2_model, ' +
            'sdk_config_enabled, sdk_config_updated_at, ' +
            'byok_anthropic_key_ref, byok_anthropic_test_status, ' +
            'byok_openai_key_ref, byok_openai_test_status, ' +
            'byok_firecrawl_key_ref, byok_firecrawl_test_status, ' +
            'byok_browserbase_key_ref, byok_browserbase_test_status, ' +
            'github_repo_url, autofix_enabled, ' +
            'crawl_max_pages_per_day, crawl_max_runs_per_day, tdd_max_gens_per_day',
        )
        .eq('project_id', project.id)
        .maybeSingle(),
      // select('*') so expires_at (migration 20261004150000) is read when it
      // exists without failing when it doesn't, in this one round trip. This
      // route returns counts only, never the rows.
      db.from('byok_keys').select('*').or(keyOwnerFilter(await appKeyOwner(db, project))),
      loadIntegrationSignals(db, [project.id]),
    ]);

    if (error) return dbError(c, error);
    // Degrade gracefully when the byok_keys table hasn't been synced to the
    // PostgREST schema cache yet (42P01 = undefined_table; PGRST205 = unknown
    // column/relation). This window opens during a deploy where the edge
    // function restarts before the migration + cache flush completes. Treat it
    // as an empty pool so the Settings UI still renders rather than hard-failing.
    // All other pool errors (permissions, network, unexpected) are still fatal.
    const isSchemaNotSynced =
      poolError !== null &&
      poolError !== undefined &&
      (poolError.code === '42P01' || poolError.code === 'PGRST205');
    if (poolError && !isSchemaNotSynced) return dbError(c, poolError);

    const row = (data as Record<string, unknown> | null) ?? {};

    // Count every saved key with the same rules the console's key rows use
    // (_shared/byok-key-health.ts ⇄ admin keyStatus.ts, parity-tested), so
    // the sidebar badge, this page's hero and each row tell one story.
    // A turned-off key counts as neither configured nor failing.
    const poolRows = (poolKeys ?? []) as Array<{
      provider_slug: string;
      test_status: string | null;
      status: string;
      cooldown_until: string | null;
      exhausted_until?: string | null;
      expires_at?: string | null;
      key_hint?: string | null;
      created_at?: string | null;
    }>;
    const healthInputs: ByokKeyHealthInput[] = poolRows.map((k) => ({
      provider_slug: k.provider_slug,
      status: k.status,
      test_status: k.test_status,
      cooldown_until: k.cooldown_until,
      exhausted_until: k.exhausted_until ?? null,
      expires_at: k.expires_at ?? null,
      key_hint: k.key_hint ?? null,
      created_at: k.created_at ?? null,
    }));
    for (const provider of ['anthropic', 'openai', 'firecrawl', 'browserbase'] as const) {
      if (!row[`byok_${provider}_key_ref`]) continue;
      const testStatus = (row[`byok_${provider}_test_status`] as string | null) ?? null;
      healthInputs.push({
        provider_slug: provider,
        status: legacyKeyStatus(testStatus),
        test_status: testStatus,
        legacy: true,
      });
    }
    const health = countByokKeyHealth(healthInputs);
    const byokKeysPassing = health.working;
    const byokKeysFailing = health.attention;
    const byokKeysUntested = health.checking;
    const byokKeysExpiring = health.expiring;
    const byokKeysNeedingAction = countByokKeysNeedingAction(healthInputs);
    // A replaced key (another one took over) is saved but never "failing".
    const byokKeysConfigured = health.working + health.attention + health.replaced + health.checking + health.expiring;

    // Per-provider configured flag: a key that is not turned off, pooled or legacy.
    const savedProviders = new Set(
      healthInputs.filter((k) => k.status !== 'disabled').map((k) => k.provider_slug),
    );
    const byokAnthropicConfigured = savedProviders.has('anthropic');
    const byokOpenaiConfigured = savedProviders.has('openai');
    const byokFirecrawlConfigured = savedProviders.has('firecrawl');

    return c.json({
      ok: true,
      data: {
        projectId: project.id,
        projectName: project.name,
        updatedAt: (row.updated_at as string | null) ?? null,
        slackConfigured:
          Boolean(row.slack_webhook_url) ||
          Boolean(row.slack_channel_id) ||
          Boolean(row.slack_bot_token_ref),
        slackTeamName: (row.slack_team_name as string | null) ?? null,
        slackChannelId: (row.slack_channel_id as string | null) ?? null,
        // Whether something can actually post: a webhook, or a channel plus a
        // bot token. slackConfigured stays "any Slack setting exists" so the
        // card still shows the channel picker after Add to Slack.
        slackCanPost: integrationSignals.get(project.id)?.hasSlack ?? false,
        discordConfigured: Boolean(row.discord_webhook_url),
        teamsConfigured: Boolean(row.teams_webhook_url),
        notificationPrefs: (row.notification_prefs as Record<string, unknown> | null) ?? null,
        sentryConfigured: Boolean(row.sentry_dsn),
        reporterNotificationsEnabled: Boolean(row.reporter_notifications_enabled),
        stage2Model: (row.stage2_model as string | null) ?? null,
        sdkConfigEnabled: Boolean(row.sdk_config_enabled),
        sdkConfigUpdatedAt: (row.sdk_config_updated_at as string | null) ?? null,
        byokAnthropicConfigured,
        byokOpenaiConfigured,
        byokFirecrawlConfigured,
        byokKeysConfigured,
        byokKeysPassing,
        byokKeysFailing,
        byokKeysNeedingAction,
        byokKeysUntested,
        byokKeysExpiring,
        githubRepoConfigured: Boolean(row.github_repo_url),
        autofixEnabled: Boolean(row.autofix_enabled),
        crawlMaxPagesPerDay: (row.crawl_max_pages_per_day as number | null) ?? 150,
        crawlMaxRunsPerDay: (row.crawl_max_runs_per_day as number | null) ?? 8,
        tddMaxGensPerDay: (row.tdd_max_gens_per_day as number | null) ?? 20,
      },
    });
  });

  app.patch('/v1/admin/settings', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const body = await c.req.json();
    const db = getServiceClient();

    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;
    // Members and viewers read settings; every key below changes how the
    // app is set up, so only team owners and admins write (ADR 0093).
    const roleDenied = requireOrgRole(c, project.organization_role, 'change project settings');
    if (roleDenied) return roleDenied;

    const allowed = [
      'slack_webhook_url',
      'slack_channel_id',
      'slack_team_id',
      'discord_webhook_url',
      'teams_webhook_url',
      'notification_prefs',
      'sentry_dsn',
      'sentry_webhook_secret',
      'sentry_consume_user_feedback',
      'stage2_model',
      // The quick-check and judge models call Claude first: Claude ids only.
      'stage1_model',
      'judge_model',
      // The model the built-in fix agent uses (fix-worker, agent claude_code).
      'claude_default_model',
      'stage1_confidence_threshold',
      'dedup_threshold',
      'embedding_model',
      'graph_backend',
      // SDK banner config fields — writable so the console Settings panel
      // can update the banner variant, position, and CTA labels live.
      'sdk_banner_variant',
      'sdk_banner_position',
      'sdk_banner_bug_cta',
      'sdk_banner_feature_cta',
      'sdk_banner_message',
      'sdk_banner_label',
      // "Bug reports by Mushi" widget footer (20260921000006): boolean, or
      // null to fall back to the plan default. Validated below.
      'widget_brand_footer',
      // Per-project crawl / TDD generation budget quotas
      'crawl_max_pages_per_day',
      'crawl_max_runs_per_day',
      'tdd_max_gens_per_day',
      // Fix-worker branch naming template ({date}/{category}/{shortId})
      'fix_branch_template',
      // Voice intake (migration 20260912001000). The two *_ref fields are
      // auto-vaulted below; the rest are validated scalars.
      'voice_intake_enabled',
      'voice_audio_retention_days',
      'voice_languages',
      'telegram_bot_token_ref',
      'github_user_token_ref',
      // Spend limits (Settings → General → Spend limits). Validated below.
      ...SPEND_LIMIT_FIELDS,
      // Opt-in auto-release (migration 20261003130000): publishing messages
      // reporters, so project admins only. Validated below.
      'auto_release_enabled',
      // Reporter updates in the SDK widget (Notifications → Setup). It
      // messages end users, so project admins only. Validated below.
      'reporter_notifications_enabled',
      // "Others who hit this" (migration 20261010200000): sends the scrubbed
      // error message to Firecrawl, a third party, so project admins only.
      // Validated below.
      'known_issues_search_enabled',
      // Supabase link (ADR 0016): the project ref the read-only Supabase
      // features read. The token itself is a BYOK key (slug `supabase`),
      // never a settings column. Validated below.
      'supabase_project_ref',
      // Agent PR review (ADR 0030, migration 20261020172855): turning it off
      // removes the merge gate and stops spending the Anthropic key on
      // reviews, so project admins only. Validated below.
      'agent_pr_review_enabled',
      // The reviewer model (migration 20261022021555). Null falls back to the
      // platform default, so a newer Claude model is a setting, not a deploy.
      // It spends the project's Anthropic key: project admins only.
      'agent_pr_review_model',
      // Settings → General, "Your app's web address" (live walk 2026-12-01):
      // the address Screens' "Check my site" reads. Validated below.
      'crawler_base_url',
    ];
    // Secrets submitted raw are written to Supabase Vault and persisted as
    // `vault://<name>` — same auto-vault contract (and the same Vault names)
    // as PUT /v1/admin/integrations/platform/:kind (integrations.ts). Masked
    // values ("…abcd") and the stored ref echoed back by a full-row form save
    // are ignored, so a form round-trip never replaces a real secret.
    const VAULTED_FIELD_KIND: Record<string, string> = {
      telegram_bot_token_ref: 'voice',
      github_user_token_ref: 'voice',
      sentry_webhook_secret: 'sentry',
    };
    const vaultedInBody =
      body && typeof body === 'object' ? Object.keys(VAULTED_FIELD_KIND).filter((k) => k in body) : [];
    let storedSecrets: Record<string, string | null> = {};
    if (vaultedInBody.length > 0) {
      const { data: storedRow, error: storedErr } = await db
        .from('project_settings')
        .select(vaultedInBody.join(', '))
        .eq('project_id', project.id)
        .maybeSingle();
      if (storedErr) return dbError(c, storedErr);
      storedSecrets = (storedRow ?? {}) as unknown as Record<string, string | null>;
    }
    const VOICE_LANGUAGE_RE = /^[a-z]{2,3}(-[A-Za-z]{2,4})?$/;
    // Free-text banner fields are served verbatim on the UNAUTHENTICATED
    // public SDK config endpoint — enforce the same caps as
    // coerceSdkConfigUpdate (helpers.ts) so this generic PATCH path can't
    // become a public-payload amplification vector.
    const textCaps: Record<string, number> = {
      sdk_banner_message: 240,
      sdk_banner_label: 24,
      sdk_banner_bug_cta: 60,
      // Branch templates are short by nature; cap well above any real
      // pattern while preventing an oversized free-text write.
      fix_branch_template: 200,
    };
    const updates: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(body)) {
      if (!allowed.includes(key)) continue;
      // The GET above returns SECRET_MASK for set secrets; a form that sends
      // the whole row back has not changed them.
      if (value === SECRET_MASK && isSecretSettingsColumn(key)) continue;
      if (ALERT_DESTINATION_KEYS.has(key)) {
        // Where alerts go: a member pointing them at their own webhook would
        // silently take the team's alerts. Same rule as the integration cards.
        const forbidden = requireProjectAdmin(c, project, 'Only team owners and admins can change where alerts are sent.');
        if (forbidden) return forbidden;
      }
      if (key === 'widget_brand_footer') {
        if (value !== null && typeof value !== 'boolean') {
          return c.json(
            { ok: false, error: { code: 'VALIDATION_ERROR', message: 'widget_brand_footer must be a boolean or null' } },
            400,
          );
        }
        updates[key] = value;
        continue;
      }
      if (isSpendLimitField(key)) {
        // Limits bound what the project spends: project admins only.
        const forbidden = requireProjectAdmin(c, project);
        if (forbidden) return forbidden;
        const verdict = validateSpendLimit(key, value);
        if (!verdict.ok) {
          return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: verdict.message } }, 400);
        }
        updates[key] = verdict.value;
        continue;
      }
      if (key === 'reporter_notifications_enabled') {
        const forbidden = requireProjectAdmin(
          c,
          project,
          'Only organization owners and admins can turn reporter updates on or off.',
        );
        if (forbidden) return forbidden;
        if (typeof value !== 'boolean') {
          return c.json(
            { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Reporter updates can only be turned on or off.' } },
            400,
          );
        }
        updates[key] = value;
        continue;
      }
      if (key === 'agent_pr_review_enabled') {
        const forbidden = requireProjectAdmin(
          c,
          project,
          'Only organization owners and admins can turn the agent PR review on or off.',
        );
        if (forbidden) return forbidden;
        if (typeof value !== 'boolean') {
          return c.json(
            { ok: false, error: { code: 'VALIDATION_ERROR', message: 'The agent PR review can only be turned on or off.' } },
            400,
          );
        }
        updates[key] = value;
        continue;
      }
      if (key === 'known_issues_search_enabled') {
        const forbidden = requireProjectAdmin(
          c,
          project,
          'Only organization owners and admins can turn the known-fix web search on or off.',
        );
        if (forbidden) return forbidden;
        if (typeof value !== 'boolean') {
          return c.json(
            { ok: false, error: { code: 'VALIDATION_ERROR', message: 'The known-fix web search can only be turned on or off.' } },
            400,
          );
        }
        updates[key] = value;
        continue;
      }
      if (key === 'auto_release_enabled') {
        const forbidden = requireProjectAdmin(c, project);
        if (forbidden) return forbidden;
        if (typeof value !== 'boolean') {
          return c.json(
            { ok: false, error: { code: 'VALIDATION_ERROR', message: 'auto_release_enabled must be a boolean' } },
            400,
          );
        }
        updates[key] = value;
        continue;
      }
      if (key === 'supabase_project_ref') {
        // It decides which database the stored token reads: admins only.
        const forbidden = requireProjectAdmin(c, project);
        if (forbidden) return forbidden;
        const verdict = parseSupabaseProjectRefSetting(value);
        if (!verdict.ok) {
          return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: verdict.message } }, 400);
        }
        updates[key] = verdict.value;
        continue;
      }
      if (key === 'crawler_base_url') {
        // Where Mushi's crawls and site checks go: admins only.
        const forbidden = requireProjectAdmin(c, project, "Only organization owners and admins can change the app's web address.");
        if (forbidden) return forbidden;
        const verdict = parseSiteAddressSetting(value, (u) => assertSafeOutboundUrl(u, {}).ok);
        if (!verdict.ok) {
          return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: verdict.message } }, 400);
        }
        updates[key] = verdict.value;
        continue;
      }
      if (key === 'agent_pr_review_model') {
        const forbidden = requireProjectAdmin(
          c,
          project,
          'Only organization owners and admins can change the agent PR review model.',
        );
        if (forbidden) return forbidden;
        // Empty or null goes back to the platform default.
        if (value === null || (typeof value === 'string' && value.trim() === '')) {
          updates[key] = null;
          continue;
        }
        const verdict = parseClaudeModelSetting(value);
        if (!verdict.ok) {
          return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: verdict.message } }, 400);
        }
        updates[key] = verdict.value;
        continue;
      }
      if (key === 'stage1_model' || key === 'judge_model' || key === 'claude_default_model') {
        const verdict = parseClaudeModelSetting(value);
        if (!verdict.ok) {
          return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: verdict.message } }, 400);
        }
        updates[key] = verdict.value;
        continue;
      }
      if (key === 'sentry_dsn') {
        const verdict = parseSentryDsnSetting(value, sentrySelfHostedHosts());
        if (!verdict.ok) {
          return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: verdict.message } }, 400);
        }
        updates[key] = verdict.value;
        continue;
      }
      if (key === 'voice_intake_enabled') {
        if (typeof value !== 'boolean') {
          return c.json(
            { ok: false, error: { code: 'VALIDATION_ERROR', message: 'voice_intake_enabled must be a boolean' } },
            400,
          );
        }
        updates[key] = value;
        continue;
      }
      if (key === 'voice_audio_retention_days') {
        const days = typeof value === 'number' ? value : Number(value);
        if (!Number.isInteger(days) || days < 0 || days > 365) {
          return c.json(
            { ok: false, error: { code: 'VALIDATION_ERROR', message: 'voice_audio_retention_days must be an integer between 0 and 365' } },
            400,
          );
        }
        updates[key] = days;
        continue;
      }
      if (key === 'voice_languages') {
        if (!Array.isArray(value) || value.length === 0 || value.length > 4) {
          return c.json(
            { ok: false, error: { code: 'VALIDATION_ERROR', message: 'voice_languages must list 1–4 BCP-47 tags (e.g. ["ja","en"])' } },
            400,
          );
        }
        const tags = Array.from(new Set(value.map((v) => String(v).trim().toLowerCase())));
        if (tags.some((t) => !VOICE_LANGUAGE_RE.test(t))) {
          return c.json(
            { ok: false, error: { code: 'VALIDATION_ERROR', message: 'voice_languages entries must look like "en" or "ja-JP"' } },
            400,
          );
        }
        updates[key] = tags;
        continue;
      }
      const vaultKind = VAULTED_FIELD_KIND[key];
      if (vaultKind) {
        const plan = planSecretSettingWrite(value, storedSecrets[key]);
        if (plan.action === 'skip') continue;
        if (plan.action === 'clear') {
          updates[key] = null;
          continue;
        }
        // References are minted here, never accepted from the client: a
        // stored `vault://<name>` is resolved by name with the service role.
        if (plan.action === 'reject') {
          return c.json(
            { ok: false, error: { code: 'VAULT_REF_NOT_ALLOWED', message: `${settingLabel(key)}: paste the secret itself. Mushi stores it in Vault.` } },
            400,
          );
        }
        const forbidden = requireProjectAdmin(c, project);
        if (forbidden) return forbidden;
        try {
          updates[key] = await storeSettingsSecret(db, project.id as string, vaultKind, key, plan.value);
        } catch (err) {
          // Never persist a raw secret in project_settings: fail the write.
          log.error('vault_store_secret failed for settings secret', {
            scope: 'settings',
            field: key,
            err: err instanceof Error ? err.message : String(err),
          });
          return c.json(
            { ok: false, error: { code: 'DB_ERROR', message: `Could not store the ${settingLabel(key)} safely. Nothing was saved; retry in a moment.` } },
            500,
          );
        }
        continue;
      }
      const cap = textCaps[key];
      if (cap !== undefined) {
        if (typeof value === 'string') {
          const trimmed = value.trim();
          if (key === 'fix_branch_template' && trimmed) {
            try {
              validateFixBranchTemplate(trimmed);
            } catch {
              return c.json(
                {
                  ok: false,
                  error: {
                    code: 'INVALID_BRANCH_TEMPLATE',
                    message: FIX_BRANCH_TEMPLATE_HELP,
                  },
                },
                400,
              );
            }
          }
          updates[key] = trimmed ? trimmed.slice(0, cap) : null;
        } else if (value === null) {
          updates[key] = null;
        }
        // Non-string, non-null values for text fields are dropped.
        continue;
      }
      if (isNotificationWebhookField(key)) {
        // Clearing the webhook is always allowed.
        if (value === null || value === '') {
          updates[key] = null;
          continue;
        }
        if (typeof value !== 'string') continue; // drop non-string writes
        const trimmed = value.trim();
        if (!trimmed) {
          updates[key] = null;
          continue;
        }
        const verdict = validateNotificationWebhookUrl(key, trimmed);
        if (!verdict.ok) {
          return c.json(
            { ok: false, error: { code: 'INVALID_WEBHOOK_URL', message: verdict.message, field: key } },
            400,
          );
        }
        updates[key] = trimmed;
        continue;
      }
      updates[key] = value;
    }

    // Audit first (ADR 0090): which settings change, and to what, except
    // values that are secrets or secret-bearing URLs (only "set"/"cleared").
    if (Object.keys(updates).length > 0) {
      const refused = await requireAudit(c, db, {
        projectId: project.id,
        actorId: userId,
        action: 'settings.updated',
        resourceType: 'project_settings',
        resourceId: project.id,
        metadata: { changes: auditableSettingChanges(updates) },
      });
      if (refused) return refused;
    }

    const { error } = await db
      .from('project_settings')
      .upsert({ project_id: project.id, ...updates }, { onConflict: 'project_id' });

    if (error) return dbError(c, error);
    return c.json({ ok: true });
  });

  // ── Slack test endpoint ──────────────────────────────────────────────
  app.post('/v1/admin/settings/test-slack', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data: settings } = await db
      .from('project_settings')
      .select('slack_channel_id, slack_webhook_url')
      .eq('project_id', project.id)
      .maybeSingle();

    const channelId = (settings as Record<string, unknown> | null)?.slack_channel_id as
      | string
      | null;
    const webhookUrl = (settings as Record<string, unknown> | null)?.slack_webhook_url as
      | string
      | null;
    const slackBot = await resolveProjectSlackBot(db, project.id);
    const botToken = slackBot?.token ?? null;
    // The operator's default channel only backs the operator's own bot.
    const globalChannel =
      slackBot?.source === 'operator' ? (Deno.env.get('SLACK_CHANNEL_ID') ?? null) : null;

    const targetChannel = channelId || globalChannel;
    if (!targetChannel && !webhookUrl) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'NO_SLACK_CONFIG',
            message: 'Configure a channel ID or webhook URL first.',
          },
        },
        400,
      );
    }

    const startedAt = Date.now();
    if (botToken && targetChannel) {
      const res = await fetch('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Authorization: `Bearer ${botToken}`,
        },
        body: JSON.stringify({
          channel: targetChannel,
          text: `🐛 Mushi Mushi test message — your Slack integration is working! Project: *${project.name}*.`,
        }),
      });
      const json = (await res.json()) as { ok: boolean; error?: string };
      await recordChannelTest(db, project.id, 'slack', json.ok, json.error ?? null, startedAt);
      if (!json.ok)
        return c.json(
          { ok: false, error: { code: 'SLACK_API_ERROR', message: json.error ?? 'slack error' } },
          502,
        );
      return c.json({ ok: true });
    }

    if (webhookUrl) {
      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: `🐛 Mushi Mushi test — Slack integration working for *${project.name}*.`,
        }),
      });
      await recordChannelTest(db, project.id, 'slack', res.ok, `Webhook returned HTTP ${res.status}`, startedAt);
      if (!res.ok)
        return c.json(
          { ok: false, error: { code: 'WEBHOOK_ERROR', message: `HTTP ${res.status}` } },
          502,
        );
      return c.json({ ok: true });
    }

    // A channel ID is set but no bot can post to it.
    return c.json(
      {
        ok: false,
        error: {
          code: 'NO_SLACK_CONFIG',
          message: 'No Slack bot is connected for this project. Add to Slack, or use an incoming webhook URL.',
        },
      },
      400,
    );
  });

  // ── Slack OAuth install flow ──────────────────────────────────────────────
  // GET /v1/admin/integrations/slack/install
  // Returns Slack's OAuth authorize URL as JSON; the console fetches it (with a
  // Bearer token via apiFetch) and then navigates the browser to it.
  // Why JSON, not a 302: this route is jwtAuth-gated, but the "Add to Slack"
  // button is a full-page navigation that cannot attach an Authorization header
  // — a top-level GET here would 401 before Slack is ever reached.
  // The `state` encodes the project ID + a random nonce (HMAC-verified on callback).
  app.get('/v1/admin/integrations/slack/install', jwtAuth, async (c) => {
    // A server without a Slack app is a setup state, not a crash: 503 with a
    // sentence the console can show, never an env var name (report 2d5e2bd7).
    // The operator-facing detail goes to the log.
    const clientId = Deno.env.get('SLACK_CLIENT_ID');
    const stateSecret = slackStateSecret();
    if (!clientId || !stateSecret) {
      log.warn('Slack install requested but the Slack app is not configured', {
        missing: !clientId ? 'SLACK_CLIENT_ID' : 'SLACK_STATE_SECRET or SLACK_CLIENT_SECRET',
      });
      return c.json(
        {
          ok: false,
          error: {
            code: 'NOT_CONFIGURED',
            message: "One-click Slack install isn't set up on this server. Paste an incoming webhook URL instead.",
          },
        },
        503,
      );
    }

    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    // The state binds the install to this project, so never fall back to the
    // caller's oldest project: Slack would connect to the wrong app.
    if (!resolvedProject.explicit) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'NO_PROJECT_SELECTED',
            message: 'Select a project (X-Mushi-Project-Id) before connecting Slack.',
          },
        },
        400,
      );
    }
    const projectId = resolvedProject.project.id;

    // state = b64url(projectId:nonce:exp).b64url(HMAC) — verified on callback
    const state = await signSlackState(projectId, stateSecret);
    const redirectUri = slackRedirectUri();
    const scopes = [
      'chat:write',
      'chat:write.public',
      'commands',
      'channels:read',
      // The channel picker lists private channels the bot was invited to.
      'groups:read',
      'users:read',
    ].join(',');
    const url = `https://slack.com/oauth/v2/authorize?client_id=${encodeURIComponent(clientId)}&scope=${encodeURIComponent(scopes)}&redirect_uri=${encodeURIComponent(redirectUri)}&state=${encodeURIComponent(state)}`;
    // Signed one-time state: never cache it.
    c.header('Cache-Control', 'no-store');
    return c.json({ ok: true, data: { url } });
  });

  // GET /v1/webhooks/slack/oauth-callback  (public — Slack redirects here after install)
  // Exchanges code for bot token, vaults it, writes project_settings, redirects to console.
  app.get('/v1/webhooks/slack/oauth-callback', async (c) => {
    const code = c.req.query('code');
    const state = c.req.query('state');
    const error = c.req.query('error');
    const adminBase = Deno.env.get('ADMIN_BASE_URL')?.replace(/\/$/, '') ?? '';
    const failRedirect = `${adminBase}/integrations/config?slack_error=`;

    if (error) return c.redirect(`${failRedirect}${encodeURIComponent(error)}`, 302);
    if (!code || !state) return c.redirect(`${failRedirect}missing_params`, 302);

    const clientId = Deno.env.get('SLACK_CLIENT_ID');
    const clientSecret = Deno.env.get('SLACK_CLIENT_SECRET');
    if (!clientId || !clientSecret) return c.redirect(`${failRedirect}server_misconfigured`, 302);

    // Verify the HMAC-signed state and extract the project ID. A forged or
    // expired state is rejected here — this is what prevents an attacker from
    // binding their Slack workspace token to another tenant's project.
    const stateSecret = slackStateSecret();
    if (!stateSecret) return c.redirect(`${failRedirect}server_misconfigured`, 302);
    const projectId = await verifySlackState(state, stateSecret);
    if (!projectId) return c.redirect(`${failRedirect}invalid_state`, 302);

    const redirectUri = slackRedirectUri();
    const form = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      code,
      redirect_uri: redirectUri,
    });

    let tokens: { botToken: string; teamId: string; teamName: string };
    try {
      const res = await fetch('https://slack.com/api/oauth.v2.access', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: form,
      });
      const data = (await res.json()) as {
        ok: boolean;
        error?: string;
        access_token: string;
        team: { id: string; name: string };
        bot_user_id: string;
      };
      if (!data.ok) throw new Error(data.error ?? 'slack_error');
      tokens = { botToken: data.access_token, teamId: data.team.id, teamName: data.team.name };
    } catch (err) {
      return c.redirect(`${failRedirect}${encodeURIComponent(String(err))}`, 302);
    }

    // Vault the bot token and write project_settings
    const db = getServiceClient();
    // vault_store_secret(secret_name, secret_value[, p_project_id]) returns the
    // secret's uuid. This call used to pass `{ secret, name, description }`,
    // which matches no signature: the RPC failed, the error was ignored, and
    // the upsert stored the team name with no bot token. The console then
    // said "connected" while nothing could post (prod 2026-10-04: 2 projects
    // with slack_team_name, 0 with slack_bot_token_ref).
    const { data: secretRow, error: vaultErr } = await db.rpc('vault_store_secret', {
      secret_name: `slack_bot_${projectId}`,
      secret_value: tokens.botToken,
    });
    const vaultId = typeof secretRow === 'string' && secretRow ? secretRow : null;
    if (vaultErr || !vaultId) {
      log.error('slack oauth: vault_store_secret failed', { projectId, err: vaultErr?.message ?? 'no id returned' });
      return c.redirect(`${failRedirect}token_not_saved`, 302);
    }

    const { error: upsertErr } = await db.from('project_settings').upsert(
      {
        project_id: projectId,
        slack_bot_token_ref: vaultId,
        slack_team_id: tokens.teamId,
        slack_team_name: tokens.teamName,
      } as Record<string, unknown>,
      { onConflict: 'project_id' },
    );
    if (upsertErr) {
      log.error('slack oauth: project_settings upsert failed', { projectId, err: upsertErr.message });
      return c.redirect(`${failRedirect}token_not_saved`, 302);
    }

    return c.redirect(`${adminBase}/integrations/config?slack_connected=1`, 302);
  });

  // GET /v1/admin/integrations/slack/channels — proxy Slack conversations.list for channel picker
  app.get('/v1/admin/integrations/slack/channels', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const projectId = resolvedProject.project.id;

    // The project's own install, or the operator bot for operator-owned
    // projects only (resolveProjectSlackBot).
    const botToken = (await resolveProjectSlackBot(db, projectId))?.token ?? null;
    if (!botToken)
      return c.json(
        { ok: false, error: { code: 'NO_BOT_TOKEN', message: 'Add to Slack first.' } },
        400,
      );

    type ChannelList = {
      ok: boolean;
      error?: string;
      needed?: string;
      channels?: Array<{ id: string; name: string; is_private: boolean }>;
    };
    const listChannels = async (types: string): Promise<ChannelList> => {
      const res = await fetch(
        `https://slack.com/api/conversations.list?types=${types}&limit=200&exclude_archived=true`,
        { headers: { Authorization: `Bearer ${botToken}` } },
      );
      return (await res.json()) as ChannelList;
    };
    let data = await listChannels('public_channel,private_channel');
    // Private channels need groups:read on top of channels:read. An install
    // holding only channels:read can still list public channels, so degrade
    // instead of failing the whole picker.
    if (!data.ok && data.error === 'missing_scope' && data.needed?.includes('groups:read')) {
      data = await listChannels('public_channel');
    }
    if (!data.ok) {
      const errCode = data.error ?? 'SLACK_API_ERROR';
      const isScopeError = errCode === 'missing_scope';
      const isAuthError = [
        'invalid_auth',
        'not_authed',
        'account_inactive',
        'token_revoked',
      ].includes(errCode);
      return c.json(
        {
          ok: false,
          error: {
            code: errCode,
            message: isScopeError
              ? "Your Slack app doesn't have 'channels:read' permission. Re-add to Slack with the correct scopes."
              : isAuthError
                ? 'Slack token is invalid or revoked. Re-add to Slack to reconnect.'
                : `Slack API error: ${errCode}. Re-add to Slack to fix this.`,
          },
        },
        502,
      );
    }
    return c.json({
      channels: (data.channels ?? []).map((ch) => ({
        id: ch.id,
        name: ch.name,
        private: ch.is_private,
      })),
    });
  });

  // ── Per-project integration probe endpoint ─────────────────────────────────
  // POST /v1/admin/projects/:pid/integrations/probe/:kind
  // adminOrApiKey() accepts: Supabase JWT (browser console) OR project API key with mcp:read scope (CLI/MCP).
  app.post(
    '/v1/admin/projects/:pid/integrations/probe/:kind',
    adminOrApiKey({ scope: 'mcp:read' }),
    async (c) => {
      const pid = c.req.param('pid')!;
      const kind = c.req.param('kind')!;
      const userId = c.get('userId') as string;
      const db = getServiceClient();

      // Verify project access:
      // - API key path: adminOrApiKey set projectId on the context; check it matches :pid
      // - JWT path: projectId is not set; fall through to ownership check
      const contextPid = (c.get as (k: string) => string | undefined)('projectId');
      if (contextPid) {
        // API key auth — project is bound to the key; reject mismatch
        if (contextPid !== pid)
          return c.json({ error: 'API key does not belong to this project' }, 403);
      } else {
        // JWT auth — verify the user can access this *specific* project with a
        // header-independent ownership/membership check. callerProjectIds()
        // honours X-Mushi-Project-Id, so it would wrongly 403 a legitimate owner
        // whenever the admin SPA has a *different* project pinned as active.
        const access = await callerCanAccessProject(c, db, userId, pid);
        if (!access.allowed) return c.json({ error: 'Project not found or access denied' }, 403);
      }

      try {
        // Fetch project_settings — may be null if no settings saved yet
        const { data: settingsRow } = await db
          .from('project_settings')
          .select(
            'slack_bot_token_ref, slack_channel_id, slack_webhook_url, sentry_auth_token_ref, sentry_org_slug, langfuse_public_key_ref, langfuse_secret_key_ref, github_repo_url, github_installation_token_ref',
          )
          .eq('project_id', pid)
          .maybeSingle();

        const settings = (settingsRow ?? {}) as {
          slack_bot_token_ref?: string | null;
          sentry_auth_token_ref?: string | null;
          sentry_org_slug?: string | null;
          langfuse_public_key_ref?: string | null;
          langfuse_secret_key_ref?: string | null;
          github_repo_url?: string | null;
          github_installation_token_ref?: string | null;
        };

        const { probeIntegration } = await import('../../_shared/integration-probes.ts');
        const result = await probeIntegration(
          kind as Parameters<typeof probeIntegration>[0],
          db,
          settings,
          {},
          pid,
        );
        return c.json({ ok: true, data: { status: result.status, detail: result.detail ?? null } });
      } catch (err) {
        log.error('probe unhandled error', { scope: 'settings-research', err: String(err) });
        return c.json({ ok: false, error: { code: 'PROBE_ERROR', message: String(err) } }, 500);
      }
    },
  );

  // ── Per-project integration list ───────────────────────────────────────────
  // GET /v1/admin/projects/:pid/integrations — surfaces configured integrations from project_settings.
  // Used by `mushi integrations list`. Both JWT and API key paths via shared helper.
  async function handleIntegrationsList(pid: string, db: ReturnType<typeof getServiceClient>) {
    const { data: settings } = await db
      .from('project_settings')
      .select(
        'slack_channel_id, slack_webhook_url, slack_bot_token_ref, discord_webhook_url, teams_webhook_url',
      )
      .eq('project_id', pid)
      .maybeSingle();
    const ps = settings as Record<string, unknown> | null;

    // Check Slack: per-project vault ref OR server-wide env var fallback
    const slackConfigured = !!(
      ps?.slack_channel_id ||
      ps?.slack_webhook_url ||
      ps?.slack_bot_token_ref ||
      Deno.env.get('SLACK_BOT_TOKEN')
    );

    const integrations: Array<{ kind: string; status: string; detail: string | null }> = [
      {
        kind: 'slack',
        status: slackConfigured ? 'ok' : 'unknown',
        detail: slackConfigured
          ? 'Slack configured — run `mushi slack status` to verify the live connection'
          : 'Not connected — visit /integrations → Add to Slack',
      },
      {
        kind: 'discord',
        status: ps?.discord_webhook_url ? 'ok' : 'unknown',
        detail: ps?.discord_webhook_url ? 'Discord webhook configured' : null,
      },
      {
        kind: 'teams',
        status: ps?.teams_webhook_url ? 'ok' : 'unknown',
        detail: ps?.teams_webhook_url ? 'Microsoft Teams webhook configured' : null,
      },
    ];

    return integrations;
  }

  // Combined route: accepts JWT (browser) or API key (CLI/MCP)
  app.get(
    '/v1/admin/projects/:pid/integrations',
    async (c, next) => {
      const hasApiKey = !!(c.req.header('X-Mushi-Api-Key') || c.req.header('X-Mushi-Project'));
      if (hasApiKey) return apiKeyAuth(c as never, next);
      return jwtAuth(c as never, next);
    },
    async (c) => {
      const pid = c.req.param('pid')!;
      const db = getServiceClient();

      // For API key auth: validate the project matches
      const contextPid = c.get('projectId' as keyof typeof c.var) as string | undefined;
      if (contextPid && contextPid !== pid) return c.json({ error: 'Forbidden' }, 403);

      // For JWT auth: validate project ownership
      if (!contextPid) {
        const userId = c.get('userId') as string;
        const resolvedProject = await resolveOwnedProject(c, db, userId);
        if ('response' in resolvedProject) return resolvedProject.response;
      }

      const integrations = await handleIntegrationsList(pid, db);
      return c.json({ integrations });
    },
  );

  // ── Per-project Slack test endpoint ────────────────────────────────────────
  // POST /v1/admin/projects/:pid/integrations/slack/test
  // Used by `mushi slack test` and the console Send test button. JWT or API key (mcp:read).
  app.post(
    '/v1/admin/projects/:pid/integrations/slack/test',
    adminOrApiKey({ scope: 'mcp:read' }),
    async (c) => {
      const pid = c.req.param('pid')!;
      const userId = c.get('userId') as string;
      const db = getServiceClient();

      // Resolve project: API key path uses contextPid; JWT path uses ownership check
      const contextPid = (c.get as (k: string) => string | undefined)('projectId');
      let projectId: string;
      let projectName: string;
      if (contextPid) {
        if (contextPid !== pid)
          return c.json({ ok: false, error: 'API key does not belong to this project' }, 403);
        projectId = pid;
        projectName = (c.get as (k: string) => string | undefined)('projectName') ?? 'your project';
      } else {
        const resolvedProject = await resolveOwnedProject(c, db, userId);
        if ('response' in resolvedProject) return resolvedProject.response;
        const project = resolvedProject.project;
        projectId = project.id;
        projectName = project.name ?? 'your project';
      }

      const { data: settings } = await db
        .from('project_settings')
        .select('slack_channel_id, slack_webhook_url, slack_bot_token_ref')
        .eq('project_id', projectId)
        .maybeSingle();
      const ps = settings as Record<string, unknown> | null;
      const channelId =
        (ps?.slack_channel_id as string | null) || Deno.env.get('SLACK_CHANNEL_ID') || null;
      const webhookUrl = (ps?.slack_webhook_url as string | null) || null;

      let botToken: string | null = null;
      const tokenRef = ps?.slack_bot_token_ref as string | null;
      if (tokenRef) {
        const { data } = await db.rpc('vault_get_secret', { secret_id: tokenRef });
        botToken = typeof data === 'string' ? data : null;
      }
      if (!botToken) botToken = Deno.env.get('SLACK_BOT_TOKEN') ?? null;

      if (botToken && channelId) {
        const res = await fetch('https://slack.com/api/chat.postMessage', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            Authorization: `Bearer ${botToken}`,
          },
          body: JSON.stringify({
            channel: channelId,
            text: `🐛 Mushi test — Slack is wired up for *${projectName}*.`,
          }),
        });
        const json = (await res.json()) as { ok: boolean; error?: string };
        if (!json.ok)
          return c.json({ ok: true, data: { ok: false, error: json.error ?? 'Slack API error' } });
        return c.json({ ok: true, data: { ok: true } });
      }
      if (webhookUrl) {
        const res = await fetch(webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: `🐛 Mushi test — Slack is wired up for *${projectName}*.` }),
        });
        if (!res.ok)
          return c.json({ ok: true, data: { ok: false, error: `Webhook HTTP ${res.status}` } });
        return c.json({ ok: true, data: { ok: true } });
      }

      return c.json({
        ok: true,
        data: {
          ok: false,
          error:
            'No Slack channel or bot token configured. Use `mushi slack status` to check or visit /integrations → Add to Slack.',
        },
      });
    },
  );

  // ── Per-project Discord test endpoint ──────────────────────────────────────
  // POST /v1/admin/projects/:pid/integrations/discord/test
  // JWT or API key (mcp:read) so CLI can call it.
  app.post(
    '/v1/admin/projects/:pid/integrations/discord/test',
    adminOrApiKey({ scope: 'mcp:read' }),
    async (c) => {
      const pid = c.req.param('pid')!;
      const userId = c.get('userId') as string;
      const db = getServiceClient();

      const contextPid = (c.get as (k: string) => string | undefined)('projectId');
      let projectId: string;
      let displayName: string;
      if (contextPid) {
        if (contextPid !== pid)
          return c.json({ ok: false, error: 'API key does not belong to this project' }, 403);
        projectId = pid;
        displayName = (c.get as (k: string) => string | undefined)('projectName') ?? pid;
      } else {
        const resolvedProject = await resolveOwnedProject(c, db, userId);
        if ('response' in resolvedProject) return resolvedProject.response;
        const project = resolvedProject.project;
        projectId = project.id;
        displayName = project.name ?? pid;
      }

      const { data: settings } = await db
        .from('project_settings')
        .select('discord_webhook_url')
        .eq('project_id', projectId)
        .maybeSingle();
      const webhookUrl = (settings as Record<string, unknown> | null)?.discord_webhook_url as
        | string
        | null;
      if (!webhookUrl)
        return c.json(
          {
            ok: false,
            error: {
              code: 'NO_WEBHOOK_CONFIGURED',
              message: 'No Discord webhook URL is saved for this project. Paste one and click Save, then send a test.',
            },
          },
          400,
        );

      const { sendDiscordNotification } = await import('../../_shared/slack.ts');
      const startedAt = Date.now();
      const discordResult = await sendDiscordNotification(
        webhookUrl,
        `🐛 Mushi test — Discord is wired up for **${displayName}**.`,
      );
      await recordChannelTest(db, projectId, 'discord', discordResult.ok, discordResult.error ?? null, startedAt);
      if (!discordResult.ok)
        return c.json({ ok: false, error: discordResult.error ?? 'Discord test failed' }, 502);
      return c.json({ ok: true });
    },
  );

  // ── Per-project Teams test endpoint ────────────────────────────────────────
  // POST /v1/admin/projects/:pid/integrations/teams/test
  // JWT or API key (mcp:read) so CLI can call it.
  app.post(
    '/v1/admin/projects/:pid/integrations/teams/test',
    adminOrApiKey({ scope: 'mcp:read' }),
    async (c) => {
      const pid = c.req.param('pid')!;
      const userId = c.get('userId') as string;
      const db = getServiceClient();

      const contextPid = (c.get as (k: string) => string | undefined)('projectId');
      let projectId: string;
      let displayName: string;
      if (contextPid) {
        if (contextPid !== pid)
          return c.json({ ok: false, error: 'API key does not belong to this project' }, 403);
        projectId = pid;
        displayName = (c.get as (k: string) => string | undefined)('projectName') ?? pid;
      } else {
        const resolvedProject = await resolveOwnedProject(c, db, userId);
        if ('response' in resolvedProject) return resolvedProject.response;
        const project = resolvedProject.project;
        projectId = project.id;
        displayName = project.name ?? pid;
      }

      const { data: settings } = await db
        .from('project_settings')
        .select('teams_webhook_url')
        .eq('project_id', projectId)
        .maybeSingle();
      const webhookUrl = (settings as Record<string, unknown> | null)?.teams_webhook_url as
        | string
        | null;
      if (!webhookUrl)
        return c.json(
          {
            ok: false,
            error: {
              code: 'NO_WEBHOOK_CONFIGURED',
              message: 'No Microsoft Teams webhook URL is saved for this project. Paste one and click Save, then send a test.',
            },
          },
          400,
        );

      const { sendTeamsTestMessage } = await import('../../_shared/teams.ts');
      const startedAt = Date.now();
      const result = await sendTeamsTestMessage(webhookUrl, displayName);
      await recordChannelTest(db, projectId, 'teams', result.ok, result.error ?? null, startedAt);
      if (!result.ok) return c.json({ ok: false, error: result.error ?? 'Teams test failed' }, 502);
      return c.json({ ok: true });
    },
  );

  // GET|PUT /v1/admin/projects/:id/sdk-config — the console's widget editor,
  // and since 2026-11-22 MCP get_widget_settings / set_widget_settings and
  // `mushi widget show|set` (adminOrApiKey). Any member (or a key reaching
  // the project) reads; only owners and admins write (canManageProjectSdkConfig,
  // so a viewer or member key gets 403). The same values are public in
  // GET /v1/sdk/config, so a read leaks nothing new.
  async function sdkConfigAccess(
    c: Context,
    db: ReturnType<typeof getServiceClient>,
    projectId: string,
    write: boolean,
  ): Promise<{ canEdit: boolean } | Response> {
    const userId = c.get('userId') as string;
    const access = await callerCanAccessProject(c, db, userId, projectId);
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    }
    const canEdit = await canManageProjectSdkConfig(db, projectId, userId);
    if (write && !canEdit) {
      return c.json(
        {
          ok: false,
          error: {
            code: 'FORBIDDEN',
            message: 'Only project owners and admins can change the widget settings. Ask an owner or admin of this project.',
          },
        },
        403,
      );
    }
    return { canEdit };
  }

  /** Read the console columns, without the accent while its migration is pending. */
  async function readSdkConfigRow(db: ReturnType<typeof getServiceClient>, projectId: string) {
    const read = (select: string) =>
      db.from('project_settings').select(select).eq('project_id', projectId).maybeSingle();
    const first = await read(SDK_CONFIG_CONSOLE_SELECT);
    return isMissingAccentColumn(first.error) ? read(withoutAccentColumn(SDK_CONFIG_CONSOLE_SELECT)) : first;
  }

  app.get('/v1/admin/projects/:id/sdk-config', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const projectId = c.req.param('id')!;
    const db = getServiceClient();

    const access = await sdkConfigAccess(c, db, projectId, false);
    if (access instanceof Response) return access;

    const { data, error } = await readSdkConfigRow(db, projectId);
    if (error) return dbError(c, error);

    // Effective brandFooter (plan default when the column is NULL) so the
    // console toggle shows what the widget actually renders.
    const brandFooterDefault = await brandFooterDefaultForProject(db, projectId);
    return c.json({
      ok: true,
      data: {
        projectId,
        canEdit: access.canEdit,
        ...normalizeSdkConfig(data as SdkConfigRow | null, { brandFooterDefault }),
      },
    });
  });

  app.put('/v1/admin/projects/:id/sdk-config', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const projectId = c.req.param('id')!;
    const userId = c.get('userId') as string;
    const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
    const db = getServiceClient();

    const access = await sdkConfigAccess(c, db, projectId, true);
    if (access instanceof Response) return access;

    const invalid = sdkConfigUpdateErrors(body && typeof body === 'object' ? body : {});
    if (invalid.length > 0) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: invalid.join(' ') } }, 400);
    }

    // 60 saves an hour per app: generous for the console's Save button, a
    // ceiling for an agent looping on set_widget_settings.
    const limit = await claimTenantRateLimit(db, `sdk-config-write:${projectId}`, 60, 3600);
    if (!limit.allowed) {
      c.header('Retry-After', String(limit.retryAfterSec ?? 60));
      return c.json(
        { ok: false, error: { code: 'RATE_LIMITED', message: 'Too many widget setting changes for this app in the last hour. Try again later.' } },
        429,
      );
    }

    const updates = coerceSdkConfigUpdate(body);
    if ('sdk_widget_accent' in updates) {
      // A colour cannot be saved before the column exists; say so instead of a raw 500.
      const probe = await db.from('project_settings').select('sdk_widget_accent').limit(1);
      if (isMissingAccentColumn(probe.error)) {
        return c.json(
          { ok: false, error: { code: 'MIGRATION_PENDING', message: 'The widget colour needs a database update that is not applied yet (migration 20261122120000_sdk_widget_accent).' } },
          503,
        );
      }
    }
    const { error: writeError } = await db
      .from('project_settings')
      .upsert({ project_id: projectId, ...updates }, { onConflict: 'project_id' });
    if (writeError) return dbError(c, writeError);
    const { data, error } = await readSdkConfigRow(db, projectId);
    if (error) return dbError(c, error);

    await logAudit(
      db,
      projectId,
      userId,
      'settings.updated',
      'sdk_config',
      projectId,
      updates,
      { actorType: c.get('authMethod') === 'apiKey' ? 'api_key' : 'user' },
    ).catch(() => {});
    const brandFooterDefault = await brandFooterDefaultForProject(db, projectId);
    return c.json({
      ok: true,
      data: { projectId, canEdit: true, ...normalizeSdkConfig(data as SdkConfigRow, { brandFooterDefault }) },
    });
  });

  // ============================================================
  // C9: Bring-Your-Own-Key admin endpoints
  //
  // Customers register their own Anthropic / OpenAI keys per project. The raw
  // key never lands in `project_settings`; it is stashed in Supabase Vault and
  // only a `vault://<name>` reference is persisted. The pipeline (fast-filter,
  // classify-report, judge-batch) then dereferences via `resolveLlmKey`.
  // ============================================================

  // Single-key slots in project_settings. The list comes from _shared/byok.ts
  // so these routes accept exactly the providers the console can show a
  // legacy row for (it offers Delete and Test on every one of them).
  type ByokProvider = LegacyByokProvider;

  /** Every `byok_<provider>_*` column a legacy slot owns. */
  function legacyByokColumns(provider: ByokProvider): string[] {
    return [
      `byok_${provider}_key_ref`,
      `byok_${provider}_key_hint`,
      `byok_${provider}_key_added_at`,
      `byok_${provider}_key_last_used_at`,
      `byok_${provider}_test_status`,
      `byok_${provider}_tested_at`,
    ];
  }

  function badLegacyProviderBody(provider: string) {
    return {
      ok: false,
      error: {
        code: 'BAD_PROVIDER',
        message: `Mushi has no single-key slot for "${provider.slice(0, 40)}". Only ${LEGACY_BYOK_PROVIDERS.join(', ')} have one; manage other providers' keys in the key pool.`,
      },
    };
  }

  /**
   * Delete a legacy Vault secret only when nothing else still references it.
   * `vault_delete_secret` deletes by name even when a pooled key's
   * `vault_secret_id` is that same secret (BL-098). The RPC resolves the name
   * or uuid and calls `vault_delete_secret_if_unused`. Never fall back to the
   * unchecked delete: until migration 20261116090000 is applied the secret
   * stays in Vault. Callers clear their own ref first, so a `vault://<uuid>`
   * ref does not count as still in use.
   */
  async function deleteVaultSecretByNameIfUnused(
    db: ReturnType<typeof getServiceClient>,
    secretName: string,
    where: string,
    extra?: Record<string, unknown>,
  ): Promise<void> {
    try {
      const { error: vaultError } = await db.rpc('vault_delete_secret_by_name_if_unused', {
        secret_name: secretName,
      });
      if (vaultError) {
        log.warn(`vault_delete_secret_by_name_if_unused failed for ${where} (non-fatal)`, {
          ...extra,
          code: vaultError.code,
        });
      }
    } catch (err) {
      log.warn(`vault_delete_secret_by_name_if_unused failed for ${where} (non-fatal)`, {
        ...extra,
        error: String(err),
      });
    }
  }

  /**
   * Retire a provider's legacy credential: clear every legacy column, then
   * delete its Vault secret only when no pooled key still references it.
   * Used by DELETE /v1/admin/byok/:provider and when a pooled key supersedes
   * an identical legacy key. Columns are cleared first so a `vault://<uuid>`
   * ref does not look still in use to `vault_secret_in_use`.
   */
  async function clearLegacyByokCredential(
    db: ReturnType<typeof getServiceClient>,
    projectId: string,
    provider: ByokProvider,
  ): Promise<{ error: { message: string; code?: string } | null }> {
    const { data: current } = await db
      .from('project_settings')
      .select(`byok_${provider}_key_ref`)
      .eq('project_id', projectId)
      .maybeSingle();
    const ref = (current as Record<string, unknown> | null)?.[`byok_${provider}_key_ref`];
    const secretName =
      typeof ref === 'string' && ref.startsWith('vault://')
        ? ref.slice('vault://'.length)
        : byokSecretName(projectId, provider);

    const cleared: Record<string, null> = {};
    for (const column of legacyByokColumns(provider)) cleared[column] = null;
    if (provider === 'openai') cleared.byok_openai_base_url = null;
    const { error } = await db
      .from('project_settings')
      .upsert({ project_id: projectId, ...cleared }, { onConflict: 'project_id' });
    if (error) return { error };

    await deleteVaultSecretByNameIfUnused(db, secretName, 'legacy BYOK key', { provider });
    return { error: null };
  }

  /**
   * Whether a stored secret is the same credential as `candidate` (already
   * normalized). Stored values are normalized the same way, so a legacy key
   * saved before normalization existed (`OPENAI_API_KEY=sk-…`) still matches.
   * Comparison only: the stored value is never logged or returned.
   */
  function storedSecretMatches(
    provider: string,
    candidate: string,
    stored: string | null,
    baseUrl: string | null,
  ): boolean {
    if (!stored) return false;
    if (stored.trim() === candidate) return true;
    const cleaned = prepareByokSecret(provider, stored, { baseUrl });
    return cleaned.ok && cleaned.value === candidate;
  }

  async function readVaultSecretForCompare(
    db: ReturnType<typeof getServiceClient>,
    secretId: string,
  ): Promise<string | null> {
    const { data, error } = await db.rpc('vault_get_secret', { secret_id: secretId });
    if (error) {
      log.warn('vault_get_secret failed during BYOK duplicate check', { code: error.code });
      return null;
    }
    return typeof data === 'string' ? data : null;
  }

  /** The `vault://` name of a provider's legacy credential, when one is stored. */
  async function legacyByokRef(
    db: ReturnType<typeof getServiceClient>,
    projectId: string,
    provider: string,
  ): Promise<string | null> {
    if (!isLegacyByokProvider(provider)) return null;
    const { data } = await db
      .from('project_settings')
      .select(`byok_${provider}_key_ref`)
      .eq('project_id', projectId)
      .maybeSingle();
    const ref = (data as Record<string, unknown> | null)?.[`byok_${provider}_key_ref`];
    return typeof ref === 'string' && ref ? ref : null;
  }

  /**
   * Is `candidate` already saved for this project and provider? Checks every
   * pooled key (any status), including its organization's shared keys, and
   * the legacy credential.
   */
  async function findDuplicateByokKey(
    db: ReturnType<typeof getServiceClient>,
    owner: KeyOwner,
    provider: string,
    candidate: string,
    baseUrl: string | null,
  ): Promise<
    | { error: { message: string; code?: string } }
    | { pool: { key_hint: string | null; label: string | null } | null; legacy: boolean }
  > {
    const { data: rows, error } = await db
      .from('byok_keys')
      .select('id, vault_secret_id, key_hint, label')
      .or(keyOwnerFilter(owner))
      .eq('provider_slug', provider);
    if (error) return { error };
    const projectId = owner.projectId;
    for (const row of (rows ?? []) as Array<{
      vault_secret_id: string | null;
      key_hint: string | null;
      label: string | null;
    }>) {
      if (!row.vault_secret_id) continue;
      const stored = await readVaultSecretForCompare(db, row.vault_secret_id);
      if (storedSecretMatches(provider, candidate, stored, baseUrl)) {
        return { pool: { key_hint: row.key_hint, label: row.label }, legacy: false };
      }
    }
    const ref = await legacyByokRef(db, projectId, provider);
    if (!ref?.startsWith('vault://')) return { pool: null, legacy: false };
    const stored = await readVaultSecretForCompare(db, ref.slice('vault://'.length));
    return { pool: null, legacy: storedSecretMatches(provider, candidate, stored, baseUrl) };
  }

  function duplicateKeyMessage(existing: { key_hint: string | null; label: string | null }): string {
    const hint = existing.key_hint ?? existing.label;
    if (!hint) return 'This key is already saved.';
    return `This key is already saved (${hint.includes('…') ? hint : `…${hint}`}).`;
  }

  function byokSecretName(projectId: string, provider: ByokProvider): string {
    return `mushi/byok/${projectId}/${provider}`;
  }

  /** Display-only masked hint — never log or persist the full key. */
  function byokKeyHint(key: string): string {
    const k = key.trim();
    if (k.length <= 8) return '••••••••';
    const head = k.slice(0, Math.min(12, k.length - 4));
    return `${head}…${k.slice(-4)}`;
  }

  app.get('/v1/admin/byok', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: { keys: [] } }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data } = await db
      .from('project_settings')
      .select([...LEGACY_BYOK_PROVIDERS.flatMap(legacyByokColumns), 'byok_openai_base_url'].join(', '))
      .eq('project_id', project.id)
      .single();

    const row = (data as Record<string, unknown> | null) ?? {};
    const keys = LEGACY_BYOK_PROVIDERS.map((provider) => ({
      provider,
      configured: Boolean(row[`byok_${provider}_key_ref`]),
      addedAt: (row[`byok_${provider}_key_added_at`] as string | null) ?? null,
      lastUsedAt: (row[`byok_${provider}_key_last_used_at`] as string | null) ?? null,
      testStatus: (row[`byok_${provider}_test_status`] as string | null) ?? null,
      testedAt: (row[`byok_${provider}_tested_at`] as string | null) ?? null,
      keyHint: (row[`byok_${provider}_key_hint`] as string | null) ?? null,
      baseUrl: provider === 'openai' ? ((row.byok_openai_base_url as string | null) ?? null) : null,
    }));

    return c.json({ ok: true, data: { projectId: project.id, keys } });
  });

  // ============================================================
  // AI privacy (ADR 0096): which OpenRouter providers the project's own
  // OpenRouter keys may reach. off | no_training | zero_retention. Mushi's
  // own OpenRouter calls always ask for providers that don't train.
  // ============================================================

  app.get('/v1/admin/byok/ai-privacy', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: { openRouterPrivacy: 'off' } }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const { data, error } = await db
      .from('project_settings')
      .select('openrouter_privacy')
      .eq('project_id', resolvedProject.project.id)
      .maybeSingle();
    // Before migration 20261202270000 the column is missing: report 'off'.
    if (error && error.code !== '42703') return dbError(c, error);
    const level = parseOpenRouterPrivacy((data as { openrouter_privacy?: unknown } | null)?.openrouter_privacy);
    return c.json({ ok: true, data: { openRouterPrivacy: level } });
  });

  app.put('/v1/admin/byok/ai-privacy', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const body = (await c.req.json().catch(() => ({}))) as { openRouterPrivacy?: unknown };
    const level = body.openRouterPrivacy;
    if (level !== 'off' && level !== 'no_training' && level !== 'zero_retention') {
      return c.json(
        { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Pick off, no_training or zero_retention.' } },
        400,
      );
    }
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const viewerDenied = denyViewerWrite(c, resolvedProject.project.organization_role, 'change AI keys');
    if (viewerDenied) return viewerDenied;
    const projectId = resolvedProject.project.id;
    const { error } = await db
      .from('project_settings')
      .upsert({ project_id: projectId, openrouter_privacy: level }, { onConflict: 'project_id' });
    if (error?.code === 'PGRST204' || error?.code === '42703') {
      return c.json(
        { ok: false, error: { code: 'NOT_READY', message: 'This setting is not available yet. Try again after the next update.' } },
        503,
      );
    }
    if (error) return dbError(c, error);
    clearOpenRouterPrivacyCache(projectId);
    await logAudit(db, projectId, userId, 'settings.updated', 'byok', 'ai-privacy', {
      openRouterPrivacy: level,
    }).catch(() => {});
    return c.json({ ok: true, data: { openRouterPrivacy: level } });
  });

  // ============================================================
  // Firecrawl BYOK admin endpoints
  //
  // Firecrawl is a non-LLM provider (web scraping / search) used by the new
  // research page, fix-worker auto-augmentation, and the library-modernizer
  // cron. Same vault-indirection pattern as the LLM keys but its own column
  // set so the LLM resolver stays single-purpose.
  // ============================================================

  function firecrawlSecretName(projectId: string): string {
    return `mushi/byok/${projectId}/firecrawl`;
  }

  app.get('/v1/admin/byok/firecrawl', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: null }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const firecrawlCols =
      'byok_firecrawl_key_ref, byok_firecrawl_key_hint, byok_firecrawl_key_added_at, byok_firecrawl_key_last_used_at, byok_firecrawl_test_status, byok_firecrawl_tested_at, firecrawl_allowed_domains, firecrawl_max_pages_per_call';
    const readFirecrawl = (cols: string) =>
      db.from('project_settings').select(cols).eq('project_id', project.id).maybeSingle();
    // firecrawl_zdr arrives with migration 20261202270000; read without it until then.
    let firecrawlRead = await readFirecrawl(`${firecrawlCols}, firecrawl_zdr`);
    if (firecrawlRead.error?.code === '42703') firecrawlRead = await readFirecrawl(firecrawlCols);
    const data = firecrawlRead.data as Record<string, unknown> | null;

    return c.json({
      ok: true,
      data: {
        configured: Boolean(data?.byok_firecrawl_key_ref),
        keyHint: (data?.byok_firecrawl_key_hint as string | null) ?? null,
        addedAt: (data?.byok_firecrawl_key_added_at as string | null) ?? null,
        lastUsedAt: (data?.byok_firecrawl_key_last_used_at as string | null) ?? null,
        testStatus: (data?.byok_firecrawl_test_status as string | null) ?? null,
        testedAt: (data?.byok_firecrawl_tested_at as string | null) ?? null,
        allowedDomains: (data?.firecrawl_allowed_domains as string[] | null) ?? [],
        maxPagesPerCall: (data?.firecrawl_max_pages_per_call as number | null) ?? 5,
        // Ask Firecrawl to keep nothing (needs a Firecrawl team with ZDR). ADR 0096.
        zeroDataRetention: data?.firecrawl_zdr === true,
      },
    });
  });

  app.put('/v1/admin/byok/firecrawl', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const body = (await c.req.json().catch(() => ({}))) as {
      key?: string;
      allowedDomains?: string[];
      maxPagesPerCall?: number;
      zeroDataRetention?: boolean;
    };

    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const update: Record<string, unknown> = { project_id: project.id };
    let validation: Awaited<ReturnType<typeof probeByokKey>> | null = null;

    if (typeof body.key === 'string' && body.key.trim().length > 0) {
      const prepared = prepareByokSecret('firecrawl', body.key);
      if (!prepared.ok) {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: prepared.message } }, 400);
      }
      const key = prepared.value;
      const secretName = firecrawlSecretName(project.id);
      const { error: vaultErr } = await db.rpc('vault_store_secret', {
        secret_name: secretName,
        secret_value: key,
      });
      if (vaultErr) {
        log.error('vault_store_secret failed for firecrawl', { code: vaultErr.code });
        return c.json(
          {
            ok: false,
            error: {
              code: 'VAULT_WRITE_FAILED',
              message: 'The credential could not be stored securely.',
            },
          },
          500,
        );
      }
      update.byok_firecrawl_key_ref = `vault://${secretName}`;
      update.byok_firecrawl_key_hint = byokKeyHint(key);
      update.byok_firecrawl_key_added_at = new Date().toISOString();
      update.byok_firecrawl_key_last_used_at = null;
      validation = await probeByokKey('firecrawl', key);
      update.byok_firecrawl_test_status = validation.status;
      update.byok_firecrawl_tested_at = new Date().toISOString();
    }

    if (Array.isArray(body.allowedDomains)) {
      update.firecrawl_allowed_domains = body.allowedDomains
        .filter((d): d is string => typeof d === 'string')
        .map((d) => d.trim().toLowerCase())
        .filter((d) => d.length > 0 && d.length < 254)
        .slice(0, 50);
    }

    if (typeof body.maxPagesPerCall === 'number' && Number.isFinite(body.maxPagesPerCall)) {
      update.firecrawl_max_pages_per_call = Math.max(
        1,
        Math.min(50, Math.floor(body.maxPagesPerCall)),
      );
    }

    if (typeof body.zeroDataRetention === 'boolean') update.firecrawl_zdr = body.zeroDataRetention;

    const { error } = await db
      .from('project_settings')
      .upsert(update, { onConflict: 'project_id' });
    if (error) return dbError(c, error);

    if ('firecrawl_zdr' in update) {
      await logAudit(db, project.id, userId, 'settings.updated', 'byok', 'firecrawl', {
        firecrawlZdr: update.firecrawl_zdr,
      }).catch(() => {});
    }

    if (update.byok_firecrawl_key_ref) {
      try {
        await db.from('byok_audit_log').insert([
          {
            project_id: project.id,
            provider: 'firecrawl',
            action: 'rotated',
            actor_user_id: userId,
          },
          {
            project_id: project.id,
            provider: 'firecrawl',
            action: 'tested',
            actor_user_id: userId,
            meta: validation
              ? { status: validation.status, http_status: validation.httpStatus }
              : {},
          },
        ]);
      } catch {
        /* audit log is best-effort */
      }
      await logAudit(db, project.id, userId, 'settings.updated', 'byok', 'firecrawl', {
        provider: 'firecrawl',
      }).catch(() => {});
    }

    return c.json({
      ok: true,
      data: validation
        ? {
            validation: {
              status: validation.status,
              detail: validation.detail,
              httpStatus: validation.httpStatus,
              latencyMs: validation.latencyMs,
            },
          }
        : null,
    });
  });

  app.delete('/v1/admin/byok/firecrawl', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const secretName = firecrawlSecretName(project.id);
    const { error } = await db.from('project_settings').upsert(
      {
        project_id: project.id,
        byok_firecrawl_key_ref: null,
        byok_firecrawl_key_hint: null,
        byok_firecrawl_key_added_at: null,
        byok_firecrawl_key_last_used_at: null,
        byok_firecrawl_test_status: null,
        byok_firecrawl_tested_at: null,
      },
      { onConflict: 'project_id' },
    );

    if (error) return dbError(c, error);
    // After the ref is cleared, so a vault://<uuid> ref does not keep the secret.
    await deleteVaultSecretByNameIfUnused(db, secretName, 'firecrawl');

    try {
      await db.from('byok_audit_log').insert({
        project_id: project.id,
        provider: 'firecrawl',
        action: 'removed',
        actor_user_id: userId,
      });
    } catch {
      /* audit log is best-effort */
    }
    await logAudit(db, project.id, userId, 'settings.updated', 'byok', 'firecrawl', {
      provider: 'firecrawl',
      cleared: true,
    }).catch(() => {});

    return c.json({ ok: true });
  });

  app.post('/v1/admin/byok/firecrawl/test', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data: settings, error: settingsError } = await db
      .from('project_settings')
      .select('byok_firecrawl_key_ref')
      .eq('project_id', project.id)
      .maybeSingle();
    if (settingsError) return dbError(c, settingsError);
    if (!settings?.byok_firecrawl_key_ref) {
      return c.json(
        {
          ok: false,
          error: { code: 'KEY_NOT_CONFIGURED', message: 'No Firecrawl key is configured.' },
        },
        404,
      );
    }
    const secretRef = String(settings.byok_firecrawl_key_ref).replace(/^vault:\/\//, '');
    const { data: key, error: keyError } = await db.rpc('vault_get_secret', {
      secret_id: secretRef,
    });
    if (keyError || typeof key !== 'string') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'VAULT_READ_FAILED',
            message: 'The Firecrawl key could not be read from Vault.',
          },
        },
        500,
      );
    }
    const probe = await probeByokKey('firecrawl', key);

    const now = new Date().toISOString();
    await db.from('project_settings').upsert(
      {
        project_id: project.id,
        byok_firecrawl_test_status: probe.status,
        byok_firecrawl_tested_at: now,
      },
      { onConflict: 'project_id' },
    );

    try {
      await db.from('byok_audit_log').insert({
        project_id: project.id,
        provider: 'firecrawl',
        action: 'tested',
        actor_user_id: userId,
        meta: { status: probe.status, http_status: probe.httpStatus },
      });
      await db.from('integration_health_history').insert({
        project_id: project.id,
        kind: 'firecrawl',
        status: probe.status === 'ok' ? 'ok' : probe.status === 'error_quota' ? 'degraded' : 'down',
        latency_ms: probe.latencyMs,
        message: probe.detail,
        source: 'manual',
      });
    } catch {
      /* integration_health_history is best-effort */
    }

    return c.json({
      ok: true,
      data: {
        status: probe.status,
        hint: byokKeyHint(key),
        source: 'byok',
        latencyMs: probe.latencyMs,
        detail: probe.detail,
        testedAt: now,
      },
    });
  });

  // ============================================================
  // Browserbase BYOK admin endpoints
  // ============================================================

  function browserbaseSecretName(projectId: string): string {
    return `mushi/byok/${projectId}/browserbase`;
  }

  app.get('/v1/admin/byok/browserbase', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: null }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data, error } = await db
      .from('project_settings')
      .select(
        'byok_browserbase_key_ref, byok_browserbase_key_hint, byok_browserbase_key_added_at, byok_browserbase_key_last_used_at, byok_browserbase_test_status, byok_browserbase_tested_at, byok_browserbase_session_count',
      )
      .eq('project_id', project.id)
      .maybeSingle();
    if (error) return dbError(c, error);

    return c.json({
      ok: true,
      data: {
        configured: Boolean(data?.byok_browserbase_key_ref),
        keyHint: (data?.byok_browserbase_key_hint as string | null) ?? null,
        addedAt: (data?.byok_browserbase_key_added_at as string | null) ?? null,
        lastUsedAt: (data?.byok_browserbase_key_last_used_at as string | null) ?? null,
        testStatus: (data?.byok_browserbase_test_status as string | null) ?? null,
        testedAt: (data?.byok_browserbase_tested_at as string | null) ?? null,
        sessionCount: (data?.byok_browserbase_session_count as number | null) ?? 0,
      },
    });
  });

  app.put('/v1/admin/byok/browserbase', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const raw = (await c.req.json().catch(() => ({}))) as { key?: unknown };
    const prepared = prepareByokSecret('browserbase', raw.key);
    if (!prepared.ok) {
      return c.json({ ok: false, error: { code: 'INVALID_KEY', message: prepared.message } }, 400);
    }
    const key = prepared.value;

    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;
    const secretName = browserbaseSecretName(project.id);
    const { error: vaultError } = await db.rpc('vault_store_secret', {
      secret_name: secretName,
      secret_value: key,
    });
    if (vaultError) {
      log.error('vault_store_secret failed for browserbase', { code: vaultError.code });
      return c.json(
        {
          ok: false,
          error: {
            code: 'VAULT_WRITE_FAILED',
            message: 'The credential could not be stored securely.',
          },
        },
        500,
      );
    }

    const probe = await probeByokKey('browserbase', key);
    const now = new Date().toISOString();
    const { error } = await db.from('project_settings').upsert(
      {
        project_id: project.id,
        byok_browserbase_key_ref: `vault://${secretName}`,
        byok_browserbase_key_hint: byokKeyHint(key),
        byok_browserbase_key_added_at: now,
        byok_browserbase_key_last_used_at: null,
        byok_browserbase_test_status: probe.status,
        byok_browserbase_tested_at: now,
      },
      { onConflict: 'project_id' },
    );
    if (error) return dbError(c, error);

    try {
      const { error: auditError } = await db.from('byok_audit_log').insert([
        {
          project_id: project.id,
          provider: 'browserbase',
          action: 'rotated',
          actor_user_id: userId,
        },
        {
          project_id: project.id,
          provider: 'browserbase',
          action: 'tested',
          actor_user_id: userId,
          meta: { status: probe.status, http_status: probe.httpStatus },
        },
      ]);
      if (auditError) log.warn('byok_audit_log insert failed for browserbase (non-fatal)', { code: auditError.code });
    } catch {
      /* best-effort */
    }

    return c.json({
      ok: true,
      data: {
        validation: {
          status: probe.status,
          detail: probe.detail,
          httpStatus: probe.httpStatus,
          latencyMs: probe.latencyMs,
        },
      },
    });
  });

  app.delete('/v1/admin/byok/browserbase', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { error } = await db.from('project_settings').upsert(
      {
        project_id: project.id,
        byok_browserbase_key_ref: null,
        byok_browserbase_key_hint: null,
        byok_browserbase_key_added_at: null,
        byok_browserbase_key_last_used_at: null,
        byok_browserbase_test_status: null,
        byok_browserbase_tested_at: null,
      },
      { onConflict: 'project_id' },
    );
    if (error) return dbError(c, error);
    // After the ref is cleared, so a vault://<uuid> ref does not keep the secret.
    await deleteVaultSecretByNameIfUnused(db, browserbaseSecretName(project.id), 'browserbase');

    try {
      const { error: auditError } = await db.from('byok_audit_log').insert({
        project_id: project.id,
        provider: 'browserbase',
        action: 'removed',
        actor_user_id: userId,
      });
      if (auditError) log.warn('byok_audit_log insert failed for browserbase (non-fatal)', { code: auditError.code });
    } catch {
      /* best-effort */
    }
    return c.json({ ok: true });
  });

  app.post('/v1/admin/byok/browserbase/test', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data: settings, error: settingsError } = await db
      .from('project_settings')
      .select('byok_browserbase_key_ref')
      .eq('project_id', project.id)
      .maybeSingle();
    if (settingsError) return dbError(c, settingsError);
    if (!settings?.byok_browserbase_key_ref) {
      return c.json(
        {
          ok: false,
          error: { code: 'KEY_NOT_CONFIGURED', message: 'No Browserbase key is configured.' },
        },
        404,
      );
    }
    const secretRef = String(settings.byok_browserbase_key_ref).replace(/^vault:\/\//, '');
    const { data: key, error: keyError } = await db.rpc('vault_get_secret', {
      secret_id: secretRef,
    });
    if (keyError || typeof key !== 'string') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'VAULT_READ_FAILED',
            message: 'The Browserbase key could not be read from Vault.',
          },
        },
        500,
      );
    }

    const probe = await probeByokKey('browserbase', key);
    const now = new Date().toISOString();
    const { error: updateError } = await db.from('project_settings').upsert(
      {
        project_id: project.id,
        byok_browserbase_test_status: probe.status,
        byok_browserbase_tested_at: now,
      },
      { onConflict: 'project_id' },
    );
    if (updateError) return dbError(c, updateError);

    try {
      await db.from('byok_audit_log').insert({
        project_id: project.id,
        provider: 'browserbase',
        action: 'tested',
        actor_user_id: userId,
        meta: { status: probe.status, http_status: probe.httpStatus },
      });
    } catch {
      /* best-effort */
    }

    return c.json({
      ok: true,
      data: {
        status: probe.status,
        detail: probe.detail,
        httpStatus: probe.httpStatus,
        latencyMs: probe.latencyMs,
        testedAt: now,
      },
    });
  });

  // ============================================================
  // Generic legacy single-key routes: /v1/admin/byok/:provider
  //
  // Registered AFTER the dedicated Firecrawl and Browserbase handlers above on
  // purpose. Hono runs the first matching handler in registration order, so
  // when these came first they answered PUT/DELETE/test for firecrawl and
  // browserbase with BAD_PROVIDER, and the dedicated handlers (domain
  // settings, the panels' legacy fallback) were unreachable. They still
  // accept every legacy provider, so the console's legacy rows work through
  // either path.
  // ============================================================

  app.put('/v1/admin/byok/:provider', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const provider = c.req.param('provider')!;
    if (!isLegacyByokProvider(provider)) return c.json(badLegacyProviderBody(provider), 400);
    const body = (await c.req.json().catch(() => ({}))) as {
      key?: string;
      baseUrl?: string | null;
    };
    // Same normalization and format rules as the pool route and the console
    // form, so `OPENAI_API_KEY=sk-…` or a quoted paste is stored clean.
    const prepared = prepareByokSecret(provider, body?.key, {
      baseUrl: typeof body?.baseUrl === 'string' ? body.baseUrl : null,
    });
    if (!prepared.ok) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: prepared.message } }, 400);
    }
    const key = prepared.value;

    // baseUrl is OpenAI-only — schema constraint, also a defence against any
    // request smuggling a surprise field for `anthropic`.
    const rawBaseUrl =
      provider === 'openai' && typeof body?.baseUrl === 'string' ? body.baseUrl.trim() : '';
    let baseUrl: string | null = null;
    if (provider === 'openai') {
      const validation = validateOpenAiBaseUrl(
        rawBaseUrl || undefined,
        openAiCompatibleHostAllowlist(),
      );
      if (!validation.ok) {
        return c.json(
          { ok: false, error: { code: 'INVALID_BASE_URL', message: validation.message } },
          400,
        );
      }
      baseUrl = validation.value;
    }

    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const secretName = byokSecretName(project.id, provider);
    const { error: vaultErr } = await db.rpc('vault_store_secret', {
      secret_name: secretName,
      secret_value: key,
    });
    if (vaultErr) {
      log.error('vault_store_secret failed', { provider, code: vaultErr.code });
      return c.json(
        {
          ok: false,
          error: {
            code: 'VAULT_WRITE_FAILED',
            message: 'The credential could not be stored securely.',
          },
        },
        500,
      );
    }

    const now = new Date().toISOString();
    const hint = byokKeyHint(key);
    const probe = await probeByokKey(provider, key, baseUrl ?? undefined);
    const update: Record<string, string | null> = {
      [`byok_${provider}_key_ref`]: `vault://${secretName}`,
      [`byok_${provider}_key_hint`]: hint,
      [`byok_${provider}_key_added_at`]: now,
      [`byok_${provider}_key_last_used_at`]: null,
      [`byok_${provider}_test_status`]: probe.status,
      [`byok_${provider}_tested_at`]: now,
    };
    if (provider === 'openai') {
      update.byok_openai_base_url = baseUrl;
    }
    const { error: upsertErr } = await db
      .from('project_settings')
      .upsert({ project_id: project.id, ...update }, { onConflict: 'project_id' });
    if (upsertErr) {
      return dbError(c, upsertErr);
    }

    // 'rotated' covers the upsert path (replacing a prior key); 'added' for first-time.
    // We don't have a cheap pre-read of the existing ref here, so log as 'rotated'
    // — both are auditable mutations and the meta.added_at preserves first-seen.
    //
    // NOTE: PostgrestBuilder is a thenable (`.then` only) — it does NOT expose
    // `.catch()`. Chaining `.catch(() => {})` on `.insert(...)` throws
    // `TypeError: .catch is not a function`, which bubbles to the Hono onError
    // handler and erases the successful upsert above. Use try/await instead.
    try {
      await db.from('byok_audit_log').insert([
        {
          project_id: project.id,
          provider,
          action: 'rotated',
          actor_user_id: userId,
          meta: { added_at: now },
        },
        {
          project_id: project.id,
          provider,
          action: 'tested',
          actor_user_id: userId,
          meta: { status: probe.status, http_status: probe.httpStatus },
        },
      ]);
    } catch {
      /* audit log is best-effort */
    }
    await logAudit(db, project.id, userId, 'settings.updated', 'byok', provider, {
      provider,
    }).catch(() => {});

    return c.json({
      ok: true,
      data: {
        provider,
        configured: true,
        addedAt: now,
        hint,
        keyHint: hint,
        validation: {
          status: probe.status,
          detail: probe.detail,
          httpStatus: probe.httpStatus,
          latencyMs: probe.latencyMs,
        },
      },
    });
  });

  app.delete('/v1/admin/byok/:provider', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const provider = c.req.param('provider')!;
    if (!isLegacyByokProvider(provider)) return c.json(badLegacyProviderBody(provider), 400);
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { error } = await clearLegacyByokCredential(db, project.id, provider);
    if (error) return dbError(c, error);

    try {
      await db
        .from('byok_audit_log')
        .insert({ project_id: project.id, provider, action: 'removed', actor_user_id: userId });
    } catch {
      /* audit log is best-effort */
    }
    await logAudit(db, project.id, userId, 'settings.updated', 'byok', provider, {
      provider,
      cleared: true,
    }).catch(() => {});

    return c.json({ ok: true });
  });

  /**
   * POST /v1/admin/byok/:provider/test
   *
   * Probe the BYOK key with the cheapest possible call to confirm:
   *   1. The key authenticates (not 401/403).
   *   2. The endpoint is reachable (no DNS/CORS/baseUrl typo).
   *   3. There's quota left (not 429).
   *
   * Persists the outcome (ok / error_auth / error_network / error_quota) to
   * project_settings so the chip stays accurate across reloads. Never logs the
   * key, only the last 4 chars (the BYOK resolver hint).
   *
   * Cost: ~ $0.0001 — uses Anthropic /v1/models or OpenAI /v1/models, both of
   * which are free metadata calls.
   */
  app.post('/v1/admin/byok/:provider/test', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const provider = c.req.param('provider')!;
    if (!isLegacyByokProvider(provider)) return c.json(badLegacyProviderBody(provider), 400);

    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data: settings, error: settingsError } = await db
      .from('project_settings')
      .select(
        provider === 'openai'
          ? 'byok_openai_key_ref, byok_openai_base_url'
          : `byok_${provider}_key_ref`,
      )
      .eq('project_id', project.id)
      .maybeSingle();
    if (settingsError) return dbError(c, settingsError);
    const settingsRow = settings as unknown as Record<string, string | null> | null;
    const ref = settingsRow?.[`byok_${provider}_key_ref`];
    if (!ref) {
      return c.json(
        {
          ok: false,
          error: { code: 'NO_KEY', message: 'No BYOK key is configured.' },
        },
        400,
      );
    }
    const secretRef = String(ref).replace(/^vault:\/\//, '');
    const { data: key, error: keyError } = await db.rpc('vault_get_secret', {
      secret_id: secretRef,
    });
    if (keyError || typeof key !== 'string') {
      return c.json(
        {
          ok: false,
          error: {
            code: 'VAULT_READ_FAILED',
            message: 'The provider key could not be read from Vault.',
          },
        },
        500,
      );
    }
    let baseUrl: string | undefined;
    if (provider === 'openai') {
      const baseUrlValidation = validateOpenAiBaseUrl(
        settingsRow?.byok_openai_base_url ?? undefined,
        openAiCompatibleHostAllowlist(),
      );
      if (!baseUrlValidation.ok) {
        return c.json(
          { ok: false, error: { code: 'INVALID_BASE_URL', message: baseUrlValidation.message } },
          400,
        );
      }
      baseUrl = baseUrlValidation.value;
    }
    const probe = await probeByokKey(provider, key, baseUrl);
    const now = new Date().toISOString();
    await db.from('project_settings').upsert(
      {
        project_id: project.id,
        [`byok_${provider}_test_status`]: probe.status,
        [`byok_${provider}_tested_at`]: now,
      },
      { onConflict: 'project_id' },
    );

    // Mirror to integration_health_history so the IntegrationsPage sparkline
    // shows BYOK key probes alongside Sentry/Langfuse/GitHub.
    await db.from('integration_health_history').insert({
      project_id: project.id,
      kind: provider,
      status: probe.status === 'ok' ? 'ok' : probe.status === 'error_quota' ? 'degraded' : 'down',
      latency_ms: probe.latencyMs,
      message: probe.detail,
      source: 'manual',
    });

    try {
      await db.from('byok_audit_log').insert({
        project_id: project.id,
        provider,
        action: 'tested',
        actor_user_id: userId,
        meta: { status: probe.status, http_status: probe.httpStatus },
      });
    } catch {
      /* best-effort */
    }

    return c.json({
      ok: true,
      data: {
        provider,
        status: probe.status,
        hint: byokKeyHint(key),
        source: 'byok',
        baseUrl: baseUrl ?? null,
        httpStatus: probe.httpStatus,
        latencyMs: probe.latencyMs,
        detail: probe.detail,
        testedAt: now,
      },
    });
  });

  // ============================================================
  // Research page admin endpoints
  //
  // Manual web research powered by Firecrawl. Admin types a query, we hit
  // Firecrawl, persist the session + snippets, and let the user attach any
  // snippet to a specific report as triage evidence.
  // ============================================================

  app.post('/v1/admin/research/search', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const body = (await c.req.json().catch(() => ({}))) as {
      query?: string;
      domains?: string[];
      limit?: number;
    };
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (query.length < 2 || query.length > 500) {
      return c.json(
        {
          ok: false,
          error: { code: 'BAD_QUERY', message: 'Query must be between 2 and 500 characters.' },
        },
        400,
      );
    }

    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { firecrawlSearch } = await import('../../_shared/firecrawl.ts');

    let results: Array<{ url: string; title: string; snippet: string; markdown?: string }> = [];
    let errCode: string | null = null;
    try {
      results = await firecrawlSearch(db, project.id, query, {
        domains: Array.isArray(body.domains)
          ? body.domains.filter((d): d is string => typeof d === 'string')
          : undefined,
        limit: typeof body.limit === 'number' ? body.limit : 5,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg === 'FIRECRAWL_NOT_CONFIGURED') {
        return c.json(
          {
            ok: false,
            error: {
              code: 'FIRECRAWL_NOT_CONFIGURED',
              message: 'Add a Firecrawl API key in Settings → BYOK first.',
            },
          },
          412,
        );
      }
      if (msg === 'FIRECRAWL_AUTH_FAILED') {
        return c.json(
          {
            ok: false,
            error: {
              code: 'FIRECRAWL_AUTH_FAILED',
              message: 'Firecrawl rejected the key. Check Settings → BYOK.',
            },
          },
          401,
        );
      }
      if (msg === 'FIRECRAWL_RATE_LIMITED') {
        return c.json(
          {
            ok: false,
            error: { code: 'RATE_LIMITED', message: 'Firecrawl rate-limited. Try again shortly.' },
          },
          429,
        );
      }
      errCode = msg;
      log.warn('research search failed', { projectId: project.id, error: msg });
      return c.json({ ok: false, error: { code: 'SEARCH_FAILED', message: msg } }, 502);
    }

    const { data: session, error: sErr } = await db
      .from('research_sessions')
      .insert({
        project_id: project.id,
        query,
        mode: 'search',
        domains: Array.isArray(body.domains) ? body.domains : [],
        result_count: results.length,
        created_by: userId,
      })
      .select('id, created_at')
      .single();

    if (sErr || !session) {
      return dbError(c, sErr ?? { message: 'Failed to persist session' });
    }

    if (results.length > 0) {
      await db.from('research_snippets').insert(
        results.map((r) => ({
          session_id: session.id,
          project_id: project.id,
          url: r.url,
          title: r.title,
          snippet: r.snippet,
          markdown: r.markdown ?? null,
        })),
      );
    }

    await logAudit(db, project.id, userId, 'settings.updated', 'research', session.id, {
      query: query.slice(0, 120),
      results: results.length,
    }).catch(() => {});

    const { data: snippets } = await db
      .from('research_snippets')
      .select('id, url, title, snippet, attached_to_report_id')
      .eq('session_id', session.id)
      .order('created_at', { ascending: true });

    return c.json({
      ok: true,
      data: {
        sessionId: session.id,
        createdAt: session.created_at,
        query,
        results: snippets ?? [],
        errCode,
      },
    });
  });

  app.get('/v1/admin/research/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      sessions: 0,
      snippets: 0,
      attached: 0,
      unattachedSnippets: 0,
      lastSessionAt: null as string | null,
      daysSinceLastSearch: null as number | null,
      firecrawlConfigured: false,
      firecrawlReady: false,
      firecrawlTestStatus: null as string | null,
      firecrawlKeyHint: null as string | null,
      allowedDomainsCount: 0,
      maxPagesPerCall: 5,
      topPriority: 'no_project' as
        | 'no_project'
        | 'firecrawl_not_configured'
        | 'firecrawl_auth_failed'
        | 'firecrawl_error'
        | 'firecrawl_untested'
        | 'ready_no_sessions'
        | 'unattached_snippets'
        | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    };

    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: empty });
    }

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({
          ok: true,
          data: { ...empty, hasAnyProject: true, projectCount: projectIds.length },
        }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;
    const pid = project.id;

    const [
      { count: sessionCount },
      { count: snippetCount },
      { count: attachedCount },
      { data: lastSessionRow },
      { data: settingsRow },
      { data: pooledFirecrawlRows },
      { data: latestUnattachedRow },
    ] = await Promise.all([
      db
        .from('research_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid),
      db
        .from('research_snippets')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid),
      db
        .from('research_snippets')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid)
        .not('attached_to_report_id', 'is', null),
      db
        .from('research_sessions')
        .select('created_at')
        .eq('project_id', pid)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      db
        .from('project_settings')
        .select(
          'byok_firecrawl_key_ref, byok_firecrawl_key_hint, byok_firecrawl_test_status, firecrawl_allowed_domains, firecrawl_max_pages_per_call',
        )
        .eq('project_id', pid)
        .maybeSingle(),
      db
        .from('byok_keys')
        .select('key_hint, test_status, status, cooldown_until, priority, project_id, organization_id')
        // The project's own keys, its organization's shared ones (ADR 0023)
        // and its organization owners' universal ones (ADR 0031).
        .or(keyOwnerFilter(await appKeyOwner(db, project)))
        .eq('provider_slug', 'firecrawl')
        .order('priority', { ascending: true })
        .order('created_at', { ascending: true }),
      // The session holding the newest unattached snippet: "Attach evidence"
      // opens it, instead of an empty Search tab.
      db
        .from('research_snippets')
        .select('session_id')
        .eq('project_id', pid)
        .is('attached_to_report_id', null)
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const sessions = sessionCount ?? 0;
    const latestUnattachedSessionId = (latestUnattachedRow?.session_id as string | null) ?? null;
    const snippets = snippetCount ?? 0;
    const attached = attachedCount ?? 0;
    const unattachedSnippets = Math.max(0, snippets - attached);
    const lastSessionAt = (lastSessionRow?.created_at as string | null) ?? null;
    const daysSinceLastSearch = lastSessionAt
      ? Math.floor((Date.now() - new Date(lastSessionAt).getTime()) / (24 * 60 * 60 * 1000))
      : null;

    // The app's own key first, then its organization's shared one (ADR 0023).
    const poolRows = ownKeysFirst((pooledFirecrawlRows ?? []) as Array<{
      key_hint: string | null;
      test_status: 'ok' | 'error_auth' | 'error_network' | 'error_quota' | null;
      status: 'pending_validation' | 'active' | 'disabled' | 'quota_exhausted' | 'auth_failed';
      cooldown_until: string | null;
      project_id: string | null;
      priority: number | null;
    }>);
    const runnablePoolRow = poolRows.find((row) => isRunnableByokPoolState(row)) ?? null;
    const diagnosticPoolRow = runnablePoolRow ?? poolRows[0] ?? null;
    const legacyConfigured = Boolean(settingsRow?.byok_firecrawl_key_ref);
    const legacyTestStatus = (settingsRow?.byok_firecrawl_test_status as string | null) ?? null;
    const legacyReady = legacyConfigured && legacyTestStatus === 'ok';
    const firecrawlConfigured = poolRows.length > 0 || legacyConfigured;
    const firecrawlReady = Boolean(runnablePoolRow || legacyReady);
    const firecrawlTestStatus =
      (runnablePoolRow?.test_status as string | null) ??
      (legacyReady ? legacyTestStatus : null) ??
      (diagnosticPoolRow?.test_status as string | null) ??
      legacyTestStatus;
    const firecrawlKeyHint =
      (runnablePoolRow?.key_hint as string | null) ??
      (legacyReady ? (settingsRow?.byok_firecrawl_key_hint as string | null) : null) ??
      (diagnosticPoolRow?.key_hint as string | null) ??
      (settingsRow?.byok_firecrawl_key_hint as string | null) ??
      '';
    const allowedDomains = (settingsRow?.firecrawl_allowed_domains as string[] | null) ?? [];
    const maxPagesPerCall = (settingsRow?.firecrawl_max_pages_per_call as number | null) ?? 5;

    let topPriority = empty.topPriority;
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = null;

    if (!firecrawlConfigured) {
      topPriority = 'firecrawl_not_configured';
      topPriorityLabel =
        'Add a BYOK Firecrawl API key in Settings → Firecrawl before running web research.';
      topPriorityTo = '/settings?tab=byok#key-firecrawl';
    } else if (firecrawlTestStatus === 'error_auth') {
      topPriority = 'firecrawl_auth_failed';
      topPriorityLabel = `Firecrawl rejected key ${firecrawlKeyHint} — re-test in Settings.`;
      topPriorityTo = '/settings?tab=byok#key-firecrawl';
    } else if (firecrawlTestStatus && firecrawlTestStatus !== 'ok') {
      topPriority = 'firecrawl_error';
      topPriorityLabel = `Firecrawl test status: ${firecrawlTestStatus} — fix connectivity or quota in Settings.`;
      topPriorityTo = '/settings?tab=byok#key-firecrawl';
    } else if (firecrawlConfigured && !firecrawlTestStatus) {
      topPriority = 'firecrawl_untested';
      topPriorityLabel = 'Key saved but not tested — run Test connection in Settings → Firecrawl.';
      topPriorityTo = '/settings?tab=byok#key-firecrawl';
    } else if (sessions === 0) {
      topPriority = 'ready_no_sessions';
      topPriorityLabel = `Firecrawl ready · ${allowedDomains.length} allowed domain${allowedDomains.length === 1 ? '' : 's'} · run your first search.`;
      topPriorityTo = '/research?tab=search';
    } else if (unattachedSnippets > 0) {
      topPriority = 'unattached_snippets';
      topPriorityLabel = `${unattachedSnippets} snippet${unattachedSnippets === 1 ? '' : 's'} not attached to reports — open the search and attach each to its report.`;
      topPriorityTo = latestUnattachedSessionId
        ? `/research?tab=search&session=${encodeURIComponent(latestUnattachedSessionId)}`
        : '/research?tab=history';
    } else {
      topPriority = 'healthy';
      topPriorityLabel = `${sessions} session${sessions === 1 ? '' : 's'} · ${attached} attached · last search ${daysSinceLastSearch ?? 0}d ago.`;
      topPriorityTo = '/research?tab=history';
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName: project.name ?? null,
        projectCount: projectIds.length,
        sessions,
        snippets,
        attached,
        unattachedSnippets,
        latestUnattachedSessionId,
        lastSessionAt,
        daysSinceLastSearch,
        firecrawlConfigured,
        firecrawlReady,
        firecrawlTestStatus,
        firecrawlKeyHint: firecrawlKeyHint || null,
        allowedDomainsCount: allowedDomains.length,
        maxPagesPerCall,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  app.get('/v1/admin/research/sessions', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const limit = Math.min(parseInt(c.req.query('limit') ?? '20', 10), 100);
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: { sessions: [] } }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data: sessions, error } = await db
      .from('research_sessions')
      .select('id, query, mode, result_count, created_at, created_by')
      .eq('project_id', project.id)
      .order('created_at', { ascending: false })
      .limit(limit);

    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { sessions: sessions ?? [] } });
  });

  app.get('/v1/admin/research/sessions/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const sessionId = c.req.param('id')!;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data: session, error: sErr } = await db
      .from('research_sessions')
      .select('id, query, mode, domains, result_count, created_at')
      .eq('id', sessionId)
      .eq('project_id', project.id)
      .maybeSingle();
    if (sErr) return dbError(c, sErr);
    if (!session) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);

    const { data: snippets } = await db
      .from('research_snippets')
      .select('id, url, title, snippet, attached_to_report_id, attached_at')
      .eq('session_id', session.id)
      .order('created_at', { ascending: true });

    return c.json({ ok: true, data: { session, snippets: snippets ?? [] } });
  });

  app.post('/v1/admin/research/snippets/:id/attach', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const snippetId = c.req.param('id')!;
    const body = (await c.req.json().catch(() => ({}))) as { reportId?: string };
    const reportId = typeof body.reportId === 'string' ? body.reportId : '';
    if (!reportId) {
      return c.json(
        { ok: false, error: { code: 'BAD_REQUEST', message: 'reportId is required' } },
        400,
      );
    }

    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data: report } = await db
      .from('reports')
      .select('id')
      .eq('id', reportId)
      .eq('project_id', project.id)
      .maybeSingle();
    if (!report) return c.json({ ok: false, error: { code: 'REPORT_NOT_FOUND' } }, 404);

    const { error } = await db
      .from('research_snippets')
      .update({
        attached_to_report_id: reportId,
        attached_at: new Date().toISOString(),
        attached_by: userId,
      })
      .eq('id', snippetId)
      .eq('project_id', project.id);

    if (error) return dbError(c, error);

    await logAudit(db, project.id, userId, 'report.triaged', 'research_snippet', snippetId, {
      reportId,
    }).catch(() => {});
    return c.json({ ok: true });
  });

  // ============================================================
  // Phase 0: Multi-key BYOK pool endpoints
  // ============================================================

  /**
   * GET /v1/admin/byok/keys
   * List all BYOK keys for the project, ordered by provider + priority.
   */
  /**
   * GET /v1/admin/byok/credits
   * Remaining credits per key, read from the provider where it publishes a
   * balance (Firecrawl, OpenRouter), plus the last 30 days of AI spend Mushi
   * recorded for each provider. Free reads; nothing is charged.
   */
  app.get('/v1/admin/byok/credits', adminOrApiKey(), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const apiKeyProjectId =
      c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined;
    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: { keys: [], spend30d: [] } }),
      ...(apiKeyProjectId ? { overrideProjectId: apiKeyProjectId } : {}),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString();
    const [keysRes, spendRes] = await Promise.all([
      db
        .from('byok_keys')
        .select(withOwnerUserColumn('id, provider_slug, key_hint, label, base_url, vault_secret_id, status', await ownerUserColumnReady(db)))
        .or(keyOwnerFilter(await appKeyOwner(db, project)))
        .in('status', ['active', 'quota_exhausted']),
      db
        .from('llm_invocations')
        .select('used_model, cost_usd, input_tokens, output_tokens, key_source')
        .eq('project_id', project.id)
        .gte('created_at', since)
        .limit(20000),
    ]);
    if (keysRes.error) return dbError(c, keysRes.error);
    if (spendRes.error) return dbError(c, spendRes.error);

    const creditsViewer = c.get('authMethod') === 'jwt' ? (c.get('userId') as string | undefined) : undefined;
    const keys = await Promise.all(
      ((keysRes.data ?? []) as unknown as Array<Record<string, unknown>>).map(async (k) => {
        // Another owner's universal key (ADR 0031) is never decrypted here:
        // its balance is theirs to read.
        const othersUniversal = Boolean(k.owner_user_id) && k.owner_user_id !== creditsViewer;
        const { data: secret } = othersUniversal
          ? { data: null }
          : await db.rpc('vault_get_secret', { secret_id: k.vault_secret_id });
        const credits = othersUniversal
          ? ({ kind: 'unavailable', reason: "Only the key's owner sees its balance." } as const)
          : typeof secret === 'string'
            ? await fetchProviderCredits(k.provider_slug as string, secret, k.base_url as string | null)
            : ({ kind: 'error', message: 'The key could not be read from Vault.' } as const);
        return {
          id: k.id,
          provider: k.provider_slug,
          hint: k.key_hint,
          label: k.label,
          openRouter: k.provider_slug === 'openrouter' || isOpenRouterBaseUrl(k.base_url as string | null),
          credits,
        };
      }),
    );

    const byProvider = new Map<string, { provider: string; calls: number; costUsd: number; unpricedCalls: number; inputTokens: number; outputTokens: number; byokCalls: number }>();
    for (const row of spendRes.data ?? []) {
      // A vendor-prefixed id (`openai/gpt-5.4`) is what Mushi sends to OpenRouter.
      const usedModel = (row.used_model as string | null) ?? '';
      const provider = usedModel.includes('/') ? 'openrouter' : providerFromModel(usedModel);
      const cur = byProvider.get(provider) ?? { provider, calls: 0, costUsd: 0, unpricedCalls: 0, inputTokens: 0, outputTokens: 0, byokCalls: 0 };
      cur.calls++;
      // cost_usd NULL = no price in the shared catalog: counted, not added as $0.
      if (row.cost_usd == null) cur.unpricedCalls++;
      else cur.costUsd += Number(row.cost_usd);
      cur.inputTokens += Number(row.input_tokens ?? 0);
      cur.outputTokens += Number(row.output_tokens ?? 0);
      if (row.key_source === 'byok') cur.byokCalls++;
      byProvider.set(provider, cur);
    }
    const spend30d = [...byProvider.values()].map((v) => ({ ...v, costUsd: Math.round(v.costUsd * 10000) / 10000 }));

    return c.json({ ok: true, data: { projectId: project.id, keys, spend30d, since } });
  });

  app.get('/v1/admin/byok/keys', adminOrApiKey(), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    // API-key callers (CLI/MCP) are bound to a single project; scope to it so
    // they don't accidentally read a different owned project's pool. JWT
    // (console) callers keep the header/query/first-project resolution.
    const apiKeyProjectId =
      c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined;
    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: { keys: [] } }),
      ...(apiKeyProjectId ? { overrideProjectId: apiKeyProjectId } : {}),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;
    const owner = await manageKeyOwner(c, db, project);
    // Whose universal keys serve this app: its organization's owners (ADR 0031).
    const appOwners = new Set((await appKeyOwner(db, project)).universalUserIds ?? []);

    const [poolResult, legacyResult] = await Promise.all([
      db
        .from('byok_keys')
        .select(
          withOwnerUserColumn(
            'id, provider_slug, label, priority, status, cooldown_until, exhausted_until, key_hint, base_url, last_tested_at, last_used_at, test_status, created_at, rotated_at, project_id, organization_id, created_by',
            await ownerUserColumnReady(db),
          ),
        )
        .or(keyOwnerFilter(owner))
        .order('provider_slug', { ascending: true })
        .order('priority', { ascending: true }),
      db
        .from('project_settings')
        .select([...LEGACY_BYOK_PROVIDERS.flatMap(legacyByokColumns), 'byok_openai_base_url'].join(', '))
        .eq('project_id', project.id)
        .maybeSingle(),
    ]);

    if (poolResult.error) return dbError(c, poolResult.error);
    if (legacyResult.error) return dbError(c, legacyResult.error);

    // expires_at arrives with migration 20261004150000. Read it on its own so
    // a database without the column still lists keys (with no known expiry).
    const expiryById = new Map<string, string | null>();
    const expiryResult = await db
      .from('byok_keys')
      .select('id, expires_at')
      .or(keyOwnerFilter(owner));
    if (!expiryResult.error) {
      for (const row of (expiryResult.data ?? []) as Array<{ id: string; expires_at?: string | null }>) {
        expiryById.set(row.id, row.expires_at ?? null);
      }
    }
    // Which of the apps' repos each Cursor key's account reaches (cursor-repo-reach.ts). Read on its
    // own like expires_at: before migration 20261201170000 the list still loads, with no reach line.
    const cursorIds = ((poolResult.data ?? []) as unknown as Array<{ id: string; provider_slug: string }>)
      .filter((k) => k.provider_slug === 'cursor')
      .map((k) => k.id);
    const reachById = cursorIds.length ? await loadCursorReach(db, cursorIds) : new Map();
    // ADR 0109: each Cursor key's usage meter, read on its own (no columns before migration 20261204620000).
    const usageById = new Map<string, { usage: ReturnType<typeof storedUsage>; usageReadAt: string | null; usageReadError: string | null; usageMeter: boolean }>();
    if (cursorIds.length) {
      const usageResult = await db.from('byok_keys').select('id, usage_reading, usage_read_at, usage_read_error, usage_meter').in('id', cursorIds);
      if (!usageResult.error) {
        for (const r of (usageResult.data ?? []) as Array<{ id: string; usage_reading?: unknown; usage_read_at?: string | null; usage_read_error?: string | null; usage_meter?: boolean | null }>) {
          usageById.set(r.id, { usage: storedUsage(r.usage_reading), usageReadAt: r.usage_read_at ?? null, usageReadError: r.usage_read_error ?? null, usageMeter: r.usage_meter !== false });
        }
      }
    }
    let orgRepos: string[] = [];
    let appRepos: string[] = [];
    if (reachById.size > 0) {
      const orgProjects = project.organization_id
        ? ((await db.from('projects').select('id').eq('organization_id', project.organization_id)).data ?? []) as Array<{ id: string }>
        : [];
      const ids = [...new Set([project.id, ...orgProjects.map((p) => p.id)])];
      const { data: repoRows } = await db.from('project_repos').select('project_id, repo_url').in('project_id', ids);
      const rows = (repoRows ?? []) as Array<{ project_id: string; repo_url: string | null }>;
      orgRepos = rows.map((r) => r.repo_url).filter((u): u is string => !!u);
      appRepos = rows.filter((r) => r.project_id === project.id).map((r) => r.repo_url).filter((u): u is string => !!u);
    }
    // Own keys first, then the organization's shared keys (ADR 0023), then
    // universal ones (ADR 0031). Who owns a universal key is not returned:
    // only whether it is the caller's and whether it serves this app.
    const viewerId = c.get('authMethod') === 'jwt' ? (c.get('userId') as string | undefined) : undefined;
    // Owner emails only for the user-level keys this viewer added but does not own (rare: a seed account's).
    const seedOwnerEmails = new Map<string, string>();
    const foreignOwners = [...new Set(((poolResult.data ?? []) as unknown as Array<{ owner_user_id?: string | null; created_by?: string | null }>)
      .filter((k) => viewerId && k.owner_user_id && k.owner_user_id !== viewerId && k.created_by === viewerId)
      .map((k) => k.owner_user_id as string))].slice(0, 5);
    for (const id of foreignOwners) {
      const email = (await db.auth.admin.getUserById(id).catch(() => ({ data: null }))).data?.user?.email;
      if (email) seedOwnerEmails.set(id, email);
    }
    const scopeRank: Record<KeyScope, number> = { project: 0, organization: 1, universal: 2 };
    const poolKeys = ((poolResult.data ?? []) as unknown as Array<Record<string, unknown>>)
      .map(({ owner_user_id: keyOwnerId, project_id: keyProjectId, created_by: keyCreatedBy, ...key }) => {
        const scope = rowScope({
          project_id: keyProjectId as string | null,
          organization_id: key.organization_id as string | null,
        });
        return {
          ...key,
          scope,
          // Only the user who added a key may make it universal (ADR 0031);
          // the console offers "All my apps" on those rows only.
          addedByMe: Boolean(viewerId) && keyCreatedBy === viewerId,
          ...(scope === 'universal'
            ? {
                ownedByMe: Boolean(viewerId) && keyOwnerId === viewerId,
                servesThisApp: appOwners.has(String(keyOwnerId)),
                // "Move to this workspace" (mayMoveUniversalKey): its owner, or the person who added it
                // when the owner is a test or seed account.
                movableByMe: mayMoveUniversalKey({
                  viewerId,
                  ownerUserId: keyOwnerId as string | null,
                  createdBy: keyCreatedBy as string | null,
                  ownerEmail: seedOwnerEmails.get(String(keyOwnerId)) ?? null,
                }),
              }
            : {}),
          expires_at: expiryById.get(String(key.id)) ?? null,
          // A Cursor key: the repos of the apps it serves that its account can and cannot reach.
          ...(reachById.has(String(key.id))
            ? { repoReach: reachSummary(reachById.get(String(key.id)) ?? null, scope === 'project' ? appRepos : orgRepos) }
            : {}),
          // A Cursor key: what its account has used, its reset, and whether Mushi reads that (ADR 0109).
          ...(usageById.has(String(key.id)) ? usageById.get(String(key.id)) : {}),
        };
      })
      .sort((a, b) => scopeRank[a.scope] - scopeRank[b.scope]);

    const legacyRow = (legacyResult.data as Record<string, unknown> | null) ?? {};
    const legacyKeys = LEGACY_BYOK_PROVIDERS.flatMap(
      (provider) => {
        if (!legacyRow[`byok_${provider}_key_ref`]) return [];
        const testStatus = (legacyRow[`byok_${provider}_test_status`] as string | null) ?? null;
        const status = legacyKeyStatus(testStatus);
        return [
          {
            id: `legacy:${provider}`,
            provider_slug: provider,
            label: 'Legacy credential',
            status,
            test_status: testStatus,
            cooldown_until: null,
            key_hint: (legacyRow[`byok_${provider}_key_hint`] as string | null) ?? null,
            base_url:
              provider === 'openai'
                ? ((legacyRow.byok_openai_base_url as string | null) ?? null)
                : null,
            last_tested_at: (legacyRow[`byok_${provider}_tested_at`] as string | null) ?? null,
            last_used_at: (legacyRow[`byok_${provider}_key_last_used_at`] as string | null) ?? null,
            created_at: (legacyRow[`byok_${provider}_key_added_at`] as string | null) ?? null,
            legacy: true as const,
          },
        ];
      },
    );

    // What the console needs to offer "use for every app" (ADR 0023): the
    // organization's name, how many apps share its keys, and whether this
    // caller may add or move a shared key.
    let sharing: { organizationName: string; appCount: number; canManage: boolean } | null = null;
    if (project.organization_id) {
      const [orgRes, appsRes] = await Promise.all([
        db.from('organizations').select('name').eq('id', project.organization_id).maybeSingle(),
        db
          .from('projects')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', project.organization_id),
      ]);
      sharing = {
        organizationName: (orgRes.data?.name as string | undefined) ?? 'your organization',
        appCount: appsRes.count ?? 1,
        canManage: await canManageOrgKeys(c, db, project.organization_id as string),
      };
    }

    // "All my apps" (ADR 0031): whether this console user may add a
    // universal key here (they own this app's organization) and how many apps
    // it would serve (every app in every organization they own).
    let universal: { canAdd: boolean; appCount: number; organizationCount: number } | null = null;
    if (viewerId && (await ownerUserColumnReady(db))) {
      const { data: ownedOrgs } = await db
        .from('organization_members')
        .select('organization_id')
        .eq('user_id', viewerId)
        .eq('role', 'owner');
      const orgIds = ((ownedOrgs ?? []) as Array<{ organization_id: string }>).map((r) => r.organization_id);
      let appCount = 0;
      if (orgIds.length > 0) {
        const { count } = await db
          .from('projects')
          .select('id', { count: 'exact', head: true })
          .in('organization_id', orgIds);
        appCount = count ?? 0;
      }
      universal = {
        canAdd: Boolean(project.organization_id) && orgIds.includes(project.organization_id as string),
        appCount,
        organizationCount: orgIds.length,
      };
    }

    return c.json({
      ok: true,
      data: { projectId: project.id, keys: poolKeys, legacyKeys, sharing, universal },
    });
  });

  /**
   * POST /v1/admin/byok/keys
   * Add a key to the pool. Body: { provider, key, label?, priority?, scope? }
   * scope: 'universal' (every app in every organization the console user
   * owns, ADR 0031), 'organization' (every app in this organization, ADR
   * 0023) or 'project' (this app). Omitted: 'project' for every caller; the
   * console form sends 'universal' itself, pre-selected. API keys (CLI, MCP)
   * may not add organization or universal keys.
   */
  app.post(
    '/v1/admin/byok/keys',
    adminOrApiKey({ scope: 'mcp:write' }),
    requireFeature('byok'),
    async (c) => {
      const userId = c.get('userId') as string;
      const db = getServiceClient();
      const apiKeyProjectId =
        c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined;
      const resolvedProject = await resolveOwnedProject(
        c,
        db,
        userId,
        apiKeyProjectId ? { overrideProjectId: apiKeyProjectId } : {},
      );
      if ('response' in resolvedProject) return resolvedProject.response;
      const project = resolvedProject.project;

      const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const rawProvider = raw.provider ?? raw.provider_slug;
      const rawBaseUrl = raw.baseUrl ?? raw.base_url;
      let apiKey = raw.apiKey ?? raw.key;
      // Normalize the paste and check it against the provider's key format
      // before anything else, with the same rules (and wording) as the
      // console form. An unknown provider is left to the schema below.
      if (
        typeof rawProvider === 'string' &&
        (POOLED_BYOK_PROVIDERS as readonly string[]).includes(rawProvider)
      ) {
        const prepared = prepareByokSecret(rawProvider, apiKey, {
          baseUrl: typeof rawBaseUrl === 'string' ? rawBaseUrl : null,
        });
        if (!prepared.ok) {
          return c.json(
            { ok: false, error: { code: 'VALIDATION_ERROR', message: prepared.message } },
            400,
          );
        }
        apiKey = prepared.value;
      }
      const expiry = parseByokExpiry(raw.expiresAt ?? raw.expires_at);
      if (!expiry.ok) {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: expiry.message } }, 400);
      }
      const viewerDenied = denyViewerWrite(c, project.organization_role, 'add AI keys');
      if (viewerDenied) return viewerDenied;
      const owner = await manageKeyOwner(c, db, project);
      const ownsOrganization = await canAddUniversalKey(c, db, project.organization_id as string | null | undefined);
      // "universal": every app its owner owns (ADR 0031); "organization": every
      // app in the organization (ADR 0023); "project": this app. Omitted means
      // "project" for every caller; the console sends "universal" itself,
      // pre-selected in its form.
      const rawScope = raw.scope ?? 'project';
      if (rawScope !== 'project' && rawScope !== 'organization' && rawScope !== 'universal') {
        return c.json(
          {
            ok: false,
            error: { code: 'VALIDATION_ERROR', message: 'scope must be "universal", "organization" or "project".' },
          },
          400,
        );
      }
      if (rawScope === 'universal') {
        if (c.get('authMethod') !== 'jwt') return universalConsoleOnly(c);
        if (!(await ownerUserColumnReady(db))) return universalUnavailable(c);
        if (!ownsOrganization) return universalNeedsOwner(c);
        if (!isShareableProvider(rawProvider)) return notShareable(c);
      }
      const universalUserId = rawScope === 'universal' ? (userId as string) : null;
      const sharedOrgId = rawScope === 'organization' ? ((project.organization_id as string | null | undefined) ?? null) : null;
      if (rawScope === 'organization') {
        if (!sharedOrgId) {
          return c.json(
            { ok: false, error: { code: 'NO_ORGANIZATION', message: 'This app is not in an organization, so its key cannot be shared.' } },
            400,
          );
        }
        if (!(await canManageOrgKeys(c, db, sharedOrgId))) {
          return c.json(
            {
              ok: false,
              error: { code: 'SHARED_KEY_ADMIN_ONLY', message: 'Only an organization owner or admin can add a key for every app.' },
            },
            403,
          );
        }
        if (!isShareableProvider(rawProvider)) return notShareable(c);
      }
      const parsed = createByokKeySchema.safeParse({
        projectId: project.id,
        provider: rawProvider,
        apiKey,
        label: raw.label,
        priority: raw.priority,
        baseUrl: rawBaseUrl,
      });
      if (!parsed.success) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: parsed.error.issues.map((issue) => issue.message).join('; '),
            },
          },
          400,
        );
      }

      const { provider, apiKey: keyVal, label, priority } = parsed.data;
      let baseUrl: string | undefined;
      if (provider === 'openai') {
        const validation = validateOpenAiBaseUrl(
          parsed.data.baseUrl,
          openAiCompatibleHostAllowlist(),
        );
        if (!validation.ok) {
          return c.json(
            { ok: false, error: { code: 'INVALID_BASE_URL', message: validation.message } },
            400,
          );
        }
        if (isOpenRouterBaseUrl(validation.value)) {
          return c.json(
            {
              ok: false,
              error: {
                code: 'INVALID_BASE_URL',
                message: 'OpenRouter keys have their own row now. Add this key under OpenRouter instead.',
              },
            },
            400,
          );
        }
        baseUrl = validation.value;
      } else if (parsed.data.baseUrl) {
        return c.json(
          {
            ok: false,
            error: { code: 'INVALID_BASE_URL', message: 'baseUrl is supported only for OpenAI.' },
          },
          400,
        );
      }

      // Refuse a key that is already pooled; remember whether it is the legacy
      // credential, which a validated pooled copy retires below. Runs before
      // the Vault write so a 409 leaves no orphaned secret.
      const duplicate = await findDuplicateByokKey(db, owner, provider, keyVal, baseUrl ?? null);
      if ('error' in duplicate) return dbError(c, duplicate.error);
      if (duplicate.pool) {
        return c.json(
          {
            ok: false,
            error: { code: 'DUPLICATE_KEY', message: duplicateKeyMessage(duplicate.pool) },
          },
          409,
        );
      }

      const secretName = `mushi/byok/${project.id}/${provider}/${Date.now()}`;
      const { data: secretData, error: vaultErr } = await db.rpc('vault_store_secret', {
        secret_name: secretName,
        secret_value: keyVal,
      });
      if (vaultErr) {
        log.error('vault_store_secret failed for byok pool key', {
          provider,
          code: vaultErr.code,
        });
        return c.json(
          {
            ok: false,
            error: {
              code: 'VAULT_WRITE_FAILED',
              message: 'The credential could not be stored securely.',
            },
          },
          500,
        );
      }

      const hint = byokKeyHint(keyVal);
      const { data: row, error: insertErr } = await db
        .from('byok_keys')
        .insert({
          project_id: sharedOrgId || universalUserId ? null : project.id,
          organization_id: sharedOrgId,
          ...(universalUserId ? { owner_user_id: universalUserId } : {}),
          provider_slug: provider,
          vault_secret_id: secretData,
          key_hint: hint,
          label: label ?? null,
          priority: priority ?? 100,
          status: 'pending_validation',
          test_status: null,
          base_url: provider === 'openai' ? baseUrl : null,
          created_by: userId,
        })
        .select(
          'id, provider_slug, label, priority, status, key_hint, base_url, last_tested_at, last_used_at, test_status, created_at',
        )
        .single();

      if (insertErr) {
        try {
          await db.rpc('vault_delete_secret_by_id', { secret_id: secretData });
        } catch {
          /* best-effort orphan cleanup */
        }
        return dbError(c, insertErr);
      }

      const probe = await probeByokKey(
        provider,
        keyVal,
        baseUrl,
        fetch,
        await supabaseProbeOptions(db, project.id, provider),
      );
      const now = new Date().toISOString();
      const cooldownUntil =
        probe.keyStatus === 'quota_exhausted'
          ? new Date(Date.now() + 60 * 60 * 1000).toISOString()
          : null;
      const { data: validatedRow, error: validationUpdateError } = await db
        .from('byok_keys')
        .update({
          status: probe.keyStatus,
          test_status: probe.status,
          last_tested_at: now,
          last_error: probe.status === 'ok' ? null : probe.detail,
          cooldown_until: cooldownUntil,
        })
        .eq('id', row.id)
        .or(keyOwnerFilter(owner))
        .select(
          'id, provider_slug, label, priority, status, key_hint, base_url, last_tested_at, last_used_at, test_status, cooldown_until, created_at',
        )
        .single();
      if (validationUpdateError) return dbError(c, validationUpdateError);
      const addedScope: KeyScope = universalUserId ? 'universal' : sharedOrgId ? 'organization' : 'project';

      // Separate write so a database without the column (migration
      // 20261004150000 not applied yet) still saves the key, and says so.
      let expiresAt: string | null = null;
      let expiryWarning: string | null = null;
      if (expiry.value) {
        const { error: expiryError } = await db
          .from('byok_keys')
          .update({ expires_at: expiry.value })
          .eq('id', row.id)
          .or(keyOwnerFilter(owner));
        if (expiryError) {
          log.warn('byok key saved but its expiry date was not', { provider, code: expiryError.code });
          expiryWarning = 'The key was saved, but not its expiry date. Add the date again from the key row.';
        } else {
          expiresAt = expiry.value;
        }
      }

      try {
        await db.from('byok_audit_log').insert([
          { project_id: project.id, provider, action: 'added', actor_user_id: userId, meta: { key_id: row.id, scope: addedScope } },
          {
            project_id: project.id,
            provider,
            action: 'tested',
            actor_user_id: userId,
            meta: { key_id: row.id, status: probe.status, http_status: probe.httpStatus },
          },
        ]);
        await db.from('integration_health_history').insert({
          project_id: project.id,
          kind: provider,
          status:
            probe.status === 'ok' ? 'ok' : probe.status === 'error_quota' ? 'degraded' : 'down',
          latency_ms: probe.latencyMs,
          message: probe.detail,
          source: 'manual',
        });
      } catch {
        /* best-effort */
      }

      // The pooled copy of the legacy credential works, and pooled keys take
      // precedence, so the legacy slot is now dead weight: retire it.
      let legacyRetired = false;
      if (duplicate.legacy && probe.status === 'ok' && isLegacyByokProvider(provider)) {
        const { error: retireError } = await clearLegacyByokCredential(db, project.id, provider);
        if (retireError) {
          log.warn('Pooled key validated but retiring the identical legacy key failed', {
            provider,
            code: retireError.code,
          });
        } else {
          legacyRetired = true;
          try {
            await db.from('byok_audit_log').insert({
              project_id: project.id,
              provider,
              action: 'removed',
              actor_user_id: userId,
              meta: { superseded_by_key_id: row.id },
            });
          } catch {
            /* best-effort */
          }
        }
      }
      // A different legacy key still sits beside a working pooled key: the
      // console offers to remove it, but never deletes it on its own.
      const legacySuperseded =
        !legacyRetired &&
        probe.status === 'ok' &&
        (await legacyByokRef(db, project.id, provider)) !== null;

      // A new key can clear "auto-fix has no key" or the follow-up key gap:
      // drop the stored Health answer so Home re-checks it.
      await invalidateSetupGapsForKey(db, {
        project_id: sharedOrgId || universalUserId ? null : project.id,
        organization_id: sharedOrgId,
        owner_user_id: universalUserId ?? null,
      });

      return c.json({
        ok: true,
        data: {
          ...validatedRow,
          scope: addedScope,
          expires_at: expiresAt,
          validation: {
            status: probe.status,
            detail: probe.detail,
            httpStatus: probe.httpStatus,
            latencyMs: probe.latencyMs,
          },
          legacyRetired,
          legacySuperseded,
          ...(expiryWarning ? { expiryWarning } : {}),
        },
      });
    },
  );

  /**
   * PUT /v1/admin/byok/keys/:keyId/expiry
   * Set or clear the date a key stops working. Body: { expiresAt: "YYYY-MM-DD" | null }.
   * No provider lets Mushi read this back, so the owner types it.
   */
  app.put(
    '/v1/admin/byok/keys/:keyId/expiry',
    adminOrApiKey({ scope: 'mcp:write' }),
    requireFeature('byok'),
    async (c) => {
      const userId = c.get('userId') as string;
      const keyId = c.req.param('keyId')!;
      if (!byokKeyIdSchema.safeParse(keyId).success) {
        return c.json(
          { ok: false, error: { code: 'INVALID_KEY_ID', message: 'keyId must be a UUID.' } },
          400,
        );
      }

      const db = getServiceClient();
      const apiKeyProjectId =
        c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined;
      const resolvedProject = await resolveOwnedProject(
        c,
        db,
        userId,
        apiKeyProjectId ? { overrideProjectId: apiKeyProjectId } : {},
      );
      if ('response' in resolvedProject) return resolvedProject.response;
      const project = resolvedProject.project;
      const owner = await manageKeyOwner(c, db, project);
      const sharedDenied = await sharedKeyWriteGuard(c, db, project, keyId, owner);
      if (sharedDenied) return sharedDenied;

      const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const expiry = parseByokExpiry(raw.expiresAt ?? raw.expires_at ?? null);
      if (!expiry.ok) {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: expiry.message } }, 400);
      }

      const { data, error } = await db
        .from('byok_keys')
        .update({ expires_at: expiry.value })
        .eq('id', keyId)
        .or(keyOwnerFilter(owner))
        .select('id, expires_at')
        .maybeSingle();
      if (error) return dbError(c, error);
      if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);
      return c.json({ ok: true, data });
    },
  );

  /**
   * PUT /v1/admin/byok/keys/:keyId/usage-meter
   * ADR 0109: whether Mushi reads this Cursor key's usage meter (Cursor's own,
   * undocumented dashboard call). Off: its usage counts as unknown, so a key
   * with a reading goes first. Body: { on: boolean }.
   */
  app.put(
    '/v1/admin/byok/keys/:keyId/usage-meter',
    adminOrApiKey({ scope: 'mcp:write' }),
    requireFeature('byok'),
    async (c) => {
      const userId = c.get('userId') as string;
      const keyId = c.req.param('keyId')!;
      if (!byokKeyIdSchema.safeParse(keyId).success) {
        return c.json({ ok: false, error: { code: 'INVALID_KEY_ID', message: 'keyId must be a UUID.' } }, 400);
      }
      const db = getServiceClient();
      const apiKeyProjectId = c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined;
      const resolvedProject = await resolveOwnedProject(c, db, userId, apiKeyProjectId ? { overrideProjectId: apiKeyProjectId } : {});
      if ('response' in resolvedProject) return resolvedProject.response;
      const project = resolvedProject.project;
      const owner = await manageKeyOwner(c, db, project);
      const sharedDenied = await sharedKeyWriteGuard(c, db, project, keyId, owner);
      if (sharedDenied) return sharedDenied;
      const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      if (typeof raw.on !== 'boolean') {
        return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'on must be true or false.' } }, 400);
      }
      const { data, error } = await db
        .from('byok_keys')
        .update(raw.on ? { usage_meter: true, usage_read_at: null } : { usage_meter: false, usage_reading: null, usage_read_at: null, usage_read_error: null })
        .eq('id', keyId)
        .eq('provider_slug', 'cursor')
        .or(keyOwnerFilter(owner))
        .select('id, usage_meter')
        .maybeSingle();
      if (error) {
        if (error.code === '42703' || error.code === 'PGRST204') {
          return c.json({ ok: false, error: { code: 'MIGRATION_PENDING', message: 'This server cannot store this yet (migration 20261204620000_worker_account_routing is not applied).' } }, 409);
        }
        return dbError(c, error);
      }
      if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);
      return c.json({ ok: true, data });
    },
  );

  /**
   * PATCH /v1/admin/byok/keys/:keyId
   * Update label, priority, or status for a specific key row.
   */
  app.patch(
    '/v1/admin/byok/keys/:keyId',
    adminOrApiKey({ scope: 'mcp:write' }),
    requireFeature('byok'),
    async (c) => {
      const userId = c.get('userId') as string;
      const keyId = c.req.param('keyId')!;
      if (!byokKeyIdSchema.safeParse(keyId).success) {
        return c.json(
          { ok: false, error: { code: 'INVALID_KEY_ID', message: 'keyId must be a UUID.' } },
          400,
        );
      }

      const db = getServiceClient();
      const apiKeyProjectId =
        c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined;
      const resolvedProject = await resolveOwnedProject(
        c,
        db,
        userId,
        apiKeyProjectId ? { overrideProjectId: apiKeyProjectId } : {},
      );
      if ('response' in resolvedProject) return resolvedProject.response;
      const project = resolvedProject.project;
      const owner = await manageKeyOwner(c, db, project);
      const sharedDenied = await sharedKeyWriteGuard(c, db, project, keyId, owner);
      if (sharedDenied) return sharedDenied;

      const raw = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
      const parsed = patchByokKeySchema.safeParse({ projectId: project.id, ...raw });
      if (!parsed.success) {
        return c.json(
          {
            ok: false,
            error: {
              code: 'VALIDATION_ERROR',
              message: parsed.error.issues.map((issue) => issue.message).join('; '),
            },
          },
          400,
        );
      }
      const body = parsed.data;

      if (body.status === 'active') {
        const { data: current, error: currentError } = await db
          .from('byok_keys')
          .select('test_status')
          .eq('id', keyId)
          .or(keyOwnerFilter(owner))
          .maybeSingle();
        if (currentError) return dbError(c, currentError);
        if (!current) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);
        if (current.test_status !== 'ok') {
          return c.json(
            {
              ok: false,
              error: {
                code: 'KEY_NOT_VALIDATED',
                message: 'Test this credential successfully before activating it.',
              },
            },
            409,
          );
        }
      }

      const updates: Record<string, unknown> = {};
      if (body.label !== undefined) updates.label = body.label;
      if (body.priority !== undefined) updates.priority = body.priority;
      if (body.status !== undefined) updates.status = body.status;

      const { data, error } = await db
        .from('byok_keys')
        .update(updates)
        .eq('id', keyId)
        .or(keyOwnerFilter(owner))
        .select(
          'id, provider_slug, label, priority, status, key_hint, base_url, last_tested_at, last_used_at, test_status, cooldown_until',
        )
        .single();

      if (error) return dbError(c, error);
      return c.json({ ok: true, data });
    },
  );

  /**
   * POST /v1/admin/byok/keys/:keyId/test
   * Re-probe one credential and update its lifecycle atomically.
   */
  app.post(
    '/v1/admin/byok/keys/:keyId/test',
    adminOrApiKey({ scope: 'mcp:write' }),
    requireFeature('byok'),
    async (c) => {
      const userId = c.get('userId') as string;
      const keyId = c.req.param('keyId')!;
      if (!byokKeyIdSchema.safeParse(keyId).success) {
        return c.json(
          { ok: false, error: { code: 'INVALID_KEY_ID', message: 'keyId must be a UUID.' } },
          400,
        );
      }

      const db = getServiceClient();
      const apiKeyProjectId =
        c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined;
      const resolvedProject = await resolveOwnedProject(
        c,
        db,
        userId,
        apiKeyProjectId ? { overrideProjectId: apiKeyProjectId } : {},
      );
      if ('response' in resolvedProject) return resolvedProject.response;
      const project = resolvedProject.project;
      const owner = await manageKeyOwner(c, db, project);
      const sharedDenied = await sharedKeyWriteGuard(c, db, project, keyId, owner);
      if (sharedDenied) return sharedDenied;

      const { data: keyRow, error: keyError } = await db
        .from('byok_keys')
        .select('id, provider_slug, vault_secret_id, base_url')
        .eq('id', keyId)
        .or(keyOwnerFilter(owner))
        .maybeSingle();
      if (keyError) return dbError(c, keyError);
      if (!keyRow) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);

      let validatedBaseUrl: string | undefined;
      if (keyRow.provider_slug === 'openai') {
        const validation = validateOpenAiBaseUrl(
          (keyRow.base_url as string | null) ?? undefined,
          openAiCompatibleHostAllowlist(),
        );
        if (!validation.ok) {
          return c.json(
            { ok: false, error: { code: 'INVALID_BASE_URL', message: validation.message } },
            400,
          );
        }
        validatedBaseUrl = validation.value;
      } else if (keyRow.base_url) {
        return c.json(
          {
            ok: false,
            error: { code: 'INVALID_BASE_URL', message: 'baseUrl is supported only for OpenAI.' },
          },
          400,
        );
      }

      const { data: secret, error: secretError } = await db.rpc('vault_get_secret', {
        secret_id: keyRow.vault_secret_id,
      });
      if (secretError || typeof secret !== 'string') {
        return c.json(
          {
            ok: false,
            error: {
              code: 'VAULT_READ_FAILED',
              message: 'The credential could not be read from Vault.',
            },
          },
          500,
        );
      }

      const probe = await probeByokKey(
        keyRow.provider_slug as PooledByokProvider,
        secret,
        validatedBaseUrl,
        fetch,
        await supabaseProbeOptions(db, project.id, keyRow.provider_slug as string),
      );
      const now = new Date().toISOString();
      const cooldownUntil =
        probe.keyStatus === 'quota_exhausted'
          ? new Date(Date.now() + 60 * 60 * 1000).toISOString()
          : null;
      const { data: updated, error: updateError } = await db
        .from('byok_keys')
        .update({
          status: probe.keyStatus,
          test_status: probe.status,
          last_tested_at: now,
          last_error: probe.status === 'ok' ? null : probe.detail,
          cooldown_until: cooldownUntil,
        })
        .eq('id', keyId)
        .or(keyOwnerFilter(owner))
        .select(
          'id, provider_slug, label, priority, status, key_hint, base_url, last_tested_at, last_used_at, test_status, cooldown_until, created_at',
        )
        .single();
      if (updateError) return dbError(c, updateError);

      try {
        await db.from('byok_audit_log').insert({
          project_id: project.id,
          provider: keyRow.provider_slug,
          action: 'tested',
          actor_user_id: userId,
          meta: { key_id: keyId, status: probe.status, http_status: probe.httpStatus },
        });
        await db.from('integration_health_history').insert({
          project_id: project.id,
          kind: keyRow.provider_slug,
          status:
            probe.status === 'ok' ? 'ok' : probe.status === 'error_quota' ? 'degraded' : 'down',
          latency_ms: probe.latencyMs,
          message: probe.detail,
          source: 'manual',
        });
      } catch {
        /* best-effort */
      }

      const legacySuperseded =
        probe.status === 'ok' &&
        (await legacyByokRef(db, project.id, keyRow.provider_slug as string)) !== null;

      // A Cursor key also lists the repos its account reaches: /v1/me passes for an account whose
      // GitHub cannot see the app's repo, and every cloud fix then fails (owner, 2026-12-01).
      // "Test" is "Check again": Cursor is asked at most once a minute per key.
      const reach =
        keyRow.provider_slug === 'cursor' && probe.status === 'ok'
          ? await refreshCursorReach(db, keyId, secret, { force: true }).catch(() => null)
          : null;
      let repoReach = null;
      if (reach) {
        const { data: repoRows } = await db.from('project_repos').select('repo_url').eq('project_id', project.id);
        repoReach = reachSummary(reach, ((repoRows ?? []) as Array<{ repo_url: string | null }>).map((r) => r.repo_url).filter((u): u is string => !!u));
      }

      return c.json({
        ok: true,
        data: {
          key: updated,
          validation: {
            status: probe.status,
            detail: probe.detail,
            httpStatus: probe.httpStatus,
            latencyMs: probe.latencyMs,
          },
          legacySuperseded,
          ...(repoReach ? { repoReach } : {}),
        },
      });
    },
  );

  /**
   * DELETE /v1/admin/byok/keys/:keyId
   * Remove a key from the pool.
   */
  app.delete(
    '/v1/admin/byok/keys/:keyId',
    adminOrApiKey({ scope: 'mcp:write' }),
    requireFeature('byok'),
    async (c) => {
      const userId = c.get('userId') as string;
      const keyId = c.req.param('keyId')!;
      if (!byokKeyIdSchema.safeParse(keyId).success) {
        return c.json(
          { ok: false, error: { code: 'INVALID_KEY_ID', message: 'keyId must be a UUID.' } },
          400,
        );
      }

      const db = getServiceClient();
      const apiKeyProjectId =
        c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined;
      const resolvedProject = await resolveOwnedProject(
        c,
        db,
        userId,
        apiKeyProjectId ? { overrideProjectId: apiKeyProjectId } : {},
      );
      if ('response' in resolvedProject) return resolvedProject.response;
      const project = resolvedProject.project;
      const owner = await manageKeyOwner(c, db, project);
      const sharedDenied = await sharedKeyWriteGuard(c, db, project, keyId, owner);
      if (sharedDenied) return sharedDenied;

      const { data: keyData } = await db
        .from('byok_keys')
        .select(withOwnerUserColumn('provider_slug, vault_secret_id, project_id, organization_id', await ownerUserColumnReady(db)))
        .eq('id', keyId)
        .or(keyOwnerFilter(owner))
        .single();
      const keyRow = keyData as unknown as
        | ({ provider_slug: string; vault_secret_id: string | null } & SetupGapKeyOwner)
        | null;

      if (!keyRow) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);

      const { error } = await db
        .from('byok_keys')
        .delete()
        .eq('id', keyId)
        .or(keyOwnerFilter(owner));
      if (error) return dbError(c, error);

      // Delete the secret only if nothing else references it: a pool row can
      // share its secret with the project's legacy `byok_<provider>_key_ref`,
      // which the resolver still uses (review 2026-10-21: yen-yen's Anthropic
      // key). vault_delete_secret_by_id deleted it regardless. Before
      // migration 20261021051628 this RPC is missing and the secret is left in
      // Vault, never deleted unchecked.
      const { error: vaultDeleteError } = await db.rpc('vault_delete_secret_if_unused', {
        secret_id: keyRow.vault_secret_id,
      });
      if (vaultDeleteError) {
        log.warn('Pooled BYOK row removed but Vault cleanup failed', {
          keyId,
          provider: keyRow.provider_slug,
          error: vaultDeleteError.message,
        });
      }

      try {
        await db.from('byok_audit_log').insert({
          project_id: project.id,
          provider: keyRow.provider_slug,
          action: 'removed',
          actor_user_id: userId,
        });
      } catch {
        /* best-effort */
      }

      // A removed key can leave auto-fix or follow-ups with nothing to run on:
      // drop the stored Health answer so Home re-checks it.
      await invalidateSetupGapsForKey(db, keyRow);

      return c.json({ ok: true, data: { removed: true, keyId } });
    },
  );

  /**
   * GET /v1/admin/byok/health
   * Summarise pool health across all providers.
   */
  // Change where a key is used (ADR 0023, ADR 0031): this app only, every app
  // in this organization, or every app its owner owns (universal). Moves the
  // row; the Vault secret is unchanged. PATCH is the documented verb; POST
  // stays for consoles and scripts written against ADR 0023.
  //
  // Rules (console users only; API keys never change shared keys):
  //   - an app or organization key moves only for an organization owner or
  //     admin (canManageOrgKeys);
  //   - to universal: the caller must own this organization (so the key keeps
  //     serving this app) and becomes the key's owner;
  //   - a universal key moves only by its owner, and only to this app or this
  //     organization (owner/admin rules as above).
  // Every move writes a `rescoped` byok_audit_log row and an audit_logs row.
  const rescopeKey = async (c: Context) => {
    const userId = c.get('userId') as string;
    const keyId = c.req.param('keyId')!;
    if (!byokKeyIdSchema.safeParse(keyId).success) {
      return c.json({ ok: false, error: { code: 'INVALID_KEY_ID', message: 'keyId must be a UUID.' } }, 400);
    }
    const body = (await c.req.json().catch(() => ({}))) as { scope?: unknown };
    const target = body.scope;
    if (target !== 'project' && target !== 'organization' && target !== 'universal') {
      return c.json(
        {
          ok: false,
          error: { code: 'VALIDATION_ERROR', message: 'scope must be "universal", "organization" or "project".' },
        },
        400,
      );
    }
    const db = getServiceClient();
    const apiKeyProjectId =
      c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined;
    const resolvedProject = await resolveOwnedProject(
      c,
      db,
      userId,
      apiKeyProjectId ? { overrideProjectId: apiKeyProjectId } : {},
    );
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;
    const viewerDenied = denyViewerWrite(c, project.organization_role, 'change AI keys');
    if (viewerDenied) return viewerDenied;
    const orgId = (project.organization_id as string | null | undefined) ?? null;
    if (!orgId) {
      return c.json(
        { ok: false, error: { code: 'NO_ORGANIZATION', message: 'This app is not in an organization, so its key cannot be shared.' } },
        400,
      );
    }
    if (!(await canManageOrgKeys(c, db, orgId))) {
      return c.json(
        {
          ok: false,
          error: { code: 'SHARED_KEY_ADMIN_ONLY', message: 'Only an organization owner or admin can change where a key is used.' },
        },
        403,
      );
    }

    const columnReady = await ownerUserColumnReady(db);
    if (target === 'universal' && !columnReady) return universalUnavailable(c);
    const owner = await manageKeyOwner(c, db, project);
    const { data: currentRow, error: currentErr } = await db
      .from('byok_keys')
      .select(withOwnerUserColumn('id, provider_slug, project_id, organization_id, created_by', columnReady))
      .eq('id', keyId)
      .or(keyOwnerFilter(owner))
      .maybeSingle();
    if (currentErr) return dbError(c, currentErr);
    if (!currentRow) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);
    const current = currentRow as unknown as {
      id: string;
      provider_slug: string;
      project_id: string | null;
      organization_id: string | null;
      owner_user_id?: string | null;
      created_by: string | null;
    };
    const from = rowScope(current);
    // Only this app's own key, this organization's key, or the caller's own
    // universal key can move from here.
    if (from === 'project' && current.project_id !== project.id) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);
    if (from === 'organization' && current.organization_id !== orgId) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);
    // Its owner moves a universal key; so may the person who added it when the owner is a
    // test or seed account (owner, 2026-12-01: "Move to this workspace"), never into "All my apps".
    if (from === 'universal' && current.owner_user_id !== userId) {
      const ownerEmail = current.created_by === userId && current.owner_user_id
        ? ((await db.auth.admin.getUserById(current.owner_user_id).catch(() => ({ data: null }))).data?.user?.email ?? null)
        : null;
      const creatorMove = target !== 'universal' &&
        mayMoveUniversalKey({ viewerId: userId, ownerUserId: current.owner_user_id, createdBy: current.created_by, ownerEmail });
      if (!creatorMove) return universalOwnerOnly(c);
    }
    if (from === target) {
      return c.json({ ok: true, data: { id: current.id, scope: from, unchanged: true } });
    }
    if (target !== 'project' && !isShareableProvider(current.provider_slug)) return notShareable(c);
    if (target === 'universal' && !(await canAddUniversalKey(c, db, orgId))) return universalNeedsOwner(c);
    // A universal key belongs to one user. Making someone else's app or
    // organization key yours would take it over (review 2026-10-21): only the
    // user who added a key may turn it into a key for all their apps.
    if (target === 'universal' && current.created_by !== userId) return universalNotYours(c);

    const clearOwner = columnReady ? { owner_user_id: null } : {};
    const next =
      target === 'universal'
        ? { project_id: null, organization_id: null, owner_user_id: userId }
        : target === 'organization'
          ? { project_id: null, organization_id: orgId, ...clearOwner }
          : { project_id: project.id, organization_id: null, ...clearOwner };
    // Conditional on the row still having the owner read above, so a
    // concurrent move cannot be overwritten.
    const ownerColumn = from === 'project' ? 'project_id' : from === 'organization' ? 'organization_id' : 'owner_user_id';
    const ownerValue = from === 'project' ? project.id : from === 'organization' ? orgId : (current.owner_user_id as string);
    const { data, error } = await db
      .from('byok_keys')
      .update(next)
      .eq('id', keyId)
      .eq(ownerColumn, ownerValue)
      .select('id, provider_slug, project_id, organization_id')
      .maybeSingle();
    if (error) return dbError(c, error);
    if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND' } }, 404);
    const to = rowScope(data);

    const { error: auditErr } = await db.from('byok_audit_log').insert({
      project_id: project.id,
      provider: data.provider_slug,
      action: 'rescoped',
      actor_user_id: userId,
      meta: { key_id: keyId, from, to },
    });
    if (auditErr) log.warn('byok rescope audit row not written', { keyId, code: auditErr.code });
    await logAudit(db, project.id, userId, 'settings.updated', 'byok', keyId, {
      provider: data.provider_slug,
      scope: to,
      from,
    }).catch(() => {});
    return c.json({ ok: true, data: { id: data.id, scope: to, from } });
  };
  app.patch('/v1/admin/byok/keys/:keyId/scope', adminOrApiKey({ scope: 'mcp:write' }), requireFeature('byok'), rescopeKey);
  app.post('/v1/admin/byok/keys/:keyId/scope', adminOrApiKey({ scope: 'mcp:write' }), requireFeature('byok'), rescopeKey);

  app.get('/v1/admin/byok/health', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const apiKeyProjectId =
      c.get('authMethod') === 'apiKey' ? (c.get('projectId') as string | undefined) : undefined;
    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () => c.json({ ok: true, data: { providers: [] } }),
      ...(apiKeyProjectId ? { overrideProjectId: apiKeyProjectId } : {}),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const { data } = await db
      .from('byok_keys')
      .select('provider_slug, status, test_status, cooldown_until')
      .or(keyOwnerFilter(await appKeyOwner(db, project)));

    const rows = data ?? [];
    const byProvider: Record<
      string,
      { total: number; active: number; pending: number; exhausted: number; failed: number }
    > = {};
    for (const r of rows) {
      const p = r.provider_slug as string;
      if (!byProvider[p])
        byProvider[p] = { total: 0, active: 0, pending: 0, exhausted: 0, failed: 0 };
      byProvider[p]!.total++;
      if (r.status === 'active') byProvider[p]!.active++;
      if (r.status === 'pending_validation') byProvider[p]!.pending++;
      if (r.status === 'quota_exhausted') byProvider[p]!.exhausted++;
      if (r.status === 'auth_failed') byProvider[p]!.failed++;
    }

    return c.json({
      ok: true,
      data: {
        projectId: project.id,
        providers: Object.entries(byProvider).map(([provider, stats]) => ({ provider, ...stats })),
      },
    });
  });
}
