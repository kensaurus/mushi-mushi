/**
 * FILE: _shared/tester-marketplace-helpers.ts
 * PURPOSE: Shared auth, bounty lookup, and redemption catalog for Mushi Bounties.
 */

import type { getServiceClient } from './db.ts'
import { accessibleProjectIds } from './project-access.ts'
import { checkSanctions } from './sanctions.ts'

export const KYC_THRESHOLD_USD = 400
export const KYC_ANNUAL_CAP_USD = 599

/**
 * Answers for a gift card over the yearly cap or past the identity-check
 * threshold. The same limits are enforced again in the database, under the
 * tester's lock (migration 20261216230000); a test keeps the numbers equal.
 */
export const GIFT_CARD_LIMIT_ANSWERS = {
  annual_cap_exceeded: `Gift card redemptions are capped at $${KYC_ANNUAL_CAP_USD} per calendar year.`,
  kyc_required: 'Identity verification required before additional gift card redemptions.',
} as const

export const DEFAULT_BOUNTY_POINTS: Record<string, number> = {
  bug_critical: 2500,
  bug_high: 1000,
  bug_medium: 500,
  bug_low: 100,
  enhancement: 50,
}

/** The most one report pays. award_tester_points refuses more, and 10,000 a month per app and per tester. */
export const BOUNTY_REPORT_MAX_POINTS = 2500

export const BOUNTY_ACTION_KEYS = Object.keys(DEFAULT_BOUNTY_POINTS)

export type RedemptionCatalogEntry = {
  kind: 'mushi_pro_credit' | 'gift_card' | 'app_slot' | 'api_quota'
  points_spent: number
  face_value_usd?: number
  sku?: string
  label: string
  description: string
  category: 'pro' | 'giftcard'
  icon: string
  premiumMultiplier?: number
}

/** Server-authoritative redemption catalog — client may only pass catalogItemId. */
export const REDEMPTION_CATALOG: Record<string, RedemptionCatalogEntry> = {
  'pro-1000': {
    kind: 'mushi_pro_credit',
    points_spent: 1000,
    label: 'Mushi Mushi Pro credit — $13',
    description: 'Apply 1,000 mushi-points toward your Mushi Mushi Pro subscription (1.3× premium).',
    category: 'pro',
    icon: '🚀',
    premiumMultiplier: 1.3,
  },
  'gc-amazon-10': {
    kind: 'gift_card',
    points_spent: 1000,
    face_value_usd: 10,
    sku: 'amazon_10',
    label: 'Amazon gift card — $10',
    description: '$10 Amazon.com gift card. Taxable at fair market value.',
    category: 'giftcard',
    icon: '🛍️',
  },
  'gc-starbucks-10': {
    kind: 'gift_card',
    points_spent: 1000,
    face_value_usd: 10,
    sku: 'starbucks_10',
    label: 'Starbucks gift card — $10',
    description: '$10 Starbucks eGift card.',
    category: 'giftcard',
    icon: '☕',
  },
  'gc-appstore-10': {
    kind: 'gift_card',
    points_spent: 1000,
    face_value_usd: 10,
    sku: 'appstore_10',
    label: 'App Store gift card — $10',
    description: '$10 Apple App Store & iTunes gift card.',
    category: 'giftcard',
    icon: '🍎',
  },
}

export function resolveCatalogItem(catalogItemId: string): RedemptionCatalogEntry | null {
  return REDEMPTION_CATALOG[catalogItemId] ?? null
}

export type RedeemRequestBody = {
  catalogItemId?: string
  clientEventId?: string
  kind?: string
  points_spent?: number
  face_value_usd?: number
  sku?: string
}

export type RedeemRequestValidation =
  | { ok: true; catalogItemId: string; clientEventId: string; entry: RedemptionCatalogEntry }
  | { ok: false; code: string; message: string; status: number }

/** Pure gate for POST /v1/tester/wallet/redeem — rejects client-supplied economics. */
export function validateRedeemRequestBody(body: RedeemRequestBody): RedeemRequestValidation {
  if (
    body.kind !== undefined ||
    body.points_spent !== undefined ||
    body.face_value_usd !== undefined ||
    body.sku !== undefined
  ) {
    return {
      ok: false,
      code: 'invalid_request',
      message: 'Use catalogItemId only — point and dollar values are server-defined.',
      status: 400,
    }
  }

  const catalogItemId = body.catalogItemId
  const clientEventId = body.clientEventId
  if (!catalogItemId || !clientEventId) {
    return {
      ok: false,
      code: 'missing_params',
      message: 'catalogItemId and clientEventId are required.',
      status: 400,
    }
  }

  const entry = resolveCatalogItem(catalogItemId)
  if (!entry) {
    return {
      ok: false,
      code: 'invalid_catalog_item',
      message: 'Unknown catalog item',
      status: 400,
    }
  }

  return { ok: true, catalogItemId, clientEventId, entry }
}

export function severityToBountyAction(
  severity: string | null | undefined,
  submissionType: string | null | undefined,
): string {
  if (submissionType === 'enhancement') return 'enhancement'
  const s = (severity ?? 'medium').toLowerCase()
  if (s === 'critical') return 'bug_critical'
  if (s === 'high') return 'bug_high'
  if (s === 'low') return 'bug_low'
  return 'bug_medium'
}

export async function lookupBountyPoints(
  supabase: ReturnType<typeof getServiceClient>,
  appId: string,
  action: string,
): Promise<{ points: number; dailyCap: number | null; lifetimeCap: number | null }> {
  const { data: row } = await supabase
    .from('published_app_bounties')
    .select('points_per_event, daily_cap, lifetime_cap_per_tester, enabled')
    .eq('app_id', appId)
    .eq('action', action)
    .maybeSingle()

  if (row && row.enabled === false) {
    return { points: 0, dailyCap: row.daily_cap, lifetimeCap: row.lifetime_cap_per_tester }
  }

  const points = row?.points_per_event ?? DEFAULT_BOUNTY_POINTS[action] ?? 50
  return {
    points,
    dailyCap: row?.daily_cap ?? null,
    lifetimeCap: row?.lifetime_cap_per_tester ?? null,
  }
}

export async function requireSubmissionProjectAccess(
  supabase: ReturnType<typeof getServiceClient>,
  userId: string,
  submissionId: string,
): Promise<
  | { ok: true; projectId: string; appId: string }
  | { ok: false; status: 403 | 404; error: string }
> {
  const { data: sub } = await supabase
    .from('tester_submissions')
    .select('id, app_id')
    .eq('id', submissionId)
    .maybeSingle()

  if (!sub) return { ok: false, status: 404, error: 'submission_not_found' }

  const { data: app } = await supabase
    .from('published_apps')
    .select('project_id')
    .eq('id', sub.app_id)
    .maybeSingle()

  if (!app?.project_id) return { ok: false, status: 404, error: 'app_not_found' }

  const allowed = await accessibleProjectIds(supabase, userId)
  if (!allowed.includes(app.project_id)) {
    return { ok: false, status: 403, error: 'forbidden' }
  }

  return { ok: true, projectId: app.project_id, appId: sub.app_id }
}

/**
 * True when the reviewer is the tester, or the tester is on the app's team
 * (its owner, or a member of its project or organization). Points are for
 * people outside the team. A read that fails or finds nothing counts as true.
 */
export async function reviewerSharesTeamWithTester(
  supabase: ReturnType<typeof getServiceClient>,
  reviewerId: string,
  testerId: string,
  appId: string,
): Promise<boolean> {
  const [{ data: tester }, { data: app }] = await Promise.all([
    supabase.from('mushi_testers').select('auth_user_id').eq('id', testerId).maybeSingle(),
    supabase.from('published_apps').select('organization_id, project_id, owner_user_id').eq('id', appId).maybeSingle(),
  ])
  const testerUser = tester?.auth_user_id as string | undefined
  if (!testerUser || !app || testerUser === reviewerId || testerUser === app.owner_user_id) return true
  const [project, orgMember, projectMember] = await Promise.all([
    supabase.from('projects').select('owner_id').eq('id', app.project_id).maybeSingle(),
    supabase.from('organization_members').select('user_id').eq('organization_id', app.organization_id).eq('user_id', testerUser).maybeSingle(),
    supabase.from('project_members').select('user_id').eq('project_id', app.project_id).eq('user_id', testerUser).maybeSingle(),
  ])
  if (project.error || orgMember.error || projectMember.error || !project.data) return true
  return project.data.owner_id === testerUser || Boolean(orgMember.data) || Boolean(projectMember.data)
}

/** Whether points can be spent now. award_tester_points reads the same row and refuses otherwise. */
export async function redemptionsOpen(supabase: ReturnType<typeof getServiceClient>): Promise<boolean> {
  const { data } = await supabase.from('mushi_runtime_config').select('value').eq('key', 'bounty_redemptions').maybeSingle()
  return data?.value === 'on'
}

export const REDEMPTIONS_CLOSED_MESSAGE = 'Redeeming points is not open yet. Your points stay in your wallet.'

export type AwardPointsResult = {
  ok: boolean
  idempotentSkip?: boolean
  error?: string
  balanceAfter?: number
}

export async function awardPointsChecked(
  supabase: ReturnType<typeof getServiceClient>,
  params: {
    testerId: string
    deltaPoints: number
    reason: string
    idempotencyKey: string
    submissionId?: string
    appId?: string
  },
): Promise<AwardPointsResult> {
  const { data, error } = await supabase.rpc('award_tester_points', {
    p_tester_id: params.testerId,
    p_delta_points: params.deltaPoints,
    p_reason: params.reason,
    p_submission_id: params.submissionId ?? null,
    p_app_id: params.appId ?? null,
    p_idempotency_key: params.idempotencyKey,
  })

  if (error) {
    return { ok: false, error: error.message }
  }

  const result = data as {
    error?: string
    balance_after?: number
    idempotent_skip?: boolean
  } | null

  if (result?.error) {
    return { ok: false, error: result.error }
  }

  return {
    ok: true,
    idempotentSkip: result?.idempotent_skip === true,
    balanceAfter: result?.balance_after,
  }
}

export async function resolveBudgetProjectId(
  supabase: ReturnType<typeof getServiceClient>,
  testerId: string,
): Promise<string | null> {
  const { data: ledger } = await supabase
    .from('tester_credit_ledger')
    .select('app_id')
    .eq('tester_id', testerId)
    .not('app_id', 'is', null)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()

  if (ledger?.app_id) {
    const { data: app } = await supabase
      .from('published_apps')
      .select('project_id')
      .eq('id', ledger.app_id)
      .maybeSingle()
    if (app?.project_id) return app.project_id
  }

  const { data: sub } = await supabase
    .from('tester_app_subscriptions')
    .select('app_id')
    .eq('tester_id', testerId)
    .eq('status', 'active')
    .limit(1)
    .maybeSingle()

  if (!sub?.app_id) return null

  const { data: app } = await supabase
    .from('published_apps')
    .select('project_id')
    .eq('id', sub.app_id)
    .maybeSingle()

  return app?.project_id ?? null
}

export async function checkGiftCardKycAndCap(
  supabase: ReturnType<typeof getServiceClient>,
  testerId: string,
  faceValueUsd: number,
): Promise<{ ok: true } | { ok: false; code: string; message: string; status: number }> {
  const { data: ytdData } = await supabase
    .from('tester_redemptions')
    .select('face_value_usd')
    .eq('tester_id', testerId)
    .eq('kind', 'gift_card')
    .in('status', ['complete', 'processing', 'pending'])
    .gte('requested_at', `${new Date().getFullYear()}-01-01`)

  const ytd = (ytdData ?? []).reduce((acc, r) => acc + (r.face_value_usd ?? 0), 0)

  if (ytd + faceValueUsd > KYC_ANNUAL_CAP_USD) {
    return {
      ok: false,
      code: 'annual_cap_exceeded',
      message: GIFT_CARD_LIMIT_ANSWERS.annual_cap_exceeded,
      status: 402,
    }
  }

  if (ytd + faceValueUsd >= KYC_THRESHOLD_USD) {
    const { data: kyc } = await supabase
      .from('tester_kyc')
      .select('withholding_status')
      .eq('tester_id', testerId)
      .maybeSingle()

    if (!kyc || kyc.withholding_status !== 'cleared') {
      return {
        ok: false,
        code: 'kyc_required',
        message: GIFT_CARD_LIMIT_ANSWERS.kyc_required,
        status: 402,
      }
    }
  }

  return { ok: true }
}

export function checkPayoutSanctions(
  countryCode: string | null,
): { ok: true } | { ok: false; code: string; message: string } {
  const sanctions = checkSanctions(countryCode)
  if (sanctions.blocked) {
    return {
      ok: false,
      code: 'region_not_supported',
      message: sanctions.reason ?? 'Region not supported for payouts.',
    }
  }
  return { ok: true }
}

export async function checkDailyBountyCap(
  supabase: ReturnType<typeof getServiceClient>,
  testerId: string,
  appId: string,
  action: string,
  dailyCap: number | null,
): Promise<boolean> {
  if (!dailyCap || dailyCap <= 0) return true

  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const { count } = await supabase
    .from('tester_submissions')
    .select('id', { count: 'exact', head: true })
    .eq('tester_id', testerId)
    .eq('app_id', appId)
    .eq('status', 'accepted')
    .gte('reviewed_at', since)

  return (count ?? 0) < dailyCap
}

/** Wallet + catalog API shape for TesterWalletPage. */
export function buildWalletCatalogItems(
  kycStatus: string,
  etaHours: number | null,
  open: boolean,
): Array<{
  id: string
  name: string
  description: string
  pointsCost: number
  valueUsd: number
  category: 'pro' | 'giftcard'
  icon: string
  isAvailable: boolean
  unavailableReason?: string
  etaHours: number | null
  conversionPreview: string
}> {
  return Object.entries(REDEMPTION_CATALOG).map(([id, entry]) => {
    const isGift = entry.kind === 'gift_card'
    const valueUsd = isGift
      ? (entry.face_value_usd ?? 10)
      : Math.round(entry.points_spent * (entry.premiumMultiplier ?? 1) / 100 * 100) / 100 * 13 / 1000 * 1000
    const proValue = entry.kind === 'mushi_pro_credit' ? 13 : (entry.face_value_usd ?? 10)
    const multiplier = entry.premiumMultiplier ?? 1
    const preview = entry.kind === 'mushi_pro_credit'
      ? `${entry.points_spent.toLocaleString()} pts × ${multiplier}× = $13.00 Mushi Mushi Pro credit · arrives within 60s`
      : `${entry.points_spent.toLocaleString()} pts × 1.0× = $${entry.face_value_usd} ${entry.label.split('—')[0]?.trim() ?? 'gift card'} · email arrives within ${etaHours ?? 24}h`

    return {
      id,
      name: entry.label,
      description: entry.description,
      pointsCost: entry.points_spent,
      valueUsd: proValue,
      category: entry.category,
      icon: entry.icon,
      isAvailable: open && !(isGift && kycStatus === 'rejected'),
      unavailableReason: !open ? REDEMPTIONS_CLOSED_MESSAGE : isGift && kycStatus === 'rejected' ? 'KYC rejected' : undefined,
      etaHours: isGift ? etaHours : null,
      conversionPreview: preview,
    }
  })
}

export type RedemptionRow = { id: string; [column: string]: unknown }

export type CommitRedemptionResult =
  | { ok: true; redemption: RedemptionRow; replay: boolean }
  | { ok: false; status: number; code: string; message: string }

/**
 * The database's own gift-card limit check (trigger from migration
 * 20261216230000, on a release of a withheld one too since 20261216233500)
 * raises these messages under the tester's lock, so two redemptions at once
 * cannot both pass the annual cap or the identity threshold. They map to the
 * same answers as checkGiftCardKycAndCap.
 */
const DB_GIFT_CARD_LIMITS: Record<string, keyof typeof GIFT_CARD_LIMIT_ANSWERS> = {
  gift_card_annual_cap_exceeded: 'annual_cap_exceeded',
  gift_card_kyc_required: 'kyc_required',
}

/** Which gift-card limit the database refused a write for, or null when it was another error. */
export function giftCardLimitFromDbError(error: { message?: string } | null | undefined): keyof typeof GIFT_CARD_LIMIT_ANSWERS | null {
  const message = error?.message ?? ''
  for (const [dbMessage, code] of Object.entries(DB_GIFT_CARD_LIMITS)) {
    if (message.includes(dbMessage)) return code
  }
  return null
}

function refundFailed(): CommitRedemptionResult {
  return {
    ok: false,
    status: 500,
    code: 'refund_failed',
    message: 'The redemption did not go through and we could not return your points yet. Mushi Mushi support will put them back.',
  }
}

/**
 * Takes the points and records the redemption (and, for a gift card, its
 * Tremendous order) for POST /v1/tester/wallet/redeem.
 *
 * Security pass 2026-12-14:
 * - Only the request that actually took the points may refund them. A second
 *   request with the same key finds the deduct already done (an idempotent
 *   skip): it returns the first request's redemption, or 409 while that row
 *   is not written yet. It never inserts and never refunds. Before, its
 *   failed insert refunded under a new key, so the tester kept the points and
 *   got the gift card.
 * - A gift card order that cannot be written closes the redemption and gives
 *   the points back, instead of spending the points with no order.
 * - A gift card the database refuses (cap or identity check) answers 402 and
 *   gives the points back.
 */
export async function commitRedemption(
  supabase: ReturnType<typeof getServiceClient>,
  p: {
    testerId: string
    kind: RedemptionCatalogEntry['kind']
    pointsSpent: number
    faceValueUsd: number | null
    premiumMultiplier: number
    sku: string | null
    idempotencyKey: string
  },
): Promise<CommitRedemptionResult> {
  const deduct = await awardPointsChecked(supabase, {
    testerId: p.testerId,
    deltaPoints: -p.pointsSpent,
    reason: 'redemption',
    idempotencyKey: `deduct:${p.idempotencyKey}`,
  })
  if (!deduct.ok) {
    return { ok: false, status: 400, code: deduct.error ?? 'deduction_failed', message: 'Could not deduct points for redemption.' }
  }

  if (deduct.idempotentSkip) {
    const { data: existing, error: readErr } = await supabase
      .from('tester_redemptions')
      .select('*')
      .eq('idempotency_key', p.idempotencyKey)
      .maybeSingle()
    if (!readErr && existing) return { ok: true, redemption: existing as RedemptionRow, replay: true }
    return {
      ok: false,
      status: 409,
      code: 'redemption_in_progress',
      message: 'This redemption is already being processed. Check your wallet again in a minute.',
    }
  }

  const refund = (why: string) =>
    awardPointsChecked(supabase, {
      testerId: p.testerId,
      deltaPoints: p.pointsSpent,
      reason: 'reversal',
      idempotencyKey: `refund:${why}:${p.idempotencyKey}`,
    })

  const { data: redemption, error: redErr } = await supabase
    .from('tester_redemptions')
    .insert({
      tester_id: p.testerId,
      kind: p.kind,
      points_spent: p.pointsSpent,
      face_value_usd: p.faceValueUsd,
      premium_multiplier: p.premiumMultiplier,
      status: 'pending',
      idempotency_key: p.idempotencyKey,
    })
    .select()
    .single()

  if (redErr || !redemption) {
    // This request took the points and wrote nothing, so it gives them back.
    const refunded = await refund('redeem-failed')
    if (!refunded.ok) return refundFailed()
    const limit = giftCardLimitFromDbError(redErr)
    if (limit) return { ok: false, status: 402, code: limit, message: GIFT_CARD_LIMIT_ANSWERS[limit] }
    return { ok: false, status: 500, code: 'DB_ERROR', message: 'We could not record the redemption. Your points are back in your wallet.' }
  }

  if (p.kind === 'gift_card' && p.faceValueUsd && p.sku) {
    const { error: orderErr } = await supabase.from('tremendous_orders').insert({
      tester_id: p.testerId,
      redemption_id: redemption.id,
      status: 'pending',
      amount_usd: p.faceValueUsd,
      sku: p.sku,
    })
    if (orderErr) {
      // No order means no gift card. Refund first; if the refund fails too,
      // the redemption goes to the withheld queue, where denying it refunds.
      const refunded = await refund('order-failed')
      const { error: closeErr } = await supabase
        .from('tester_redemptions')
        .update(
          refunded.ok
            ? { status: 'failed', failure_reason: 'gift_card_order_not_created' }
            : { status: 'withheld', failure_reason: 'refund_failed', withheld_reason: 'gift_card_order_failed' },
        )
        .eq('id', redemption.id)
      if (!refunded.ok || closeErr) return refundFailed()
      return {
        ok: false,
        status: 500,
        code: 'order_failed',
        message: 'We could not place the gift card order. Your points are back in your wallet.',
      }
    }
  }
  return { ok: true, redemption: redemption as RedemptionRow, replay: false }
}

export const GIFT_CARD_NO_BUDGET_MESSAGE = "This app has no monthly gift-card budget, so it can't pay gift cards. Your points stay in your wallet."

/**
 * No budget, no gift card (lead, 2026-12-17, ADR 0146): the app a tester's gift card is charged to must
 * have a monthly gift-card budget above 0 with room for it. A cap of 0, an app that cannot be told, or a
 * budget that cannot be read all refuse: never "unlimited". `amountUsd` 0 checks an order already
 * counted in this month's spend (the worker).
 */
export async function giftCardBudget(
  supabase: ReturnType<typeof getServiceClient>,
  testerId: string,
  amountUsd: number,
): Promise<{ ok: true; projectId: string } | { ok: false; code: 'gift_card_no_budget' | 'budget_exceeded' | 'budget_unavailable'; message: string; status: 402 | 503 }> {
  const projectId = await resolveBudgetProjectId(supabase, testerId)
  if (!projectId) return { ok: false, code: 'gift_card_no_budget', message: GIFT_CARD_NO_BUDGET_MESSAGE, status: 402 }
  const { data, error } = await supabase.rpc('check_marketplace_budget', { p_project_id: projectId, p_requested_amount_usd: amountUsd })
  const budget = data as { cap?: number | string | null; would_exceed?: boolean } | null
  if (error || !budget) return { ok: false, code: 'budget_unavailable', message: 'Mushi Mushi could not read the gift-card budget. Try again later.', status: 503 }
  if (!(Number(budget.cap) > 0)) return { ok: false, code: 'gift_card_no_budget', message: GIFT_CARD_NO_BUDGET_MESSAGE, status: 402 }
  if (budget.would_exceed === true) return { ok: false, code: 'budget_exceeded', message: "This app's monthly gift-card budget is exhausted.", status: 402 }
  return { ok: true, projectId }
}
