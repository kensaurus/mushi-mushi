/**
 * FILE: packages/server/supabase/functions/_shared/cursor-key-by-id.ts
 * PURPOSE: One Cursor key by id, checked against the organization (ADR 0031).
 *          Moved out of review-followup-db.ts, which re-exports it, so the api
 *          bundles that need only this do not load the whole follow-up module.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { keyOwnerForProject, keyScopeFor, organizationOwnerIds, ownerUserColumnReady, withOwnerUserColumn, type KeyOwner } from './byok-scope.ts'
import { projectOrgRow } from './project-org.ts'
import type { FollowupReason } from './review-followup.ts'

export type FollowupKey =
  | {
      ok: true
      apiKey: string
      keyId: string | null
      cacheKey: string
      /** 'pool': a byok_keys row (key_id set); 'legacy': the app's Integrations key. Stored as key_kind. */
      source: 'pool' | 'legacy'
    }
  | { ok: false; reason: Extract<FollowupReason, 'no_cursor_key' | 'key_not_allowed' | 'platform_key' | 'key_removed' | 'key_used_up'> }

async function vaultSecret(db: SupabaseClient, secretId: string | null | undefined): Promise<string | null> {
  if (!secretId) return null
  const { data, error } = await db.rpc('vault_get_secret', { secret_id: secretId })
  if (error || typeof data !== 'string' || data.length === 0) return null
  return data
}

/**
 * One byok key by id, for this organization: a shared key of the
 * organization, a key of one of its apps, or a universal key (ADR 0031)
 * whose owner owns the organization. With `projectId`, a universal key must
 * also serve that app by ADR 0031's own scope rule (`keyScopeFor` over the
 * app's owner triple), so a key whose owner stopped owning the organization
 * never pays for it. Only an active key with a stored secret is usable;
 * `requireActive: false` is for polling a run the key already started.
 */
export async function cursorKeyById(
  db: SupabaseClient,
  keyId: string,
  organizationId: string,
  opts: {
    requireActive?: boolean
    projectId?: string
    /**
     * Only to cancel a run this key already started after the key stopped
     * serving the app (a universal key whose owner left): same Cursor
     * account, nothing new is spent. Never used to dispatch or poll.
     */
    skipScopeCheck?: boolean
  } = {},
): Promise<FollowupKey> {
  const ownerColumn = await ownerUserColumnReady(db)
  const { data, error } = await db
    .from('byok_keys')
    .select(withOwnerUserColumn('id, provider_slug, project_id, organization_id, status, vault_secret_id, exhausted_until', ownerColumn))
    .eq('id', keyId)
    .maybeSingle()
  const key = data as
    | {
        id: string
        provider_slug: string
        project_id: string | null
        organization_id: string | null
        owner_user_id?: string | null
        status: string
        vault_secret_id: string | null
        exhausted_until?: string | null
      }
    | null
  if (error || !key || key.provider_slug !== 'cursor') return { ok: false, reason: 'key_not_allowed' }
  let allowed = key.organization_id === organizationId
  if (!allowed && key.project_id) {
    const { data: p } = await projectOrgRow(db, key.project_id)
    allowed = (p as { organization_id?: string | null } | null)?.organization_id === organizationId
  }
  if (!allowed && key.owner_user_id) {
    const owner: KeyOwner = opts.projectId
      ? await keyOwnerForProject(db, { id: opts.projectId, organization_id: organizationId })
      : { projectId: '-', organizationId, universalUserIds: await organizationOwnerIds(db, organizationId) }
    allowed = keyScopeFor(key, owner) === 'universal'
  }
  if (!allowed && !opts.skipScopeCheck) return { ok: false, reason: 'key_not_allowed' }
  if (opts.requireActive !== false && key.status !== 'active') return { ok: false, reason: 'no_cursor_key' }
  // A used-up key (byok_keys.exhausted_until) starts no new agent; polling a run it started still works.
  if (opts.requireActive !== false && key.exhausted_until && Date.parse(key.exhausted_until) > Date.now()) {
    return { ok: false, reason: 'key_used_up' }
  }
  const apiKey = await vaultSecret(db, key.vault_secret_id)
  if (!apiKey) return { ok: false, reason: 'no_cursor_key' }
  return { ok: true, apiKey, keyId: key.id, cacheKey: `key:${key.id}`, source: 'pool' }
}
