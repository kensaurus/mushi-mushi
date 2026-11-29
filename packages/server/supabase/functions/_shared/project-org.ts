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
 * This is not an access check, and nothing that decides access reads it:
 * callers have already authenticated the caller for the project (a bound key,
 * userCanAccessProject) and only need the org to scope rows. The org checks
 * inside access resolution (api/shared.ts) read the table directly. A failed
 * read and a missing project are never kept.
 */

/**
 * What the lookup needs from a client: a full SupabaseClient, or the narrow
 * structural clients some modules type their own (`_shared/ops-events.ts`).
 */
// deno-lint-ignore no-explicit-any
type ProjectsReader = { from(table: 'projects'): any }
import { createTtlCache } from './ttl-cache.ts'

const PROJECT_ORG_CACHE_MS = 10 * 60_000
const projectOrgs = createTtlCache<string>(PROJECT_ORG_CACHE_MS, 2_000)

export interface ProjectOrgRead {
  organizationId: string | null
  error: { message: string } | null
}

/** The project's organization id; `error` set on a failed read (never cached). */
export async function readProjectOrganizationId(db: ProjectsReader, projectId: string): Promise<ProjectOrgRead> {
  const hit = projectOrgs.get(projectId)
  if (hit) return { organizationId: hit.value, error: null }
  const { data, error } = await db.from('projects').select('organization_id').eq('id', projectId).maybeSingle()
  if (error) return { organizationId: null, error: { message: String(error.message ?? 'projects read failed') } }
  const organizationId = ((data as { organization_id?: string | null } | null)?.organization_id) ?? null
  if (organizationId) projectOrgs.set(projectId, organizationId)
  return { organizationId, error: null }
}

/**
 * {@link readProjectOrganizationId} in the shape of the PostgREST read it
 * replaces (`from('projects').select('organization_id').eq('id', id).maybeSingle()`),
 * so a call site changes by one expression: `{ data: { organization_id } | null, error }`.
 */
export async function projectOrgRow(
  db: ProjectsReader,
  projectId: string,
): Promise<{ data: { organization_id: string } | null; error: { message: string } | null }> {
  const { organizationId, error } = await readProjectOrganizationId(db, projectId)
  if (error) return { data: null, error }
  return { data: organizationId ? { organization_id: organizationId } : null, error: null }
}
