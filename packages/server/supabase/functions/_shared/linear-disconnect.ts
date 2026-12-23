/**
 * FILE: packages/server/supabase/functions/_shared/linear-disconnect.ts
 * PURPOSE: Disconnect Linear from a project: clear what the row stores, then
 *          delete the project's own Linear secrets from Vault.
 *
 * Secrets are found by the names their writers use, not by the refs in the
 * row: the refs are gone after the first try, and a second try must still
 * find what the first could not delete. A secret another project's row points
 * at stays, as in platform-key-removal.ts.
 */
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

/** Written by linear-oauth-callback and the token refresh in linear.ts. */
const OAUTH_SECRETS: Record<string, string> = {
  linear_access_token_ref: 'linear_access_token',
  linear_refresh_token_ref: 'linear_refresh_token',
  linear_webhook_secret_ref: 'linear_webhook_secret',
}
const OAUTH_FIELDS = ['linear_access_token_ref', 'linear_refresh_token_ref', 'linear_webhook_secret_ref', 'linear_actor_token_ref']

export interface LinearDisconnect {
  /** Set when the row could not be cleared: nothing changed. */
  error: string | null
  /** Stored secrets that could not be deleted. Linear is disconnected, they are still in Vault. */
  notDeleted: string[]
}

/** `keepApiKey`: the workspace revoked the app; a key somebody pasted still works. */
export async function disconnectLinear(
  db: SupabaseClient,
  projectId: string,
  opts: { keepApiKey?: boolean } = {},
): Promise<LinearDisconnect> {
  const fields = opts.keepApiKey ? OAUTH_FIELDS : [...OAUTH_FIELDS, 'linear_api_key_ref']
  const cleared = [...fields, 'linear_workspace_name', ...(opts.keepApiKey ? [] : ['linear_team_id'])]
  const { error } = await db
    .from('project_settings')
    .update(Object.fromEntries(cleared.map((f) => [f, null])))
    .eq('project_id', projectId)
  if (error) return { error: error.message, notDeleted: [] }

  const notDeleted: string[] = []
  for (const field of fields) {
    const names = [
      ...(OAUTH_SECRETS[field] ? [`project:${projectId}:${OAUTH_SECRETS[field]}`] : []),
      `mushi/integration/${projectId}/linear/${field}`,
    ]
    for (const name of names) {
      const shared = await db.from('project_settings').select('project_id').eq(field, `vault://${name}`).limit(1)
      if (!shared.error && (shared.data ?? []).length > 0) continue
      const failed = shared.error ?? (await db.rpc('vault_delete_secret', { secret_name: name })).error
      if (failed) notDeleted.push(name)
    }
  }
  return { error: null, notDeleted }
}
