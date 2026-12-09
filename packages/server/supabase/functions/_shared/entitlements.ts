// ============================================================
// Plan-feature entitlement middleware.
//
// Why this exists: every paid endpoint (/v1/admin/sso, /v1/admin/byok,
// /v1/admin/plugins, /v1/admin/intelligence) used to gate only on `jwtAuth`
// + `projects.owner_id = userId`, with no check that the caller's plan
// actually includes the feature. A Hobby user with a valid JWT could
// configure SSO, attach BYOK keys, install plugins, and queue
// intelligence reports by hitting the API directly — bypassing the
// feature-flag gates the admin frontend respects.
//
// `requireFeature(flag)` is a Hono middleware that:
//   1. Resolves the active project (from `c.get('projectId')` for
//      API-key callers, else from `projects.owner_id = userId` for JWT
//      callers — the same projection every existing handler uses).
//   2. Resolves the active billing subscription via
//      `resolvePlanForScope` → `_shared/org-billing.ts` (single source of truth shared with
//      `quota.ts` and the BillingPage).
//   3. Looks up `plan.feature_flags[flag]`. Truthy → call `next()`.
//      Falsey or missing → respond 402 with a machine-readable
//      `feature_not_in_plan` payload that the admin frontend humanizes
//      into an `UpgradePrompt`.
//
// The 402 body includes `current_plan`, `flag`, and `upgrade_to` (the
// cheapest plan that DOES include the flag, computed from the live
// `pricing_plans` catalog) so the UI can deep-link straight to the
// right Stripe checkout.
//
// Hot-path note: the per-request DB reads (1 project + 1 subscription)
// are dominated by Postgres connection cost. We skip the cache here on
// purpose — these endpoints are write-heavy and infrequent (SSO config
// is set once per tenant), and stale entitlement decisions during a
// plan upgrade are user-visible. `quota.ts` caches because it sits on
// the report-ingest hot path.
// ============================================================
import type { Context, Next } from 'npm:hono@4'
import { getServiceClient } from './db.ts'
import { getPlan, listPlans, type PricingPlan } from './plans.ts'
import { resolveOrgPlan, resolveProjectBilling } from './org-billing.ts'
import { log } from './logger.ts'
import { isSalesLedPlan, SALES_CONTACT_EMAIL } from './billing-rules.ts'
import { projectOrgRow } from './project-org.ts'

/** The console sends the team it is showing. A non-uuid is ignored. */
const ACTIVE_TEAM_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

/**
 * Team id from `X-Mushi-Org-Id` for a console session. An API key stays on
 * the project it is bound to: the header must not switch its plan.
 */
function activeTeamId(c: Context): string | null {
  if (c.get('authMethod') === 'apiKey') return null
  const req = c.req
  if (!req || typeof req.header !== 'function') return null
  // Call on the request: pulling `header` off and calling it loses `this`.
  const raw = req.header('x-mushi-org-id') ?? req.header('X-Mushi-Org-Id')
  return typeof raw === 'string' && ACTIVE_TEAM_ID.test(raw) ? raw : null
}

export type FeatureFlag =
  | 'sso'
  | 'byok'
  | 'plugins'
  | 'intelligence_reports'
  | 'audit_log'
  | 'soc2'
  | 'self_hosted'
  | 'teams'
  // Mushi Mushi v2 — bidirectional inventory + agentic-failure gates.
  // Pro tier and above. The flag gates the /inventory admin page,
  // crawler / synthetic monitor crons, and the five CI gates.
  | 'inventory_v2'

export interface ResolvedEntitlement {
  /** Null when the team has no app. The plan is still resolved. */
  projectId: string | null
  organizationId: string | null
  plan: PricingPlan
  /** true when `plan.feature_flags[flag]` is the literal boolean `true`. */
  hasFeature: (flag: FeatureFlag) => boolean
}

/**
 * The plan in force for an organization (or, for a project, its
 * organization's). One rule for every gate: `_shared/org-billing.ts`
 * (complimentary org → its plan; else the org's newest live subscription;
 * else `organizations.plan_id`; else Free). Shared by
 * `resolveActiveEntitlement` and org-scoped gates so the console's
 * `has(flag)` and the server agree.
 */
export async function resolvePlanForScope(
  db: ReturnType<typeof getServiceClient>,
  scope: { organizationId: string | null; projectId?: string | null },
): Promise<PricingPlan> {
  const { organizationId, projectId } = scope
  if (organizationId) return resolveOrgPlan(db, organizationId)
  if (projectId) return (await resolveProjectBilling(db, projectId)).plan
  return getPlan('free_cloud')
}

/** True when the organization's plan sets `feature_flags[flag] === true`. */
export async function organizationHasPlanFeature(
  db: ReturnType<typeof getServiceClient>,
  organizationId: string,
  flag: string,
): Promise<boolean> {
  const plan = await resolvePlanForScope(db, { organizationId })
  return (plan.feature_flags as Record<string, unknown> | undefined)?.[flag] === true
}

/**
 * Which plan this read is for.
 *
 * `project` (the default, and what `requireFeature` uses) is the caller's
 * project. The team header does not change it: a selected team with no app
 * must not turn a feature check into `NO_PROJECT`, and selecting another
 * team must not swap the plan the middleware checks.
 *
 * `selected` is the entitlements read the header and Team pages name. It
 * follows `X-Mushi-Org-Id` when the caller is a member, including a team
 * that has no app.
 */
export type EntitlementScope = 'project' | 'selected'

/**
 * Resolve the caller's active project + plan in one round trip.
 *
 * Reads `userId` (always set by `jwtAuth` / `adminOrApiKey`) and
 * optionally `projectId` (set by `adminOrApiKey` when the caller used
 * an API key) from the Hono context. JWT callers fall through to the
 * `owner_id` projection — same query every gated handler already runs,
 * just centralised so we don't drift.
 *
 * Returns `null` when the caller has no project at all (fresh signup
 * with no project provisioned yet), unless `scope` is `selected` and the
 * named team has a plan. Callers of the project scope translate a null
 * into a domain 404 (`NO_PROJECT`) rather than a 402.
 */
export async function resolveActiveEntitlement(
  c: Context,
  options: { scope?: EntitlementScope } = {},
): Promise<ResolvedEntitlement | null> {
  const userId = c.get('userId') as string | undefined
  if (!userId) return null

  const db = getServiceClient()
  let projectId = c.get('projectId') as string | undefined
  let organizationId = c.get('organizationId') as string | undefined
  const scope = options.scope ?? 'project'
  // Set when the selected team was a membership, so a team with no app
  // does not fall through to some other team's project.
  let namedTeam = false

  if (!projectId) {
    const { data: memberships } = await db
      .from('organization_members')
      .select('organization_id')
      .eq('user_id', userId)

    const orgIds = (memberships ?? [])
      .map((m: { organization_id?: string }) => m.organization_id)
      .filter((id: string | undefined): id is string => Boolean(id))
    if (scope === 'selected') {
      // The header and Team pages name THIS team. Taking the first
      // membership made a Studio team read as Free whenever an older
      // Free team sorted first (mushi-report 9db915d0-769f-4c33-9751-728515022d02).
      const named = activeTeamId(c)?.toLowerCase()
      const memberOrg = named ? orgIds.find((id) => id.toLowerCase() === named) : undefined
      if (memberOrg) {
        // The plan belongs to the team. An app is optional: a team with no
        // project still has a plan, and hasProject stays false on the response.
        namedTeam = true
        organizationId = memberOrg
        const { data: project } = await db
          .from('projects')
          .select('id')
          .eq('organization_id', memberOrg)
          .limit(1)
          .maybeSingle()
        projectId = (project?.id as string | undefined) ?? undefined
      }
    }
    if (!projectId && !namedTeam) {
      let projectQuery = db.from('projects').select('id, organization_id').limit(1)
      if (orgIds.length > 0) {
        projectQuery = projectQuery.in('organization_id', orgIds)
      } else {
        projectQuery = projectQuery.eq('owner_id', userId)
      }
      const { data: project } = await projectQuery.single()
      if (!project) return null
      projectId = project.id as string
      organizationId = (project.organization_id as string | null) ?? undefined
    }
  }

  if (!organizationId && projectId) {
    const { data: project } = await projectOrgRow(db, projectId)
    organizationId = (project?.organization_id as string | null) ?? undefined
  }

  // No team and no app: a fresh signup. Callers answer "no project".
  if (!organizationId && !projectId) return null

  const plan = await resolvePlanForScope(db, { organizationId: organizationId ?? null, projectId })

  return {
    projectId: projectId ?? null,
    organizationId: organizationId ?? null,
    plan,
    hasFeature: (flag) => plan.feature_flags?.[flag] === true,
  }
}

/**
 * Return the cheapest plan whose `feature_flags[flag] === true`. Used
 * to populate the `upgrade_to` hint in the 402 body so the UI can
 * deep-link to the right checkout. Returns `null` when no plan in the
 * catalog includes the flag (defensive — every catalogued flag should
 * have at least one plan that grants it).
 */
export async function minimumPlanFor(flag: FeatureFlag): Promise<PricingPlan | null> {
  const plans = await listPlans()
  for (const plan of plans) {
    if (plan.feature_flags?.[flag] === true) return plan
  }
  return null
}

interface EntitlementErrorBody {
  ok: false
  error: {
    code: 'feature_not_in_plan' | 'NO_PROJECT'
    message: string
    flag?: FeatureFlag
    current_plan?: string
    upgrade_to?: {
      id: string
      display_name: string
      monthly_price_usd: number
      /** False for a plan arranged with sales (Enterprise): no checkout. */
      is_self_serve: boolean
    } | null
  }
}

/**
 * Hono middleware factory: gate a route on a plan-level feature flag.
 *
 * Usage:
 *   app.post('/v1/admin/sso', jwtAuth, requireFeature('sso'), async (c) => { ... })
 *
 * Must be applied AFTER `jwtAuth` / `adminOrApiKey` so `userId` (and
 * optionally `projectId`) are populated. The middleware sets two
 * context slots so the wrapped handler can reuse the resolved values
 * without re-querying:
 *   - `c.get('entitlement')` → ResolvedEntitlement
 *   - `c.get('projectId')`   → resolved project id (already set when
 *                              caller used an API key)
 */
export function requireFeature(flag: FeatureFlag) {
  return async function middleware(c: Context, next: Next) {
    // Project checks stay on the project's plan. The selected team is an
    // explicit argument of the entitlements read, not of this middleware.
    const entitlement = await resolveActiveEntitlement(c)

    // A team plan with no app is not a project the gated route can act on.
    // The introspection route still returns that plan with hasProject false.
    if (!entitlement?.projectId) {
      const body: EntitlementErrorBody = {
        ok: false,
        error: {
          code: 'NO_PROJECT',
          message: 'No project found for the authenticated user.',
        },
      }
      return c.json(body, 404)
    }

    if (entitlement.hasFeature(flag)) {
      c.set('entitlement', entitlement)
      c.set('projectId', entitlement.projectId)
      await next()
      return
    }

    // v2 dogfood: unlock inventory routes for named accounts without waiting
    // for Stripe plan rows to refresh in every dev DB snapshot.
    if (flag === 'inventory_v2') {
      const email = (c.get('userEmail') as string | undefined)?.toLowerCase?.() ?? ''
      if (email && INVENTORY_V2_DOGFOOD_EMAILS.has(email)) {
        c.set('entitlement', entitlement)
        c.set('projectId', entitlement.projectId)
        await next()
        return
      }
    }

    const upgradePlan = await minimumPlanFor(flag)
    const upgradeSelfServe = upgradePlan ? !isSalesLedPlan(upgradePlan) : false
    log.info('entitlement_blocked', {
      path: c.req.path,
      method: c.req.method,
      flag,
      current_plan: entitlement.plan.id,
      upgrade_to: upgradePlan?.id ?? null,
    })

    const body: EntitlementErrorBody = {
      ok: false,
      error: {
        code: 'feature_not_in_plan',
        message:
          `This endpoint requires a plan that includes "${flag}". ` +
          `Your current plan is "${entitlement.plan.display_name}". ` +
          (upgradePlan
            ? upgradeSelfServe
              ? `Upgrade to ${upgradePlan.display_name} or higher to enable it.`
              : `It comes with ${upgradePlan.display_name}, which is arranged with our team: email ${SALES_CONTACT_EMAIL}.`
            : 'Contact support to enable this feature.'),
        flag,
        current_plan: entitlement.plan.id,
        upgrade_to: upgradePlan
          ? {
              id: upgradePlan.id,
              display_name: upgradePlan.display_name,
              monthly_price_usd: upgradePlan.monthly_price_usd,
              is_self_serve: upgradeSelfServe,
            }
          : null,
      },
    }
    return c.json(body, 402)
  }
}

/**
 * Map a route prefix to the feature flag that gates it. Exported so
 * the `/v1/admin/entitlements` introspection endpoint and the unit
 * test matrix stay in sync without each side hand-rolling its own
 * mapping.
 */
export const GATED_ROUTES: ReadonlyArray<{
  prefix: string
  flag: FeatureFlag
  /** Routes under the prefix that are NOT gated (route patterns, `:param` style). */
  except?: readonly string[]
}> = [
  { prefix: '/v1/admin/sso', flag: 'sso' },
  { prefix: '/v1/admin/byok', flag: 'byok' },
  { prefix: '/v1/admin/plugins', flag: 'plugins' },
  { prefix: '/v1/admin/intelligence', flag: 'intelligence_reports' },
  { prefix: '/v1/org', flag: 'teams' },
  // ADR 0018: reading gate findings is free on every plan.
  { prefix: '/v1/admin/inventory', flag: 'inventory_v2', except: ['/v1/admin/inventory/:projectId/findings'] },
]

/** Primary dogfood account — Pro-shaped inventory API before tier rollout. */
export const INVENTORY_V2_DOGFOOD_EMAILS = new Set(['kensaurus@gmail.com'])
