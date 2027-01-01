// SPDX-License-Identifier: MIT
// Copyright (c) 2024–2026 kensaurus LLC — Mushi Mushi
/**
 * cursor-webhook — Supabase Edge Function (verify_jwt = false)
 *
 * Receives Cursor Cloud Agents **v0** `statusChange` webhooks
 * (https://cursor.com/docs/cloud-agent/api/webhooks). v1 webhooks are still
 * "coming soon", so this is the only push path Cursor offers today; the
 * fix-worker registers it on POST /v0/agents when `CURSOR_USE_V0_WEBHOOK=1`
 * (`_shared/cursor-cloud.ts`). Without that flag nothing ever calls this
 * function and `agent-status-poll` alone closes the loop.
 *
 * Wire (from Cursor):
 *   POST /functions/v1/cursor-webhook?project=<project uuid>
 *   X-Webhook-Signature: sha256=<hex HMAC-SHA256 over the RAW body>
 *   X-Webhook-ID:        <delivery id, stable across retries>
 *   X-Webhook-Event:     statusChange
 *   User-Agent:          Cursor-Agent-Webhook/1.0
 *   { event, timestamp, id (agent id), status: FINISHED | ERROR,
 *     source: { repository, ref }, target: { url, branchName, prUrl }, summary }
 *
 * Security: no JWT (Cursor cannot send one). The signed body must carry a
 * `timestamp` inside CURSOR_WEBHOOK_MAX_AGE_MS (replay window). The HMAC secret is
 * `buildV0WebhookSecret(project)` — derived from MUSHI_INTERNAL_CALLER_SECRET
 * and the project id, never stored — and the comparison is constant-time.
 * A bad signature is a 401 and nothing is read from the body. Everything
 * after a valid signature answers 200, except when the attempt could not be
 * read or its outcome could not be saved: that is a 500, so Cursor sends the
 * delivery again. Duplicates are dropped on X-Webhook-ID, which is remembered
 * on `fix_attempts.external_agent_ref.webhook_ids` once the delivery is done.
 *
 * Effects (all through `_shared/agent-adapters.ts applyCloudAgentOutcome`,
 * the same path the poller and the GitHub indexer use, so the three never
 * double-notify):
 *   FINISHED + target.prUrl → fix_attempts.pr_url / pr_state 'open' /
 *                             status 'completed' (guarded on pr_url IS NULL;
 *                             uq_fix_attempts_pr_url conflicts are skipped),
 *                             reports.fix_pr_url mirrored, fix_dispatch_jobs
 *                             'completed', fix_events pr_opened, team card
 *                             'fix_pr_opened', plugin `fix.proposed`.
 *   FINISHED, no prUrl      → attempt failed ("finished without a PR"),
 *                             job 'completed_no_pr', team 'fix_failed'.
 *   ERROR                   → attempt failed (cursor_api_error), job 'failed',
 *                             team 'fix_failed', plugin `fix.failed`.
 */

import { z } from 'npm:zod@3'
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { bodyTooLarge, withinBodyLimit } from '../_shared/body-limit.ts'
import { answerAfterBody } from '../_shared/read-body-capped.ts'
import { getServiceClient } from '../_shared/db.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { withSentry } from '../_shared/sentry.ts'
import { buildV0WebhookSecret, verifyV0WebhookSignature } from '../_shared/cursor-cloud.ts'
import { applyCloudAgentOutcome, type FixAttemptRow } from '../_shared/agent-adapters.ts'

const log = rootLog.child('cursor-webhook')

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const MAX_WEBHOOK_IDS_REMEMBERED = 25

/**
 * Replay window for the signed body's `timestamp`. X-Webhook-ID dedupe only
 * remembers the last 25 ids per attempt, so a captured delivery could be
 * replayed later; since 2026-12-14 a delivery with no timestamp, one older
 * than MAX_AGE or dated more than MAX_SKEW ahead is ignored (200, nothing
 * applied). A retry later than the window is dropped too; agent-status-poll
 * still closes the loop for anything dropped here.
 */
const CURSOR_WEBHOOK_MAX_AGE_MS = 60 * 60 * 1000
const CURSOR_WEBHOOK_MAX_SKEW_MS = 5 * 60 * 1000

export const cursorWebhookPayloadSchema = z
  .object({
    event: z.string().optional(),
    timestamp: z.string().optional(),
    id: z.string().min(1).max(200),
    status: z.string().min(1).max(40),
    source: z.object({ repository: z.string().optional(), ref: z.string().optional() }).passthrough().optional(),
    target: z
      .object({
        url: z.string().optional(),
        branchName: z.string().max(500).optional(),
        prUrl: z.string().url().optional(),
      })
      .passthrough()
      .optional(),
    summary: z.string().max(20_000).optional(),
  })
  .passthrough()

export type CursorWebhookPayload = z.infer<typeof cursorWebhookPayloadSchema>

export interface CursorWebhookDeps {
  db: SupabaseClient
  /** Override for tests; defaults to buildV0WebhookSecret(projectId). */
  secretFor: (projectId: string) => Promise<string>
  /** Clock override for tests (ms since epoch). */
  now: () => number
}

function json(body: Record<string, unknown>, status: number): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

/** Outcomes that a second delivery can still bring to an end: a write failed, or the open PR could not be read. */
const TRY_AGAIN_REASONS: ReadonlySet<string> = new Set(['update_failed', 'pr_unread'])

/**
 * Keep the delivery's id on the attempt, so a redelivery is dropped. Reads the reference again:
 * applying the outcome may have changed it. A failure only costs the shortcut, because applying
 * the same outcome twice changes nothing.
 */
async function rememberDelivery(db: SupabaseClient, attemptId: string, webhookId: string, status: string): Promise<void> {
  const { data, error } = await db.from('fix_attempts').select('external_agent_ref').eq('id', attemptId).maybeSingle()
  if (error || !data) {
    log.warn('Cursor delivery id not kept', { attemptId, error: error ? errorForLog(error) : 'attempt not found' })
    return
  }
  const ref = ((data as { external_agent_ref?: unknown }).external_agent_ref ?? {}) as Record<string, unknown>
  const { error: writeErr } = await db
    .from('fix_attempts')
    .update({
      external_agent_ref: {
        ...ref,
        webhook_ids: [...webhookIdsOf(ref), webhookId].slice(-MAX_WEBHOOK_IDS_REMEMBERED),
        last_webhook_at: new Date().toISOString(),
        last_webhook_status: status,
      },
    })
    .eq('id', attemptId)
  if (writeErr) log.warn('Cursor delivery id not kept', { attemptId, error: errorForLog(writeErr) })
}

function webhookIdsOf(ref: Record<string, unknown>): string[] {
  return Array.isArray(ref.webhook_ids) ? (ref.webhook_ids as unknown[]).filter((s): s is string => typeof s === 'string') : []
}

const ATTEMPT_COLUMNS =
  'id, project_id, report_id, agent, status, pr_url, branch_name, cursor_agent_id, cursor_run_id, external_agent_ref'

export async function handleCursorWebhook(req: Request, deps: Partial<CursorWebhookDeps> = {}): Promise<Response> {
  if (req.method !== 'POST') {
    return json({ ok: false, error: { code: 'METHOD_NOT_ALLOWED', message: 'POST only' } }, 405)
  }

  const projectId = new URL(req.url).searchParams.get('project')
  if (!projectId || !UUID_RE.test(projectId)) {
    return json({ ok: false, error: { code: 'MISSING_PROJECT', message: '?project=<uuid> is required' } }, 400)
  }

  const sized = await withinBodyLimit(req, 'cursor')
  if (!sized) return bodyTooLarge('cursor')
  const rawBody = await sized.text()
  const signature = req.headers.get('X-Webhook-Signature')

  let secret: string
  try {
    secret = deps.secretFor ? await deps.secretFor(projectId) : await buildV0WebhookSecret(projectId)
  } catch (err) {
    log.error('Cannot derive Cursor webhook secret', { projectId, err: errorForLog(err) })
    return json({ ok: false, error: { code: 'SERVER_MISCONFIGURED', message: 'webhook secret unavailable' } }, 500)
  }

  if (!(await verifyV0WebhookSignature(rawBody, signature, secret))) {
    log.warn('Cursor webhook signature rejected', { projectId, hasSignature: !!signature })
    return json({ ok: false, error: { code: 'INVALID_SIGNATURE', message: 'X-Webhook-Signature mismatch' } }, 401)
  }

  // ── Verified from here on: 200, unless a second delivery can help ──────────
  let parsedJson: unknown
  try {
    parsedJson = JSON.parse(rawBody)
  } catch {
    return json({ ok: true, ignored: 'invalid_json' }, 200)
  }
  const parsed = cursorWebhookPayloadSchema.safeParse(parsedJson)
  if (!parsed.success) {
    log.warn('Cursor webhook payload failed validation', { projectId, issue: parsed.error.issues[0]?.message })
    return json({ ok: true, ignored: 'invalid_payload' }, 200)
  }
  const payload: CursorWebhookPayload = parsed.data
  const sentAt = payload.timestamp ? Date.parse(payload.timestamp) : NaN
  const ageMs = (deps.now ?? Date.now)() - sentAt
  if (!Number.isFinite(ageMs) || ageMs > CURSOR_WEBHOOK_MAX_AGE_MS || ageMs < -CURSOR_WEBHOOK_MAX_SKEW_MS) {
    log.warn('Cursor webhook outside its timestamp window', { projectId, hasTimestamp: !!payload.timestamp })
    return json({ ok: true, ignored: 'stale_timestamp' }, 200)
  }
  const webhookId = req.headers.get('X-Webhook-ID')
  const eventType = req.headers.get('X-Webhook-Event') ?? payload.event ?? 'statusChange'

  const db = deps.db ?? getServiceClient()
  const { data: attemptRow, error: attemptErr } = await db
    .from('fix_attempts')
    .select(ATTEMPT_COLUMNS)
    .eq('project_id', projectId)
    .eq('cursor_agent_id', payload.id)
    .order('started_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (attemptErr) {
    log.error('fix_attempts lookup failed', { projectId, agentId: payload.id, error: errorForLog(attemptErr) })
    return json({ ok: false, error: { code: 'LOOKUP_FAILED', message: 'The attempt could not be read. Send it again.' } }, 500)
  }
  if (!attemptRow) {
    log.info('Cursor webhook for unknown agent — ignored', { projectId, agentId: payload.id, eventType })
    return json({ ok: true, ignored: 'unknown_agent' }, 200)
  }
  const attempt = attemptRow as FixAttemptRow

  // Dedupe on X-Webhook-ID: Cursor retries on non-2xx and may redeliver.
  const ref = (attempt.external_agent_ref ?? {}) as Record<string, unknown>
  if (webhookId && webhookIdsOf(ref).includes(webhookId)) {
    return json({ ok: true, duplicate: true, fixAttemptId: attempt.id }, 200)
  }

  const target = {
    attemptId: attempt.id,
    projectId: attempt.project_id,
    reportId: attempt.report_id,
    agent: attempt.agent,
    pendingPrUrl: attempt.pr_url,
  }
  const status = payload.status.toUpperCase()
  const branch = payload.target?.branchName ?? attempt.branch_name ?? null

  let result: Awaited<ReturnType<typeof applyCloudAgentOutcome>>
  if (status === 'FINISHED') {
    const prUrl = payload.target?.prUrl
    result = prUrl
      ? await applyCloudAgentOutcome(db, target, {
          kind: 'pr_opened',
          prUrl,
          branch,
          summary: payload.summary ?? null,
          agentFinished: true,
        })
      : await applyCloudAgentOutcome(db, target, { kind: 'completed_no_pr', summary: payload.summary ?? null, ...(branch ? { branch } : {}) })
  } else if (status === 'ERROR' || status === 'EXPIRED' || status === 'CANCELLED') {
    result = await applyCloudAgentOutcome(db, target, {
      kind: 'failed',
      error: `Cursor run ${status}${payload.summary ? `: ${payload.summary.slice(0, 500)}` : ''}`,
      failureCategory: 'cursor_api_error',
    })
  } else {
    if (webhookId) await rememberDelivery(db, attempt.id, webhookId, payload.status)
    return json({ ok: true, ignored: 'non_terminal_status', status: payload.status, fixAttemptId: attempt.id }, 200)
  }

  log.info('Cursor webhook applied', {
    projectId,
    fixAttemptId: attempt.id,
    agentId: payload.id,
    status,
    applied: result.applied,
    reason: result.reason ?? null,
  })
  if (!result.applied && TRY_AGAIN_REASONS.has(result.reason ?? '')) {
    return json({ ok: false, error: { code: 'NOT_SAVED', message: 'The outcome could not be saved. Send it again.' }, reason: result.reason }, 500)
  }
  if (webhookId) await rememberDelivery(db, attempt.id, webhookId, payload.status)
  return json({ ok: true, applied: result.applied, reason: result.reason ?? null, fixAttemptId: attempt.id }, 200)
}

if (typeof Deno !== 'undefined') {
  Deno.serve(answerAfterBody(withSentry('cursor-webhook', (req) => handleCursorWebhook(req))))
}
