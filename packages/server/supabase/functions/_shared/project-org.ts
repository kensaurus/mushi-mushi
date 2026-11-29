/**
 * FILE: packages/server/supabase/functions/_shared/project-org.ts
 * PURPOSE: One cached answer to "which organization owns this project".
 *
 * About 20 helpers read `projects?select=organization_id&id=eq.…` on their
 * own: ~6.7k calls a day on 2026-11-28, most from the CI runner heartbeat
 * that posts once a minute per host (BL-257). A project never changes
 * organization (the column is NOT NULL and no route moves a project), so the
 * answer is kept per worker for PROJECT_ORG_CACHE_MS.
 *
 * This is not an access check: callers have already authenticated the caller
 * for the project (a bound key, userCanAccessProject) and only need the org
 * to scope rows. A failed read and a missing project are never kept.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { createTtlCache } from './ttl-cache.ts'

const PROJECT_ORG_CACHE_MS = 10 * 60_000
const projectOrgs = createTtlCache<string>(PROJECT_ORG_CACHE_MS, 2_000)

export interface ProjectOrgRead {
  organizationId: string | null
  error: { message: string } | null
}

/** The project's organization id; `error` set on a failed read (never cached). */
export async function readProjectOrganizationId(db: SupabaseClient, projectId: string): Promise<ProjectOrgRead> {
  const hit = projectOrgs.get(projectId)
  if (hit) return { organizationId: hit.value, error: null }
  const { data, error } = await db.from('projects').select('organization_id').eq('id', projectId).maybeSingle()
  if (error) return { organizationId: null, error: { message: String(error.message ?? 'projects read failed') } }
  const organizationId = ((data as { organization_id?: string | null } | null)?.organization_id) ?? null
  if (organizationId) projectOrgs.set(projectId, organizationId)
  return { organizationId, error: null }
}
