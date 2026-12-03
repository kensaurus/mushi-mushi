/**
 * FILE: packages/server/supabase/functions/_shared/org-role.ts
 * PURPOSE: One rule for writes that change how a team or app is set up
 *          (settings, keys, Prompt Lab, integrations, SSO, sign-in rules):
 *          only team owners and admins may make them (ADR 0093). Members
 *          and viewers keep read access.
 *
 *          Pure and import-free on purpose: route tests that vi.mock
 *          _shared/auth.ts keep working, and any route can call it with the
 *          role its access check already resolved
 *          (resolveOwnedProject → project.organization_role, or
 *          userCanAccessProject → access.role). A project-bound API key
 *          resolves as 'owner'; an account key carries its owner's real role.
 */
import type { Context } from 'npm:hono@4'

export type OrgRole = 'owner' | 'admin' | 'member' | 'viewer'

export const ORG_ADMIN_ROLES: readonly OrgRole[] = ['owner', 'admin']

export function isOrgAdminRole(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin'
}

/**
 * Null when `role` is one of `allowed`; otherwise a 403 that names the
 * refused action in plain words. `action` completes "Only team owners and
 * admins can …", e.g. 'change project settings'.
 */
export function requireOrgRole(
  c: Context,
  role: string | null | undefined,
  action: string,
  allowed: readonly OrgRole[] = ORG_ADMIN_ROLES,
): Response | null {
  if (role && (allowed as readonly string[]).includes(role)) return null
  const who = allowed.length === 1 && allowed[0] === 'owner' ? 'team owners' : 'team owners and admins'
  return c.json(
    {
      ok: false,
      error: {
        code: 'ROLE_REQUIRED',
        message: `Only ${who} can ${action}. Ask an owner or admin of this team.`,
      },
    },
    403,
  )
}
