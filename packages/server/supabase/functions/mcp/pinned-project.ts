/**
 * FILE: packages/server/supabase/functions/mcp/pinned-project.ts
 * PURPOSE: A connection pinned with ?project= on the server URL is about that
 *          project. The api still checks what the key may reach, but a
 *          prompt injection in one project's report could steer an agent to
 *          read another project the person did not point this connection at.
 *          A tool call that names a different projectId is refused, with how
 *          to work across projects. An unpinned connection keeps the choice.
 *
 * Pure: vitest imports it directly.
 */

/** Why a call may not name `args.projectId` on a connection pinned to `pinnedProjectId`, or null. */
export function pinnedProjectRefusal(args: Record<string, unknown>, pinnedProjectId: string | null | undefined): string | null {
  if (!pinnedProjectId) return null
  const asked = typeof args.projectId === 'string' ? args.projectId.trim() : ''
  if (!asked || asked.toLowerCase() === pinnedProjectId.toLowerCase()) return null
  return (
    `This connection is pinned to project ${pinnedProjectId} (?project= on the server URL), so it does not read or change project ${asked.slice(0, 80)}. ` +
    'Leave projectId out, or connect without ?project= to work across your projects.'
  )
}
