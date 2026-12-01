import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'

import { logAntiGamingEvent } from './telemetry.ts'

export interface DeviceContext {
  fingerprint: string
  ipAddress?: string
  /**
   * §3c: SDK-supplied SHA-256 hex of stable device characteristics.
   * When present we use this for the cross-account check because it
   * survives token rotation and IP changes.
   */
  fingerprintHash?: string
  /**
   * §3c: optional reporter user identifier (e.g. authenticated
   * userId from the host app). Used to count distinct users per device.
   */
  reporterUserId?: string
  /** The request's User-Agent, to say when a flag comes from a script, not a browser. */
  userAgent?: string
}

export interface AntiGamingResult {
  allowed: boolean
  flagged: boolean
  reason?: string
}

/** A device check's answer, plus whether the owner marked the device as their own. */
type DeviceCheckResult = AntiGamingResult & { trusted?: boolean }

/**
 * The owner said "This is me" on Spam & abuse (POST
 * /v1/admin/anti-gaming/devices/:id/trust): their own script or test rig.
 * Its reports are still counted, but it is never flagged again, so it never
 * lights the red dot (live walk 2026-12-01: "48 reporter tokens from one
 * scripted client (node)" was the owner's own script).
 */
export function deviceTrusted(row: { trusted_at?: string | null } | null | undefined): boolean {
  return Boolean(row?.trusted_at)
}

/**
 * A report sent with the project's own private key (a CLI or MCP key, which
 * carries an `mcp:*` scope) comes from the owner's tooling, never from an app
 * user: the public SDK key carries `report:write` only and ships inside the
 * app, so it never matches. The scopes come from the key row on the server,
 * never from the request, so a client cannot claim this.
 */
export function isOwnAutomationKey(scopes: readonly string[] | null | undefined): boolean {
  return (scopes ?? []).some((s) => typeof s === 'string' && s.startsWith('mcp:'))
}

const CROSS_ACCOUNT_THRESHOLD = 5
/** More than this many reporter tokens on one IP + User-Agent flags the device. */
const MULTI_ACCOUNT_THRESHOLD = 3

/**
 * Tokens that count toward a flag: those added since a person last reviewed
 * (unflagged) the device. Without the baseline an unflag lasted one report.
 */
export function unreviewedTokenCount(tokenCount: number, reviewedTokenCount: number | null | undefined): number {
  return Math.max(0, tokenCount - Math.max(0, reviewedTokenCount ?? 0))
}

/**
 * The client name when the User-Agent is not a browser or a mobile app's
 * HTTP stack: `node`, `curl/8.17.0`, `python-requests/2.32`. One server
 * relaying many users' reports shares one IP + User-Agent, so the
 * multi-account flag says so instead of implying one person with many
 * accounts. It changes only the wording; the User-Agent is client-supplied,
 * so it never exempts a device.
 */
export function scriptedClientName(userAgent: string | null | undefined): string | null {
  const ua = userAgent?.trim()
  if (!ua) return null
  if (/Mozilla\/|okhttp|CFNetwork|Dalvik|Darwin\//i.test(ua)) return null
  return ua.split(/[\/\s;(]/)[0].slice(0, 40) || null
}

export function multiAccountReason(tokens: number, userAgent: string | null | undefined): string {
  const client = scriptedClientName(userAgent)
  return client
    ? `Multi-account: ${tokens} reporter tokens from one scripted client (${client}). A server sending reports for many users looks like this.`
    : `Multi-account: ${tokens} reporter tokens from same device`
}

export async function checkAntiGaming(
  db: SupabaseClient,
  projectId: string,
  reporterTokenHash: string,
  device: DeviceContext | null,
  opts: { ownAutomationKey?: boolean } = {},
): Promise<AntiGamingResult> {
  // The owner's own private key: not an app user, nothing to police.
  if (opts.ownAutomationKey) return { allowed: true, flagged: false }

  let trusted = false
  if (device?.fingerprintHash) {
    const crossAccountResult = await runCrossAccountCheck(db, projectId, reporterTokenHash, device)
    if (crossAccountResult.flagged) return crossAccountResult
    trusted ||= Boolean(crossAccountResult.trusted)
  }

  if (device?.fingerprint) {
    const multiAccountResult = await runMultiAccountCheck(db, projectId, reporterTokenHash, device)
    if (multiAccountResult.flagged) return multiAccountResult
    trusted ||= Boolean(multiAccountResult.trusted)
  }

  // A device the owner marked as theirs is never flagged for speed either.
  if (trusted) return { allowed: true, flagged: false }
  return runVelocityCheck(db, projectId, reporterTokenHash, device)
}

/**
 * §3c: detect the same physical device backing many distinct
 * reporter accounts. Stronger signal than the legacy multi-account check
 * because the SDK fingerprint hash is independent of the reporter token
 * (which the gamer can rotate freely).
 */
async function runCrossAccountCheck(
  db: SupabaseClient,
  projectId: string,
  reporterTokenHash: string,
  device: DeviceContext,
): Promise<DeviceCheckResult> {
  const { data: existing } = await db
    .from('reporter_devices')
    // `*`, not a column list naming trusted_at: deployed before migration
    // 20261201140000 a missing column would fail the read, and every report
    // from this device would insert a new device row.
    .select('*')
    .eq('project_id', projectId)
    .eq('fingerprint_hash', device.fingerprintHash!)
    .maybeSingle()

  if (!existing) {
    await db.from('reporter_devices').insert({
      project_id: projectId,
      device_fingerprint: device.fingerprint,
      fingerprint_hash: device.fingerprintHash!,
      reporter_tokens: [reporterTokenHash],
      ip_addresses: device.ipAddress ? [device.ipAddress] : [],
      report_count: 1,
      distinct_user_count: device.reporterUserId ? 1 : 0,
    })
    return { allowed: true, flagged: false }
  }

  const tokens: string[] = existing.reporter_tokens ?? []
  const ips: string[] = existing.ip_addresses ?? []
  if (!tokens.includes(reporterTokenHash)) tokens.push(reporterTokenHash)
  if (device.ipAddress && !ips.includes(device.ipAddress)) ips.push(device.ipAddress)

  // Use distinct reporter token count as a proxy for distinct users when no
  // explicit reporterUserId is supplied. Once we cross the threshold, set
  // the dedicated cross_account_flagged column so the admin UI can surface
  // it independently of the legacy `flagged_as_suspicious` column.
  const distinctUsers = Math.max(existing.distinct_user_count ?? 0, tokens.length)
  const trusted = deviceTrusted(existing)
  let crossFlagged = existing.cross_account_flagged ?? false
  let reason = existing.flag_reason ?? null
  if (!trusted && unreviewedTokenCount(distinctUsers, existing.reviewed_token_count) >= CROSS_ACCOUNT_THRESHOLD && !crossFlagged) {
    crossFlagged = true
    reason = `Cross-account: ${distinctUsers} reporter identities share fingerprint hash`
  }

  await db.from('reporter_devices').update({
    reporter_tokens: tokens,
    ip_addresses: ips,
    report_count: (existing.report_count ?? 0) + 1,
    distinct_user_count: distinctUsers,
    cross_account_flagged: crossFlagged,
    flagged_as_suspicious: crossFlagged ? true : undefined,
    flag_reason: crossFlagged ? reason : existing.flag_reason ?? null,
  }).eq('id', existing.id)

  if (crossFlagged && !trusted) return { allowed: true, flagged: true, reason: reason ?? undefined }
  return { allowed: true, flagged: false, trusted }
}

async function runMultiAccountCheck(
  db: SupabaseClient,
  projectId: string,
  reporterTokenHash: string,
  device: DeviceContext,
): Promise<DeviceCheckResult> {
  const { data: existing } = await db
    .from('reporter_devices')
    .select('*')
    .eq('project_id', projectId)
    .eq('device_fingerprint', device.fingerprint)
    .single()

  if (existing) {
    const tokens = existing.reporter_tokens ?? []
    const ips = existing.ip_addresses ?? []

    if (!tokens.includes(reporterTokenHash)) {
      tokens.push(reporterTokenHash)
    }
    if (device.ipAddress && !ips.includes(device.ipAddress)) {
      ips.push(device.ipAddress)
    }

    const trusted = deviceTrusted(existing)
    let flagged = existing.flagged_as_suspicious
    let reason = existing.flag_reason

    // Multi-account detection (never on a device the owner marked as theirs)
    if (!trusted && unreviewedTokenCount(tokens.length, existing.reviewed_token_count) > MULTI_ACCOUNT_THRESHOLD && !flagged) {
      flagged = true
      reason = multiAccountReason(tokens.length, device.userAgent)
    }

    await db.from('reporter_devices').update({
      reporter_tokens: tokens,
      ip_addresses: ips,
      report_count: (existing.report_count ?? 0) + 1,
      flagged_as_suspicious: flagged,
      flag_reason: reason,
    }).eq('id', existing.id)

    if (trusted) return { allowed: true, flagged: false, trusted: true }
    if (flagged) {
      return { allowed: true, flagged: true, reason: reason ?? undefined }
    }
  } else {
    await db.from('reporter_devices').insert({
      project_id: projectId,
      device_fingerprint: device.fingerprint,
      reporter_tokens: [reporterTokenHash],
      ip_addresses: device.ipAddress ? [device.ipAddress] : [],
      report_count: 1,
    })
  }

  return { allowed: true, flagged: false }
}

async function runVelocityCheck(
  db: SupabaseClient,
  projectId: string,
  reporterTokenHash: string,
  device: DeviceContext | null,
): Promise<AntiGamingResult> {
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
  const { count } = await db
    .from('reports')
    .select('id', { count: 'exact', head: true })
    .eq('project_id', projectId)
    .eq('reporter_token_hash', reporterTokenHash)
    .gte('created_at', since)

  if ((count ?? 0) > 10) {
    if (device?.fingerprint) {
      await db.from('reporter_devices').update({
        flagged_as_suspicious: true,
        flag_reason: `Velocity anomaly: ${count} reports in 24h`,
      }).eq('project_id', projectId).eq('device_fingerprint', device.fingerprint).is('trusted_at', null)
    }
    return { allowed: true, flagged: true, reason: `Velocity anomaly: ${count} reports in 24h` }
  }

  return { allowed: true, flagged: false }
}

// ── Mushi Bounties: tester-specific velocity checks ───────────────────────────
// Called from POST /v1/tester/submissions in addition to the per-token checks.
// Velocity caps: 20 submissions / tester / 24h (global), 5 / tester / app / 24h.
// Exceeding either cap withholds the submission for manual review.

const TESTER_VELOCITY_CAP_24H = 20
const TESTER_VELOCITY_CAP_PER_APP_24H = 5

export interface TesterVelocityResult {
  allowed: boolean
  withheld: boolean
  reason?: string
}

export async function checkTesterVelocity(
  db: SupabaseClient,
  testerId: string,
  appId: string,
  projectId: string,
): Promise<TesterVelocityResult> {
  const since24h = new Date(Date.now() - 24 * 3600 * 1000).toISOString()

  // Global tester velocity.
  const { count: globalCount } = await db
    .from('tester_submissions')
    .select('id', { count: 'exact', head: true })
    .eq('tester_id', testerId)
    .gte('created_at', since24h)

  if ((globalCount ?? 0) >= TESTER_VELOCITY_CAP_24H) {
    await logAntiGamingEvent(db, {
      projectId,
      reporterTokenHash: `tester:${testerId}`,
      eventType: 'velocity_anomaly',
      reason: `Global tester velocity exceeded: ${globalCount} submissions in 24h (cap=${TESTER_VELOCITY_CAP_24H})`,
      metadata: {
        source: 'tester_velocity_global',
        submission_count_24h: globalCount,
        cap: TESTER_VELOCITY_CAP_24H,
      },
      testerId,
      appId,
    })
    return {
      allowed: true,
      withheld: true,
      reason: `Global velocity cap: ${globalCount} submissions in 24h`,
    }
  }

  // Per-app tester velocity.
  const { count: appCount } = await db
    .from('tester_submissions')
    .select('id', { count: 'exact', head: true })
    .eq('tester_id', testerId)
    .eq('app_id', appId)
    .gte('created_at', since24h)

  if ((appCount ?? 0) >= TESTER_VELOCITY_CAP_PER_APP_24H) {
    await logAntiGamingEvent(db, {
      projectId,
      reporterTokenHash: `tester:${testerId}`,
      eventType: 'velocity_anomaly',
      reason: `Per-app velocity exceeded for app ${appId}: ${appCount} submissions in 24h (cap=${TESTER_VELOCITY_CAP_PER_APP_24H})`,
      metadata: {
        source: 'tester_velocity_per_app',
        submission_count_24h: appCount,
        cap: TESTER_VELOCITY_CAP_PER_APP_24H,
      },
      testerId,
      appId,
    })
    return {
      allowed: true,
      withheld: true,
      reason: `Per-app velocity cap: ${appCount} submissions in 24h for this app`,
    }
  }

  return { allowed: true, withheld: false }
}
