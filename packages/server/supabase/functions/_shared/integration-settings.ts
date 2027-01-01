/**
 * FILE: packages/server/supabase/functions/_shared/integration-settings.ts
 * PURPOSE: Resolve effective platform integration settings for a project,
 *          merging per-project → org default → host env vars in that order.
 *
 * RESOLUTION ORDER (per field):
 *   1. project_settings (per-project column, wins if non-null / non-empty)
 *   2. organization_integration_settings (org default, inherited when project field absent)
 *   3. Host environment variable (last resort, for self-hosted deployments)
 *
 * USAGE:
 *   const { settings, sourceByField } = await resolveEffectivePlatformSettings(db, projectId)
 *   // settings    — merged PlatformSettings ready for probes/fix-worker
 *   // sourceByField — per-field origin: 'project' | 'org' | 'env' | null
 *   //                 Used by the frontend to render inheritance badges.
 *
 * SECURITY:
 *   - Never logs raw credential values; only their resolved source.
 *   - All vault://<uuid> dereffing is done by the existing dereferenceMaybeVault
 *     helper in integration-probes.ts. This file only surfaces the raw ref
 *     strings; callers (probes, fix-worker) deref at point of use.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import type { PlatformSettings } from './integration-probes.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { isOperatorProject } from './operator-gate.ts'
import { projectOrgRow } from './project-org.ts'
import { LANGFUSE_HOST_ENV_VARS } from './langfuse-host.ts'

// Deno global — edge-function runtime only.
declare const Deno: { env: { get(name: string): string | undefined } }

const log = rootLog.child('integration-settings')

// ──────────────────────────────────────────────────────────────────────────
// Types
// ──────────────────────────────────────────────────────────────────────────

export type FieldSource = 'project' | 'org' | 'env' | null

/** All platform settings fields tracked by the resolver. */
export type PlatformField = keyof PlatformSettings

/** Returned by resolveEffectivePlatformSettings. */
export interface EffectivePlatformSettings {
  /** Merged settings ready for consumption by probes and fix-worker. */
  settings: PlatformSettings
  /**
   * Per-field origin. Useful for the frontend to display
   * "Inherited from org" / "Overridden here" / "Available via environment" badges.
   */
  sourceByField: Record<PlatformField, FieldSource>
  /** The organization_id the project belongs to (null if not in an org). */
  organizationId: string | null
}

// ──────────────────────────────────────────────────────────────────────────
// Env-variable fallbacks (mirrors integration-probes.ts runtime checks)
// ──────────────────────────────────────────────────────────────────────────

/**
 * Env vars that back specific platform fields when nothing is configured in DB;
 * any one set counts (the Langfuse host: the tracer's own order, langfuse-host.ts).
 */
const FIELD_ENV_VAR: Partial<Record<PlatformField, string | readonly string[]>> = {
  langfuse_host: LANGFUSE_HOST_ENV_VARS,
  langfuse_public_key_ref: 'LANGFUSE_PUBLIC_KEY',
  langfuse_secret_key_ref: 'LANGFUSE_SECRET_KEY',
  github_installation_token_ref: 'GITHUB_TOKEN',
  cursor_api_key_ref: 'CURSOR_API_KEY',
  claude_api_key_ref: 'ANTHROPIC_API_KEY',
  slack_bot_token_ref: 'SLACK_BOT_TOKEN',
  linear_api_key_ref: 'LINEAR_API_KEY',
}

/**
 * Env-backed fields whose credential is the operator's own account. Langfuse
 * too: the env keys trace Mushi's own pipeline, so another app never "has
 * Langfuse connected" (a new account's Integrations badge counted it).
 */
const OPERATOR_ONLY_ENV_FIELDS: ReadonlySet<PlatformField> = new Set<PlatformField>([
  'github_installation_token_ref',
  'slack_bot_token_ref',
  'langfuse_host',
  'langfuse_public_key_ref',
  'langfuse_secret_key_ref',
])

/**
 * Every column of organization_integration_settings (migrations
 * 20260619030730 and 20260718000001). A select naming anything else fails the
 * whole read with 400; src/__tests__/org-integration-settings-columns.test.ts
 * holds this list to the migrations and every literal select to this list.
 */
export const ORG_INTEGRATION_SETTINGS_COLUMNS: ReadonlySet<string> = new Set([
  'organization_id',
  'sentry_org_slug',
  'sentry_project_slug',
  'sentry_auth_token_ref',
  'sentry_dsn',
  'sentry_webhook_secret',
  'langfuse_host',
  'langfuse_public_key_ref',
  'langfuse_secret_key_ref',
  'github_repo_url',
  'github_default_branch',
  'github_installation_token_ref',
  'github_webhook_secret',
  'github_deploy_key',
  'cursor_api_key_ref',
  'cursor_default_model',
  'cursor_auto_create_pr',
  'cursor_max_iterations',
  'claude_api_key_ref',
  'claude_default_model',
  'claude_workflow_event',
  'claude_default_branch',
  'updated_at',
  'linear_api_key_ref',
  'linear_access_token_ref',
  'linear_refresh_token_ref',
  'linear_workspace_name',
  'linear_team_id',
])

/** The fields of one card that an organization can hold a default for. */
export function orgFieldsOf(fields: readonly string[]): string[] {
  return fields.filter((f) => ORG_INTEGRATION_SETTINGS_COLUMNS.has(f))
}

/**
 * Fields present in organization_integration_settings (mirrors the migration
 * columns). One select reads them all, so a name the table lacks fails the
 * whole read and every org default is lost: `slack_bot_token_ref` sat here
 * from 2026-06-19 to 2026-10-26 with no such column (Slack is per project).
 */
const ORG_FIELDS: PlatformField[] = [
  'sentry_org_slug',
  'sentry_auth_token_ref',
  'langfuse_host',
  'langfuse_public_key_ref',
  'langfuse_secret_key_ref',
  'github_repo_url',
  'github_installation_token_ref',
  'cursor_api_key_ref',
  'cursor_default_model',
  'claude_api_key_ref',
  // Linear — org-level defaults (webhook secret / actor token are project-scoped only)
  'linear_api_key_ref',
  'linear_access_token_ref',
  'linear_refresh_token_ref',
  'linear_workspace_name',
  'linear_team_id',
]

/** All project_settings fields that belong to platform integrations. */
const PROJECT_FIELDS: PlatformField[] = [
  'sentry_org_slug',
  'sentry_auth_token_ref',
  'langfuse_host',
  'langfuse_public_key_ref',
  'langfuse_secret_key_ref',
  'github_repo_url',
  'github_installation_token_ref',
  'cursor_api_key_ref',
  'cursor_default_model',
  'claude_api_key_ref',
  'slack_bot_token_ref',
  // Linear — project-scoped fields (superset of org fields; includes install-specific secrets)
  'linear_api_key_ref',
  'linear_access_token_ref',
  'linear_refresh_token_ref',
  'linear_workspace_name',
  'linear_team_id',
  'linear_webhook_secret_ref',
  'linear_actor_token_ref',
]

// ──────────────────────────────────────────────────────────────────────────
// Main resolver
// ──────────────────────────────────────────────────────────────────────────

/**
 * Resolve the effective platform integration settings for a project by
 * merging (project → org default → env vars).
 *
 * @param db        - Supabase service-role client.
 * @param projectId - The project whose settings should be resolved.
 */
export async function resolveEffectivePlatformSettings(
  db: SupabaseClient,
  projectId: string,
): Promise<EffectivePlatformSettings> {
  // Step 1: Load per-project settings.
  const [projectResult, orgIdResult] = await Promise.all([
    db
      .from('project_settings')
      .select(PROJECT_FIELDS.join(', '))
      .eq('project_id', projectId)
      .maybeSingle(),
    // Find the org this project belongs to (needed for org fallback).
    projectOrgRow(db, projectId),
  ])

  if (projectResult.error) {
    log.warn('resolveEffectivePlatformSettings: failed to load project_settings', {
      projectId,
      err: errorForLog(projectResult.error),
    })
  }

  const projectRow = (projectResult.data ?? {}) as Record<string, string | null>
  const orgId = (orgIdResult.data as { organization_id: string | null } | null)?.organization_id ?? null

  // Step 2: Load org defaults (only if the project belongs to an org).
  let orgRow: Record<string, string | null> = {}
  if (orgId) {
    const { data: orgData, error: orgErr } = await db
      .from('organization_integration_settings')
      .select(ORG_FIELDS.join(', '))
      .eq('organization_id', orgId)
      .maybeSingle()
    if (orgErr) {
      log.warn('resolveEffectivePlatformSettings: failed to load org settings', {
        orgId,
        err: errorForLog(orgErr),
      })
    }
    orgRow = (orgData ?? {}) as Record<string, string | null>
  }

  // Env credentials that belong to the operator's own accounts back only the
  // operator's own apps (see platformGithubTokenFor); elsewhere they are not a
  // source, so the card never tells another app it may leave the field empty.
  let operatorProject: boolean | null = null
  const envAllowed = async (field: PlatformField): Promise<boolean> => {
    if (!OPERATOR_ONLY_ENV_FIELDS.has(field)) return true
    operatorProject ??= await isOperatorProject(db as never, projectId)
    return operatorProject
  }

  // Step 3: Merge project → org → env, tracking source per field.
  const settings: Record<string, string | null> = {}
  const sourceByField: Record<string, FieldSource> = {}

  for (const field of PROJECT_FIELDS) {
    const projectVal = projectRow[field as string] ?? null
    if (projectVal !== null && projectVal !== '') {
      settings[field] = projectVal
      sourceByField[field] = 'project'
      continue
    }

    const orgVal = orgRow[field as string] ?? null
    if (orgVal !== null && orgVal !== '') {
      settings[field] = orgVal
      sourceByField[field] = 'org'
      continue
    }

    const envVar = FIELD_ENV_VAR[field]
    if (envVar) {
      const envVal = (typeof envVar === 'string' ? [envVar] : envVar).map((n) => Deno.env.get(n)).find((v) => !!v)
      if (envVal && (await envAllowed(field))) {
        // For env-backed fields, store a sentinel so callers (probes) that
        // already do Deno.env.get() directly still work without double-reading.
        // We set the effective value to null here — the existing probe logic
        // already falls back to Deno.env; the source annotation is what matters
        // for the UI badge ("Available via environment").
        settings[field] = null
        sourceByField[field] = 'env'
        continue
      }
    }

    settings[field] = null
    sourceByField[field] = null
  }

  return {
    settings: settings as unknown as PlatformSettings,
    sourceByField: sourceByField as Record<PlatformField, FieldSource>,
    organizationId: orgId,
  }
}

// ──────────────────────────────────────────────────────────────────────────
// Vault-aware variant: resolves AND dereferences vault:// refs
// ──────────────────────────────────────────────────────────────────────────

/**
 * Same as resolveEffectivePlatformSettings but additionally dereferences all
 * vault://<uuid> refs in the settings. Use this when you need the actual
 * plaintext values (e.g. fix-worker, probes). The UI should use the non-deref'd
 * version and only show presence/source.
 *
 * `only` names the secret fields the caller will use: just those are read
 * from Vault, and every other vault ref comes back null (never as the raw
 * ref). The Sentry callers need one token but read every secret the project
 * has, about 3k Vault reads a day from the 15-minute poll alone (2026-11-28).
 */
export async function resolveAndDereferencePlatformSettings(
  db: SupabaseClient,
  projectId: string,
  only?: readonly PlatformField[],
): Promise<EffectivePlatformSettings> {
  const result = await resolveEffectivePlatformSettings(db, projectId)
  const { dereferenceMaybeVault } = await import('./integration-probes.ts')
  const wanted = only ? new Set<string>(only) : null

  const derefed: Record<string, string | null> = {}
  for (const [field, val] of Object.entries(result.settings as Record<string, string | null>)) {
    if (val && val.startsWith('vault://')) {
      derefed[field] = wanted && !wanted.has(field) ? null : await dereferenceMaybeVault(db, val)
    } else {
      derefed[field] = val
    }
  }

  return {
    ...result,
    settings: derefed as unknown as PlatformSettings,
  }
}
