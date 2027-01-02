// ============================================================
// rewards.ts — SDK activity ingest + reporter self-service +
// admin rewards-program management endpoints.
//
// SDK (public, apiKeyAuth):
//   POST /v1/sdk/activity          — batch activity ingest
//   GET  /v1/sdk/me/points         — reporter's point total
//   GET  /v1/sdk/me/tier           — reporter's current tier
//   GET  /v1/sdk/me/history        — points activity log
//   GET  /v1/sdk/me/export         — GDPR data export
//   DELETE /v1/sdk/me              — GDPR deletion
//   POST /v1/sdk/me/consent        — the person's answer about rewards
//   GET  /v1/sdk/me/consent        — what they answered before
//
// Admin (JWT, org-scoped):
//   GET  /v1/admin/rewards/rules          — list configured rules
//   PUT  /v1/admin/rewards/rules          — bulk upsert rules
//   GET  /v1/admin/rewards/tiers          — list tiers
//   PUT  /v1/admin/rewards/tiers          — bulk upsert tiers
//   GET  /v1/admin/rewards/leaderboard    — top contributors
//   GET  /v1/admin/rewards/contributors/:id — drill-down
//   GET  /v1/admin/rewards/webhooks       — list webhooks
//   POST /v1/admin/rewards/webhooks       — create webhook
//   DELETE /v1/admin/rewards/webhooks/:id — remove webhook
//   POST /v1/admin/rewards/webhooks/test  — test-fire webhook
//   GET  /v1/admin/rewards/overview       — KPI tile data
// ============================================================

import type { Hono } from 'npm:hono@4'
import type { Context } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { z } from 'npm:zod@3'
import { limitBody } from '../../_shared/body-limit.ts';
import { boundedArray } from '../../_shared/bounded-array.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { apiKeyAuth, jwtAuth, adminOrApiKey } from '../../_shared/auth.ts'
import { dbError, dbErrorAs, jsonError, requestedProjectId, resolveAccessibleOrg } from '../shared.ts'
import { canManageProjectSdkConfig } from '../helpers.ts'
import { organizationHasPlanFeature } from '../../_shared/entitlements.ts'
import { resolveOrgPlan } from '../../_shared/org-billing.ts'
import { tallyAwards, type AwardTally, leaderboardSearchTerm, plainIssues, rewardsWriteDenial } from '../../_shared/rewards-admin.ts'
import { readAllPages, readRows } from '../../_shared/paged-read.ts'
import { mapWithConcurrency } from '../../_shared/concurrency.ts'
import { resolveEndUser } from '../../_shared/end-user-resolver.ts'
import { awardPointsForEndUser, basePointsFor, countsAsQuestStep, invalidateRuleCache, readRewardRules } from '../../_shared/reputation.ts'
import { dispatchRewardWebhook } from '../../_shared/reward-webhooks.ts'
import { markJwtVerified, verifyHostJwt } from '../../_shared/verify-host-jwt.ts'
import { projectHasSeenEndUser } from '../../_shared/end-user-footprint.ts'
import { checkEndUserToken, MUSHI_USER_TOKEN_HEADER, verifyEndUserToken } from '../../_shared/end-user-identity.ts'
import { type EndUserAccess, overSdkReadBudget, resolveEndUserForSdkRead } from './sdk-me-read.ts'
import { reporterKeyOrNull } from '../../_shared/reporter-token.ts'
import { assertSafeOutboundUrl } from '../../_shared/inventory-guards.ts'
import { exportSubjectData } from '../../_shared/report-objects.ts'
import { log as rootLog } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import {
  stripeFromEnv,
  createConnectAccount,
  createConnectOnboardingLink,
  retrieveConnectAccount,
} from '../../_shared/stripe.ts'
import { evaluateQuestProgress } from '../../_shared/quest-tracker.ts'
import { runInBackground } from '../../_shared/background.ts'
import { log } from '../../_shared/logger.ts'
import { projectOrgRow } from '../../_shared/project-org.ts'
import { heldProjectsOfOrg, isLegalHoldError, LEGAL_HOLD_PERSON_MESSAGE, queueErasureForHold } from '../../_shared/legal-hold.ts'
import { isServerAwardedAction } from '../../_shared/reward-actions.ts'
import { REWARDS_CONSENT_COLUMNS, rewardsAnswer, saveRewardsAnswer, type RewardsConsentRow } from '../../_shared/rewards-consent.ts'
import { rateLimitActorId } from '../../_shared/tenant-observability.ts'
import { forwardedClientIp } from '../../_shared/edge-proxy.ts'

declare const Deno: { env: { get(name: string): string | undefined } }

const rlog = log.child('rewards-routes')

/** Where a sign-in provider keeps its public keys: the same rule when it is added and when it is changed. */
export const jwksUrlField = z.string().url().refine((u) => u.startsWith('https://'), 'JWKS URL must be HTTPS')

// ─── Zod schemas ─────────────────────────────────────────────

const activityEventSchema = z.object({
  action: z.string().min(1).max(64),
  metadata: z.record(z.unknown()).optional().default({}),
  /** Accepted and not used: the server's clock dates every event. */
  occurred_at: z.string().optional(),
})

/** Which text the person answered, and who asked: the SDK's question or the app itself. */
const rewardsConsentProof = z.object({
  text_version: z.string().trim().min(1).max(64),
  how: z.enum(['question', 'app']),
})

/** SDK package and version of this request, as a consent row keeps it. */
function sdkOf(c: Context): string | null {
  return [c.req.header('x-mushi-sdk-package'), c.req.header('x-mushi-sdk-version')].filter(Boolean).join('@').slice(0, 96) || null
}

/**
 * POST /v1/sdk/activity body. The SDK key ships in apps, so `events` uses
 * boundedArray: zod 3 keeps one issue per bad element past `.max()`
 * (GHSA-mrhx-c7xc-m3w5, no patched 3.x).
 * @internal Exported for tests.
 */
export const activityBatchSchema = z.object({
  user_id: z.string().min(1).max(512),
  user_traits: z.object({
    email: z.string().email().optional(),
    name: z.string().max(120).optional(),
    provider: z.string().max(32).optional(),
  }).optional(),
  opted_in: z.boolean().optional(),
  /** The proof of a yes (older SDKs send none: their yes does not count). */
  consent: rewardsConsentProof.optional(),
  reporter_token_hash: z.string().optional(),
  /** P2: host-app JWT for monetary verification. Optional — if present,
   *  server calls verifyHostJwt and updates end_users.jwt_verified_at. */
  host_jwt: z.string().optional(),
  events: boundedArray(activityEventSchema, 100, { min: 1 }),
})

const rewardRuleUpsertSchema = z.object({
  action: z.string().min(1).max(64),
  base_points: z.number().int().min(-1000).max(10000),
  max_per_day: z.number().int().positive().nullable().default(null),
  max_per_user_lifetime: z.number().int().positive().nullable().default(null),
  multiplier_eligible: z.boolean().default(false),
  requires_jwt_verification: z.boolean().default(false),
  enabled: z.boolean().default(true),
  project_id: z.string().uuid().nullable().default(null),
})

const rewardTierUpsertSchema = z.object({
  slug: z.string().regex(/^[a-z0-9_]{1,32}$/),
  display_name: z.string().min(1).max(80),
  display_order: z.number().int().default(0),
  points_threshold: z.number().int().min(0),
  perks: z.record(z.unknown()).default({}),
  monetary_reward_usd: z.number().min(0).nullable().default(null),
  host_credit_payload: z.record(z.unknown()).nullable().default(null),
  enabled: z.boolean().default(true),
})

/** @internal Exported for tests. PUT bodies: at most 200 rows, counted before any row is checked. */
export const rewardRulesBatchSchema = boundedArray(rewardRuleUpsertSchema, 200)
/** @internal Exported for tests. */
export const rewardTiersBatchSchema = boundedArray(rewardTierUpsertSchema, 200)

/**
 * @internal Exported for tests. The URL must be a public https address: no
 * private, loopback, link-local or metadata host, no credentials, no blocked
 * port (assertSafeOutboundUrl). Delivery checks again after DNS (publicFetch).
 */
export const webhookCreateSchema = z.object({
  url: z.string().url().refine((u) => assertSafeOutboundUrl(u).ok, 'Must be a public HTTPS URL (not a private, loopback or metadata address).'),
  // Optional: when omitted we mint a cryptographically-strong secret and return
  // it once (API-key style). Hosts paste it into MUSHI_REWARDS_SECRET.
  secret: z.string().min(16).max(256).optional(),
  events: boundedArray(z.string().max(80), 50).default(['reward.tier_changed']),
})

/** Mint a URL-safe 32-byte webhook signing secret. */
function mintWebhookSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return 'mushi_whk_' + Array.from(bytes).map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ─── HMAC helper for webhook secrets ─────────────────────────
async function sha256Hex(value: string): Promise<string> {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

// ─── Reporter HMAC auth helper (mirrors /v1/reporter pattern) ─
function resolveReporterToken(req: Request): string | null {
  const header = req.headers.get('x-reporter-token')
  if (header) return header
  const url = new URL(req.url)
  return url.searchParams.get('reporterToken')
}

// ─── Helper: get org_id for a project ────────────────────────
async function getOrgIdForProject(db: ReturnType<typeof getServiceClient>, projectId: string): Promise<string | null> {
  const { data } = await projectOrgRow(db, projectId)
  return data?.organization_id ?? null
}

// ─── Guard: privacy routes that act on an end user by host-asserted id ──
//
// GET /v1/sdk/me/export and DELETE /v1/sdk/me take the end user's id from the
// caller and run under apiKeyAuth, which accepts the PUBLIC SDK key shipped
// in every browser bundle. end_users are organization-scoped, so before
// 2026-09-21 any project's public key could export or erase (with cascades to
// points, payouts and disputes) an end user of ANY project in the same org
// given only their external id. Now:
//   - per-project rate limit on the privacy routes;
//   - when the project has a host identity provider, a verified host JWT
//     (X-Mushi-Host-Jwt) whose `sub` is that user is required;
//   - otherwise the end user must have a footprint in THIS key's project, so
//     one app's key cannot reach users only another app has seen. Callers
//     outside that scope get the same answer as for an unknown user.
const PRIVACY_ROUTE_MAX_PER_MINUTE = 30

type EndUserProof =
  | { ok: true; hostProvider: boolean }
  | { ok: false; status: 401 | 403; code: string; message: string }

/**
 * Proof, checked on THIS request, that the caller acts for `externalUserId`:
 *   - when the project has an enabled host auth provider, a host JWT
 *     (X-Mushi-Host-Jwt) whose `sub` is that user;
 *   - otherwise X-Mushi-User-Token, signed by the host backend with the
 *     project's identity secret, naming that user.
 * The public SDK key is never proof (it is in every visitor's browser), and
 * neither is a verification recorded earlier (end_users.jwt_verified_at).
 * `need` starts the message a caller without proof gets ("Payout setup needs").
 * Ask for the proof before looking the person up, so that a caller without it
 * cannot tell a known person from an unknown one. It stores nothing: a repeated
 * erasure must not add the person again.
 */
async function proveEndUser(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  externalUserId: string,
  need: string,
): Promise<EndUserProof> {
  const { count: providerCount } = await db
    .from('host_auth_providers')
    .select('project_id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .eq('enabled', true)

  if ((providerCount ?? 0) > 0) {
    const token = c.req.header('x-mushi-host-jwt')
    if (!token) {
      return {
        ok: false,
        status: 401,
        code: 'HOST_JWT_REQUIRED',
        message: 'This project verifies end users: send the host JWT for this user in X-Mushi-Host-Jwt.',
      }
    }
    try {
      const verified = await verifyHostJwt({ token, projectId, expectedSub: externalUserId })
      if (verified.sub !== externalUserId) {
        return { ok: false, status: 403, code: 'HOST_JWT_SUBJECT_MISMATCH', message: 'Host JWT subject does not match userId.' }
      }
    } catch {
      return { ok: false, status: 403, code: 'HOST_JWT_INVALID', message: 'Host JWT failed verification.' }
    }
    return { ok: true, hostProvider: true }
  }

  // No host provider: the host backend's signature for this user (HS256 with
  // the project's identity secret). Until 2026-09-22 the privacy routes took
  // the public SDK key alone (audit #31).
  const verified = await checkEndUserToken(db, projectId, c.req.header(MUSHI_USER_TOKEN_HEADER))
  if (!verified) {
    return {
      ok: false,
      status: 401,
      code: 'IDENTITY_PROOF_REQUIRED',
      message:
        `${need} proof that the request is for this user: send X-Mushi-User-Token signed with the ` +
        "project's identity secret, or configure a host auth provider and send X-Mushi-Host-Jwt.",
    }
  }
  if (verified.externalUserId !== externalUserId) {
    return { ok: false, status: 403, code: 'IDENTITY_SUBJECT_MISMATCH', message: 'X-Mushi-User-Token subject does not match userId.' }
  }
  return { ok: true, hostProvider: false }
}

/** @internal Exported for tests (rewards-privacy-proof.test.ts). */
export async function authorizeEndUserPrivacyAccess(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  organizationId: string,
  externalUserId: string,
  need = 'Export and erasure need',
): Promise<EndUserAccess> {
  const { error: rateErr } = await db.rpc('scoped_rate_limit_claim', {
    p_user_id: projectId,
    p_scope: 'sdk_me_privacy',
    p_max_per_window: PRIVACY_ROUTE_MAX_PER_MINUTE,
    p_window: '1 minute',
  })
  if (rateErr) {
    return { ok: false, status: 429, code: 'RATE_LIMITED', message: 'Too many privacy requests. Retry in 60 seconds.' }
  }

  const proof = await proveEndUser(c, db, projectId, externalUserId, need)
  if (!proof.ok) return proof

  const { data: eu, error } = await db
    .from('end_users')
    .select('id')
    .eq('organization_id', organizationId)
    .eq('external_user_id', externalUserId)
    .maybeSingle()
  if (error) return { ok: false, status: 500, code: 'DB_ERROR', message: 'Could not look up this user. Retry shortly.' }
  if (!eu) return { ok: true, endUserId: null }
  await markJwtVerified(db, eu.id)
  if (proof.hostProvider) return { ok: true, endUserId: eu.id }

  // Seen only by other projects in the org: indistinguishable from unknown.
  return { ok: true, endUserId: (await projectHasSeenEndUser(db, projectId, eu.id)) ? eu.id : null }
}

const HALL_OF_FAME_MAX = 50

/**
 * POST /v1/sdk/activity budgets. The SDK flushes a person's queue at most
 * every 30 s (2 a minute), so the per-person cap leaves headroom for retries;
 * the per-IP cap allows a shared (carrier NAT, office) address; the per-app
 * cap bounds one key. All three fail closed.
 */
const ACTIVITY_LIMITS = {
  perUserPerMinute: 10,
  perIpPerMinute: 120,
  perProjectPerMinute: 1200,
} as const

type LimitOutcome = 'ok' | 'limited' | 'unavailable'

async function claimStrictLimit(
  db: ReturnType<typeof getServiceClient>,
  actorKey: string,
  scope: string,
  max: number,
): Promise<LimitOutcome> {
  const { error } = await db.rpc('scoped_rate_limit_claim', {
    p_user_id: await rateLimitActorId(actorKey),
    p_scope: scope,
    p_max_per_window: max,
    p_window: '1 minute',
  })
  if (!error) return 'ok'
  if ((error.message ?? '').includes('rate_limit_exceeded')) return 'limited'
  rlog.error('activity_rate_limit_claim_failed', { scope, error: errorForLog(error) })
  return 'unavailable'
}

/** Claims each [actor, scope, max] a minute; the 429/503 of the first one that is spent or cannot be read, or null. */
async function claimLimits(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  claims: Array<[string, string, number]>,
  say: { limited: string; unavailable: string },
): Promise<Response | null> {
  for (const [actor, scope, max] of claims) {
    const outcome = await claimStrictLimit(db, actor, scope, max)
    if (outcome === 'limited') {
      c.header('Retry-After', '60')
      return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: say.limited } }, 429)
    }
    if (outcome === 'unavailable') {
      c.header('Retry-After', '30')
      return c.json({ ok: false, error: { code: 'RATE_LIMIT_UNAVAILABLE', message: say.unavailable } }, 503)
    }
  }
  return null
}

const callerIp = async (c: Context): Promise<string> =>
  (await forwardedClientIp((n) => c.req.header(n), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || undefined)) ?? 'unknown'

/** The 429/503 for an activity batch over its budget, or null. */
async function claimActivityLimits(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  externalUserId: string,
): Promise<Response | null> {
  return claimLimits(c, db, [
    [`${projectId}:${externalUserId}`, 'sdk_activity_user', ACTIVITY_LIMITS.perUserPerMinute],
    [`sdk_activity_ip:${await callerIp(c)}`, 'sdk_activity_ip', ACTIVITY_LIMITS.perIpPerMinute],
    [projectId, 'sdk_activity_project', ACTIVITY_LIMITS.perProjectPerMinute],
  ], { limited: 'Too many activity batches. Retry in 60 seconds.', unavailable: 'Activity is not accepted right now. Retry shortly.' })
}

/**
 * True when the project has a way to prove its end users: an enabled host auth
 * provider or an identity secret for X-Mushi-User-Token. A failed read counts
 * as true (fail closed: nothing is credited without proof).
 */
async function projectVerifiesIdentity(db: ReturnType<typeof getServiceClient>, projectId: string): Promise<boolean> {
  const { count, error: provErr } = await db
    .from('host_auth_providers')
    .select('project_id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .eq('enabled', true)
  if (provErr) return true
  if ((count ?? 0) > 0) return true
  const { data, error } = await db
    .from('project_settings')
    .select('assistant_identity_secret_ref')
    .eq('project_id', projectId)
    .maybeSingle()
  if (error) return true
  return Boolean((data as { assistant_identity_secret_ref?: string | null } | null)?.assistant_identity_secret_ref)
}

type ActivityProof =
  | { ok: true; verified: boolean }
  | { ok: false; status: 403; code: string; message: string }

/**
 * Who sent an activity batch. A host JWT (body `host_jwt` or X-Mushi-Host-Jwt,
 * when the project has a host auth provider) or X-Mushi-User-Token that names
 * this user makes it verified; either one sent and failing is refused. A batch
 * with neither is unverified, not refused: the SDK sends no proof when the
 * host app has none to give.
 */
async function activityIdentityProof(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  endUserId: string,
  externalUserId: string,
  bodyHostJwt: string | undefined,
): Promise<ActivityProof> {
  const hostJwt = bodyHostJwt || c.req.header('x-mushi-host-jwt')
  if (hostJwt) {
    const { count: providerCount } = await db
      .from('host_auth_providers')
      .select('project_id', { count: 'exact', head: true })
      .eq('project_id', projectId)
      .eq('enabled', true)
    // Without a provider there is nothing to check the token against; it is
    // ignored, as before, rather than refused.
    if ((providerCount ?? 0) > 0) {
      try {
        const verified = await verifyHostJwt({ token: hostJwt, projectId, endUserId, expectedSub: externalUserId })
        if (verified.sub !== externalUserId) {
          return { ok: false, status: 403, code: 'HOST_JWT_SUBJECT_MISMATCH', message: 'Host JWT subject does not match user_id.' }
        }
        return { ok: true, verified: true }
      } catch {
        return { ok: false, status: 403, code: 'HOST_JWT_INVALID', message: 'Host JWT failed verification.' }
      }
    }
  }

  const userToken = c.req.header(MUSHI_USER_TOKEN_HEADER)
  if (userToken) {
    const verified = await verifyEndUserToken(db, projectId, userToken)
    if (!verified || verified.externalUserId !== externalUserId) {
      return { ok: false, status: 403, code: 'IDENTITY_SUBJECT_MISMATCH', message: 'X-Mushi-User-Token does not match user_id.' }
    }
    return { ok: true, verified: true }
  }
  return { ok: true, verified: false }
}

/**
 * Most bonus points one POST /v1/admin/rewards/bonus-points call may award
 * (owner or admin, console or an mcp:write key). The MCP tool schema
 * (packages/mcp server.ts and catalog.ts) and the console's input state the
 * same limit.
 */
export const BONUS_POINTS_MAX_PER_CALL = 50_000

// ─── Helper: resolve validated org for admin reward routes ───
async function requireRewardsOrg(
  c: Context,
  userId: string,
): Promise<{ ok: true; orgId: string } | { ok: false; response: Response }> {
  const db = getServiceClient()
  const resolved = await resolveAccessibleOrg(c, db, userId)
  if (!resolved.ok) return { ok: false, response: resolved.response }
  return { ok: true, orgId: resolved.organizationId }
}

/**
 * Org gate for every rewards WRITE: membership plus an owner or admin role (rules, tiers, webhooks,
 * quests, awards and disputes change the program for every reporter) plus a
 * plan with `rewards_program` (rewardsWriteDenial). Reads keep requireRewardsOrg.
 */
async function requireRewardsWriter(
  c: Context,
  userId: string,
): Promise<{ ok: true; orgId: string } | { ok: false; response: Response }> {
  const db = getServiceClient()
  const resolved = await resolveAccessibleOrg(c, db, userId)
  if (!resolved.ok) return { ok: false, response: resolved.response }
  const planHasRewards = resolved.role !== 'owner' && resolved.role !== 'admin'
    ? false
    : await organizationHasPlanFeature(db, resolved.organizationId, 'rewards_program')
  const denial = rewardsWriteDenial(resolved.role, planHasRewards)
  if (denial) return { ok: false, response: jsonError(c, denial.code, denial.message, denial.status) }
  return { ok: true, orgId: resolved.organizationId }
}

/**
 * Every award in the window. A single `.limit(10000)` is capped at PostgREST
 * max_rows (1,000), so the all-app total stopped early.
 */
const AWARD_WINDOW_MAX_ROWS = 100_000

/** A point rule or a quest names an app of this team, or none (team-wide). Null when that is so, else the answer to send. */
async function refuseOtherTeamsApp(
  c: Context,
  db: ReturnType<typeof getServiceClient>,
  orgId: string,
  projectIds: Array<string | null | undefined>,
): Promise<Response | null> {
  const ids = [...new Set(projectIds.filter((id): id is string => Boolean(id)))]
  if (ids.length === 0) return null
  const { data: own, error } = await db.from('projects').select('id').eq('organization_id', orgId).in('id', ids)
  if (error) return dbError(c, error)
  if ((own ?? []).length === ids.length) return null
  return jsonError(c, 'PROJECT_NOT_FOUND', 'That project is not in this team. Pick one of this team’s projects.', 404)
}

interface QuestStep { action: string; label: string; metadata_match?: Record<string, unknown> | null }

/** Steps nobody can do: only the server records their action, and quests move on what the app sends. */
const serverOnlySteps = (steps: QuestStep[] | null) => (steps ?? []).filter((s) => isServerAwardedAction(s.action))

/** The same steps read the same here, in whatever order the database keeps the keys. */
const stepsKey = (steps: QuestStep[] | null) =>
  JSON.stringify((steps ?? []).map((s) => [s.action, s.label, Object.entries(s.metadata_match ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))]))

/** The app the console has open, or null: the whole team. The answers name it, so a label says what was counted. */
function openApp(c: Context): string | null {
  const id = requestedProjectId(c)
  return z.string().uuid().safeParse(id).success ? id : null
}

/** Always the team the caller is in; the app only narrows it, so another team's app finds nothing. */
const within = (orgId: string, app: string | null): Record<string, string> =>
  app ? { organization_id: orgId, project_id: app } : { organization_id: orgId }

async function loadAwardWindow(
  db: ReturnType<typeof getServiceClient>,
  orgId: string,
  sinceIso: string,
  app: string | null,
): Promise<AwardTally> {
  const read = await readAllPages<{ end_user_id: string | null; points_awarded: number | null }>(
    (from, to, count) =>
      db
        .from('end_user_activity')
        .select('id, end_user_id, points_awarded', count ? { count } : undefined)
        .match(within(orgId, app))
        .gte('created_at', sinceIso)
        .order('id', { ascending: true })
        .range(from, to) as PromiseLike<{
          data: Array<{ end_user_id: string | null; points_awarded: number | null }> | null
          error: { message: string } | null
          count?: number | null
        }>,
    { what: 'rewards activity window', maxRows: AWARD_WINDOW_MAX_ROWS, pageSize: 1000 },
  )
  return tallyAwards(read.rows)
}

interface DayActivity { action: string; points_awarded: number | null; rejected_reason: string | null }

/** Every activity event since `sinceIso`: one request stops at PostgREST max_rows (1,000). */
async function loadActivitySince(db: ReturnType<typeof getServiceClient>, orgId: string, sinceIso: string, app: string | null): Promise<DayActivity[]> {
  const read = await readAllPages<DayActivity>(
    (from, to, count) =>
      db
        .from('end_user_activity')
        .select('id, action, points_awarded, rejected_reason', count ? { count } : undefined)
        .match(within(orgId, app))
        .gte('created_at', sinceIso)
        .order('id', { ascending: true })
        .range(from, to) as PromiseLike<{ data: DayActivity[] | null; error: { message: string } | null; count?: number | null }>,
    { what: 'rewards activity of a day', maxRows: AWARD_WINDOW_MAX_ROWS, pageSize: 1000 },
  )
  return read.rows
}

const LEADERBOARD_COLUMNS = `
  end_user_id, total_points, points_30d, points_lifetime, current_tier_id,
  end_users!inner(id, external_user_id, display_name, anti_fraud_flags, last_seen_at, first_seen_at),
  reward_tiers(slug, display_name)
`

/** The caller's team. A key made for one app is refused when the team has more (resolveAccessibleOrg). */
async function resolveRewardsOrgId(
  c: Context,
): Promise<{ ok: true; orgId: string } | { ok: false; response: Response }> {
  const userId = (c.get('userId') as string | undefined) ?? ''
  return requireRewardsOrg(c, userId)
}

/**
 * Where Stripe Connect sends an app's end user back: setup finished, or the short-lived link ran
 * out. Both are public console pages for them (apps/admin/src/lib/payoutSetupReturn.ts,
 * PAYOUT_SETUP_PATHS); before 2026-12-14 neither had a route and Stripe returned to Not found.
 */
export function payoutOnboardingUrls(appUrl: string): { returnUrl: string; refreshUrl: string } {
  const base = appUrl.replace(/\/+$/, '')
  return { returnUrl: `${base}/rewards/payout/complete`, refreshUrl: `${base}/rewards/payout/onboard` }
}

// ─────────────────────────────────────────────────────────────
export function registerRewardsRoutes(app: Hono<{ Variables: Variables }>): void {

  // ===========================================================
  // SDK: POST /v1/sdk/activity
  // Batch activity ingest from the host app SDK.
  // ===========================================================
  app.post('/v1/sdk/activity', apiKeyAuth, limitBody('sdk'), async (c) => {
    const projectId = c.get('projectId') as string
    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'JSON body required' } }, 400)
    }

    const parsed = activityBatchSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({
        ok: false,
        error: {
          code: 'INVALID_ACTIVITY_BATCH',
          message: parsed.error.issues[0]?.message ?? 'validation failed',
          issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
        },
      }, 422)
    }

    const { user_id, user_traits, opted_in, consent, reporter_token_hash, host_jwt, events } = parsed.data

    // The public key may send only the app's own activity. Report outcomes,
    // quest completions and legacy reputation actions are awarded by the
    // server; a batch carrying one is refused whole, before anything is written.
    const serverOnly = events.find((e) => isServerAwardedAction(e.action))
    if (serverOnly) {
      return c.json({
        ok: false,
        error: {
          code: 'SERVER_ONLY_ACTION',
          message: `"${serverOnly.action.slice(0, 64)}" is awarded by Mushi Mushi itself, not sent by an app. Send only your app's own activity.`,
        },
      }, 403)
    }

    const db = getServiceClient()
    const limited = await claimActivityLimits(c, db, projectId, user_id)
    if (limited) return limited

    // Check rewards_enabled for this project
    const { data: ps } = await db
      .from('project_settings')
      .select('rewards_enabled')
      .eq('project_id', projectId)
      .single()

    if (!ps?.rewards_enabled) {
      // Silently accept but drop (keeps SDK from needing to know the project config)
      return c.json({ ok: true, data: { accepted: 0, total: events.length, reason: 'rewards_disabled' } })
    }

    // Resolve org
    const organizationId = await getOrgIdForProject(db, projectId)
    if (!organizationId) {
      return c.json({ ok: false, error: { code: 'PROJECT_NO_ORG', message: 'Project has no organization' } }, 422)
    }

    // Resolve / upsert end_user. The SDK sends the raw reporter token under
    // this name. Every table stores the one-way reporter key, so derive it
    // once here: the anti-fraud join and the reputation row both need it, and
    // the raw value must never reach storage.
    const reporterKey = await reporterKeyOrNull(reporter_token_hash)

    // Consent is written below, after the identity check: the public key
    // alone must not change an existing person's consent (any app in the org
    // could otherwise opt every known user in or out).
    const { data: existingRow, error: existingErr } = await db
      .from('end_users')
      .select('id')
      .eq('organization_id', organizationId)
      .eq('external_user_id', user_id)
      .maybeSingle()
    if (existingErr) {
      rlog.error('end_user_lookup_failed', { projectId, error: errorForLog(existingErr) })
      return c.json({ ok: false, error: { code: 'END_USER_RESOLVE_FAILED', message: 'Could not resolve end user' } }, 503)
    }

    const endUser = await resolveEndUser(db, {
      organizationId,
      externalUserId: user_id,
      traits: user_traits,
      reporterTokenHash: reporterKey,
    })

    if (!endUser) {
      return c.json({ ok: false, error: { code: 'END_USER_RESOLVE_FAILED', message: 'Could not resolve end user' } }, 500)
    }

    // Identity proof on THIS request. Proof that is sent and fails is refused;
    // no proof means the batch counts as unverified (app actions only, each
    // within its daily cap; rules that require verification award nothing).
    const proof = await activityIdentityProof(c, db, projectId, endUser.id, user_id, host_jwt)
    if (!proof.ok) {
      return c.json({ ok: false, error: { code: proof.code, message: proof.message } }, proof.status)
    }

    // A batch may give the first answer, or take a yes back. It never turns a
    // no into a yes: every flush of a device repeats that device's yes, so only
    // POST /v1/sdk/me/consent does that. A yes must name the text it answers.
    let answer = endUser.rewards
    let dropped = answer === 'no' ? 'declined' : 'not_opted_in'
    if (opted_in === true ? answer === 'unasked' : opted_in === false && answer !== 'no') {
      if (opted_in && !consent) {
        dropped = 'consent_text_missing'
      } else if (!proof.verified && existingRow) {
        dropped = 'consent_needs_identity'
      } else {
        const saved = await saveRewardsAnswer(
          db,
          endUser.id,
          { granted: opted_in!, text: consent?.text_version ?? null, sdk: sdkOf(c), how: consent?.how ?? 'app' },
          opted_in,
        )
        if (saved.error !== null) {
          rlog.error('consent_write_failed', { projectId, error: errorForLog(saved.error) })
          return c.json({ ok: false, error: { code: 'CONSENT_WRITE_FAILED', message: 'Could not save consent' } }, 503)
        }
        answer = saved.answer
        if (answer === 'no') dropped = 'declined'
      }
    }

    // Nothing is recorded without a yes (an unverified "no" for somebody who
    // said yes drops this batch and leaves their answer alone).
    if (answer !== 'yes' || opted_in === false) {
      return c.json({ ok: true, data: { accepted: 0, total: events.length, reason: dropped } })
    }

    // A project that can prove who its users are (a host auth provider or an
    // identity secret) credits only batches that prove it: otherwise anyone
    // holding the public key could credit any of its users. Answered like the
    // other drops (200, nothing accepted) so the SDK keeps sending.
    if (!proof.verified && (await projectVerifiesIdentity(db, projectId))) {
      return c.json({ ok: true, data: { accepted: 0, total: events.length, reason: 'identity_required' } })
    }

    // Award points for each event (in sequence to avoid race on velocity caps)
    let accepted = 0
    const steps: typeof events = []
    for (const event of events) {
      try {
        const award = await awardPointsForEndUser(db, {
          projectId,
          organizationId,
          endUserId: endUser.id,
          action: event.action,
          metadata: event.metadata as Record<string, unknown>,
          reporterTokenHash: reporterKey,
          identityVerified: proof.verified,
        })
        accepted++
        if (countsAsQuestStep(award)) steps.push(event)
      } catch (err) {
        rlog.warn('award_failed', { action: event.action, error: errorForLog(err) })
      }
    }

    // P3: advance quests after the answer, one event after the other: a batch can hold several steps.
    runInBackground((async () => {
      for (const event of steps) {
        await evaluateQuestProgress({
          endUserId: endUser.id,
          organizationId,
          projectId,
          action: event.action,
          metadata: event.metadata as Record<string, unknown>,
        })
      }
    })(), 'quest-progress')

    return c.json({ ok: true, data: { accepted, total: events.length } }, 201)
  })

  // ===========================================================
  // SDK: GET /v1/sdk/me/consent
  // What this person answered before, on any device, so the SDK does not ask
  // twice. Needs the same proof as changing it.
  // ===========================================================
  app.get('/v1/sdk/me/consent', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string
    const userId = c.req.query('userId')
    if (!userId || userId.length > 512) return c.json({ ok: false, error: { code: 'MISSING_USER_ID', message: 'Say which person this is about: pass userId, at most 512 characters.' } }, 400)

    const db = getServiceClient()
    const over = await overSdkReadBudget(c, db, projectId)
    if (over) return c.json({ ok: false, error: { code: over.code, message: over.message } }, over.status)
    const organizationId = await getOrgIdForProject(db, projectId)
    if (!organizationId) return c.json({ ok: false, error: { code: 'NO_ORG', message: 'This project does not belong to a team.' } }, 422)

    // Asked for before the lookup, so the answer does not say who is known.
    const proof = await proveEndUser(c, db, projectId, userId, 'Reading rewards consent needs')
    if (!proof.ok) return c.json({ ok: false, error: { code: proof.code, message: proof.message } }, proof.status)

    const { data, error } = await db
      .from('end_users')
      .select(`id, ${REWARDS_CONSENT_COLUMNS}`)
      .eq('organization_id', organizationId)
      .eq('external_user_id', userId)
      .maybeSingle()
    if (error) return c.json({ ok: false, error: { code: 'CONSENT_UNAVAILABLE', message: 'Could not read consent' } }, 503)
    const person = data as (RewardsConsentRow & { id: string }) | null

    return c.json({ ok: true, data: { answer: rewardsAnswer(person), text_version: person?.rewards_consent_text ?? null } })
  })

  // ===========================================================
  // SDK: POST /v1/sdk/me/consent
  // ===========================================================
  app.post('/v1/sdk/me/consent', apiKeyAuth, limitBody('sdk'), async (c) => {
    const projectId = c.get('projectId') as string
    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }
    const s = z.object({ user_id: z.string().min(1).max(512), opted_in: z.boolean(), consent: rewardsConsentProof.optional() }).safeParse(raw)
    if (!s.success) return c.json({ ok: false, error: { code: 'INVALID_BODY', message: 'The request body is missing something or has a value that is not allowed.' } }, 422)
    if (s.data.opted_in && !s.data.consent) {
      return c.json({
        ok: false,
        error: {
          code: 'CONSENT_TEXT_REQUIRED',
          message: 'A yes needs consent.text_version, the version of the question this person answered, and consent.how ("question" or "app").',
        },
      }, 422)
    }

    const db = getServiceClient()
    // Same per-app budget as the other privacy routes; fails closed.
    const { error: rateErr } = await db.rpc('scoped_rate_limit_claim', {
      p_user_id: projectId,
      p_scope: 'sdk_me_privacy',
      p_max_per_window: PRIVACY_ROUTE_MAX_PER_MINUTE,
      p_window: '1 minute',
    })
    if (rateErr) {
      return c.json({ ok: false, error: { code: 'RATE_LIMITED', message: 'Too many privacy requests. Retry in 60 seconds.' } }, 429)
    }

    const organizationId = await getOrgIdForProject(db, projectId)
    if (!organizationId) return c.json({ ok: false, error: { code: 'NO_ORG', message: 'This project does not belong to a team.' } }, 422)

    // Consent belongs to the person: the public SDK key is not proof of who
    // that is (it ships in every visitor's browser).
    const proof = await proveEndUser(c, db, projectId, s.data.user_id, 'Changing rewards consent needs')
    if (!proof.ok) {
      return c.json({ ok: false, error: { code: proof.code, message: proof.message } }, proof.status)
    }

    const endUser = await resolveEndUser(db, { organizationId, externalUserId: s.data.user_id })
    if (!endUser) {
      return c.json({ ok: false, error: { code: 'END_USER_RESOLVE_FAILED', message: 'Could not resolve end user' } }, 500)
    }
    await markJwtVerified(db, endUser.id)

    const saved = await saveRewardsAnswer(db, endUser.id, {
      granted: s.data.opted_in,
      text: s.data.consent?.text_version ?? null,
      sdk: sdkOf(c),
      how: s.data.consent?.how ?? 'app',
    })
    if (saved.error !== null) {
      rlog.error('consent_write_failed', { projectId, error: errorForLog(saved.error) })
      return c.json({ ok: false, error: { code: 'CONSENT_WRITE_FAILED', message: 'Could not save consent' } }, 503)
    }

    return c.json({ ok: true, data: { opted_in: s.data.opted_in } })
  })

  // ===========================================================
  // SDK: GET /v1/sdk/me/points  (reporter token auth)
  // ===========================================================
  app.get('/v1/sdk/me/points', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string
    const userId = c.req.query('userId') ?? c.req.header('x-mushi-user-id')
    if (!userId) return c.json({ ok: false, error: { code: 'MISSING_USER_ID', message: 'Say which person this is about: pass userId, or the X-Mushi-User-Id header.' } }, 400)

    const db = getServiceClient()
    const organizationId = await getOrgIdForProject(db, projectId)
    if (!organizationId) return c.json({ ok: false, error: { code: 'NO_ORG', message: 'This project does not belong to a team.' } }, 422)

    const access = await resolveEndUserForSdkRead(c, db, projectId, organizationId, userId)
    if (!access.ok) return c.json({ ok: false, error: { code: access.code, message: access.message } }, access.status)
    const eu = access.endUserId ? { id: access.endUserId } : null

    // Ingest awards `report.submitted`; read its points the way the award path
    // does. This used to read a `report_submit` org rule and fall back to 50,
    // while 10 was credited.
    const reportSubmitPts = (await basePointsFor(db, projectId, 'report.submitted')) ?? 10

    if (!eu) return c.json({ ok: true, data: { total_points: 0, points_30d: 0, points_lifetime: 0, tier: null, next_tier: null, report_submit_pts: reportSubmitPts } })

    // Fetch point totals and all tiers in one pass so we can compute
    // current tier, next tier, and progress bar data in a single round-trip.
    const [ptsRes, tiersRes] = await Promise.all([
      db.from('end_user_points')
        .select('total_points, points_30d, points_lifetime')
        .eq('end_user_id', eu.id)
        .single(),
      db.from('reward_tiers')
        // reward_tiers has no multiplier column; selecting one made every call
        // error and the widget showed no tier at all.
        .select('slug, display_name, points_threshold, perks')
        .eq('organization_id', organizationId)
        .order('points_threshold', { ascending: true }),
    ])

    if (tiersRes.error) return c.json({ ok: false, error: { code: 'DB_ERROR', message: 'Could not read reward tiers' } }, 500)
    const totalPoints = ptsRes.data?.total_points ?? 0
    const sortedTiers = tiersRes.data ?? []
    const currentTier = [...sortedTiers].reverse().find(t => t.points_threshold <= totalPoints) ?? null
    const nextTier = sortedTiers.find(t => t.points_threshold > totalPoints) ?? null

    return c.json({
      ok: true,
      data: {
        total_points: totalPoints,
        points_30d: ptsRes.data?.points_30d ?? 0,
        points_lifetime: ptsRes.data?.points_lifetime ?? 0,
        tier: currentTier,
        next_tier: nextTier,
        report_submit_pts: reportSubmitPts,
      },
    })
  })

  // ===========================================================
  // SDK: GET /v1/sdk/me/tier
  // ===========================================================
  app.get('/v1/sdk/me/tier', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string
    const userId = c.req.query('userId') ?? c.req.header('x-mushi-user-id')
    if (!userId) return c.json({ ok: false, error: { code: 'MISSING_USER_ID', message: 'Say which person this is about: pass userId, or the X-Mushi-User-Id header.' } }, 400)

    const db = getServiceClient()
    const organizationId = await getOrgIdForProject(db, projectId)
    if (!organizationId) return c.json({ ok: false, error: { code: 'NO_ORG', message: 'This project does not belong to a team.' } }, 422)

    const access = await resolveEndUserForSdkRead(c, db, projectId, organizationId, userId)
    if (!access.ok) return c.json({ ok: false, error: { code: access.code, message: access.message } }, access.status)
    const eu = access.endUserId ? { id: access.endUserId } : null

    if (!eu) return c.json({ ok: true, data: null })

    const { data: pts } = await db
      .from('end_user_points')
      .select('total_points, current_tier_id, reward_tiers(id, slug, display_name, points_threshold, perks)')
      .eq('end_user_id', eu.id)
      .single()

    return c.json({ ok: true, data: pts?.reward_tiers ?? null })
  })

  // ===========================================================
  // SDK: GET /v1/sdk/me/history
  // ===========================================================
  app.get('/v1/sdk/me/history', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string
    const userId = c.req.query('userId') ?? c.req.header('x-mushi-user-id')
    const limit = Math.min(parseInt(c.req.query('limit') ?? '50', 10), 200)
    if (!userId) return c.json({ ok: false, error: { code: 'MISSING_USER_ID', message: 'Say which person this is about: pass userId, or the X-Mushi-User-Id header.' } }, 400)

    const db = getServiceClient()
    const organizationId = await getOrgIdForProject(db, projectId)
    if (!organizationId) return c.json({ ok: false, error: { code: 'NO_ORG', message: 'This project does not belong to a team.' } }, 422)

    const access = await resolveEndUserForSdkRead(c, db, projectId, organizationId, userId)
    if (!access.ok) return c.json({ ok: false, error: { code: access.code, message: access.message } }, access.status)
    const eu = access.endUserId ? { id: access.endUserId } : null

    if (!eu) return c.json({ ok: true, data: { items: [], total: 0 } })

    const { data: rows, count } = await db
      .from('end_user_activity')
      .select('action, points_awarded, rejected_reason, metadata, created_at', { count: 'estimated' })
      .eq('end_user_id', eu.id)
      .eq('project_id', projectId)
      // A bonus carries the owner's own note, and this answers on the public key.
      .neq('action', 'bonus_manual')
      .order('created_at', { ascending: false })
      .limit(limit)

    return c.json({ ok: true, data: { items: rows ?? [], total: count ?? 0 } })
  })

  // ===========================================================
  // SDK: GET /v1/sdk/me/export  (GDPR)
  // ===========================================================
  app.get('/v1/sdk/me/export', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string
    const userId = c.req.query('userId') ?? c.req.header('x-mushi-user-id')
    if (!userId) return c.json({ ok: false, error: { code: 'MISSING_USER_ID', message: 'Say which person this is about: pass userId, or the X-Mushi-User-Id header.' } }, 400)

    const db = getServiceClient()
    const organizationId = await getOrgIdForProject(db, projectId)
    if (!organizationId) return c.json({ ok: false, error: { code: 'NO_ORG', message: 'This project does not belong to a team.' } }, 422)

    const access = await authorizeEndUserPrivacyAccess(c, db, projectId, organizationId, userId)
    if (!access.ok) return c.json({ ok: false, error: { code: access.code, message: access.message } }, access.status)
    if (!access.endUserId) return c.json({ ok: true, data: null })

    // The org-level identity export (unchanged shape) plus, under `project`,
    // what this project holds: reports, comments, sessions, screenshots (G-07).
    try {
      const project = await exportSubjectData(db, projectId, userId)
      const { identity, ...rest } = project
      return c.json({ ok: true, data: { ...((identity ?? {}) as Record<string, unknown>), project: rest } })
    } catch (err) {
      rootLog.error('sdk_me_export_failed', { projectId, err: errorForLog(err) })
      return c.json({ ok: false, error: { code: 'EXPORT_FAILED', message: 'Export failed. Retry shortly.' } }, 500)
    }
  })

  // ===========================================================
  // SDK: DELETE /v1/sdk/me  (GDPR deletion)
  // ===========================================================
  app.delete('/v1/sdk/me', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string
    const userId = c.req.query('userId') ?? c.req.header('x-mushi-user-id')
    if (!userId) return c.json({ ok: false, error: { code: 'MISSING_USER_ID', message: 'Say which person this is about: pass userId, or the X-Mushi-User-Id header.' } }, 400)

    const db = getServiceClient()
    const organizationId = await getOrgIdForProject(db, projectId)
    if (!organizationId) return c.json({ ok: false, error: { code: 'NO_ORG', message: 'This project does not belong to a team.' } }, 422)

    const access = await authorizeEndUserPrivacyAccess(c, db, projectId, organizationId, userId)
    if (!access.ok) return c.json({ ok: false, error: { code: access.code, message: access.message } }, access.status)
    // Unknown (or out of this project's reach): nothing to erase. Idempotent.
    if (!access.endUserId) return c.json({ ok: true, data: { deleted: false } })

    // A legal hold on any app of this organization keeps the person's data for
    // now (legal review L1): say so plainly and keep the request. A failed read
    // counts as a hold. erase_end_user checks again inside its transaction.
    const heldProjects = await heldProjectsOfOrg(db, organizationId)
    const holdAnswer = async (projectIds: string[]) => {
      for (const pid of projectIds) {
        await queueErasureForHold(db, { projectId: pid, subjectId: userId, source: 'person' }).catch(() => {})
      }
      return c.json({ ok: false, error: { code: 'LEGAL_HOLD', message: LEGAL_HOLD_PERSON_MESSAGE } }, 409)
    }
    if (heldProjects === null || heldProjects.length > 0) return holdAnswer(heldProjects ?? [projectId])

    // One transaction: the person's sessions, page views and analytics events
    // (by end_user_id and by their devices' reporter-token digests) go with
    // them; payout and dispute records stay for audit, unlinked.
    const { data: erased, error } = await db.rpc('erase_end_user', { p_end_user_id: access.endUserId })

    if (isLegalHoldError(error)) return holdAnswer([projectId])
    if (error) return dbErrorAs(c, error, 'DELETE_FAILED', 'Could not delete the data. Nothing was deleted; try again.')
    return c.json({ ok: true, data: { deleted: true, erased } })
  })

  // ===========================================================
  // P2 SDK: POST /v1/sdk/me/payout/onboard
  // Returns a Stripe Connect Express onboarding URL for the end user.
  // Requires proof on this request that the caller acts for the end user
  // (proveEndUser): a host JWT, or X-Mushi-User-Token.
  // ===========================================================
  app.post('/v1/sdk/me/payout/onboard', apiKeyAuth, limitBody('sdk'), async (c) => {
    const projectId = c.get('projectId') as string
    const userId = c.req.query('userId') ?? c.req.header('x-mushi-user-id')
    if (!userId) return c.json({ ok: false, error: { code: 'MISSING_USER_ID', message: 'Say which person this is about: pass userId, or the X-Mushi-User-Id header.' } }, 400)

    const db = getServiceClient()
    // The address first, so one caller cannot spend the whole project's budget.
    const limited = await claimLimits(c, db, [
      [`sdk_payout_ip:${await callerIp(c)}`, 'sdk_payout_ip', 10],
      [projectId, 'sdk_payout_project', 60],
    ], { limited: 'Too many payout setup requests. Retry in 60 seconds.', unavailable: 'Payout setup is not available right now. Retry shortly.' })
    if (limited) return limited

    const organizationId = await getOrgIdForProject(db, projectId)
    if (!organizationId) return c.json({ ok: false, error: { code: 'NO_ORG', message: 'This project does not belong to a team.' } }, 422)

    // Verify the org's plan allows monetary rewards (enterprise only). The
    // team's plan from the shared resolver: the old embedded read took any
    // subscription row, canceled ones included.
    const planId = (await resolveOrgPlan(db, organizationId)).id
    if (planId !== 'enterprise') {
      return c.json({
        ok: false,
        error: {
          code: 'PLAN_UPGRADE_REQUIRED',
          message: 'Monetary rewards via Stripe Connect require the Enterprise plan.',
        },
      }, 403)
    }

    // Proof on this request that the caller acts for this user, before
    // anything about the person is read or said. Until 2026-12-14 the only gate was
    // end_users.jwt_verified_at, a flag set by any earlier verification, so
    // the public SDK key plus a user id got that user's onboarding link.
    const proof = await proveEndUser(c, db, projectId, userId, 'Payout setup needs')
    if (!proof.ok) return c.json({ ok: false, error: { code: proof.code, message: proof.message } }, proof.status)

    const { data: eu, error: euErr } = await db
      .from('end_users')
      .select('id')
      .eq('organization_id', organizationId)
      .eq('external_user_id', userId)
      .maybeSingle()
    if (euErr) return c.json({ ok: false, error: { code: 'DB_ERROR', message: 'Could not look up this user. Retry shortly.' } }, 500)
    if (!eu) return c.json({ ok: false, error: { code: 'USER_NOT_FOUND', message: 'This person is not known here.' } }, 404)
    await markJwtVerified(db, eu.id)

    // Stripe sends the person back to this server's console. No built-in
    // fallback: a wrong origin would hand them to someone else's site.
    const returnUrl = Deno.env.get('APP_URL')?.replace(/\/+$/, '')
    if (!returnUrl) {
      rootLog.error('payout_onboard_app_url_unset', { projectId })
      return c.json({
        ok: false,
        error: { code: 'PAYOUTS_NOT_CONFIGURED', message: 'Payout setup is not configured on this server (APP_URL is not set).' },
      }, 503)
    }

    const { data: existingAccount, error: accountErr } = await db
      .from('reward_payout_accounts')
      .select('stripe_connect_account_id, kyc_status')
      .eq('end_user_id', eu.id)
      .maybeSingle()
    // A failed read must not look like "no account": that would open a second one.
    if (accountErr) return c.json({ ok: false, error: { code: 'DB_ERROR', message: 'Could not read the payout account. Retry shortly.' } }, 500)

    const cfg = stripeFromEnv()

    let stripeAccountId: string
    let kycStatus: string

    if (existingAccount) {
      stripeAccountId = existingAccount.stripe_connect_account_id
      kycStatus = existingAccount.kyc_status

      // If already complete, return status without re-onboarding
      if (kycStatus === 'complete') {
        return c.json({ ok: true, data: { status: 'complete', message: 'KYC already complete. Payouts are enabled.' } })
      }
    } else {
      // One Connect account per end user: a retry after a lost response or a
      // failed save gets the same account back from Stripe.
      const stripeAccount = await createConnectAccount(cfg, {
        endUserId: eu.id,
        metadata: { org_id: organizationId, project_id: projectId },
        idempotencyKey: `payout-connect-account:${eu.id}`,
      })
      stripeAccountId = stripeAccount.id
      kycStatus = 'in_progress'

      const { error: saveErr } = await db.from('reward_payout_accounts').upsert({
        end_user_id: eu.id,
        stripe_connect_account_id: stripeAccountId,
        kyc_status: 'in_progress',
      })
      if (saveErr) {
        rootLog.error('payout_account_save_failed', { projectId, endUserId: eu.id, stripeAccountId, err: errorForLog(saveErr) })
        return c.json({ ok: false, error: { code: 'DB_ERROR', message: 'Could not save the payout account. Retry shortly.' } }, 500)
      }
    }

    // Generate a new onboarding link (short-lived, 5 min)
    const link = await createConnectOnboardingLink(cfg, {
      accountId: stripeAccountId,
      ...payoutOnboardingUrls(returnUrl),
    })

    const { error: expiryErr } = await db.from('reward_payout_accounts')
      .update({ onboarding_url_expires_at: new Date(link.expires_at * 1000).toISOString() })
      .eq('end_user_id', eu.id)
    // The link works without the stored expiry; say so in the logs and answer.
    if (expiryErr) rootLog.warn('payout_onboard_expiry_save_failed', { projectId, endUserId: eu.id, err: errorForLog(expiryErr) })

    return c.json({
      ok: true,
      data: {
        onboarding_url: link.url,
        expires_at: new Date(link.expires_at * 1000).toISOString(),
        kyc_status: kycStatus,
      },
    })
  })

  // ===========================================================
  // P2 SDK: GET /v1/sdk/me/payout/status
  // Returns payout account KYC status and recent payouts.
  // ===========================================================
  app.get('/v1/sdk/me/payout/status', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string
    const userId = c.req.query('userId') ?? c.req.header('x-mushi-user-id')
    if (!userId) return c.json({ ok: false, error: { code: 'MISSING_USER_ID', message: 'Say which person this is about: pass userId, or the X-Mushi-User-Id header.' } }, 400)

    const db = getServiceClient()
    const organizationId = await getOrgIdForProject(db, projectId)
    if (!organizationId) return c.json({ ok: false, error: { code: 'NO_ORG', message: 'This project does not belong to a team.' } }, 422)

    const access = await authorizeEndUserPrivacyAccess(c, db, projectId, organizationId, userId, 'Payout status needs')
    if (!access.ok) return c.json({ ok: false, error: { code: access.code, message: access.message } }, access.status)
    if (!access.endUserId) return c.json({ ok: true, data: { kyc_status: 'not_started', payouts: [] } })

    const [accountRes, payoutsRes] = await Promise.all([
      db.from('reward_payout_accounts')
        .select('kyc_status, kyc_completed_at')
        .eq('end_user_id', access.endUserId)
        .single(),
      db.from('reward_payouts')
        .select('id, amount_usd, currency, status, tier_slug, requested_at, paid_at')
        .eq('end_user_id', access.endUserId)
        .order('requested_at', { ascending: false })
        .limit(10),
    ])

    return c.json({
      ok: true,
      data: {
        kyc_status: accountRes.data?.kyc_status ?? 'not_started',
        kyc_completed_at: accountRes.data?.kyc_completed_at ?? null,
        payouts: payoutsRes.data ?? [],
      },
    })
  })

  // ===========================================================
  // ADMIN: GET /v1/admin/rewards/stats
  // Workspace health summary for the rewards program banner + KPI strip.
  // ===========================================================
  app.get('/v1/admin/rewards/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const requestedOrg = c.req.header('x-mushi-org-id') ?? c.req.header('X-Mushi-Org-Id') ?? null

    const empty = {
      organizationId: null as string | null,
      organizationName: null as string | null,
      projectId: null as string | null,
      projectName: null as string | null,
      projectRewardsEnabled: false,
      /** The app that testers, points, activity and quests were counted for; null = the whole team. */
      countedProjectId: null as string | null,
      enabledRulesCount: 0,
      enabledTiersCount: 0,
      activeContributors30d: 0,
      pointsAwarded30d: 0,
      pendingPayoutLiabilityUsd: 0,
      activity24hTotal: 0,
      activity24hRejected: 0,
      rejectionRatePct24h: 0,
      webhooksConfigured: 0,
      webhooksFailing: 0,
      identityProvidersConfigured: 0,
      enabledQuestsCount: 0,
      openDisputesCount: 0,
      lastActivityAt: null as string | null,
      topPriority: 'no_org' as
        | 'no_org'
        | 'project_disabled'
        | 'webhooks_failing'
        | 'open_disputes'
        | 'no_rules'
        | 'high_rejection'
        | 'no_contributors'
        | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    }

    if (!requestedOrg) return c.json({ ok: true, data: empty })

    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const db = getServiceClient()
    // The team's apps first: only one of them is counted on its own, so the numbers belong to the app named beside them.
    const { data: projects, error: projectsError } = await db.from('projects').select('id, name').eq('organization_id', orgId)
    if (projectsError) return dbError(c, projectsError)
    const projectRows = (projects ?? []) as Array<{ id: string; name: string }>
    const asked = openApp(c)
    const chosen = projectRows.find((p) => p.id === asked)
    const app = chosen?.id ?? null
    const activeProject = chosen ?? projectRows[0] ?? null

    const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()

    const [
      { data: orgRow },
      { count: rulesCount },
      { count: tiersCount },
      window30,
      rows24h,
      { data: webhooks },
      payoutLiabilityRes,
      { count: questsCount },
      { count: openDisputesCount },
      { data: lastActivityRow },
      { count: identityCount },
      { data: activeSettings },
    ] = await Promise.all([
      db.from('organizations').select('id, name').eq('id', orgId).maybeSingle(),
      db
        .from('reward_rules')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('enabled', true),
      db
        .from('reward_tiers')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('enabled', true),
      loadAwardWindow(db, orgId, since30d, app),
      loadActivitySince(db, orgId, since24h, app),
      db
        .from('reward_webhooks')
        .select('enabled, last_status')
        .eq('organization_id', orgId),
      db
        .from('reward_payouts')
        .select('status, amount_usd.sum()')
        .eq('organization_id', orgId)
        .in('status', ['pending', 'processing'])
        .single(),
      (() => {
        // The open app's quests and the team-wide ones; with no checked app, every enabled quest of the team.
        const quests = db
          .from('reward_quests')
          .select('id', { count: 'exact', head: true })
          .eq('organization_id', orgId)
          .eq('enabled', true)
        return app ? quests.or(`project_id.eq.${app},project_id.is.null`) : quests
      })(),
      db
        .from('reward_disputes')
        .select('id', { count: 'exact', head: true })
        .eq('organization_id', orgId)
        .eq('status', 'open'),
      db
        .from('end_user_activity')
        .select('created_at')
        .match(within(orgId, app))
        .order('created_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      projectRows.length > 0
        ? db
            .from('host_auth_providers')
            .select('id', { count: 'exact', head: true })
            .in('project_id', projectRows.map((p) => p.id))
            .eq('enabled', true)
        : { count: 0 },
      activeProject
        ? db.from('project_settings').select('rewards_enabled').eq('project_id', activeProject.id).maybeSingle()
        : { data: null },
    ])

    const activity24hTotal = rows24h.length
    const activity24hRejected = rows24h.filter((r) => r.rejected_reason).length
    const rejectionRatePct24h =
      activity24hTotal > 0 ? Math.round((activity24hRejected / activity24hTotal) * 100) : 0

    const webhookRows = (webhooks ?? []) as Array<{ enabled: boolean; last_status: number | null }>
    const webhooksConfigured = webhookRows.filter((w) => w.enabled).length
    const webhooksFailing = webhookRows.filter(
      (w) => w.enabled && w.last_status != null && w.last_status >= 400,
    ).length

    const identityProvidersConfigured = identityCount ?? 0
    const projectRewardsEnabled = Boolean((activeSettings as { rewards_enabled?: boolean } | null)?.rewards_enabled)

    const enabledRulesCount = rulesCount ?? 0
    const enabledTiersCount = tiersCount ?? 0
    const activeContributors30d = window30.contributors
    const pointsAwarded30d = window30.total
    const enabledQuestsCount = questsCount ?? 0
    const openDisputes = openDisputesCount ?? 0
    const lastActivityAt =
      (lastActivityRow as { created_at?: string } | null)?.created_at ?? null
    const projectName = activeProject?.name ?? null

    let topPriority = empty.topPriority
    let topPriorityLabel: string | null = null
    let topPriorityTo: string | null = null

    if (!projectRewardsEnabled) {
      topPriority = 'project_disabled'
      topPriorityLabel = `Rewards are off for ${projectName ?? 'this project'}, so activity from your app earns no points yet. Turn them on to start awarding points.`
      topPriorityTo = '/rewards?tab=settings'
    } else if (webhooksFailing > 0) {
      topPriority = 'webhooks_failing'
      topPriorityLabel = `${webhooksFailing} webhook${webhooksFailing === 1 ? '' : 's'} returned HTTP ≥400 on last delivery — tier-change events may not reach your host app.`
      topPriorityTo = '/rewards?tab=settings'
    } else if (openDisputes > 0) {
      topPriority = 'open_disputes'
      topPriorityLabel = `${openDisputes} open dispute${openDisputes === 1 ? '' : 's'} — review flagged rewards before the next payout run.`
      topPriorityTo = '/rewards?tab=settings'
    } else if (enabledRulesCount === 0) {
      topPriority = 'no_rules'
      topPriorityLabel = 'No activity rules enabled — SDK events will not award points until at least one rule is on.'
      topPriorityTo = '/rewards?tab=rules'
    } else if (rejectionRatePct24h >= 40 && activity24hTotal >= 5) {
      topPriority = 'high_rejection'
      topPriorityLabel = `${rejectionRatePct24h}% of ${activity24hTotal} SDK events rejected in 24h — check caps, fraud flags, or unknown actions on Overview.`
      topPriorityTo = '/rewards?tab=overview'
    } else if (activeContributors30d === 0) {
      topPriority = 'no_contributors'
      topPriorityLabel = `${enabledRulesCount} rules · ${enabledTiersCount} tiers configured — wire SDK identify() + activity() in ${projectName ?? 'your app'}.`
      topPriorityTo = '/rewards?tab=sandbox'
    } else {
      topPriority = 'healthy'
      topPriorityLabel = `${activeContributors30d} contributors (30d) · ${pointsAwarded30d.toLocaleString()} pts · ${enabledQuestsCount} active quest${enabledQuestsCount === 1 ? '' : 's'}.`
      topPriorityTo = '/rewards?tab=contributors'
    }

    return c.json({
      ok: true,
      data: {
        organizationId: orgId,
        organizationName: (orgRow as { name?: string } | null)?.name ?? null,
        projectId: activeProject?.id ?? null,
        projectName,
        projectRewardsEnabled,
        countedProjectId: app,
        enabledRulesCount,
        enabledTiersCount,
        activeContributors30d,
        pointsAwarded30d,
        pendingPayoutLiabilityUsd:
          (payoutLiabilityRes.data as Record<string, number> | null)?.sum ?? 0,
        activity24hTotal,
        activity24hRejected,
        rejectionRatePct24h,
        webhooksConfigured,
        webhooksFailing,
        identityProvidersConfigured,
        enabledQuestsCount,
        openDisputesCount: openDisputes,
        lastActivityAt,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    })
  })

  // ===========================================================
  // ADMIN: PUT /v1/admin/rewards/project-status
  // The only writer of project_settings.rewards_enabled. Without it the
  // "Rewards are off" banner had no fix and SDK activity never earned points.
  // ===========================================================
  app.put('/v1/admin/rewards/project-status', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }
    const parsed = z.object({ project_id: z.string().uuid(), enabled: z.boolean() }).safeParse(raw)
    if (!parsed.success) {
      return jsonError(c, 'VALIDATION_ERROR', 'Send a project_id and enabled: true or false.', 422)
    }
    const { project_id: projectId, enabled } = parsed.data

    const db = getServiceClient()
    const { data: project } = await db
      .from('projects')
      .select('id, name')
      .eq('id', projectId)
      .eq('organization_id', orgId)
      .maybeSingle()
    if (!project) {
      return jsonError(c, 'PROJECT_NOT_FOUND', 'That project is not in this team. Pick one of this team’s projects.', 404)
    }
    if (!(await canManageProjectSdkConfig(db, projectId, userId))) {
      return jsonError(c, 'FORBIDDEN', 'Only a team owner or admin can turn rewards on or off for a project.', 403)
    }

    const { error } = await db
      .from('project_settings')
      .upsert({ project_id: projectId, rewards_enabled: enabled }, { onConflict: 'project_id' })
    if (error) return dbError(c, error)

    rlog.info('rewards_project_status_changed', { orgId, projectId, enabled })
    return c.json({ ok: true, data: { project_id: projectId, project_name: project.name, enabled } })
  })

  // ===========================================================
  // ADMIN: GET /v1/admin/rewards/overview
  // ===========================================================
  app.get('/v1/admin/rewards/overview', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const db = getServiceClient()
    const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()

    const [tierRes, payoutLiabilityRes] = await Promise.all([
      db.from('reward_tiers').select('id, slug').eq('organization_id', orgId),
      db.from('reward_payouts')
        .select('status, amount_usd.sum()')
        .eq('organization_id', orgId)
        .in('status', ['pending', 'processing'])
        .single(),
    ])

    // Same window as /stats. A capped .limit() made this total smaller than one tester.
    const app = openApp(c)
    const window30 = await loadAwardWindow(db, orgId, since30d, app)

    // The database counts each tier: reading the people stopped at 500. A failed read is an error, never "nobody".
    if (tierRes.error) return dbError(c, tierRes.error, tierRes)
    const tierCounts: Record<string, number> = {}
    const held = await Promise.all(((tierRes.data ?? []) as Array<{ id: string; slug: string }>).map(async (tier) => ({
      slug: tier.slug,
      ...(await db.from('end_user_points').select('end_user_id', { count: 'exact', head: true }).eq('organization_id', orgId).eq('current_tier_id', tier.id)),
    })))
    for (const { slug, count, error, status } of held) {
      // A head count has no body, so its error has no message: only the status says what failed.
      if (error) return dbError(c, error, { status })
      if (count) tierCounts[slug] = count
    }

    return c.json({
      ok: true,
      data: {
        // Testers and points of this app (null = the team); tiers and payouts are the team's.
        project_id: app,
        active_contributors_30d: window30.contributors,
        points_awarded_30d: window30.total,
        tier_distribution: tierCounts,
        pending_payout_liability_usd: (payoutLiabilityRes.data as Record<string, number> | null)?.sum ?? 0,
      },
    })
  })

  // ===========================================================
  // ADMIN: GET/PUT /v1/admin/rewards/rules
  // ===========================================================
  app.get('/v1/admin/rewards/rules', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    // Disabled rules are listed too: the console's Enabled checkbox is the only
    // way to turn a rule back on (presets skip actions that already exist).
    // Prefer explicit ?projectId query param, then X-Mushi-Project-Id header
    const projectId = c.req.query('projectId')
      ?? c.req.header('x-mushi-project-id')
      ?? c.req.header('X-Mushi-Project-Id')
      ?? null

    // The rows that count for this app; a team-wide one has no project_id.
    const { data, error } = await readRewardRules(getServiceClient(), orgId, projectId)
    if (error) return dbError(c, error)
    return c.json({ ok: true, data })
  })

  app.put('/v1/admin/rewards/rules', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }

    const parsed = rewardRulesBatchSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'INVALID_RULES', message: plainIssues('Check the rules:', parsed.error.issues), issues: parsed.error.issues } }, 422)
    }

    const db = getServiceClient()
    const rows = parsed.data.map((r) => ({ ...r, organization_id: orgId }))

    const notOwn = await refuseOtherTeamsApp(c, db, orgId, rows.map((r) => r.project_id))
    if (notOwn) return notOwn

    const { data, error } = await db
      .from('reward_rules')
      .upsert(rows, { onConflict: 'organization_id,project_id,action', ignoreDuplicates: false })
      .select('*')

    if (error) return dbError(c, error)

    for (const r of rows) invalidateRuleCache(r.project_id ?? undefined)

    return c.json({ ok: true, data: data ?? [] })
  })

  // ===========================================================
  // ADMIN: GET/PUT /v1/admin/rewards/tiers
  // ===========================================================
  app.get('/v1/admin/rewards/tiers', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const db = getServiceClient()
    const { data, error } = await db
      .from('reward_tiers')
      .select('*')
      .eq('organization_id', orgId)
      .order('display_order', { ascending: true })

    if (error) return dbError(c, error)
    return c.json({ ok: true, data: data ?? [] })
  })

  app.put('/v1/admin/rewards/tiers', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }

    const parsed = rewardTiersBatchSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'INVALID_TIERS', message: 'A tier has a value that is not allowed. See issues.', issues: parsed.error.issues } }, 422)
    }

    const db = getServiceClient()
    const rows = parsed.data.map((t) => ({ ...t, organization_id: orgId }))

    const { data, error } = await db
      .from('reward_tiers')
      .upsert(rows, { onConflict: 'organization_id,slug', ignoreDuplicates: false })
      .select('*')

    if (error) return dbError(c, error)
    return c.json({ ok: true, data: data ?? [] })
  })

  // ===========================================================
  // ADMIN: POST /v1/admin/rewards/presets/apply
  // One-click "enable rewards with recommended defaults" (Workstream D4).
  // Idempotent: only inserts rules/tiers that don't already exist, so it is
  // safe to re-run and never clobbers an operator's customisations. This is
  // the "preset, ready-to-go" path — ease of setup before customizability.
  // ===========================================================
  app.post('/v1/admin/rewards/presets/apply', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId
    const db = getServiceClient()

    // Recommended default rules (org-wide; project_id null). Matches the
    // dotted actions awarded by the ingest + triage pipeline.
    const defaultRules = [
      { action: 'report.submitted', base_points: 10, max_per_day: 20, max_per_user_lifetime: null, multiplier_eligible: true,  requires_jwt_verification: false, enabled: true, project_id: null },
      { action: 'report.triaged',   base_points: 50, max_per_day: null, max_per_user_lifetime: null, multiplier_eligible: false, requires_jwt_verification: false, enabled: true, project_id: null },
      { action: 'comment_posted',   base_points: 8,  max_per_day: 30, max_per_user_lifetime: null, multiplier_eligible: false, requires_jwt_verification: false, enabled: true, project_id: null },
    ]

    // Recommended default tiers. host_credit_payload is the opaque "grant this"
    // instruction the @mushi-mushi/node webhook handler interprets host-side.
    const defaultTiers = [
      { slug: 'explorer',    display_name: 'Explorer',    display_order: 0, points_threshold: 0,    perks: {},                          monetary_reward_usd: null, host_credit_payload: null,                                   enabled: true },
      { slug: 'contributor', display_name: 'Contributor', display_order: 1, points_threshold: 100,  perks: { badge: 'contributor' },    monetary_reward_usd: null, host_credit_payload: { kind: 'role', role: 'contributor' },   enabled: true },
      { slug: 'champion',    display_name: 'Champion',    display_order: 2, points_threshold: 500,  perks: { badge: 'champion' },       monetary_reward_usd: null, host_credit_payload: { kind: 'pro_coupon', months: 1 },       enabled: true },
      { slug: 'legend',      display_name: 'Legend',      display_order: 3, points_threshold: 2000, perks: { badge: 'legend' },         monetary_reward_usd: null, host_credit_payload: { kind: 'pro_annual' },                 enabled: true },
    ]

    // Idempotent insert: skip actions/slugs that already exist for this org.
    const [{ data: existingRules }, { data: existingTiers }] = await Promise.all([
      db.from('reward_rules').select('action').eq('organization_id', orgId),
      db.from('reward_tiers').select('slug').eq('organization_id', orgId),
    ])
    const haveActions = new Set((existingRules ?? []).map((r) => (r as { action: string }).action))
    const haveSlugs = new Set((existingTiers ?? []).map((t) => (t as { slug: string }).slug))

    const rulesToInsert = defaultRules.filter((r) => !haveActions.has(r.action)).map((r) => ({ ...r, organization_id: orgId }))
    const tiersToInsert = defaultTiers.filter((t) => !haveSlugs.has(t.slug)).map((t) => ({ ...t, organization_id: orgId }))

    let insertedRules = 0
    let insertedTiers = 0
    if (rulesToInsert.length > 0) {
      const { data, error } = await db.from('reward_rules').insert(rulesToInsert).select('id')
      if (error) return dbError(c, error)
      insertedRules = data?.length ?? 0
      invalidateRuleCache()
    }
    if (tiersToInsert.length > 0) {
      const { data, error } = await db.from('reward_tiers').insert(tiersToInsert).select('id')
      if (error) return dbError(c, error)
      insertedTiers = data?.length ?? 0
    }

    return c.json({
      ok: true,
      data: {
        insertedRules,
        insertedTiers,
        skippedRules: defaultRules.length - rulesToInsert.length,
        skippedTiers: defaultTiers.length - tiersToInsert.length,
      },
    })
  })

  // ===========================================================
  // SDK: GET /v1/sdk/hall-of-fame
  // The app's board of contributors, on the public SDK key: only people who
  // said yes to rewards and whom this project has seen. `email_hash` stays in
  // the answer for older SDKs and is always null.
  // ===========================================================
  app.get('/v1/sdk/hall-of-fame', apiKeyAuth, async (c) => {
    const projectId = c.get('projectId') as string | undefined
    if (!projectId) return c.json({ ok: false, error: { code: 'MISSING_PROJECT_ID', message: 'Say which project this is about.' } }, 400)

    const asked = parseInt(c.req.query('limit') ?? '10', 10)
    const limit = Number.isFinite(asked) ? Math.min(Math.max(asked, 1), HALL_OF_FAME_MAX) : 10
    const db = getServiceClient()
    const over = await overSdkReadBudget(c, db, projectId)
    if (over) return c.json({ ok: false, error: { code: over.code, message: over.message } }, over.status)

    // Resolve org from project
    const { data: project } = await db.from('projects').select('organization_id, name').eq('id', projectId).single()
    if (!project) return c.json({ ok: false, error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found.' } }, 404)

    const { data, error } = await db
      .from('end_user_points')
      .select(`
        end_user_id, points_30d, total_points,
        end_users!inner(display_name, opted_in_to_rewards, anti_fraud_flags),
        reward_tiers(slug, display_name)
      `)
      .eq('organization_id', project.organization_id)
      .eq('end_users.opted_in_to_rewards', true)
      .order('total_points', { ascending: false })
      .limit(HALL_OF_FAME_MAX)

    if (error) return dbError(c, error)

    type Person = { display_name: string | null; opted_in_to_rewards: boolean; anti_fraud_flags: string[] | null }
    const shown = (data ?? []).filter((r) => {
      const eu = r.end_users as unknown as Person
      return eu?.opted_in_to_rewards === true && !((eu.anti_fraud_flags?.length ?? 0) > 0)
    })
    const seen = await Promise.all(shown.map((r) => projectHasSeenEndUser(db, projectId, r.end_user_id as string)))
    const clean = shown
      .filter((_, i) => seen[i])
      .slice(0, limit)
      .map((r) => {
        const tier = r.reward_tiers as unknown as { slug: string; display_name: string } | null
        return {
          display_name: (r.end_users as unknown as Person).display_name ?? 'Anonymous',
          email_hash: null,
          tier_slug: tier?.slug ?? null,
          tier_name: tier?.display_name ?? null,
          points_30d: r.points_30d,
          total_points: r.total_points,
        }
      })

    return c.json({ ok: true, data: clean, meta: { project_name: project.name } })
  })

  // ===========================================================
  // ADMIN: GET /v1/admin/rewards/activity   (debug feed)
  // Returns the last 50 activity events for the org with basic
  // stats (total today, rejection rate, top actions) so operators
  // can debug point attribution without digging into individual
  // contributor drawers.
  // ===========================================================
  app.get('/v1/admin/rewards/activity', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const db = getServiceClient()
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
    const app = openApp(c)

    // Last 50 events with user display name. An unread feed is an error, never "nothing came in".
    const [recentRes, statsRows] = await Promise.all([
      db.from('end_user_activity')
        .select(`
          id,
          action,
          points_awarded,
          rejected_reason,
          metadata,
          created_at,
          project_id,
          end_users(external_user_id, display_name)
        `)
        .match(within(orgId, app))
        .order('created_at', { ascending: false })
        .limit(50),
      loadActivitySince(db, orgId, since24h, app).catch((err: unknown) => err as Error),
    ])
    if (recentRes.error) return dbError(c, recentRes.error, recentRes)
    if (statsRows instanceof Error) return dbError(c, statsRows)

    const totalToday = statsRows.length
    const rejectedToday = statsRows.filter((r) => r.rejected_reason).length
    const acceptedToday = totalToday - rejectedToday
    const pointsToday = statsRows.reduce((s, r) => s + (r.points_awarded ?? 0), 0)

    const actionCounts: Record<string, number> = {}
    for (const r of statsRows) {
      if (!r.rejected_reason) actionCounts[r.action] = (actionCounts[r.action] ?? 0) + 1
    }
    const topActions = Object.entries(actionCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([action, count]) => ({ action, count }))

    return c.json({
      ok: true,
      data: {
        project_id: app,
        events: recentRes.data ?? [],
        stats_24h: {
          total: totalToday,
          accepted: acceptedToday,
          rejected: rejectedToday,
          points_awarded: pointsToday,
          rejection_rate_pct: totalToday > 0 ? Math.round((rejectedToday / totalToday) * 100) : 0,
          top_actions: topActions,
        },
      },
    })
  })

  // ===========================================================
  // ADMIN: GET /v1/admin/rewards/leaderboard
  // ===========================================================
  app.get('/v1/admin/rewards/leaderboard', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const orgResolved = await resolveRewardsOrgId(c)
    if (!orgResolved.ok) return orgResolved.response
    const orgId = orgResolved.orgId

    const range = c.req.query('range') === 'all' ? 'all' : '30d'
    const limit = Math.min(parseInt(c.req.query('limit') ?? '50', 10), 200)
    const offset = Math.max(parseInt(c.req.query('offset') ?? '0', 10), 0)
    // Sanitised: `,` `(` `)` in raw input broke the PostgREST .or() filter (DB_ERROR).
    const search = leaderboardSearchTerm(c.req.query('search'))
    const tierSlug = c.req.query('tier') ?? ''
    const db = getServiceClient()

    const orderCol = range === '30d' ? 'points_30d' : 'total_points'
    const since30d = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000).toISOString()
    // The stored column is not a 30-day sum. Rank the default board by the
    // activity window so a tester cannot outscore the all-app total.
    // Stored points know no app, so only the 30-day board can be one app's.
    const app = range === '30d' ? openApp(c) : null
    const window30 = range === '30d' ? await loadAwardWindow(db, orgId, since30d, app) : null
    const ranked = [...(window30?.byUser.entries() ?? [])]
      .filter(([, pts]) => pts > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    if (window30 && !search && !tierSlug) {
      const page = ranked.slice(offset, offset + limit)
      const ids = page.map(([id]) => id)
      let rows: Array<Record<string, unknown>> = []
      if (ids.length > 0) {
        const { data, error } = await db
          .from('end_user_points')
          .select(LEADERBOARD_COLUMNS)
          .eq('organization_id', orgId)
          .in('end_user_id', ids)
        if (error) return dbError(c, error)
        const byId = new Map(
          ((data ?? []) as Array<{ end_user_id: string }>).map((row) => [row.end_user_id, row]),
        )
        rows = page.flatMap(([id, pts]) => {
          const row = byId.get(id)
          return row ? [{ ...row, points_30d: pts }] : []
        })
      }
      return c.json({
        ok: true,
        data: { data: rows, meta: { range, limit, offset, total: ranked.length, project_id: app } },
      })
    }

    const { data: tierRow } = tierSlug
      ? await db.from('reward_tiers').select('id').eq('organization_id', orgId).eq('slug', tierSlug).single()
      : { data: null }
    const matching = () => {
      let query = db.from('end_user_points').select(LEADERBOARD_COLUMNS, { count: 'exact' }).eq('organization_id', orgId)
      if (tierRow) query = query.eq('current_tier_id', tierRow.id)
      else if (tierSlug === 'none') query = query.is('current_tier_id', null)
      // Server-side search on display_name / external_user_id via ilike
      if (search) {
        query = query.or(`display_name.ilike.%${search}%,external_user_id.ilike.%${search}%`, { referencedTable: 'end_users' })
      }
      return query
    }

    if (app) {
      // Only who earned in the app: their ids, 100 a request because they travel in the URL.
      const parts: string[][] = []
      for (let i = 0; i < ranked.length; i += 100) parts.push(ranked.slice(i, i + 100).map(([id]) => id))
      const reads = await mapWithConcurrency(parts, 4, async (ids) => await matching().in('end_user_id', ids))
      const failed = reads.find((r) => r.error)
      if (failed?.error) return dbError(c, failed.error)
      const byId = new Map(reads.flatMap((r) => (r.data ?? []) as unknown as Array<{ end_user_id: string }>).map((row) => [row.end_user_id, row]))
      const rows = ranked.flatMap(([id, pts]) => (byId.has(id) ? [{ ...byId.get(id)!, points_30d: pts }] : []))
      return c.json({ ok: true, data: { data: rows.slice(offset, offset + limit), meta: { range, limit, offset, total: rows.length, project_id: app } } })
    }

    const { data, error, count } = await matching()
      .order(orderCol, { ascending: false })
      .range(offset, offset + limit - 1)

    if (error) return dbError(c, error)
    const rows = ((data ?? []) as Array<{ end_user_id: string; points_30d: number }>).map((row) =>
      window30 ? { ...row, points_30d: window30.byUser.get(row.end_user_id) ?? 0 } : row,
    )
    if (window30) rows.sort((a, b) => b.points_30d - a.points_30d || a.end_user_id.localeCompare(b.end_user_id))
    return c.json({
      ok: true,
      data: { data: rows, meta: { range, limit, offset, total: count ?? 0, project_id: null } },
    })
  })

  // ===========================================================
  // ADMIN: GET /v1/admin/rewards/contributors/:id
  // ===========================================================
  app.get('/v1/admin/rewards/contributors/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const endUserId = c.req.param('id')!
    const db = getServiceClient()

    const [euRes, ptsRes, actRes] = await Promise.all([
      db.from('end_users').select('*').eq('id', endUserId).eq('organization_id', orgId).single(),
      db.from('end_user_points').select('*, reward_tiers(*)').eq('end_user_id', endUserId).single(),
      db.from('end_user_activity')
        .select('action, points_awarded, rejected_reason, metadata, created_at')
        .eq('end_user_id', endUserId)
        .order('created_at', { ascending: false })
        .limit(100),
    ])

    if (!euRes.data) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)

    return c.json({
      ok: true,
      data: {
        profile: euRes.data,
        points: ptsRes.data,
        activity: actRes.data ?? [],
      },
    })
  })

  // ===========================================================
  // ADMIN: GET /v1/admin/rewards/webhooks
  // ===========================================================
  app.get('/v1/admin/rewards/webhooks', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const db = getServiceClient()
    const { data, error } = await db
      .from('reward_webhooks')
      .select('id, url, events, enabled, last_delivered_at, last_status, created_at')
      .eq('organization_id', orgId)

    if (error) return dbError(c, error)
    return c.json({ ok: true, data: data ?? [] })
  })

  // ===========================================================
  // ADMIN: POST /v1/admin/rewards/webhooks
  // ===========================================================
  app.post('/v1/admin/rewards/webhooks', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }
    const parsed = webhookCreateSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({
        ok: false,
        error: {
          code: 'INVALID_WEBHOOK',
          message: 'Check the webhook: the URL must start with https:// and a custom signing secret must be at least 16 characters.',
        },
      }, 422)
    }

    const db = getServiceClient()
    const webhookId = crypto.randomUUID()
    // Mint a secret if the caller didn't supply one. The raw value is returned
    // ONCE in the response and stored in Vault — never persisted in plaintext.
    const rawSecret = parsed.data.secret ?? mintWebhookSecret()
    const secretHash = await sha256Hex(rawSecret)

    // Vault-back the raw secret (Workstream D2). secret_hash is kept only for
    // display/equality; signing reads the raw value back via vault_get_secret.
    let vaultSecretId: string | null = null
    const { data: vaultId, error: vaultErr } = await db.rpc('vault_store_secret', {
      secret_name: `reward_webhook_${webhookId}`,
      secret_value: rawSecret,
    })
    if (vaultErr) {
      rlog.warn('vault_store_secret failed for reward webhook; signing will fall back to env var', {
        webhookId, error: errorForLog(vaultErr),
      })
    } else if (typeof vaultId === 'string') {
      vaultSecretId = vaultId
    }

    rlog.info('webhook_created', { webhookId, orgId, urlPrefix: parsed.data.url.slice(0, 32), vaulted: vaultSecretId != null })

    const { data, error } = await db
      .from('reward_webhooks')
      .insert({
        id: webhookId,
        organization_id: orgId,
        url: parsed.data.url,
        secret_hash: secretHash,
        vault_secret_id: vaultSecretId,
        events: parsed.data.events,
      })
      .select('id, url, events, enabled, created_at')
      .single()

    if (error) return dbError(c, error)
    return c.json({
      ok: true,
      data,
      meta: {
        // Shown once — paste into the host app's MUSHI_REWARDS_SECRET and use
        // createMushiRewardsHandler({ secret }) from @mushi-mushi/node.
        secret: rawSecret,
        secret_shown_once: true,
        vaulted: vaultSecretId != null,
        message: vaultSecretId != null
          ? 'Copy this secret now — it will not be shown again. Use it with createMushiRewardsHandler from @mushi-mushi/node.'
          : 'Vault write failed; also set MUSHI_REWARD_WEBHOOK_SECRET_' + webhookId.replace(/-/g, '').toUpperCase() + ' as a fallback.',
      },
    }, 201)
  })

  // ===========================================================
  // ADMIN: DELETE /v1/admin/rewards/webhooks/:id
  // ===========================================================
  app.delete('/v1/admin/rewards/webhooks/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const id = c.req.param('id')!
    const db = getServiceClient()

    const { error } = await db
      .from('reward_webhooks')
      .delete()
      .eq('id', id)
      .eq('organization_id', orgId)

    if (error) return dbError(c, error)
    return c.json({ ok: true, data: { deleted: true } })
  })

  // ===========================================================
  // ADMIN: POST /v1/admin/rewards/webhooks/test
  // ===========================================================
  app.post('/v1/admin/rewards/webhooks/test', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const db = getServiceClient()
    const deliveries = await dispatchRewardWebhook(db, orgId, {
      event: 'reward.tier_changed',
      end_user_id: 'test-user',
      tier_before: null,
      tier_after: { slug: 'contributor', display_name: 'Contributor', perks: {} },
      host_credit_payload: null,
      occurred_at: new Date().toISOString(),
    })

    // Report what each endpoint answered instead of a blanket "delivered":
    // a 500 or a timeout must read as a failure.
    const results = deliveries.map((d) => ({
      webhook_id: d.webhookId,
      url: d.url,
      status: d.status,
      ok: d.status >= 200 && d.status < 300,
      ...(d.skipped ? { skipped: d.skipped } : {}),
    }))
    const failed = results.filter((r) => !r.ok).length
    return c.json({
      ok: true,
      data: { attempted: results.length, delivered: results.length - failed, failed, results },
    })
  })

  // ===========================================================
  // P3 ADMIN: GET /v1/admin/rewards/quests
  // List quests for the org.
  // ===========================================================
  app.get('/v1/admin/rewards/quests', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const db = getServiceClient()
    const { data, error } = await db
      .from('reward_quests')
      .select('id, name, description, steps, completion_points, expires_after_days, enabled, repeatable, project_id, created_at')
      .eq('organization_id', orgId)
      .order('created_at', { ascending: false })

    if (error) return dbError(c, error)
    // `server_only_steps`: labels of steps that keep the quest from ever being completed.
    return c.json({ ok: true, data: (data ?? []).map((q) => ({ ...q, server_only_steps: serverOnlySteps(q.steps).map((s) => s.label) })) })
  })

  // ===========================================================
  // P3 ADMIN: POST /v1/admin/rewards/quests
  // Create or update a quest. New or changed steps have to be ones the app can send;
  // a quest saved before that check can still be renamed or switched off.
  // ===========================================================
  const questUpsertSchema = z.object({
    id: z.string().uuid().optional(),
    name: z.string().min(1).max(120),
    description: z.string().optional().nullable(),
    steps: boundedArray(z.object({
      action: z.string().min(1).max(64),
      label: z.string().min(1).max(120),
      metadata_match: z.record(z.unknown()).optional().nullable(),
    }), 20, { min: 1 }),
    completion_points: z.number().int().min(0).default(0),
    expires_after_days: z.number().int().positive().nullable().default(null),
    enabled: z.boolean().default(true),
    repeatable: z.boolean().default(false),
    project_id: z.string().uuid().nullable().default(null),
  })

  app.post('/v1/admin/rewards/quests', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }
    const parsed = questUpsertSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'INVALID_QUEST', message: plainIssues('Check the quest:', parsed.error.issues), issues: parsed.error.issues } }, 422)
    }

    const db = getServiceClient()
    const notOwn = await refuseOtherTeamsApp(c, db, orgId, [parsed.data.project_id])
    if (notOwn) return notOwn

    const questData = {
      organization_id: orgId,
      ...parsed.data,
    }

    const impossible = serverOnlySteps(parsed.data.steps)[0]
    const refuseStep = () => jsonError(
      c,
      'INVALID_QUEST',
      `The step “${impossible!.label}” uses ${impossible!.action}, which only Mushi Mushi records, so nobody could complete this quest. Use an action your app sends, such as screen_view_unique_per_day, or one of your own that it sends with recordActivity().`,
      422,
    )

    let result
    if (parsed.data.id) {
      // Update — verify ownership
      const { data: existing } = await db.from('reward_quests').select('id, steps').eq('id', parsed.data.id).eq('organization_id', orgId).single()
      if (!existing) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)
      if (impossible && stepsKey(existing.steps) !== stepsKey(parsed.data.steps)) return refuseStep()

      const { data, error } = await db.from('reward_quests').update({ ...questData, updated_at: new Date().toISOString() }).eq('id', parsed.data.id).select('*').single()
      if (error) return dbError(c, error)
      result = data
    } else {
      if (impossible) return refuseStep()
      const { data, error } = await db.from('reward_quests').insert(questData).select('*').single()
      if (error) return dbError(c, error)
      result = data
    }

    return c.json({ ok: true, data: result }, 201)
  })

  // ===========================================================
  // P3 ADMIN: DELETE /v1/admin/rewards/quests/:id
  // ===========================================================
  app.delete('/v1/admin/rewards/quests/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const id = c.req.param('id')!
    const db = getServiceClient()

    const { error } = await db.from('reward_quests').delete().eq('id', id).eq('organization_id', orgId)
    if (error) return dbError(c, error)
    return c.json({ ok: true, data: { deleted: true } })
  })

  // ===========================================================
  // P2 ADMIN: GET /v1/admin/rewards/payouts
  // Payout ledger for the org — admin liability dashboard.
  // ===========================================================
  app.get('/v1/admin/rewards/payouts', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const db = getServiceClient()
    const { data, error } = await db
      .from('reward_payouts')
      .select('id, amount_usd, currency, status, tier_slug, requested_at, paid_at, end_user_id, stripe_transfer_id, withheld_reason')
      .eq('organization_id', orgId)
      .order('requested_at', { ascending: false })
      .limit(100)

    if (error) return dbError(c, error)
    return c.json({ ok: true, data: data ?? [] })
  })

  // ===========================================================
  // P2 ADMIN: GET /v1/admin/rewards/identity-providers
  // List JWKS providers configured for this org's projects.
  // ===========================================================
  app.get('/v1/admin/rewards/identity-providers', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const db = getServiceClient()
    // Fetch projects for this org, then join host_auth_providers
    const { data: projects } = await db
      .from('projects')
      .select('id')
      .eq('organization_id', orgId)

    const projectIds = (projects ?? []).map((p: { id: string }) => p.id)
    if (projectIds.length === 0) return c.json({ ok: true, data: [] })

    const { data, error } = await db
      .from('host_auth_providers')
      .select('id, project_id, provider, jwks_url, audience, issuer, enabled, created_at, updated_at')
      .in('project_id', projectIds)
      .order('created_at', { ascending: true })

    if (error) return dbError(c, error)
    return c.json({ ok: true, data: data ?? [] })
  })

  // ===========================================================
  // P2 ADMIN: POST /v1/admin/rewards/identity-providers
  // Add a new JWKS provider for a project.
  // ===========================================================
  const identityProviderCreateSchema = z.object({
    project_id: z.string().uuid(),
    provider: z.enum(['apple', 'google', 'supabase', 'custom']),
    jwks_url: jwksUrlField,
    audience: z.string().max(256).optional().nullable(),
    issuer: z.string().max(256).optional().nullable(),
    enabled: z.boolean().default(true),
  })

  app.post('/v1/admin/rewards/identity-providers', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }
    const parsed = identityProviderCreateSchema.safeParse(raw)
    if (!parsed.success) {
      return c.json({ ok: false, error: { code: 'INVALID_PROVIDER', message: 'The provider has a value that is not allowed. See issues.', issues: parsed.error.issues } }, 422)
    }

    const db = getServiceClient()

    // Verify the project belongs to this org
    const { data: proj } = await db
      .from('projects')
      .select('id')
      .eq('id', parsed.data.project_id)
      .eq('organization_id', orgId)
      .single()

    if (!proj) return c.json({ ok: false, error: { code: 'PROJECT_NOT_FOUND', message: 'Project not found.' } }, 404)

    const { data, error } = await db
      .from('host_auth_providers')
      .upsert({
        project_id: parsed.data.project_id,
        provider: parsed.data.provider,
        jwks_url: parsed.data.jwks_url,
        audience: parsed.data.audience ?? null,
        issuer: parsed.data.issuer ?? null,
        enabled: parsed.data.enabled,
      }, { onConflict: 'project_id,provider' })
      .select('id, project_id, provider, jwks_url, audience, issuer, enabled, created_at, updated_at')
      .single()

    if (error) return dbError(c, error)
    return c.json({ ok: true, data }, 201)
  })

  // ===========================================================
  // P2 ADMIN: PATCH /v1/admin/rewards/identity-providers/:id
  // Toggle enabled or update fields.
  // ===========================================================
  app.patch('/v1/admin/rewards/identity-providers/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const id = c.req.param('id')!
    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }

    const patchSchema = z.object({
      jwks_url: jwksUrlField.optional(),
      audience: z.string().max(256).nullable().optional(),
      issuer: z.string().max(256).nullable().optional(),
      enabled: z.boolean().optional(),
    })
    const parsed = patchSchema.safeParse(raw)
    if (!parsed.success) return c.json({ ok: false, error: { code: 'INVALID_PATCH', message: 'A field is not known or has a value that is not allowed.' } }, 422)

    const db = getServiceClient()

    // Verify ownership via projects join
    const { data: existing } = await db
      .from('host_auth_providers')
      .select('id, project_id')
      .eq('id', id)
      .single()

    if (!existing) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)

    const { data: proj } = await db
      .from('projects')
      .select('id')
      .eq('id', existing.project_id)
      .eq('organization_id', orgId)
      .single()

    if (!proj) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403)

    const { data, error } = await db
      .from('host_auth_providers')
      .update({ ...parsed.data, updated_at: new Date().toISOString() })
      .eq('id', id)
      .select('id, project_id, provider, jwks_url, audience, issuer, enabled, created_at, updated_at')
      .single()

    if (error) return dbError(c, error)
    return c.json({ ok: true, data })
  })

  // ===========================================================
  // P3 MCP: POST /v1/admin/rewards/bonus-points
  // Award ad-hoc bonus points to a contributor (MCP write surface).
  // ===========================================================
  app.post('/v1/admin/rewards/bonus-points', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const orgResolved = await requireRewardsWriter(c, (c.get('userId') as string | undefined) ?? '')
    if (!orgResolved.ok) return orgResolved.response
    const orgId = orgResolved.orgId

    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }
    const schema = z.object({
      // Accept either the internal UUID or the external string ID
      end_user_id: z.string().uuid().optional(),
      external_user_id: z.string().min(1).optional(),
      points: z.number().int().min(1).max(BONUS_POINTS_MAX_PER_CALL),
      reason: z.string().max(200),
    }).refine((d) => d.end_user_id || d.external_user_id, {
      message: 'Provide either end_user_id or external_user_id',
    })
    const parsed = schema.safeParse(raw)
    if (!parsed.success) return c.json({ ok: false, error: { code: 'INVALID_BODY', message: 'The request body is missing something or has a value that is not allowed.' } }, 422)

    const db = getServiceClient()
    // end_users are scoped to the organization and have no project_id column.
    const people = db.from('end_users').select(`id, ${REWARDS_CONSENT_COLUMNS}`).eq('organization_id', orgId)
    const { data } = await (parsed.data.end_user_id
      ? people.eq('id', parsed.data.end_user_id)
      : people.eq('external_user_id', parsed.data.external_user_id!)).single()
    const endUser = data as (RewardsConsentRow & { id: string }) | null
    if (!endUser) return c.json({ ok: false, error: { code: 'USER_NOT_FOUND', message: 'This person is not known here.' } }, 404)
    if (rewardsAnswer(endUser) === 'no') {
      return c.json({ ok: false, error: { code: 'REWARDS_DECLINED', message: 'This person said no to rewards, so they get no points.' } }, 409)
    }

    // The open app, when it is this team's: else its board and feed never show the bonus and it is given twice.
    const app = openApp(c)
    const own = app ? await db.from('projects').select('id').eq('id', app).eq('organization_id', orgId).maybeSingle() : null
    if (own?.error) return dbError(c, own.error)

    // bonus_manual bypasses DB rules — insert directly with the caller-supplied points
    const activityInsert = await db.from('end_user_activity').insert({
      end_user_id: endUser.id,
      organization_id: orgId,
      project_id: own?.data ? app : null,
      action: 'bonus_manual',
      metadata: { reason: parsed.data.reason, awarded_via: 'admin_console' },
      points_awarded: parsed.data.points,
    })
    if (activityInsert.error) return dbError(c, activityInsert.error)

    // The insert's trigger (private.apply_activity_points) adds the points to
    // end_user_points in the same statement, atomically. Until 2026-12-14 this
    // route then read the total and wrote it back plus the points again:
    // every bonus counted twice, and two awards at once could lose one.
    const { data: pts, error: ptsErr } = await db.from('end_user_points').select('total_points').eq('end_user_id', endUser.id).maybeSingle()
    if (ptsErr) rlog.warn('bonus_total_read_failed', { endUserId: endUser.id, err: errorForLog(ptsErr) })
    const newTotal = pts?.total_points ?? null

    return c.json({ ok: true, data: { end_user_id: endUser.id, points_awarded: parsed.data.points, new_total: newTotal } })
  })

  // ===========================================================
  // P3 MCP: POST /v1/admin/rewards/set-tier
  // Manually override a contributor's tier (MCP write surface).
  // ===========================================================
  app.post('/v1/admin/rewards/set-tier', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const orgResolved = await requireRewardsWriter(c, (c.get('userId') as string | undefined) ?? '')
    if (!orgResolved.ok) return orgResolved.response
    const orgId = orgResolved.orgId

    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }
    const schema = z.object({
      end_user_id: z.string().uuid().optional(),
      external_user_id: z.string().min(1).optional(),
      tier_slug: z.string().min(1),
      reason: z.string().max(200).optional(),
    }).refine((d) => d.end_user_id || d.external_user_id, {
      message: 'Provide either end_user_id or external_user_id',
    })
    const parsed = schema.safeParse(raw)
    if (!parsed.success) return c.json({ ok: false, error: { code: 'INVALID_BODY', message: 'The request body is missing something or has a value that is not allowed.' } }, 422)

    const db = getServiceClient()
    let endUserId: string | null = null

    if (parsed.data.end_user_id) {
      const { data } = await db.from('end_users').select('id').eq('id', parsed.data.end_user_id).eq('organization_id', orgId).single()
      endUserId = data?.id ?? null
    } else {
      const { data } = await db.from('end_users').select('id').eq('organization_id', orgId).eq('external_user_id', parsed.data.external_user_id!).single()
      endUserId = data?.id ?? null
    }
    if (!endUserId) return c.json({ ok: false, error: { code: 'USER_NOT_FOUND', message: 'This person is not known here.' } }, 404)

    const { data: tier } = await db
      .from('reward_tiers')
      .select('id, slug, display_name')
      .eq('organization_id', orgId)
      .eq('slug', parsed.data.tier_slug)
      .single()
    if (!tier) return c.json({ ok: false, error: { code: 'TIER_NOT_FOUND', message: 'Tier not found.' } }, 404)

    const { error } = await db
      .from('end_user_points')
      .update({ current_tier_id: tier.id, last_evaluated_at: new Date().toISOString() })
      .eq('end_user_id', endUserId)
    if (error) return dbError(c, error)

    // Audit log the manual override in end_user_activity
    await db.from('end_user_activity').insert({
      end_user_id: endUserId,
      organization_id: orgId,
      action: 'tier_override_manual',
      metadata: { tier_slug: parsed.data.tier_slug, reason: parsed.data.reason ?? null, awarded_via: 'admin_console' },
      points_awarded: 0,
    })

    return c.json({ ok: true, data: { end_user_id: endUserId, tier: { id: tier.id, slug: tier.slug, display_name: tier.display_name } } })
  })

  // ===========================================================
  // P3 ADMIN: GET /v1/admin/rewards/retention-impact
  // Retention analytics: did Champion+ users retain longer?
  // ===========================================================
  app.get('/v1/admin/rewards/retention-impact', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const db = getServiceClient()

    // Find the "Champion" tier threshold (highest enabled tier)
    const { data: tiers } = await db
      .from('reward_tiers')
      .select('id, slug, display_name, points_threshold')
      .eq('organization_id', orgId)
      .eq('enabled', true)
      .order('points_threshold', { ascending: false })

    const topTier = tiers?.[0]

    if (!topTier) return c.json({ ok: true, data: { cohorts: [], message: 'No tiers configured' } })

    // Cohort A: users who ever reached the top tier
    const { data: topTierUsers } = await db
      .from('end_user_points')
      .select('end_user_id, total_points')
      .eq('organization_id', orgId)
      .gte('total_points', topTier.points_threshold)
      .limit(500)

    const topUserIds = (topTierUsers ?? []).map((u) => u.end_user_id)

    // Last-seen spread for top-tier users vs rest
    const { data: topTierLastSeen } = topUserIds.length > 0
      ? await db
          .from('end_users')
          .select('id, first_seen_at, last_seen_at')
          .in('id', topUserIds)
      : { data: [] }

    const { data: allUsers, error: usersError } = await readRows('end_users', (count) => db
      .from('end_users')
      .select('id, first_seen_at, last_seen_at', { count })
      .eq('organization_id', orgId))
    if (usersError) return dbError(c, usersError)

    const daysBetween = (a: string, b: string) =>
      Math.max(0, (new Date(b).getTime() - new Date(a).getTime()) / 86400000)

    const median = (arr: number[]) => {
      if (!arr.length) return 0
      const sorted = [...arr].sort((a, b) => a - b)
      const mid = Math.floor(sorted.length / 2)
      return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
    }

    const topRetention = (topTierLastSeen ?? [])
      .map((u) => daysBetween(u.first_seen_at ?? u.last_seen_at, u.last_seen_at ?? u.first_seen_at))
    const topIds = new Set(topUserIds)
    const restRetention = (allUsers ?? [])
      .filter((u) => !topIds.has(u.id))
      .map((u) => daysBetween(u.first_seen_at ?? u.last_seen_at, u.last_seen_at ?? u.first_seen_at))

    return c.json({
      ok: true,
      data: {
        top_tier: { slug: topTier.slug, display_name: topTier.display_name, count: topUserIds.length, median_retention_days: Math.round(median(topRetention)) },
        all_others: { count: restRetention.length, median_retention_days: Math.round(median(restRetention)) },
        lift_pct: restRetention.length > 0 && median(restRetention) > 0
          ? Math.round(((median(topRetention) - median(restRetention)) / median(restRetention)) * 100)
          : null,
      },
    })
  })

  // ===========================================================
  // P3 ADMIN: POST /v1/admin/rewards/simulate
  // Sandbox: simulate tier transition for a hypothetical activity log.
  // ===========================================================
  app.post('/v1/admin/rewards/simulate', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }
    const schema = z.object({
      events: boundedArray(z.object({
        action: z.string(),
        count: z.number().int().min(1).max(10000).default(1),
      }), 200, { min: 1 }),
    })
    const parsed = schema.safeParse(raw)
    if (!parsed.success) return c.json({ ok: false, error: { code: 'INVALID_BODY', message: 'The request body is missing something or has a value that is not allowed.' } }, 422)

    const db = getServiceClient()
    // The same rules an award in this app reads.
    const { data: rules, error: rulesErr } = await readRewardRules<{ action: string; base_points: number; max_per_day: number | null; enabled: boolean }>(
      db, orgId, c.req.header('x-mushi-project-id') ?? null, 'action, base_points, max_per_day, enabled')
    if (rulesErr) return dbError(c, rulesErr)

    const { data: tiers } = await db
      .from('reward_tiers')
      .select('id, slug, display_name, points_threshold, host_credit_payload')
      .eq('organization_id', orgId)
      .eq('enabled', true)
      .order('points_threshold', { ascending: true })

    const ruleMap = new Map(rules.map((r) => [r.action, r.enabled ? r : { ...r, base_points: 0 }]))

    let totalPoints = 0
    const breakdown: Array<{ action: string; count: number; per_event: number; subtotal: number; capped: boolean; unknown: boolean }> = []

    for (const event of parsed.data.events) {
      const rule = ruleMap.get(event.action)
      if (!rule) {
        breakdown.push({ action: event.action, count: event.count, per_event: 0, subtotal: 0, capped: false, unknown: true })
        continue
      }
      const effectiveCount = rule.max_per_day != null ? Math.min(event.count, rule.max_per_day) : event.count
      const capped = effectiveCount < event.count
      const subtotal = effectiveCount * rule.base_points
      totalPoints += subtotal
      breakdown.push({ action: event.action, count: event.count, per_event: rule.base_points, subtotal, capped, unknown: false })
    }

    const reachedTier = (tiers ?? []).filter((t) => t.points_threshold <= totalPoints).at(-1)

    return c.json({
      ok: true,
      data: {
        total_points: totalPoints,
        breakdown,
        reached_tier: reachedTier ?? null,
        next_tier: (tiers ?? []).find((t) => t.points_threshold > totalPoints) ?? null,
      },
    })
  })

  // ===========================================================
  // P3 ADMIN: GET /v1/admin/rewards/disputes
  // List open disputes for the org.
  // ===========================================================
  app.get('/v1/admin/rewards/disputes', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsOrg(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const db = getServiceClient()
    const { data, error } = await db
      .from('reward_disputes')
      .select('id, end_user_id, payout_id, activity_id, reason, status, resolution_notes, opened_at, resolved_at, end_users(external_user_id, display_name)')
      .eq('organization_id', orgId)
      .order('opened_at', { ascending: false })
      .limit(100)

    if (error) return dbError(c, error)
    return c.json({ ok: true, data: data ?? [] })
  })

  // ===========================================================
  // P3 ADMIN: POST /v1/admin/rewards/disputes/:id/resolve
  // Approve or deny a dispute.
  // ===========================================================
  app.post('/v1/admin/rewards/disputes/:id/resolve', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const id = c.req.param('id')!
    let raw: unknown
    try { raw = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'INVALID_JSON', message: 'The request body was not valid JSON.' } }, 400)
    }

    const resolveSchema = z.object({
      decision: z.enum(['approved', 'denied']),
      notes: z.string().max(1000).optional(),
    })
    const parsed = resolveSchema.safeParse(raw)
    if (!parsed.success) return c.json({ ok: false, error: { code: 'INVALID_BODY', message: 'The request body is missing something or has a value that is not allowed.' } }, 422)

    const db = getServiceClient()

    // Verify ownership
    const { data: existing } = await db.from('reward_disputes').select('id, status, payout_id').eq('id', id).eq('organization_id', orgId).single()
    if (!existing) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)
    if (existing.status !== 'open' && existing.status !== 'under_review') {
      return c.json({ ok: false, error: { code: 'ALREADY_RESOLVED', message: 'This dispute is already resolved.' } }, 409)
    }

    const { data, error } = await db
      .from('reward_disputes')
      .update({
        status: parsed.data.decision,
        resolution_notes: parsed.data.notes ?? null,
        resolved_at: new Date().toISOString(),
      })
      .eq('id', id)
      .select('id, status, resolution_notes')
      .single()

    if (error) return dbError(c, error)

    // If denied and a payout was linked, cancel it
    if (parsed.data.decision === 'denied' && existing.payout_id) {
      await db.from('reward_payouts')
        .update({ status: 'cancelled', withheld_reason: `dispute_denied:${id}`, updated_at: new Date().toISOString() })
        .eq('id', existing.payout_id)
        .eq('status', 'pending')
    }

    return c.json({ ok: true, data })
  })

  // ===========================================================
  // P2 ADMIN: DELETE /v1/admin/rewards/identity-providers/:id
  // ===========================================================
  app.delete('/v1/admin/rewards/identity-providers/:id', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const orgGate = await requireRewardsWriter(c, userId)
    if (!orgGate.ok) return orgGate.response
    const orgId = orgGate.orgId

    const id = c.req.param('id')!
    const db = getServiceClient()

    // Verify ownership
    const { data: existing } = await db
      .from('host_auth_providers')
      .select('id, project_id')
      .eq('id', id)
      .single()

    if (!existing) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not found, or not yours to see.' } }, 404)

    const { data: proj } = await db
      .from('projects')
      .select('id')
      .eq('id', existing.project_id)
      .eq('organization_id', orgId)
      .single()

    if (!proj) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'You do not have access to this.' } }, 403)

    const { error } = await db
      .from('host_auth_providers')
      .delete()
      .eq('id', id)

    if (error) return dbError(c, error)
    return c.json({ ok: true, data: { deleted: true } })
  })
}
