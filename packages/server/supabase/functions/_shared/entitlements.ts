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
//      API-key callers, else the console's X-Mushi-Project-Id when the
//      caller can open that app, else their open team's oldest app).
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
import { getUserRole, SUPER_ADMIN_ROLE } from './super-admin.ts'
import { isSalesLedPlan, SALES_CONTACT_EMAIL } from './billing-rules.ts'
import { projectOrgRow } from './project-org.ts'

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
  projectId: string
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

/** The value when it is shaped like a UUID; else null (a bad value never reaches Postgres). */
const uuidOf = (v?: string | null) => (v && /^[0-9a-f-]{36}$/i.test(v) ? v : null)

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
 * with no project provisioned yet). Callers translate that to a domain
 * 404 (`NO_PROJECT`) rather than a 402 — there's nothing to upgrade.
 */
export async function resolveActiveEntitlement(
  c: Context,
): Promise<ResolvedEntitlement | null> {
  const userId = c.get('userId') as string | undefined
  if (!userId) return null

  const db = getServiceClient()
  let projectId = c.get('projectId') as string | undefined
  let organizationId = c.get('organizationId') as string | undefined

  if (!projectId) {
    const { data: memberships } = await db
      .from('organization_members')
      .select('organization_id')
      .eq('user_id', userId)
    const orgIds = (memberships ?? []).map((m) => m.organization_id).filter(Boolean)

    // The app this request is about. Without it this picked "any one project"
    // and an owner of a Free team and a Studio team read Free on SSO, Weekly
    // insights and Rewards while Billing said Studio (walk r8 #6). The address
    // (`:projectId`, then `?project_id` / `?projectId`) names the app a handler
    // writes to, so it wins over the console's X-Mushi-Project-Id: a Studio app
    // in the header never unlocks a write to a Free team's app. Trusted only for
    // an app in one of the caller's teams or one they own; an address that fails
    // that is refused (null), never swapped for another app. Its one read
    // replaces the "any project" read, so the call costs no more.
    const explicit = uuidOf(c.req.param('projectId')) ?? uuidOf(c.req.query('project_id') ?? c.req.query('projectId'))
    const wanted = explicit ?? uuidOf(c.req.header('x-mushi-project-id'))
    const cols = 'id, organization_id, owner_id'
    let { data: project } = wanted ? await db.from('projects').select(cols).eq('id', wanted).maybeSingle() : { data: null }
    if (project && !orgIds.includes(project.organization_id) && project.owner_id !== userId) project = null
    if (!project) {
      if (explicit) return null
      // No app named: the caller's oldest app, in a fixed order, so two reads never
      // answer from two different teams.
      const q = db.from('projects').select(cols).order('created_at').limit(1)
      ;({ data: project } = await (orgIds.length > 0 ? q.in('organization_id', orgIds) : q.eq('owner_id', userId)).maybeSingle())
      if (!project) return null
    }
    projectId = project.id as string
    organizationId = (project.organization_id as string | null) ?? undefined
  }

  if (!organizationId) {
    const { data: project } = await projectOrgRow(db, projectId)
    organizationId = (project?.organization_id as string | null) ?? undefined
  }

  const plan = await resolvePlanForScope(db, { organizationId: organizationId ?? null, projectId })

  return {
    projectId,
    organizationId: organizationId ?? null,
    plan,
    hasFeature: (flag) => plan.feature_flags?.[flag] === true,
  }
}

/**
 * The team the console has open and its plan, when no app is named: a team
 * without an app has none to name, and resolveActiveEntitlement then answers
 * for the caller's oldest app, which is in another team (a Free workspace
 * read "You are on Studio"). Null for an app in the request, or for a team the
 * caller is not on. For what the console shows; every write still goes through
 * the app and the team it names.
 */
export async function openTeamPlan(c: Context): Promise<{ organizationId: string; plan: PricingPlan } | null> {
  const userId = c.get('userId') as string | undefined
  const organizationId = uuidOf(c.req.header('x-mushi-org-id'))
  if (!userId || !organizationId || uuidOf(c.req.header('x-mushi-project-id'))) return null
  const db = getServiceClient()
  const { data } = await db.from('organization_members').select('organization_id').eq('user_id', userId)
  if (!(data ?? []).some((m) => m.organization_id === organizationId)) return null
  return { organizationId, plan: await resolvePlanForScope(db, { organizationId }) }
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
    let entitlement = await resolveActiveEntitlement(c)

    if (!entitlement) {
      const body: EntitlementErrorBody = {
        ok: false,
        error: {
          code: 'NO_PROJECT',
          message: 'No project found for the authenticated user.',
        },
      }
      return c.json(body, 404)
    }

    // A team's own route (/v1/org/:id/…) is gated on that team's plan, never on
    // the open app's: a Studio app open in the console must not unlock inviting
    // people to a Free team (r8 review).
    const team = c.req.path.startsWith('/v1/org/') ? uuidOf(c.req.param('id')) : null
    if (team && team !== entitlement.organizationId) {
      const plan = await resolvePlanForScope(getServiceClient(), { organizationId: team })
      entitlement = { ...entitlement, plan, hasFeature: (f) => plan.feature_flags?.[f] === true }
    }

    // v2 dogfood: inventory routes also open for the operator (super_admin role)
    // without waiting for Stripe plan rows to refresh in every dev DB snapshot.
    if (
      entitlement.hasFeature(flag) ||
      (flag === 'inventory_v2' && (await isInventoryDogfoodUser(c.get('userId') as string | undefined)))
    ) {
      c.set('entitlement', entitlement)
      c.set('projectId', entitlement.projectId)
      await next()
      return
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

/**
 * Operator dogfood: inventory_v2 opens for the `super_admin` role before the
 * plan rows grant it. The role lives in app_metadata, which only the service
 * role can set (super-admin.ts). Until 2026-12-14 this was an email match on
 * the session ('kensaurus@gmail.com' hard-coded), which tied a paid feature to
 * an address instead of an authorization claim. A failed role read answers
 * false (fail closed).
 */
export async function isInventoryDogfoodUser(userId: string | null | undefined): Promise<boolean> {
  return !!userId && (await getUserRole(userId)) === SUPER_ADMIN_ROLE
}
