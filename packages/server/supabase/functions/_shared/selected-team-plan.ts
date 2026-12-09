/**
 * FILE: packages/server/supabase/functions/_shared/selected-team-plan.ts
 * PURPOSE: The plan the header badge and Team pages name.
 *
 * `/v1/admin/entitlements` used to take the first team. A Free team created
 * before a Studio team made those labels say Free while Team said Studio
 * (mushi-report 9db915d0-769f-4c33-9751-728515022d02). This read follows
 * `X-Mushi-Org-Id` when the caller is a member. `requireFeature` does not
 * call it, so a project check stays on the project's plan.
 */
import type { PricingPlan } from './plans.ts'
import { resolveOrgPlan } from './org-billing.ts'

const TEAM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface TeamRequest {
  get(key: string): unknown
  req?: { header?: (name: string) => string | undefined }
}

type Db = Parameters<typeof resolveOrgPlan>[0]

export interface SelectedTeamPlan {
  organizationId: string
  /** Null when the team has a plan and no app. */
  projectId: string | null
  plan: PricingPlan
}

/** Team id from the console header. An API key stays on its own project. */
function headerTeamId(c: TeamRequest): string | null {
  if (c.get('authMethod') === 'apiKey') return null
  const req = c.req
  if (!req || typeof req.header !== 'function') return null
  // Call on the request. Pulling `header` off and calling it loses `this`.
  const raw = req.header('x-mushi-org-id') ?? req.header('X-Mushi-Org-Id')
  return typeof raw === 'string' && TEAM_ID.test(raw) ? raw : null
}

/**
 * The selected team's plan, or null when the header does not name a team
 * this caller belongs to. Null tells the route to keep the project read.
 */
export async function entitlementForSelectedTeam(
  c: TeamRequest,
  db: Db,
): Promise<SelectedTeamPlan | null> {
  const userId = c.get('userId')
  const named = headerTeamId(c)?.toLowerCase()
  if (typeof userId !== 'string' || !userId || !named) return null

  const { data: memberships, error } = await db
    .from('organization_members')
    .select('organization_id')
    .eq('user_id', userId)
  if (error) return null

  const memberOrg = (memberships ?? [])
    .map((row: { organization_id?: string }) => row.organization_id)
    .find((id: string | undefined) => id?.toLowerCase() === named)
  if (!memberOrg) return null

  const { data: project } = await db
    .from('projects')
    .select('id')
    .eq('organization_id', memberOrg)
    .limit(1)
    .maybeSingle()

  return {
    organizationId: memberOrg,
    projectId: (project?.id as string | undefined) ?? null,
    plan: await resolveOrgPlan(db, memberOrg),
  }
}
