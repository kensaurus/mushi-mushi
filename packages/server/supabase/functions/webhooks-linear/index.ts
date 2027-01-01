// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * webhooks-linear — Supabase Edge Function
 *
 * Inbound webhook receiver for Linear push events. Linear calls this URL
 * whenever an issue in a connected workspace changes state. Registered
 * automatically during the OAuth install flow (linear-oauth-callback).
 *
 * Handles:
 *   - Issue moved to a 'completed' state → marks the linked open report fixed.
 *     Moved to 'canceled' or 'duplicate' → a team note, the report stays open
 *     (_shared/linear-issue-ended.ts).
 *   - Issue created/updated (any state) → dispatches 'linear.issue.updated'
 *     plugin event so third-party plugin-sdk consumers can react.
 *   - OAuthApp revoked → clears project_settings Linear credentials.
 *
 * Security: every request is verified against the Linear-Signature HMAC-SHA256
 * header using the per-project webhook secret stored in vault, and every
 * request (accepted or rejected) goes through `_shared/webhook-middleware.ts`
 * for the audit log, the per-IP rate limit, and the 24h replay cache keyed on
 * the `Linear-Delivery` header — the same posture as the Sentry / GitHub /
 * Slack receivers. A delivery that could not be handled answers 5xx and is not
 * counted as seen, so Linear's retry is handled; one that was handled before
 * answers 200 and does nothing.
 */

import { createClient } from 'npm:@supabase/supabase-js@2'
import { bodyTooLarge, withinBodyLimit } from '../_shared/body-limit.ts'
import { answerAfterBody } from '../_shared/read-body-capped.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { disconnectLinear } from '../_shared/linear-disconnect.ts'
import { applyLinearIssueEnd, linearIssueEnd } from '../_shared/linear-issue-ended.ts'
import { dispatchPluginEvent } from '../_shared/plugins.ts'
import { createWebhookMiddleware, ReplayAttackError, RateLimitError, replayCheckFailure } from '../_shared/webhook-middleware.ts'
import { clientIpOf } from '../_shared/edge-proxy.ts'
import { readMaybeVault } from '../_shared/settings-secrets.ts'

const log = rootLog.child('webhooks-linear')

/**
 * Minimal shim so the Hono-shaped `createWebhookMiddleware().audit()` can read
 * headers/method/url off a raw `Request` — this function uses `Deno.serve`
 * directly. Mirrors the identical shim in slack-interactions/index.ts.
 */
function toWebhookContext(req: Request) {
  return {
    req: {
      header: (name: string) => req.headers.get(name) ?? undefined,
      method: req.method,
      url: req.url,
    },
  }
}

// ── HMAC signature verification ───────────────────────────────────────────────

/**
 * Verifies a Linear webhook signature.
 *
 * Linear sends:
 *   Linear-Signature: <hex-encoded HMAC-SHA256 of the raw body>
 *
 * We use the per-project webhook secret stored in vault (pasted on the
 * Linear card, or set by linear-oauth-callback where Linear allows it). Returns false if the secret is not configured.
 */
async function verifyLinearSignature(
  body: string,
  signatureHeader: string | null,
  secret: string,
): Promise<boolean> {
  if (!signatureHeader) return false

  const encoder = new TextEncoder()
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  )
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(body))
  const expected = Array.from(new Uint8Array(sig))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')

  // Constant-time compare to prevent HMAC timing side-channel
  const a = expected
  const b = signatureHeader.toLowerCase()
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

// ── Main handler ─────────────────────────────────────────────────────────────

Deno.serve(answerAfterBody(async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 })
  }

  const t0 = Date.now()
  const sized = await withinBodyLimit(req, 'linear')
  if (!sized) return bodyTooLarge('linear')
  const rawBody = await sized.text()
  const signatureHeader = req.headers.get('linear-signature')
  const eventType = req.headers.get('linear-event') // e.g. 'Issue', 'OAuthApp'
  // Keep the raw (nullable) delivery id for the audit row and the replay
  // cache. Collapsing a missing header into 'unknown' before those would make
  // the FIRST header-less delivery poison the 24h replay bucket and drop every
  // header-less delivery after it. 'unknown' stays a log-only placeholder.
  const deliveryIdRaw = req.headers.get('linear-delivery')
  const deliveryId = deliveryIdRaw ?? 'unknown'

  const { audit, checkReplay, hasAcceptedDuplicate, checkRateLimit } = createWebhookMiddleware('linear')
  // Cloudflare's header, else the rightmost X-Forwarded-For hop: the leftmost
  // one is whatever the caller wrote, so it rotated past the rate limit.
  const sourceIp = clientIpOf((n) => req.headers.get(n))

  const auditRow = await audit(toWebhookContext(req) as never, rawBody, deliveryIdRaw)
  try {
    checkRateLimit(sourceIp)
    await checkReplay(auditRow.id, deliveryIdRaw)
    // The signature covers the body, not the delivery id.
    if (await hasAcceptedDuplicate(auditRow.id, { bodyHash: auditRow.bodyHash })) throw new ReplayAttackError('Body already processed')
  } catch (err) {
    if (err instanceof RateLimitError) {
      await auditRow.resolve('rejected_rate_limit', 429, Date.now() - t0, err.message)
      return new Response('Rate limited', { status: 429 })
    }
    if (err instanceof ReplayAttackError) {
      // Handled before: 200, or Linear would send it yet again.
      await auditRow.resolve('rejected_replay', 200, Date.now() - t0, err.message)
      return new Response('OK', { status: 200 })
    }
    const failure = replayCheckFailure(err)
    await auditRow.resolve('error', failure.status, Date.now() - t0, failure.message)
    throw err
  }

  let payload: Record<string, unknown>
  try {
    payload = JSON.parse(rawBody)
  } catch {
    log.warn('Invalid JSON payload', { deliveryId })
    await auditRow.resolve('error', 400, Date.now() - t0, 'Invalid JSON payload')
    return new Response('Bad Request', { status: 400 })
  }

  log.info('Linear webhook received', { eventType, deliveryId, action: payload.action })

  // ── Create service-role client ────────────────────────────────────────────

  const db = createClient(
    Deno.env.get('SUPABASE_URL') ?? '',
    Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
    { auth: { persistSession: false } },
  )
  // deno-lint-ignore no-explicit-any
  const dbAny = db as any

  // ── Identify the project from organizationId ──────────────────────────────
  //
  // Linear webhooks include organizationId in the payload. We use this to
  // find the project(s) with a matching connection. Multiple projects in the
  // same Mushi org may share a Linear workspace — we fan out to all of them.
  //
  // The id is unverified until the HMAC check below, so it only narrows the
  // candidate set (parameterised .eq, never interpolated into a filter
  // string). Rows whose linear_organization_id is still null predate the
  // column (linear-oauth-callback records it on install) and are always
  // candidates. A teamId is not an organization id, so it is not used here.

  const linearOrgId = typeof payload.organizationId === 'string' ? payload.organizationId : undefined

  type ProjectRow = { project_id: string; linear_webhook_secret_ref: string | null }
  let projectRows: ProjectRow[] = []

  if (linearOrgId) {
    const [byOrg, legacy] = await Promise.all([
      dbAny
        .from('project_settings')
        .select('project_id, linear_webhook_secret_ref')
        .not('linear_webhook_secret_ref', 'is', null)
        .eq('linear_organization_id', linearOrgId),
      dbAny
        .from('project_settings')
        .select('project_id, linear_webhook_secret_ref')
        .not('linear_webhook_secret_ref', 'is', null)
        .is('linear_organization_id', null),
    ])
    // One failed read leaves the list incomplete: the scan below reads them all.
    if (!byOrg.error && !legacy.error) projectRows = [...(byOrg.data ?? []), ...(legacy.data ?? [])] as ProjectRow[]
  }

  if (projectRows.length === 0) {
    // Fallback: no organizationId on the payload, nothing matched it, or the
    // column is not there yet (the narrowed queries error): scan
    // every project that has a webhook secret configured.
    // We only include rows with a non-null secret — HMAC verification is
    // mandatory and we cannot authenticate events for installs that lack one.
    const { data, error } = await dbAny
      .from('project_settings')
      .select('project_id, linear_webhook_secret_ref')
      .not('linear_webhook_secret_ref', 'is', null)
    if (error) {
      log.error('Could not read the Linear-connected projects', { deliveryId, err: errorForLog(error) })
      await auditRow.resolve('error', 503, Date.now() - t0, 'Could not read the Linear-connected projects')
      return new Response('Unavailable', { status: 503 })
    }
    projectRows = (data ?? []) as ProjectRow[]
  }

  if (projectRows.length === 0) {
    log.warn('No project found for Linear webhook', { deliveryId, linearOrgId })
    // Return 200 so Linear doesn't retry — this can happen for stale webhooks.
    await auditRow.resolve('rejected_signature', 200, Date.now() - t0, 'Not verified: no project matched the webhook')
    return new Response('OK', { status: 200 })
  }

  // ── Process per project ───────────────────────────────────────────────────

  // Projects whose signature check passed. Drives the audit outcome below: a
  // payload no project could authenticate must NOT be recorded as 'accepted',
  // or a forged request would claim the replay-cache slot belonging to the
  // real delivery with that id.
  const verified: string[] = []
  // Anything that failed for a reason that can pass: the answer is then a 5xx,
  // so Linear sends the delivery again, and it does not count as seen.
  let secretUnread = false
  let failed = false

  for (const row of projectRows) {
    const projectId = row.project_id

    // Signature verification is mandatory. Skip any project whose webhook
    // secret is missing or cannot be resolved from vault — we have no way
    // to authenticate the payload without it.
    if (!row.linear_webhook_secret_ref) {
      log.warn('Skipping project without webhook secret', { projectId: row.project_id, deliveryId })
      continue
    }
    const { secret, failed: readFailed } = await readMaybeVault(db, row.linear_webhook_secret_ref)
    if (!secret) {
      secretUnread ||= readFailed
      log.warn('Webhook secret vault ref unresolvable', { projectId: row.project_id, deliveryId })
      continue
    }
    const valid = await verifyLinearSignature(rawBody, signatureHeader, secret)
    if (!valid) {
      log.warn('Linear signature verification failed', { projectId: row.project_id, deliveryId })
      continue // Wrong secret or tampered payload — skip this project
    }

    verified.push(projectId)
    // One audit row per delivery: stamp the first project it authenticated
    // for, so the radar can count accepted deliveries per project.
    if (verified.length === 1) await auditRow.setProject(projectId)
    try {
      await handleEvent(dbAny, projectId, eventType ?? '', payload)
    } catch (err) {
      failed = true
      log.error('Error handling Linear event', { projectId, deliveryId, err: errorForLog(err) })
    }
  }

  // A project whose secret could not be read may be one this event is for, also
  // when another matched. Handling the others again changes nothing twice.
  if (failed || secretUnread) {
    const status = failed ? 500 : 503
    await auditRow.resolve('error', status, Date.now() - t0, failed ? 'The event could not be handled' : 'A signing secret could not be read')
    return new Response('Not handled, send it again', { status })
  }

  if (verified.length === 0) {
    // With a single candidate project the failure is attributable: the
    // radar reports a secret mismatch instead of "never delivered".
    if (projectRows.length === 1) await auditRow.setProject(projectRows[0].project_id)
    await auditRow.resolve('rejected_signature', 200, Date.now() - t0, 'No project matched the signature')
  } else {
    // Last, so a delivery that is sent again tells the plugins once.
    if (eventType === 'Issue') for (const projectId of verified) await tellPlugins(dbAny, projectId, payload, deliveryId)
    await auditRow.resolve('accepted', 200, Date.now() - t0)
  }

  return new Response('OK', { status: 200 })
}))

// ── Event handlers ────────────────────────────────────────────────────────────

/** Changes what the event says for one project. Throws when it could not; a second run changes nothing twice. */
// deno-lint-ignore no-explicit-any
async function handleEvent(db: any, projectId: string, eventType: string, payload: Record<string, unknown>) {
  if (eventType === 'OAuthApp' && payload.action === 'revoked') {
    const { error, notDeleted } = await disconnectLinear(db, projectId, { keepApiKey: true })
    if (error) throw new Error(`Clearing the Linear credentials failed: ${error}`)
    // Linear is disconnected; the names say which secrets are still stored.
    if (notDeleted.length > 0) log.error('linear_revoke_cleanup_failed', { projectId, notDeleted })
    log.info('Linear OAuth revoked, credentials cleared', { projectId })
    return
  }

  if (eventType !== 'Issue') return
  const end = linearIssueEnd(payload)
  if (end) await applyLinearIssueEnd(db, projectId, end)
}

/** Every issue change goes to the project's plugins, which retry on their own. */
// deno-lint-ignore no-explicit-any
async function tellPlugins(db: any, projectId: string, payload: Record<string, unknown>, deliveryId: string) {
  const issueData = payload.data as Record<string, unknown> | undefined
  if (!issueData) return

  const identifier = issueData.identifier as string | undefined
  const stateType = (issueData.state as Record<string, unknown> | undefined)?.type as string | undefined

  await dispatchPluginEvent(db, projectId, 'linear.issue.updated', {
    linearIssueIdentifier: identifier,
    action: payload.action as string | undefined,
    stateType,
    issueData,
  }).catch((err: unknown) => {
    log.warn('dispatchPluginEvent linear.issue.updated failed', { projectId, deliveryId, err: errorForLog(err) })
  })
}
