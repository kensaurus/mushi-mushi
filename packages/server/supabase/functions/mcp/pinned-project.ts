/**
 * FILE: packages/server/supabase/functions/mcp/pinned-project.ts
 * PURPOSE: A connection pinned with ?project= on the server URL is about that
 *          project. The api still checks what the key may reach, but a
 *          prompt injection in one project's report could steer an agent to
 *          read another project the person did not point this connection at.
 *          A tool call that names a different projectId is refused, with how
 *          to work across projects. An unpinned connection keeps the choice
 *          among the projects it opens; any other one is "not found".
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

/** What a connection without a ?project= pin opens. */
export interface ConnectionReach {
  /** A project key's own project. */
  ownProjectId?: string
  /** The projects an account key was given, when it was given only some. */
  givenProjectIds?: readonly string[]
  /** Otherwise: does this account reach the project? null when that could not be read. */
  reaches: (projectId: string) => Promise<boolean | null>
}

/**
 * Why a call may not name `args.projectId` on an unpinned connection, or null.
 * The api answers a list of such a project with no rows, so an agent connected
 * to the wrong account was told "nothing needs your attention" about an app
 * with eleven open bugs (2027-01-01). An unread answer lets the call through:
 * the api still decides.
 */
export async function unreachableProjectRefusal(args: Record<string, unknown>, reach: ConnectionReach): Promise<string | null> {
  const asked = typeof args.projectId === 'string' ? args.projectId.trim().toLowerCase() : ''
  if (!asked) return null
  const notFound = `Project ${asked.slice(0, 80)} not found, so nothing was read or changed`
  if (reach.ownProjectId) {
    return asked === reach.ownProjectId.toLowerCase()
      ? null
      : `${notFound}: this key opens only project ${reach.ownProjectId}. Leave projectId out, or connect with a key of the other project.`
  }
  // withConnectionHint adds the next step for a connection given only some projects.
  if (reach.givenProjectIds) return reach.givenProjectIds.some((id) => id.toLowerCase() === asked) ? null : notFound
  return (await reach.reaches(asked)) === false
    ? `${notFound}: this account does not open it. Call list_projects to see which it opens; if the project is missing there, tell the user to sign in with the account that has it.`
    : null
}
