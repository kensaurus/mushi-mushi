/**
 * FILE: packages/server/supabase/functions/api/fix-actor.ts
 * PURPOSE: Who may start or cancel a fix: the app's owner and team members above viewer, or a
 *          project-bound key (it acts as the app's owner). A viewer may not (lead, 2026-12-18),
 *          the same as the hosted MCP's task methods and the Slack buttons, and is told so plainly.
 */
import type { Context } from 'npm:hono@4';
import type { getServiceClient } from '../_shared/db.ts';
import { asRead } from '../_shared/request-write-scope.ts';
import { callerCanAccessProject } from './shared.ts';

export const VIEWER_CANNOT_FIX = "Viewers can't start or cancel fixes. Ask an owner or member.";

/**
 * 'ok'; 'viewer' when the caller can read the app but is a viewer there (answer
 * {@link VIEWER_CANNOT_FIX}); 'none' when they cannot reach it (the route's own refusal).
 */
export async function fixActorAccess(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  projectId: string,
): Promise<'ok' | 'viewer' | 'none'> {
  const access = await callerCanAccessProject(c, db, userId, projectId);
  if (access.allowed && access.role !== 'viewer') return 'ok';
  // A changing request already refuses a viewer; read the role as a read to say why.
  const seen = access.allowed ? access : await asRead(() => callerCanAccessProject(c, db, userId, projectId));
  return seen.allowed && seen.role === 'viewer' ? 'viewer' : 'none';
}
