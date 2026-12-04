/**
 * FILE: packages/server/supabase/functions/_shared/mcp-oauth-key-reach.ts
 * PURPOSE: The projects an MCP OAuth key reaches, for its audit rows (ADR 0090):
 *          its project, its picked list, or every project its owner can reach.
 *          Shared by the token route (api) and Connected apps (api-ext).
 */
import type { getServiceClient } from './db.ts'
import { accessibleProjectIds } from './project-access.ts'

export interface ReachKey {
  project_id: string | null
  allowed_project_ids?: string[] | null
  owner_user_id?: string | null
}

export async function oauthKeyProjectIds(db: ReturnType<typeof getServiceClient>, key: ReachKey): Promise<string[]> {
  if (key.project_id) return [key.project_id]
  if (key.allowed_project_ids && key.allowed_project_ids.length > 0) return key.allowed_project_ids
  return key.owner_user_id ? await accessibleProjectIds(db, key.owner_user_id, { strict: true }) : []
}
