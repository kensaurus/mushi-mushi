/**
 * FILE: packages/server/supabase/functions/api/viewer-gate.ts
 * PURPOSE: Viewers have read-only access. Routes that change project data
 *          call this with the role their access check already resolved
 *          (userCanAccessProject / assertTargetProjectAccess), so the rule
 *          and its wording live in one place. Project-bound API keys resolve
 *          as 'owner'; account-level keys carry their owner's real role.
 */
import type { Context } from 'npm:hono@4'
import type { getServiceClient } from '../_shared/db.ts'
import { ProjectAccessReadError } from '../_shared/project-access.ts'

export function denyViewerWrite(
  c: Context,
  role: string | null | undefined,
  action: string,
): Response | null {
  if (role !== 'viewer') return null
  return c.json(
    {
      ok: false,
      error: {
        code: 'FORBIDDEN',
        message: `Viewers have read-only access, so they cannot ${action}. Ask a team owner or admin for member access.`,
      },
    },
    403,
  )
}

/**
 * True when `userId` is a viewer on every one of `projectIds` (review r5): such a caller is given
 * read-only keys. A failed read throws (503 / Sentry), never a silent answer.
 */
export async function viewerOnly(db: ReturnType<typeof getServiceClient>, userId: string, projectIds: string[]): Promise<boolean> {
  if (projectIds.length === 0) return false
  const { data, error } = await db.rpc('project_access_roles', { p_user_id: userId, p_project_ids: projectIds })
  if (error) throw new ProjectAccessReadError('project_access_roles', error)
  return !((data ?? []) as Array<{ role?: string | null }>).some((r) => r.role && r.role !== 'viewer')
}
