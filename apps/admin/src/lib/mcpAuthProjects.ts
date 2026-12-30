/**
 * FILE: apps/admin/src/lib/mcpAuthProjects.ts
 * PURPOSE: Which projects the MCP consent page (/mcp-auth) may offer.
 *
 * QA bug 269: the picker listed every project the user can see, but a
 * project key needs owner/admin, so a member picked a project and got a 403.
 * And a failed projects load read as "No projects found", an empty account.
 * The one-project choice now offers only projects the user can manage, and a
 * failed load offers nothing (the page says so) rather than an empty account.
 */

export interface McpAuthProjectRow {
  id: string
  name: string
  /** Server-computed (GET /v1/admin/projects). Absent on older servers. */
  can_manage?: boolean
  organization_role?: string | null
}

function canConnect(p: McpAuthProjectRow): boolean {
  if (typeof p.can_manage === 'boolean') return p.can_manage
  // Older server: only a known owner/admin role is trusted.
  return p.organization_role === 'owner' || p.organization_role === 'admin'
}

/**
 * Whether the signed-in account can make a key for `appId`, the app a terminal
 * asked for (/cli-auth?app=…). Null when it can, and when nobody knows: the
 * list did not load. An app the account cannot see is never named: the id
 * comes from the address, which anyone can write.
 */
export function terminalAppProblem(
  res: { ok: boolean; data?: { projects?: McpAuthProjectRow[] } | null } | null,
  appId: string,
): { kind: 'not-yours' } | { kind: 'not-admin'; name: string } | null {
  const all = res?.ok ? res.data?.projects : null
  if (!Array.isArray(all)) return null
  const app = all.find((p) => p.id === appId)
  if (!app) return { kind: 'not-yours' }
  return canConnect(app) ? null : { kind: 'not-admin', name: app.name }
}

/**
 * What one MCP connection reaches (ADR 0026):
 *   - 'account'  — every project the user can reach, now and later;
 *   - 'selected' — only the projects ticked on the consent page;
 *   - 'project'  — one project (a project key: owner/admin only).
 * Account and selected grants act with the user's own role in each project,
 * so any visible project may be granted; a project key acts as the project's
 * owner, so it stays limited to projects the user can manage.
 */
export type McpAuthAccess = 'account' | 'selected' | 'project'

export interface McpAuthAccessPlan {
  /** Every project the user can see, with their role in it. */
  visible: Array<{ id: string; name: string; role: string | null }>
  /** Projects a single-project key can be created for. */
  connectable: Array<{ id: string; name: string }>
  modes: McpAuthAccess[]
  defaultMode: McpAuthAccess | null
}

export function mcpAuthAccessPlan(
  res: { ok: boolean; data?: { projects?: McpAuthProjectRow[] } | null } | null,
): McpAuthAccessPlan {
  const all = res?.ok ? (res.data?.projects ?? []) : []
  const visible = all.map((p) => ({ id: p.id, name: p.name, role: p.organization_role ?? null }))
  const connectable = all.filter(canConnect).map((p) => ({ id: p.id, name: p.name }))
  if (visible.length === 0) return { visible, connectable, modes: [], defaultMode: null }
  // Narrowest first. "All my apps" is offered, never preselected: the
  // G18 incident (2026-12-02) was an approval of all projects with write.
  const modes: McpAuthAccess[] = [...(connectable.length > 0 ? (['project'] as const) : []), 'selected', 'account']
  const defaultMode: McpAuthAccess = connectable.length > 0 ? 'project' : 'selected'
  return { visible, connectable, modes, defaultMode }
}

export interface McpAuthConsentStart {
  access: McpAuthAccess | null
  /** The one-project choice, '' when nothing is preselected. */
  projectId: string
  selectedIds: string[]
  allowWrite: boolean
}

/**
 * Where the consent form starts (ADR 0097, G18). Every sign-in starts on ONE
 * project, the app the person has open in the console (`currentProjectId`,
 * the header switcher's choice), and read only: write stays off until ticked.
 *   - The current app can take a project key (owner/admin): "One app", it.
 *   - The current app is visible but not manageable: "Only the apps I
 *     pick", with just it ticked (an account key limited to it, acting with
 *     the person's own role).
 *   - No current app, or one this account cannot see: nothing preselected,
 *     so the person must pick before Approve works. Never the list's first
 *     project, and never "All my apps".
 */
export function mcpAuthConsentDefaults(plan: McpAuthAccessPlan, currentProjectId: string | null): McpAuthConsentStart {
  const none: McpAuthConsentStart = { access: plan.defaultMode, projectId: '', selectedIds: [], allowWrite: false }
  if (!currentProjectId || plan.visible.length === 0) return none
  if (plan.connectable.some((p) => p.id === currentProjectId)) {
    return { access: 'project', projectId: currentProjectId, selectedIds: [], allowWrite: false }
  }
  if (plan.visible.some((p) => p.id === currentProjectId)) {
    return { access: 'selected', projectId: '', selectedIds: [currentProjectId], allowWrite: false }
  }
  return none
}

/** POST /v1/mcp-oauth/approve body for the chosen access, or null while incomplete. */
export function mcpAuthApproveBody(
  txn: string,
  access: McpAuthAccess,
  choice: { projectId?: string; selectedIds?: readonly string[]; allowWrite?: boolean },
): Record<string, unknown> | null {
  const write = typeof choice.allowWrite === 'boolean' ? { allow_write: choice.allowWrite } : {}
  if (access === 'account') return { txn, access, ...write }
  if (access === 'selected') {
    const ids = [...new Set(choice.selectedIds ?? [])]
    return ids.length > 0 ? { txn, access, project_ids: ids, ...write } : null
  }
  return choice.projectId ? { txn, access, project_id: choice.projectId, ...write } : null
}

/** Scopes the minted key will carry: an account key never ingests reports; without write allowed, read only. */
export function mcpAuthGrantedScopes(scopes: readonly string[], access: McpAuthAccess, allowWrite = true): string[] {
  if (!allowWrite) return ['mcp:read']
  if (access === 'project') return [...scopes]
  const agent = scopes.filter((s) => s === 'mcp:read' || s === 'mcp:write')
  return agent.length > 0 ? agent : ['mcp:read']
}

/**
 * What the consent page says when the request is no longer pending. An
 * approval whose token the client never collected means the browser could not
 * reach the client's local callback (http://localhost:…/callback): the client
 * stopped waiting, or another window signing in to the same server held the
 * port. Saying "already handled" left the user stuck (2026-10-12).
 */
export function mcpAuthHandledMessage(
  status: 'approved' | 'denied' | 'expired' | string,
  tokenDelivered: boolean | undefined,
): { kind: 'complete' | 'error'; message: string } {
  if (status === 'expired') {
    return { kind: 'error', message: 'This authorization request expired (10-minute limit). Restart the connection from your MCP client.' }
  }
  if (status === 'denied') {
    return { kind: 'error', message: 'This connection was denied. Restart the login from your MCP client to try again.' }
  }
  if (status === 'approved' && tokenDelivered) {
    return { kind: 'complete', message: 'This connection is already complete. You can close this tab and go back to your editor.' }
  }
  if (status === 'approved') {
    return {
      kind: 'error',
      message:
        'You approved this connection, but your MCP client has not picked it up: the browser could not reach its local sign-in address (http://localhost:…/callback). ' +
        'If the terminal still shows "paste the redirect URL", go back one page in this tab, copy the localhost address and paste it there. ' +
        'Otherwise restart the login from your client (Claude Code: /mcp → Authenticate), with only one window signing in to this server at a time.',
    }
  }
  return { kind: 'error', message: 'This authorization request was already handled. Restart the connection from your MCP client if it did not complete.' }
}
