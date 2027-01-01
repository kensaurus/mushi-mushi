/**
 * FILE: packages/server/supabase/functions/api/routes/settings-research.ts
 * PURPOSE: Project settings, Slack (install, channels, tests) and the SDK config routes.
 *          The Research routes (research.ts) and the AI key routes (byok-keys.ts, guards in
 *          byok-key-guards.ts) moved out on 2026-12-14 and run in `api-repo`; the file keeps its
 *          name so the route manifest and the tests that read it keep their anchors.
 */

import { isNotificationWebhookField, validateNotificationWebhookUrl } from '../../_shared/notification-webhook-url.ts';
import type { Context, Hono } from 'npm:hono@4';
import { askSettingGuard, sendSettingMarks, type SettingChange } from '../../_shared/setting-guard.ts';
import { isSpendLimitField, SPEND_LIMIT_FIELDS, validateSpendLimit } from '../../_shared/autofix-budget.ts';
import type { Variables } from '../types.ts';
import { isOrgAdminRole, requireOrgRole } from '../../_shared/org-role.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { jwtAuth, adminOrApiKey } from '../../_shared/auth.ts';
import { logAudit } from '../../_shared/audit.ts';
import { requireAudit, auditableSettingChanges } from '../../_shared/audit-required.ts';
import { brandFooterDefaultForProject } from '../../_shared/brand-footer.ts';
import {
  dbError,
  resolveOwnedProject,
  requireProjectAdmin,
  callerCanAccessProject,
  userCanAccessProject,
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
import { keyOwnerFilter } from '../../_shared/byok-scope.ts';
import {
  countByokKeyHealth,
  countByokKeysNeedingAction,
  legacyKeyStatus,
  type ByokKeyHealthInput,
} from '../../_shared/byok-key-health.ts';
import { isOperatorProject } from '../../_shared/operator-gate.ts';
import { loadIntegrationSignals } from '../../_shared/setup-signals.ts';
import { parseClaudeModelSetting } from '../../_shared/project-models.ts';
import { appKeyOwner } from './byok-key-guards.ts';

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
  if (error) log.error('channel test result not stored', { projectId, kind, err: errorForLog(error) });
}

// ── Slack OAuth state signing ────────────────────────────────────────────────
// The OAuth `state` parameter is round-tripped through the user's browser and
// Slack, so it MUST be tamper-proof: without a signature an attacker could craft
// `state` carrying a victim's projectId and bind their own Slack workspace token
// to the victim's project (cross-tenant token write / notification hijack).
// We HMAC-sign `projectId:nonce:exp` and verify (constant-time) on callback.
const STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes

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

async function signSlackState(projectId: string, userId: string, secret: string): Promise<string> {
  const payload = `${projectId}:${crypto.randomUUID()}:${Date.now() + STATE_TTL_MS}:${userId}`;
  const sig = await hmacSign(payload, secret);
  return `${b64urlEncode(new TextEncoder().encode(payload))}.${b64urlEncode(sig)}`;
}

async function verifySlackState(state: string, secret: string): Promise<{ projectId: string; userId: string } | null> {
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
  const [projectId, , expStr, userId] = payload.split(':');
  const exp = Number(expStr);
  if (!projectId || !userId || !Number.isFinite(exp) || Date.now() > exp) return null;
  return { projectId, userId };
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

    const countsOnly = c.req.query('counts') === '1';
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
      // ?counts=1 (nav-meta include=sidebar): the key counts and two flags, not Slack's post check (MB-089).
      countsOnly ? null : loadIntegrationSignals(db, [project.id]),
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
    const slackConfigured = Boolean(row.slack_webhook_url) || Boolean(row.slack_channel_id) || Boolean(row.slack_bot_token_ref);
    if (countsOnly) {
      return c.json({
        ok: true,
        data: { byokKeysFailing, byokKeysNeedingAction, byokKeysUntested, byokKeysExpiring, byokKeysConfigured, slackConfigured, githubRepoConfigured: Boolean(row.github_repo_url) },
      });
    }

    return c.json({
      ok: true,
      data: {
        projectId: project.id,
        projectName: project.name,
        updatedAt: (row.updated_at as string | null) ?? null,
        slackConfigured,
        slackTeamName: (row.slack_team_name as string | null) ?? null,
        slackChannelId: (row.slack_channel_id as string | null) ?? null,
        // Whether something can actually post: a webhook, or a channel plus a
        // bot token. slackConfigured stays "any Slack setting exists" so the
        // card still shows the channel picker after Add to Slack.
        slackCanPost: integrationSignals?.get(project.id)?.hasSlack ?? false,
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
      // "See the fix" in My reports (migration 20261215110000): shows reporters
      // the fix PR, whose page carries report summaries. Project admins only.
      'reporter_fix_link',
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
      if (key === 'reporter_fix_link') {
        const forbidden = requireProjectAdmin(c, project, 'Only organization owners and admins can turn the fix link for reporters on or off.');
        if (forbidden) return forbidden;
        if (typeof value !== 'boolean') {
          return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'The fix link for reporters can only be turned on or off.' } }, 400);
        }
        updates[key] = value;
        continue;
      }
      if (key === 'reporter_notifications_enabled') {
        const forbidden = requireProjectAdmin(
          c,
          project,
          'Only organization owners and admins can turn answers to reporters on or off.',
        );
        if (forbidden) return forbidden;
        if (typeof value !== 'boolean') {
          return c.json(
            { ok: false, error: { code: 'VALIDATION_ERROR', message: 'Answers to reporters can only be turned on or off.' } },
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
            { ok: false, error: { code: 'VAULT_REF_NOT_ALLOWED', message: `${settingLabel(key)}: paste the secret itself. Mushi Mushi stores it in Vault.` } },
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
            err: errorForLog(err),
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

    // Raising or clearing a spend limit lets agents spend more: a person's check for exactly that (ADR 0144).
    const limits = SPEND_LIMIT_FIELDS.filter((f) => f in updates);
    let spend: SettingChange[] = [];
    if (limits.length > 0) {
      const { data: now, error: nowError } = await db.from('project_settings').select(limits.join(', ')).eq('project_id', project.id).maybeSingle();
      if (nowError) return dbError(c, nowError);
      const stored = (now ?? {}) as unknown as Record<string, number | string | null | undefined>;
      spend = limits.map((f) => ({ key: 'ai_budget' as const, part: f, from: stored[f] == null ? null : Number(stored[f]), to: updates[f] as number | null }));
    }
    const guard = await askSettingGuard(c, project.id as string, spend);
    if (guard instanceof Response) return guard;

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
    await sendSettingMarks(project.id as string, userId, spend, guard.proofId);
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
  // The `state` encodes the project ID, the person and a random nonce (HMAC-verified on callback).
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
    // Connecting Slack is an integration write: owners and admins only (ADR 0093).
    const refused = requireOrgRole(c, (await userCanAccessProject(db, userId, projectId)).role, 'connect Slack');
    if (refused) return refused;

    // state = b64url(projectId:nonce:exp:userId).b64url(HMAC) — verified on callback
    const state = await signSlackState(projectId, userId, stateSecret);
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

    // Verify the HMAC-signed state and extract the project ID and the person. A forged or
    // expired state is rejected here — this is what prevents an attacker from
    // binding their Slack workspace token to another tenant's project.
    const stateSecret = slackStateSecret();
    if (!stateSecret) return c.redirect(`${failRedirect}server_misconfigured`, 302);
    const opened = await verifySlackState(state, stateSecret);
    if (!opened) return c.redirect(`${failRedirect}invalid_state`, 302);
    const { projectId } = opened;

    // The person's role may have changed between starting and finishing: the start's rule again.
    const db = getServiceClient();
    try {
      if (!isOrgAdminRole((await userCanAccessProject(db, opened.userId, projectId)).role)) return c.redirect(`${failRedirect}not_allowed`, 302);
    } catch (err) {
      log.error('slack oauth: could not read the role', { projectId, err: errorForLog(err) });
      return c.redirect(`${failRedirect}role_not_read`, 302);
    }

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
      log.error('slack oauth: vault_store_secret failed', { projectId, err: vaultErr ? errorForLog(vaultErr) : 'no id returned' });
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
      log.error('slack oauth: project_settings upsert failed', { projectId, err: errorForLog(upsertErr) });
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
    // Channel names (private ones included) are for those who may pick one (review r5).
    const refused = requireOrgRole(c, (await userCanAccessProject(db, userId, projectId)).role, 'list Slack channels');
    if (refused) return refused;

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
        log.error('probe unhandled error', { scope: 'settings-research', err: errorForLog(err) });
        return c.json({ ok: false, error: { code: 'PROBE_ERROR', message: 'The connection check could not run. Try again in a moment.' } }, 500);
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

  // JWT (console) or an API key with mcp:read (CLI/MCP). Access is checked
  // for :pid itself: the caller must be able to open THAT project (a bound key
  // only its own). Before 2026-12-16 the JWT path checked the caller's own
  // first project instead, and the SDK key (report:write) was accepted.
  app.get(
    '/v1/admin/projects/:pid/integrations',
    adminOrApiKey({ scope: 'mcp:read' }),
    async (c) => {
      const pid = c.req.param('pid')!;
      const db = getServiceClient();
      const userId = c.get('userId') as string;

      const access = await callerCanAccessProject(c, db, userId, pid);
      if (!access.allowed) return c.json({ error: 'Project not found or access denied' }, 403);

      const integrations = await handleIntegrationsList(pid, db);
      return c.json({ integrations });
    },
  );

  // ── Per-project Slack test endpoint ────────────────────────────────────────
  // POST /v1/admin/projects/:pid/integrations/slack/test
  // Used by `mushi slack test` and the console Send test button. JWT or API
  // key (mcp:write: it posts a message). The platform bot and its default
  // channel back only the operator's own projects (resolveProjectSlackBot),
  // as on /v1/admin/settings/test-slack.
  app.post(
    '/v1/admin/projects/:pid/integrations/slack/test',
    adminOrApiKey({ scope: 'mcp:write' }),
    async (c) => {
      const pid = c.req.param('pid')!;
      const userId = c.get('userId') as string;
      const db = getServiceClient();

      const access = await callerCanAccessProject(c, db, userId, pid);
      if (!access.allowed) return c.json({ ok: false, error: 'Project not found or access denied' }, 403);
      if (access.role === 'viewer') {
        return c.json({ ok: false, error: 'Viewers cannot send Slack test messages. Ask an owner, admin or member.' }, 403);
      }
      const projectId = pid;
      const { data: projectRow } = await db.from('projects').select('name').eq('id', projectId).maybeSingle();
      const projectName = (projectRow as { name?: string | null } | null)?.name ?? 'your project';

      const { data: settings } = await db
        .from('project_settings')
        .select('slack_channel_id, slack_webhook_url')
        .eq('project_id', projectId)
        .maybeSingle();
      const ps = settings as Record<string, unknown> | null;
      const slackBot = await resolveProjectSlackBot(db, projectId);
      const botToken = slackBot?.token ?? null;
      const channelId =
        (ps?.slack_channel_id as string | null) ||
        (slackBot?.source === 'operator' ? (Deno.env.get('SLACK_CHANNEL_ID') ?? null) : null);
      const webhookUrl = (ps?.slack_webhook_url as string | null) || null;

      if (botToken && channelId) {
        const res = await fetch('https://slack.com/api/chat.postMessage', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            Authorization: `Bearer ${botToken}`,
          },
          body: JSON.stringify({
            channel: channelId,
            text: `🐛 Mushi Mushi test — Slack is wired up for *${projectName}*.`,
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
          body: JSON.stringify({ text: `🐛 Mushi Mushi test — Slack is wired up for *${projectName}*.` }),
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
        `🐛 Mushi Mushi test — Discord is wired up for **${displayName}**.`,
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
}
