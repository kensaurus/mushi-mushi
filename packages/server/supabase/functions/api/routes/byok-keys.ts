/**
 * FILE: packages/server/supabase/functions/api/routes/byok-keys.ts
 * PURPOSE: An app's AI keys (Bring Your Own Key): the legacy single-key slots in project_settings,
 *          Firecrawl and Browserbase keys, the multi-key pool, credits, scope moves and health.
 *          Served by `api-repo` since 2026-12-14 (api was 254 bytes under its upload budget);
 *          `api` forwards these paths (api/index.ts, _shared/edge-proxy.ts), so the URLs did not
 *          change. Every route keeps its own auth and feature gate. Moved out of
 *          settings-research.ts unchanged.
 */

import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { denyViewerWrite } from '../viewer-gate.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { log } from '../../_shared/logger.ts';
import { jwtAuth, adminOrApiKey } from '../../_shared/auth.ts';
import { requireFeature } from '../../_shared/entitlements.ts';
import { logAudit } from '../../_shared/audit.ts';
import { invalidateSetupGapsForKey, type KeyOwner as SetupGapKeyOwner } from '../../_shared/setup-gap-invalidate.ts';
import { dbError, isOneAppKey, resolveOwnedProject } from '../shared.ts';
import { readAllPages } from '../../_shared/paged-read.ts';
import { prepareByokSecret } from '../../_shared/byok-key-rules.ts';
import { parseByokExpiry } from '../../_shared/byok-expiry.ts';
import { loadCursorReach, reachSummary, refreshCursorReach } from '../../_shared/cursor-repo-reach.ts';
import { storedUsage } from '../../_shared/cursor-usage.ts';
import {
  keyOwnerFilter,
  mayMoveUniversalKey,
  ownerUserColumnReady,
  rowScope,
  withOwnerUserColumn,
  type KeyOwner,
  type KeyScope,
} from '../../_shared/byok-scope.ts';
import { otherCopiesOfKey } from '../../_shared/byok-key-copies.ts';
import { legacyKeyStatus } from '../../_shared/byok-key-health.ts';
import {
  clearOpenRouterPrivacyCache,
  isLegacyByokProvider,
  LEGACY_BYOK_PROVIDERS,
  type LegacyByokProvider,
} from '../../_shared/byok.ts';
import { parseOpenRouterPrivacy } from '../../_shared/openrouter-privacy.ts';
import { fetchProviderCredits, isOpenRouterBaseUrl } from '../../_shared/provider-credits.ts';
import { providerFromModel } from '../../_shared/hosted-llm-billing.ts';
import {
  BYOK_PROVIDERS as POOLED_BYOK_PROVIDERS,
  byokKeyIdSchema,
  type ByokProvider as PooledByokProvider,
  createByokKeySchema,
  patchByokKeySchema,
  probeByokKey,
  validateOpenAiBaseUrl,
} from '../../_shared/byok-validation.ts';
import { firecrawlServerAddress } from '../../_shared/web-fetch-provider.ts';
import {
  appKeyOwner,
  manageKeyOwner,
  canAddUniversalKey,
  universalOwnerOnly,
  universalConsoleOnly,
  universalNotYours,
  universalUnavailable,
  universalNeedsOwner,
  canManageOrgKeys,
  isShareableProvider,
  notShareable,
  sharedKeyWriteGuard,
} from './byok-key-guards.ts';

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

function openAiCompatibleHostAllowlist(): string[] {
  return (Deno.env.get('MUSHI_OPENAI_BASE_URL_ALLOWLIST') ?? '')
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
}

/** One AI call, as the 30-day spend by provider adds it up. */
interface SpendRow {
  used_model: string | null;
  cost_usd: number | string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  key_source: string | null;
}

export function registerByokKeysRoutes(app: Hono<{ Variables: Variables }>): void {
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
        message: `Mushi Mushi has no single-key slot for "${provider.slice(0, 40)}". Only ${LEGACY_BYOK_PROVIDERS.join(', ')} have one; manage other providers' keys in the key pool.`,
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
  // Firecrawl and Browserbase key slots
  //
  // Non-LLM providers (Firecrawl: web pages for research, fix-worker and the
  // library-modernizer; Browserbase: QA story sessions). Same Vault
  // indirection as the LLM keys, with their own column sets so the LLM
  // resolver stays single-purpose. The two slots share the helpers below
  // (store, probe, clear); their routes keep only what differs: Firecrawl's
  // domain, page and zero-retention settings, its settings audit and its
  // integration health row.
  // ============================================================

  type SlotProvider = 'firecrawl' | 'browserbase';
  type SlotProbe = Awaited<ReturnType<typeof probeByokKey>>;
  const SLOT_LABEL: Record<SlotProvider, string> = { firecrawl: 'Firecrawl', browserbase: 'Browserbase' };

  function slotSecretName(projectId: string, provider: SlotProvider): string {
    return `mushi/byok/${projectId}/${provider}`;
  }

  /** A pasted key, normalized and checked for its provider, or the 400 the console shows under the key field. */
  function prepareSlotKey(c: Context, provider: SlotProvider, raw: unknown): { key: string } | { response: Response } {
    const prepared = prepareByokSecret(provider, raw);
    if (!prepared.ok) {
      return { response: c.json({ ok: false, error: { code: 'INVALID_KEY', message: prepared.message } }, 400) };
    }
    return { key: prepared.value };
  }

  /** Stores the key in Vault and probes it; returns the columns to save, or the 500 when Vault refused it. */
  async function storeSlotKey(
    c: Context,
    db: ReturnType<typeof getServiceClient>,
    projectId: string,
    provider: SlotProvider,
    key: string,
  ): Promise<{ columns: Record<string, unknown>; probe: SlotProbe } | { response: Response }> {
    const secretName = slotSecretName(projectId, provider);
    const { error: vaultError } = await db.rpc('vault_store_secret', {
      secret_name: secretName,
      secret_value: key,
    });
    if (vaultError) {
      log.error(`vault_store_secret failed for ${provider}`, { code: vaultError.code });
      return {
        response: c.json(
          { ok: false, error: { code: 'VAULT_WRITE_FAILED', message: 'The credential could not be stored securely.' } },
          500,
        ),
      };
    }
    const probe = await probeByokKey(provider, key);
    const now = new Date().toISOString();
    return {
      probe,
      columns: {
        [`byok_${provider}_key_ref`]: `vault://${secretName}`,
        [`byok_${provider}_key_hint`]: byokKeyHint(key),
        [`byok_${provider}_key_added_at`]: now,
        [`byok_${provider}_key_last_used_at`]: null,
        [`byok_${provider}_test_status`]: probe.status,
        [`byok_${provider}_tested_at`]: now,
      },
    };
  }

  /** The rows byok_audit_log keeps for a slot change. Best-effort: a failed write is logged, never returned. */
  async function recordSlotAudit(
    db: ReturnType<typeof getServiceClient>,
    provider: SlotProvider,
    rows: Array<Record<string, unknown>>,
  ): Promise<void> {
    try {
      const { error } = await db.from('byok_audit_log').insert(rows.length === 1 ? rows[0] : rows);
      if (error) log.warn(`byok_audit_log insert failed for ${provider} (non-fatal)`, { code: error.code });
    } catch (err) {
      log.warn(`byok_audit_log insert failed for ${provider} (non-fatal)`, { err: String(err) });
    }
  }

  /** The audit rows for a new key: rotated, then tested with the probe's result. */
  function slotKeySavedAudit(projectId: string, userId: string, provider: SlotProvider, probe: SlotProbe) {
    return [
      { project_id: projectId, provider, action: 'rotated', actor_user_id: userId },
      slotTestedAudit(projectId, userId, provider, probe),
    ];
  }

  /** Clears the slot's columns, then its Vault secret unless something else still uses it. */
  async function clearSlot(
    c: Context,
    db: ReturnType<typeof getServiceClient>,
    projectId: string,
    userId: string,
    provider: SlotProvider,
  ): Promise<Response | null> {
    const { error } = await db.from('project_settings').upsert(
      {
        project_id: projectId,
        [`byok_${provider}_key_ref`]: null,
        [`byok_${provider}_key_hint`]: null,
        [`byok_${provider}_key_added_at`]: null,
        [`byok_${provider}_key_last_used_at`]: null,
        [`byok_${provider}_test_status`]: null,
        [`byok_${provider}_tested_at`]: null,
      },
      { onConflict: 'project_id' },
    );
    if (error) return dbError(c, error);
    // After the ref is cleared, so a vault://<uuid> ref does not keep the secret.
    await deleteVaultSecretByNameIfUnused(db, slotSecretName(projectId, provider), provider);
    await recordSlotAudit(db, provider, [{ project_id: projectId, provider, action: 'removed', actor_user_id: userId }]);
    return null;
  }

  /**
   * Probes the stored key and saves the result. `statusWriteError` is the failed save of the result, if any:
   * each route keeps its own answer to it (Browserbase reports it, Firecrawl logs it and returns the probe).
   */
  async function probeStoredSlotKey(
    c: Context,
    db: ReturnType<typeof getServiceClient>,
    projectId: string,
    provider: SlotProvider,
  ): Promise<{ key: string; probe: SlotProbe; testedAt: string; statusWriteError: { message: string; code?: string } | null } | { response: Response }> {
    const refColumn = `byok_${provider}_key_ref`;
    const { data: settings, error: settingsError } = await db
      .from('project_settings')
      .select(refColumn)
      .eq('project_id', projectId)
      .maybeSingle();
    if (settingsError) return { response: dbError(c, settingsError) };
    const ref = (settings as Record<string, unknown> | null)?.[refColumn];
    if (!ref) {
      return {
        response: c.json(
          { ok: false, error: { code: 'KEY_NOT_CONFIGURED', message: `No ${SLOT_LABEL[provider]} key is configured.` } },
          404,
        ),
      };
    }
    const { data: key, error: keyError } = await db.rpc('vault_get_secret', {
      secret_id: String(ref).replace(/^vault:\/\//, ''),
    });
    if (keyError || typeof key !== 'string') {
      return {
        response: c.json(
          {
            ok: false,
            error: { code: 'VAULT_READ_FAILED', message: `The ${SLOT_LABEL[provider]} key could not be read from Vault.` },
          },
          500,
        ),
      };
    }
    const probe = await probeByokKey(provider, key);
    const testedAt = new Date().toISOString();
    const { error: statusWriteError } = await db.from('project_settings').upsert(
      { project_id: projectId, [`byok_${provider}_test_status`]: probe.status, [`byok_${provider}_tested_at`]: testedAt },
      { onConflict: 'project_id' },
    );
    return { key, probe, testedAt, statusWriteError: statusWriteError ?? null };
  }

  /** The audit row for a key test. */
  function slotTestedAudit(projectId: string, userId: string, provider: SlotProvider, probe: SlotProbe) {
    return {
      project_id: projectId,
      provider,
      action: 'tested',
      actor_user_id: userId,
      meta: { status: probe.status, http_status: probe.httpStatus },
    };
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

  // The key is optional here: the Firecrawl panel saves its domain, page and zero-retention settings alone.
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
    let validation: SlotProbe | null = null;

    if (typeof body.key === 'string' && body.key.trim().length > 0) {
      const prepared = prepareSlotKey(c, 'firecrawl', body.key);
      if ('response' in prepared) return prepared.response;
      const stored = await storeSlotKey(c, db, project.id, 'firecrawl', prepared.key);
      if ('response' in stored) return stored.response;
      Object.assign(update, stored.columns);
      validation = stored.probe;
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

    if (validation) {
      await recordSlotAudit(db, 'firecrawl', slotKeySavedAudit(project.id, userId, 'firecrawl', validation));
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

    const failed = await clearSlot(c, db, project.id, userId, 'firecrawl');
    if (failed) return failed;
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

    const tested = await probeStoredSlotKey(c, db, project.id, 'firecrawl');
    if ('response' in tested) return tested.response;
    const { key, probe, testedAt, statusWriteError } = tested;
    if (statusWriteError) log.warn('firecrawl test status not saved', { code: statusWriteError.code });
    await recordSlotAudit(db, 'firecrawl', [slotTestedAudit(project.id, userId, 'firecrawl', probe)]);

    try {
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
        testedAt,
      },
    });
  });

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

  // The key is required here, and checked before the project is resolved.
  app.put('/v1/admin/byok/browserbase', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const raw = (await c.req.json().catch(() => ({}))) as { key?: unknown };
    const prepared = prepareSlotKey(c, 'browserbase', raw.key);
    if ('response' in prepared) return prepared.response;

    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const stored = await storeSlotKey(c, db, project.id, 'browserbase', prepared.key);
    if ('response' in stored) return stored.response;
    const { error } = await db.from('project_settings').upsert(
      { project_id: project.id, ...stored.columns },
      { onConflict: 'project_id' },
    );
    if (error) return dbError(c, error);
    await recordSlotAudit(db, 'browserbase', slotKeySavedAudit(project.id, userId, 'browserbase', stored.probe));

    const probe = stored.probe;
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

    const failed = await clearSlot(c, db, project.id, userId, 'browserbase');
    if (failed) return failed;
    return c.json({ ok: true });
  });

  app.post('/v1/admin/byok/browserbase/test', jwtAuth, requireFeature('byok'), async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const resolvedProject = await resolveOwnedProject(c, db, userId);
    if ('response' in resolvedProject) return resolvedProject.response;
    const project = resolvedProject.project;

    const tested = await probeStoredSlotKey(c, db, project.id, 'browserbase');
    if ('response' in tested) return tested.response;
    if (tested.statusWriteError) return dbError(c, tested.statusWriteError);
    const { probe, testedAt } = tested;
    await recordSlotAudit(db, 'browserbase', [slotTestedAudit(project.id, userId, 'browserbase', probe)]);
    return c.json({
      ok: true,
      data: {
        status: probe.status,
        detail: probe.detail,
        httpStatus: probe.httpStatus,
        latencyMs: probe.latencyMs,
        testedAt,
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
        .select(withOwnerUserColumn('id, provider_slug, key_hint, label, base_url, vault_secret_id, status, project_id', await ownerUserColumnReady(db)))
        .or(keyOwnerFilter(await appKeyOwner(db, project)))
        .in('status', ['active', 'quota_exhausted']),
      // Page by page: one read stops at 1,000 rows, and its sum stood here as the month's spend.
      readAllPages<SpendRow>(
        (from, to, count) => db
          .from('llm_invocations')
          .select('used_model, cost_usd, input_tokens, output_tokens, key_source', { count })
          .eq('project_id', project.id)
          .gte('created_at', since)
          .order('id')
          .range(from, to),
        { what: 'AI calls', maxRows: 20_000 },
      ).catch((err: unknown) => ({ error: { message: (err as Error).message } })),
    ]);
    if (keysRes.error) return dbError(c, keysRes.error);
    if ('error' in spendRes) return dbError(c, spendRes.error);

    const creditsViewer = c.get('authMethod') === 'jwt' ? (c.get('userId') as string | undefined) : undefined;
    const keys = await Promise.all(
      ((keysRes.data ?? []) as unknown as Array<Record<string, unknown>>).map(async (k) => {
        // Another owner's universal key (ADR 0031) is never decrypted here:
        // its balance is theirs to read.
        const othersUniversal = Boolean(k.owner_user_id) && k.owner_user_id !== creditsViewer;
        // A key made for one app never reads the balance or the name of a key other apps share.
        const hidden = isOneAppKey(c) && k.project_id !== project.id;
        const { data: secret } = othersUniversal || hidden
          ? { data: null }
          : await db.rpc('vault_get_secret', { secret_id: k.vault_secret_id });
        const credits = hidden
          ? ({ kind: 'unavailable', reason: 'This AI key is shared with other apps. Its balance is in the console.' } as const)
          : othersUniversal
          ? ({ kind: 'unavailable', reason: "Only the key's owner sees its balance." } as const)
          : typeof secret === 'string'
            ? await fetchProviderCredits(k.provider_slug as string, secret, k.base_url as string | null)
            : ({ kind: 'error', message: 'The key could not be read from Vault.' } as const);
        return {
          id: k.id,
          provider: k.provider_slug,
          hint: hidden ? null : k.key_hint,
          label: hidden ? null : k.label,
          openRouter: k.provider_slug === 'openrouter' || isOpenRouterBaseUrl(k.base_url as string | null),
          credits,
        };
      }),
    );

    const byProvider = new Map<string, { provider: string; calls: number; costUsd: number; unpricedCalls: number; inputTokens: number; outputTokens: number; byokCalls: number }>();
    for (const row of spendRes.rows) {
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
    const usageById = new Map<string, { usage: ReturnType<typeof storedUsage>; usageReadAt: string | null; usageReadError: string | null; usageMeter: boolean; usageCapFirst: number | null; usageCapOther: number | null }>();
    if (cursorIds.length) {
      const usageResult = await db.from('byok_keys').select('id, usage_reading, usage_read_at, usage_read_error, usage_meter, usage_cap_first, usage_cap_other').in('id', cursorIds);
      if (!usageResult.error) {
        const pct = (v: unknown) => (v === null || v === undefined || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
        for (const r of (usageResult.data ?? []) as Array<{ id: string; usage_reading?: unknown; usage_read_at?: string | null; usage_read_error?: string | null; usage_meter?: boolean | null; usage_cap_first?: unknown; usage_cap_other?: unknown }>) {
          usageById.set(r.id, { usage: storedUsage(r.usage_reading), usageReadAt: r.usage_read_at ?? null, usageReadError: r.usage_read_error ?? null, usageMeter: r.usage_meter === true, usageCapFirst: pct(r.usage_cap_first), usageCapOther: pct(r.usage_cap_other) });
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
    const scopeRank: Record<KeyScope, number> = { project: 0, organization: 1, universal: 2 };
    const oneAppKey = isOneAppKey(c);
    const poolKeys = ((poolResult.data ?? []) as unknown as Array<Record<string, unknown>>)
      .map(({ owner_user_id: keyOwnerId, project_id: keyProjectId, created_by: keyCreatedBy, ...key }) => {
        const scope = rowScope({
          project_id: keyProjectId as string | null,
          organization_id: key.organization_id as string | null,
        });
        // A key made for one app learns that a shared key serves the app and whether it works. Its
        // name, its last characters, its account and its use belong to the whole team.
        if (oneAppKey && scope !== 'project') {
          return {
            id: key.id,
            provider_slug: key.provider_slug,
            priority: key.priority,
            status: key.status,
            test_status: key.test_status,
            cooldown_until: key.cooldown_until,
            created_at: key.created_at,
            label: null,
            key_hint: null,
            base_url: null,
            last_tested_at: null,
            last_used_at: null,
            expires_at: null,
            scope,
            addedByMe: false,
          };
        }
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
                // when the owner is the seed account.
                movableByMe: mayMoveUniversalKey({
                  viewerId,
                  ownerUserId: keyOwnerId as string | null,
                  createdBy: keyCreatedBy as string | null,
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
    let sharing: { organizationId: string; organizationName: string; appCount: number; canManage: boolean } | null = null;
    if (project.organization_id && !oneAppKey) {
      const [orgRes, appsRes] = await Promise.all([
        db.from('organizations').select('name').eq('id', project.organization_id).maybeSingle(),
        db
          .from('projects')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', project.organization_id),
      ]);
      sharing = {
        // The organization's AI keys page (/organization/members?tab=keys) is linked by id.
        organizationId: project.organization_id as string,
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
      } else if (provider === 'firecrawl' && parsed.data.baseUrl) {
        // A self-hosted Firecrawl: its server address goes with this key only (web-fetch-provider.ts).
        const own = firecrawlServerAddress(parsed.data.baseUrl);
        if (!own.ok) return c.json({ ok: false, error: { code: 'INVALID_BASE_URL', message: own.message } }, 400);
        baseUrl = own.value ?? undefined;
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
          base_url: provider === 'openai' || provider === 'firecrawl' ? (baseUrl ?? null) : null,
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
      if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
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
        if (!current) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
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
      if (!keyRow) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);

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
      } else if (keyRow.provider_slug === 'firecrawl' && keyRow.base_url) {
        const own = firecrawlServerAddress(keyRow.base_url as string);
        if (!own.ok) return c.json({ ok: false, error: { code: 'INVALID_BASE_URL', message: own.message } }, 400);
        validatedBaseUrl = own.value ?? undefined;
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

      if (!keyRow) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);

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

      // The same secret may still be saved elsewhere (another organization's
      // row): say so, naming only places this person can see (byok-key-copies.ts).
      const alsoSavedIn = await otherCopiesOfKey(
        db,
        keyRow.vault_secret_id,
        keyId,
        c.get('authMethod') === 'jwt' ? userId : null,
      );

      return c.json({ ok: true, data: { removed: true, keyId, alsoSavedIn } });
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
    if (!currentRow) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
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
    if (from === 'project' && current.project_id !== project.id) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
    if (from === 'organization' && current.organization_id !== orgId) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
    // Its owner moves a universal key; so may the person who added it when the owner is a
    // seed account (owner, 2026-12-01: "Move to this workspace"), never into "All my apps".
    if (from === 'universal' && current.owner_user_id !== userId) {
      const creatorMove = target !== 'universal' &&
        mayMoveUniversalKey({ viewerId: userId, ownerUserId: current.owner_user_id, createdBy: current.created_by });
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
    if (!data) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404);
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
