/**
 * FILE: packages/server/supabase/functions/slack-interactions/index.ts
 *
 * Slack interactive components endpoint. Receives the POST from Slack
 * when a user clicks `Dispatch fix` in a report notification (see
 * `_shared/slack.ts > buildReportBlocks`) and fires the `fix-worker` the
 * same way the admin UI does.
 *
 * Handled `block_actions` action ids: pause_story, improve_story,
 * resolve_report, dismiss_report, dispatch_fix, reply_reporter (opens a
 * modal), approval_approve / approval_decline, and the voice-intake pair voice_confirm / voice_cancel (cards
 * posted by `api/routes/slack-events.ts`). A card's ⋯ menu (`report_more`)
 * sends reply_reporter or dismiss_report_ask (answered with a Dismiss button
 * that confirms) in selected_option.value. Any `ops_*` action is the Ops
 * hub's and is forwarded to api-ext (_shared/slack-action-route.ts). Handled
 * `view_submission`: the `reply_reporter` modal (`_shared/slack-reporter-reply.ts`).
 *
 * Security:
 *   - HMAC-SHA256 signature check per Slack's `v0` signed-request spec
 *     (https://api.slack.com/authentication/verifying-requests-from-slack),
 *     shared with the Events/commands routes via `_shared/slack-verify.ts`.
 *     Timestamp must be within 5 minutes to defeat replay.
 *   - We resolve the project via the clicked `value` (report_id) and
 *     its owning project, then the shared `dispatchFixForReport` helper
 *     re-validates the `autofix_enabled` flag.
 *   - A Slack user is not a Mushi member. Every button that changes
 *     something acts only for a Slack user linked to a member who may do it
 *     on that project (`_shared/slack-identity.ts`, ADR 0093): the clicked
 *     workspace must be the project's, viewers are refused, and an unlinked
 *     user gets a one-time link (only they see it) instead. The action runs
 *     as that member and an audit row records the member id.
 *   - Approve / Decline on a "Waiting for your OK" card
 *     (`_shared/slack-approval.ts`) record the member as the approver.
 *   - Every request (accepted or rejected) is recorded via the shared
 *     `_shared/webhook-middleware.ts` (audit log + per-IP rate limit +
 *     24h replay-cache keyed on the interaction's `trigger_id`), matching
 *     the same posture as the Sentry/GitHub webhook routes.
 *
 * Response format:
 *   - Slack requires a 200 within 3 seconds. We respond immediately
 *     with an ephemeral "Dispatching…" reply and then PATCH the ephemeral
 *     reply out-of-band once the dispatch resolves via `response_url`.
 *   - `withSentry` wraps the handler so any failure during signature
 *     verification or response delivery lands as a Sentry event with
 *     the right tags.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { bodyTooLarge, withinBodyLimit } from '../_shared/body-limit.ts'
import { answerAfterBody } from '../_shared/read-body-capped.ts'
import { withSentry, reportMessage } from '../_shared/sentry.ts'
import { log as rootLog } from '../_shared/logger.ts'
import { errorForLog } from '../_shared/log-error.ts'
import { escapeMrkdwn } from '../_shared/chat-text.ts'
import { getServiceClient } from '../_shared/db.ts'
import { dispatchFixForReport } from '../_shared/dispatch.ts'
import { sendBotMessage, updateReportMessage, buildReportDeepLink } from '../_shared/slack.ts'
import { applyReportStatusTransition, somebodyWasFaster } from '../_shared/report-transition.ts'
import { closeStopMessage, closesReport, stopWorkOnClose } from '../_shared/report-close-runs.ts'
import { cancelCloudAgentAttempt } from '../_shared/agent-adapters.ts'
import { createWebhookMiddleware, ReplayAttackError, RateLimitError } from '../_shared/webhook-middleware.ts'
import { verifySlackSignature } from '../_shared/slack-verify.ts'
import { confirmVoice, cancelVoice } from '../_shared/voice-intake.ts'
import { forwardOpsInteraction, isOpsAction, opsInteractionsUrl, peekActionId, reportAction } from '../_shared/slack-action-route.ts'
import { logAudit } from '../_shared/audit.ts'
import { slackActorOf, slackMemberForProject, slackRefusalText } from '../_shared/slack-identity.ts'
import { APPROVE_ACTION, DECLINE_ACTION, apiApproveRunner, decideApprovalFromSlack } from '../_shared/slack-approval.ts'
import { clientIpOf } from '../_shared/edge-proxy.ts'
import {
  REPLY_CALLBACK_ID,
  openReporterReplyModal,
  submitSlackReporterReply,
} from '../_shared/slack-reporter-reply.ts'
import { NO_LINK_PREVIEWS } from '../_shared/ops-slack.ts'
import { improveStoryFromSlack } from '../_shared/slack-improve-story.ts'

const log = rootLog.child('slack-interactions')

/**
 * Minimal shim so the Hono-shaped `createWebhookMiddleware().audit()` can
 * read headers/method/url off a raw `Request` — this function predates the
 * Hono migration and still uses `Deno.serve` directly.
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

Deno.serve(
  answerAfterBody(withSentry('slack-interactions', async (req) => {
    if (req.method !== 'POST') {
      return new Response('Method not allowed', { status: 405 })
    }

    const t0 = Date.now()
    const sized = await withinBodyLimit(req, 'slack')
    if (!sized) return bodyTooLarge('slack')
    const rawBody = await sized.text()

    // An Ops hub click (Acknowledge, its ⋯ menu) belongs to api-ext's Ops
    // route, which verifies it with the organization's own signing secret and
    // audits it once. Forwarded before this function audits, so the Ops
    // handler's replay check never sees the same trigger_id twice.
    if (isOpsAction(peekActionId(rawBody))) {
      const url = opsInteractionsUrl(Deno.env.get('SUPABASE_URL'), Deno.env.get('MUSHI_FUNCTION_REGION'))
      if (url) return await forwardOpsInteraction(req, rawBody, url)
    }

    const { audit, checkReplay, checkRateLimit } = createWebhookMiddleware('slack')
    const sourceIp = clientIpOf((n) => req.headers.get(n))

    // Peek `trigger_id` before signature verification purely to get a stable
    // per-click dedup key for the replay cache — Slack mints a fresh
    // trigger_id per user interaction, so it's a reasonable proxy for a
    // delivery id (Slack doesn't send one for interactive components the way
    // GitHub/Sentry do). This is inert: a forged payload can only influence
    // which replay bucket gets touched, never bypass the signature check
    // that gates everything below.
    let deliveryId: string | null = null
    try {
      const peekParams = new URLSearchParams(rawBody)
      const peekPayload = JSON.parse(peekParams.get('payload') ?? '{}') as { trigger_id?: string }
      deliveryId = peekPayload.trigger_id ?? null
    } catch {
      /* not parseable yet — falls through to the signature/parse checks below */
    }

    const auditRow = await audit(toWebhookContext(req) as never, rawBody, deliveryId)
    try {
      checkRateLimit(sourceIp)
      await checkReplay(auditRow.id, deliveryId)
    } catch (err) {
      if (err instanceof RateLimitError) {
        await auditRow.resolve('rejected_rate_limit', 429, Date.now() - t0, err.message)
        return new Response('Rate limited', { status: 429 })
      }
      if (err instanceof ReplayAttackError) {
        await auditRow.resolve('rejected_replay', 200, Date.now() - t0, err.message)
        return new Response(null, { status: 200 })
      }
      throw err
    }

    const secret = Deno.env.get('SLACK_SIGNING_SECRET')
    if (!secret) {
      log.error('SLACK_SIGNING_SECRET is not set')
      reportMessage('Slack signing secret missing', 'error', {
        tags: { source: 'slack-interactions' },
      })
      await auditRow.resolve('error', 500, Date.now() - t0, 'SLACK_SIGNING_SECRET not set')
      return new Response('Server misconfigured', { status: 500 })
    }

    const signature = req.headers.get('x-slack-signature')
    const timestamp = req.headers.get('x-slack-request-timestamp')

    if (!signature || !timestamp) {
      await auditRow.resolve('rejected_signature', 400, Date.now() - t0, 'Missing signature headers')
      return new Response('Missing signature headers', { status: 400 })
    }

    const valid = await verifySlackSignature({
      signingSecret: secret,
      timestamp,
      rawBody,
      signature,
    })
    if (!valid) {
      log.warn('Invalid signature', { ts: timestamp })
      await auditRow.resolve('rejected_signature', 401, Date.now() - t0, 'Invalid signature')
      return new Response('Invalid signature', { status: 401 })
    }

    const params = new URLSearchParams(rawBody)
    const payloadRaw = params.get('payload')
    if (!payloadRaw) {
      await auditRow.resolve('error', 400, Date.now() - t0, 'Missing payload')
      return new Response('Missing payload', { status: 400 })
    }

    let payload: SlackInteractionPayload
    try {
      payload = JSON.parse(payloadRaw)
    } catch {
      await auditRow.resolve('error', 400, Date.now() - t0, 'Malformed payload')
      return new Response('Malformed payload', { status: 400 })
    }

    // ── Modal submit: "Reply to reporter" ───────────────────────────────────
    // Answered inline (Slack waits up to 3 s for response_action): the reply
    // is one insert, and the trigger fans email / push out asynchronously.
    if (payload.type === 'view_submission' && payload.view?.callback_id === REPLY_CALLBACK_ID) {
      const replyDb = getServiceClient()
      const replyReportId = payload.view?.private_metadata ?? ''
      const replyProject = await projectOf(replyDb, 'reports', replyReportId)
      const gate = replyProject
        ? await actAsMember(replyDb, payload, replyProject, 'reply_reporter', replyReportId)
        : { refusal: ':x: That report no longer exists.' }
      if ('refusal' in gate) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'Refused: not a linked member')
        return new Response(JSON.stringify({ response_action: 'errors', errors: { reply: modalError(gate.refusal) } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      const answer = await submitSlackReporterReply(replyDb, payload)
      await auditRow.resolve('accepted', 200, Date.now() - t0, answer.response_action === 'clear' ? undefined : 'Reply rejected')
      return new Response(JSON.stringify(answer), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }

    if (payload.type !== 'block_actions') {
      await auditRow.resolve('accepted', 200, Date.now() - t0, 'Unsupported interaction type')
      return ephemeral('Unsupported interaction type.')
    }

    const action = payload.actions?.[0]
    if (!action) {
      await auditRow.resolve('accepted', 200, Date.now() - t0, 'No action in payload')
      return ephemeral('No action in payload.')
    }

    // A card's ⋯ menu carries its choice in selected_option.value (reportAction).
    const { kind: actionKind, value: actionValue } = reportAction(action)

    const db = getServiceClient()
    const responseUrl = payload.response_url
    const slackUser = payload.user?.id ?? 'unknown'

    // ── QA story: pause_story ────────────────────────────────────────────────
    if (actionKind === 'pause_story') {
      const storyId = actionValue || action.value
      if (!storyId) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'Missing story ID')
        return ephemeral('Missing story ID.')
      }

      const refused = await refuseUnlessMember(db, payload, 'qa_stories', storyId, 'pause_story')
      if (refused) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'Refused: not a linked member')
        return refused
      }
      const bgWork = finishPauseStory({ db, storyId, slackUser, responseUrl }).catch(
        (err) => log.error('pause_story failed', { err: errorForLog(err) }),
      )
      waitUntil(bgWork)
      await auditRow.resolve('accepted', 200, Date.now() - t0)
      return ephemeral(':hourglass_flowing_sand: Pausing story…')
    }

    // ── QA story: improve_story (PDCA) ───────────────────────────────────────
    if (actionKind === 'improve_story') {
      const storyId = actionValue || action.value
      if (!storyId) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'Missing story ID')
        return ephemeral('Missing story ID.')
      }

      const refused = await refuseUnlessMember(db, payload, 'qa_stories', storyId, 'improve_story')
      if (refused) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'Refused: not a linked member')
        return refused
      }
      const bgWork = finishImproveStory({ db, storyId, slackUser, responseUrl }).catch(
        (err) => log.error('improve_story failed', { err: errorForLog(err) }),
      )
      waitUntil(bgWork)
      await auditRow.resolve('accepted', 200, Date.now() - t0)
      return ephemeral(':hourglass_flowing_sand: Improving this test. This can take a few minutes…')
    }

    // ── Report: reply_reporter ───────────────────────────────────────────────
    // views.open must run before we answer: the trigger_id expires in 3 s.
    if (actionKind === 'reply_reporter') {
      const targetReportId = actionValue || action.value
      if (!targetReportId) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'Missing report ID')
        return ephemeral('Missing report ID.')
      }
      const refused = await refuseUnlessMember(db, payload, 'reports', targetReportId, 'reply_reporter_open')
      if (refused) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'Refused: not a linked member')
        return refused
      }
      const opened = await openReporterReplyModal(db, { reportId: targetReportId, triggerId: payload.trigger_id })
      await auditRow.resolve('accepted', 200, Date.now() - t0, opened.ok ? undefined : 'Reply modal not opened')
      return opened.ok ? new Response(null, { status: 200 }) : ephemeral(opened.message)
    }

    // ── Report: dismiss from the ⋯ menu asks first, inside the card ──────────
    // A menu option cannot carry a confirm dialog, and a dismiss tells the
    // reporter. The card gains a "Dismiss / Cancel" row under its buttons
    // (response_url, replace_original), so the Dismiss click comes from the
    // card itself and finishStatusTransition can rewrite it as usual.
    if (actionKind === 'dismiss_report_ask' || actionKind === 'dismiss_cancel') {
      const targetReportId = actionValue
      const blocks = payload.message?.blocks
      await auditRow.resolve('accepted', 200, Date.now() - t0, targetReportId && blocks?.length ? undefined : 'Missing report ID or card')
      if (!targetReportId || !blocks?.length || !responseUrl) return ephemeral('Open the report in Mushi Mushi to dismiss it.')
      const next = actionKind === 'dismiss_report_ask' ? withDismissConfirm(blocks, targetReportId) : withoutDismissConfirm(blocks)
      waitUntil(
        fetch(responseUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ replace_original: true, text: payload.message?.text ?? 'Bug report', blocks: next, ...NO_LINK_PREVIEWS }),
        }).then(() => undefined).catch((err) => log.error('dismiss confirm row failed', { err: errorForLog(err) })),
      )
      return new Response(null, { status: 200 })
    }

    // ── Report: resolve_report / dismiss_report ──────────────────────────────
    // Routine triage calls straight from the card. Shares the console PATCH
    // route's side-effect contract via _shared/report-transition.ts — plugin
    // event, external-issue resolution, reporter notification.
    if (actionKind === 'resolve_report' || actionKind === 'dismiss_report') {
      const targetReportId = actionValue || action.value
      if (!targetReportId) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'Missing report ID')
        return ephemeral('Missing report ID.')
      }
      const projectId = await projectOf(db, 'reports', targetReportId)
      const gate = projectId
        ? await actAsMember(db, payload, projectId, actionKind, targetReportId)
        : { refusal: ':x: That report no longer exists.' }
      if ('refusal' in gate) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'Refused: not a linked member')
        return ephemeral(gate.refusal)
      }
      const requestedStatus = actionKind === 'resolve_report' ? 'resolved' : 'dismissed'
      const bgWork = finishStatusTransition({
        db,
        reportId: targetReportId,
        requestedStatus,
        slackUser,
        memberId: gate.userId,
        responseUrl,
        channelId: payload.channel?.id,
        originalMessage: payload.message,
      }).catch((err) => log.error(`${actionKind} failed`, { err: errorForLog(err) }))
      waitUntil(bgWork)
      await auditRow.resolve('accepted', 200, Date.now() - t0)
      return ephemeral(
        actionKind === 'resolve_report'
          ? ':hourglass_flowing_sand: Resolving…'
          : ':hourglass_flowing_sand: Dismissing…',
      )
    }

    // ── Voice intake: voice_confirm / voice_cancel ───────────────────────────
    // Buttons posted by `api/routes/slack-events.ts` under an awaiting_confirm
    // transcript card. `value` is `${sessionId}:${confirmToken}`; the token
    // is single-use and HMAC-bound server-side, so a replayed click is a
    // no-op. Slack user id is recorded as the actor for the audit trail —
    // same trust posture as dispatch_fix (signature already verified).
    if (actionKind === 'voice_confirm' || actionKind === 'voice_cancel') {
      const parsed = parseVoiceActionValue(action.value ?? actionValue)
      if (!parsed) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'Malformed voice action value')
        return ephemeral('That confirmation link is malformed.')
      }
      const voiceProject = await projectOf(db, 'voice_intake_sessions', parsed.sessionId)
      const gate = voiceProject
        ? await actAsMember(db, payload, voiceProject, actionKind, parsed.sessionId)
        : { refusal: ':x: That confirmation no longer exists.' }
      if ('refusal' in gate) {
        await auditRow.resolve('accepted', 200, Date.now() - t0, 'Refused: not a linked member')
        return ephemeral(gate.refusal)
      }
      const bgWork = finishVoiceDecision({
        db,
        decision: actionKind === 'voice_confirm' ? 'confirm' : 'cancel',
        sessionId: parsed.sessionId,
        token: parsed.token,
        slackUser,
        memberId: gate.userId,
        responseUrl,
        originalMessage: payload.message,
      }).catch((err) => log.error(`${actionKind} failed`, { err: errorForLog(err) }))
      waitUntil(bgWork)
      await auditRow.resolve('accepted', 200, Date.now() - t0)
      return ephemeral(
        actionKind === 'voice_confirm'
          ? ':hourglass_flowing_sand: Confirming…'
          : ':hourglass_flowing_sand: Cancelling…',
      )
    }

    // ── "Waiting for your OK": approval_approve / approval_decline ───────────
    // The linked member is checked inside decideApprovalFromSlack; approving
    // runs through the API (every merge gate again), so it answers via
    // response_url once it is done.
    if (actionKind === APPROVE_ACTION || actionKind === DECLINE_ACTION) {
      const approvalId = actionValue || action.value || ''
      const bgWork = finishApprovalDecision({
        db,
        approvalId,
        decision: actionKind === APPROVE_ACTION ? 'approve' : 'decline',
        actor: slackActorOf(payload),
        responseUrl,
        originalMessage: payload.message,
      }).catch((err) => log.error(`${actionKind} failed`, { err: errorForLog(err) }))
      waitUntil(bgWork)
      await auditRow.resolve('accepted', 200, Date.now() - t0)
      return ephemeral(':hourglass_flowing_sand: Checking…')
    }

    // ── Report: dispatch_fix ─────────────────────────────────────────────────
    if (actionKind !== 'dispatch_fix' || !actionValue) {
      // Link buttons (`open_report:<id>`, `open_qa_run:<id>`, `setup_autofix:<id>`) also
      // arrive here when clicked. Slack opens the link itself: answer an empty 200, no message.
      await auditRow.resolve('accepted', 200, Date.now() - t0, 'Nothing to do')
      return new Response(null, { status: 200 })
    }

    const reportId = actionValue
    const { data: report } = await db
      .from('reports')
      .select('id, project_id, slack_message_ts')
      .eq('id', reportId)
      .single()

    if (!report) {
      log.warn('Unknown report clicked', { reportId })
      await auditRow.resolve('accepted', 200, Date.now() - t0, 'Unknown report clicked')
      return ephemeral('That report no longer exists.')
    }

    const gate = await actAsMember(db, payload, report.project_id, 'dispatch_fix', reportId)
    if ('refusal' in gate) {
      await auditRow.resolve('accepted', 200, Date.now() - t0, 'Refused: not a linked member')
      return ephemeral(gate.refusal)
    }

    // Kick the dispatch in the background so we can answer Slack within the 3s SLA.
    const dispatchPromise = finishDispatch({
      reportId,
      projectId: report.project_id,
      responseUrl,
      slackUser,
      memberId: gate.userId,
      slackThreadTs: report.slack_message_ts ?? undefined,
      channelId: payload.channel?.id,
      slackMeta: { source: 'slack', slackUserId: slackUser, mushiUserId: gate.userId, triggeredAt: new Date().toISOString() },
    }).catch((err) => {
      log.error('Async dispatch failed', { err: errorForLog(err) })
    })

    waitUntil(dispatchPromise)
    await auditRow.resolve('accepted', 200, Date.now() - t0)
    return ephemeral(':hourglass_flowing_sand: Dispatching fix — PR will land in `/fixes` shortly.')
  })),
)

/** Keep the Deno isolate alive for background promises. */
function waitUntil(p: Promise<unknown>): void {
  if (typeof (globalThis as Record<string, unknown>).EdgeRuntime !== 'undefined') {
    // deno-lint-ignore no-explicit-any
    ;(globalThis as any).EdgeRuntime.waitUntil(p)
  }
}

async function finishPauseStory(input: {
  db: SupabaseClient
  storyId: string
  slackUser: string
  responseUrl?: string
}): Promise<void> {
  const { error } = await input.db
    .from('qa_stories')
    .update({ enabled: false })
    .eq('id', input.storyId)

  const text = error
    ? `:x: Could not pause story — ${escapeMrkdwn(error.message)}`
    : `:pause_button: Story paused by Slack user <@${input.slackUser}>. Re-enable it in the Mushi Mushi console under Robot tests.`

  if (input.responseUrl) {
    await fetch(input.responseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ response_type: 'ephemeral', replace_original: false, text, ...NO_LINK_PREVIEWS }),
    }).catch((err) => log.error('response_url POST failed', { err: errorForLog(err) }))
  }
}

async function finishImproveStory(input: {
  db: SupabaseClient
  storyId: string
  slackUser: string
  responseUrl?: string
}): Promise<void> {
  const text = await improveStoryFromSlack(input.db, input.storyId, {
    supabaseUrl: Deno.env.get('SUPABASE_URL') ?? '',
    serviceKey: Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '',
  })

  if (input.responseUrl) {
    await fetch(input.responseUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ response_type: 'ephemeral', replace_original: false, text, ...NO_LINK_PREVIEWS }),
    }).catch((err) => log.error('response_url POST failed', { err: errorForLog(err) }))
  }
}

interface SlackInteractionPayload {
  type?: string
  trigger_id?: string
  /** view_submission: the submitted modal. */
  view?: {
    callback_id?: string
    private_metadata?: string
    state?: { values?: Record<string, Record<string, { value?: string | null }>> }
  }
  response_url?: string
  /** Enterprise Grid puts the workspace on the user. */
  user?: { id?: string; team_id?: string }
  team?: { id?: string }
  /** A button carries action_id/value; a ⋯ menu also carries selected_option. */
  actions?: Array<{ action_id?: string; value?: string; type?: string; selected_option?: { value?: string } }>
  /** Channel + original message — Slack includes both on block_actions, which
   *  lets us rewrite the card in place without the channels:history scope. */
  channel?: { id?: string }
  message?: {
    ts?: string
    text?: string
    blocks?: unknown[]
    attachments?: Array<{ color?: string; blocks?: unknown[] }>
  }
}

async function finishDispatch(input: {
  reportId: string
  projectId: string
  responseUrl?: string
  slackUser: string
  /** The Mushi member the click acts as (slack-identity.ts). */
  memberId: string
  slackThreadTs?: string
  /** Channel of the card the button sits on: the thread parent lives there. */
  channelId?: string
  slackMeta?: Record<string, unknown>
}) {
  const result = await dispatchFixForReport({
    reportId: input.reportId,
    projectId: input.projectId,
    // Runs as the linked member: dispatch checks their membership again.
    requestedBy: input.memberId,
    userId: input.memberId,
    skipMembershipCheck: false,
    metadata: input.slackMeta,
    // A person pressed the Dispatch button.
    trigger: 'manual',
  })

  // Post a threaded Slack reply via bot if we have the thread timestamp.
  if (input.slackThreadTs) {
    const threadText = result.ok
      ? `:white_check_mark: Fix started by <@${input.slackUser}>. A draft PR will appear in \`/fixes\` shortly.`
      : `:x: Fix dispatch failed — ${escapeMrkdwn(result.message ?? result.code ?? 'unknown error')}`
    await sendBotMessage({
      text: threadText,
      threadTs: input.slackThreadTs,
      // A thread_ts only resolves in its parent's channel. Without this,
      // sendBotMessage falls back to the SLACK_CHANNEL_ID env only, so a
      // project posting to its own slack_channel_id got no_channel.
      channel: input.channelId,
      db: getServiceClient(),
      projectId: input.projectId,
    }).catch((err) => log.error('Threaded reply failed', { err: errorForLog(err) }))
  }

  if (!input.responseUrl) return

  const body = result.ok
    ? {
        response_type: 'ephemeral',
        replace_original: false,
        text: `:white_check_mark: Fix started. Watch progress at \`/fixes\`.`,
      }
    : {
        response_type: 'ephemeral',
        replace_original: false,
        text: `:x: Could not dispatch — ${escapeMrkdwn(result.message ?? result.code ?? 'unknown error')}.`,
      }

  await fetch(input.responseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, ...NO_LINK_PREVIEWS }),
  }).catch((err) => log.error('response_url POST failed', { err: errorForLog(err) }))
}

/** Swap the card's action row for an outcome line so channel state tracks
 *  reality — a resolved report must not keep offering Resolve/Dispatch. */
function blocksWithOutcome(blocks: unknown[], outcomeText: string): unknown[] {
  const out: unknown[] = []
  let swapped = false
  for (const block of withoutDismissConfirm(blocks)) {
    const b = block as { type?: string; block_id?: string }
    if (!swapped && b.type === 'actions' && String(b.block_id ?? '').startsWith('mushi_report_')) {
      out.push({ type: 'context', elements: [{ type: 'mrkdwn', text: outcomeText }] })
      swapped = true
      continue
    }
    out.push(block)
  }
  return swapped ? out : [...blocks, { type: 'context', elements: [{ type: 'mrkdwn', text: outcomeText }] }]
}

async function finishStatusTransition(input: {
  db: SupabaseClient
  reportId: string
  requestedStatus: 'resolved' | 'dismissed'
  slackUser: string
  /** The Mushi member the click acts as. */
  memberId: string
  responseUrl?: string
  channelId?: string
  originalMessage?: {
    ts?: string
    blocks?: unknown[]
    attachments?: Array<{ color?: string; blocks?: unknown[] }>
  }
}): Promise<void> {
  const { data: report } = await input.db
    .from('reports')
    .select('id, project_id, slack_message_ts')
    .eq('id', input.reportId)
    .single()

  if (!report) {
    if (input.responseUrl) {
      await fetch(input.responseUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          response_type: 'ephemeral',
          replace_original: false,
          text: ':x: That report no longer exists.',
        }),
      }).catch((err) => log.error('response_url POST failed', { err: errorForLog(err) }))
    }
    return
  }

  const result = await applyReportStatusTransition(input.db, {
    reportId: input.reportId,
    requestedStatus: input.requestedStatus,
    actor: { kind: 'slack', id: input.slackUser, userId: input.memberId },
  })

  // Somebody closed it before this click: their close told everybody and changed the card.
  const faster = result.ok && !result.changed ? somebodyWasFaster(result.previousStatus) : null

  const verb = input.requestedStatus === 'resolved' ? 'Resolved' : 'Dismissed'
  const emoji = input.requestedStatus === 'resolved' ? ':white_check_mark:' : ':wastebasket:'

  // Closing from the card stops the fix still running on it, as the console's close does (ADR 0104).
  let stopLine: string | null = null
  if (result.ok && result.changed && closesReport(result.previousStatus, result.storedStatus)) {
    const res = await stopWorkOnClose(input.db, [input.reportId], {
      now: new Date(),
      closedAs: result.storedStatus,
      cancelCloud: cancelCloudAgentAttempt,
    })
    const stop = res.byReport.get(input.reportId)
    stopLine = stop ? closeStopMessage(stop) : null
    for (const s of res.stopped) {
      await logAudit(input.db, s.projectId, input.memberId, 'fix_dispatch.cancelled', 'work_claim', s.id, {
        source: 'report_closed', via: 'slack', lane: s.lane, report_id: s.reportId, kind: s.kind, closed_as: result.storedStatus,
      }).catch(() => {})
    }
  }

  // Rewrite the card in place: action row → outcome line. Uses the message
  // blocks Slack included in the interaction payload, so no history scope
  // is needed. Best-effort — the threaded note below is the audit record.
  const cardTs = input.originalMessage?.ts
  if (result.ok && result.changed && cardTs && input.channelId) {
    const outcomeText = `${emoji} *${verb}* by <@${input.slackUser}> · ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC`
    const msg = input.originalMessage!
    const updated: { attachments?: unknown[]; blocks?: unknown[] } = {}
    if (msg.attachments?.length) {
      updated.attachments = msg.attachments.map((att) =>
        att?.blocks?.length ? { ...att, blocks: blocksWithOutcome(att.blocks, outcomeText) } : att,
      )
    } else if (msg.blocks?.length) {
      updated.blocks = blocksWithOutcome(msg.blocks, outcomeText)
    }
    if (updated.attachments || updated.blocks) {
      await updateReportMessage({
        channel: input.channelId,
        ts: cardTs,
        attachments: updated.attachments,
        blocks: updated.blocks,
        text: `${verb} by ${input.slackUser}`,
        db: input.db,
        projectId: report.project_id,
      }).catch((err) => log.error('Card update failed', { err: errorForLog(err) }))
    }
  }

  // Threaded audit note so channel history shows who acted and when.
  if (result.ok && result.changed && report.slack_message_ts) {
    await sendBotMessage({
      text: `${emoji} ${verb} by <@${input.slackUser}> from Slack.${stopLine ? ` ${stopLine}` : ''}`,
      threadTs: report.slack_message_ts,
      // Same channel as the card (see finishDispatch).
      channel: input.channelId,
      db: input.db,
      projectId: report.project_id,
    }).catch((err) => log.error('Threaded reply failed', { err: errorForLog(err) }))
  }

  if (!input.responseUrl) return
  const body = result.ok
    ? {
        response_type: 'ephemeral',
        replace_original: false,
        text: faster ?? `${emoji} ${verb}. The reporter has been notified.${stopLine ? ` ${stopLine}` : ''}`,
      }
    : {
        response_type: 'ephemeral',
        replace_original: false,
        text: `:x: Could not update — ${escapeMrkdwn(result.message)}.`,
      }
  await fetch(input.responseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, ...NO_LINK_PREVIEWS }),
  }).catch((err) => log.error('response_url POST failed', { err: errorForLog(err) }))
}

function ephemeral(text: string): Response {
  return new Response(JSON.stringify({ response_type: 'ephemeral', text }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  })
}

const DISMISS_CONFIRM_PREFIX = 'mushi_dismiss_confirm_'

/** The card with a "Dismiss / Cancel" row right under its buttons (once). */
function withDismissConfirm(blocks: unknown[], reportId: string): unknown[] {
  const base = withoutDismissConfirm(blocks)
  const row = [
    { type: 'context', block_id: `${DISMISS_CONFIRM_PREFIX}note_${reportId}`.slice(0, 255), elements: [{ type: 'mrkdwn', text: 'Dismiss this report? It is marked noise, a duplicate or won’t fix, and the reporter is told.' }] },
    {
      type: 'actions',
      block_id: `${DISMISS_CONFIRM_PREFIX}${reportId}`.slice(0, 255),
      elements: [
        { type: 'button', style: 'danger', text: { type: 'plain_text', text: 'Dismiss', emoji: true }, action_id: `dismiss_report:${reportId}`, value: reportId },
        { type: 'button', text: { type: 'plain_text', text: 'Cancel', emoji: true }, action_id: `dismiss_cancel:${reportId}`, value: reportId },
      ],
    },
  ]
  const at = base.findIndex((b) => String((b as { block_id?: string }).block_id ?? '').startsWith('mushi_report_'))
  return at >= 0 ? [...base.slice(0, at + 1), ...row, ...base.slice(at + 1)] : [...base, ...row]
}

/** The card without its "Dismiss / Cancel" row. */
function withoutDismissConfirm(blocks: unknown[]): unknown[] {
  return blocks.filter((b) => !String((b as { block_id?: string }).block_id ?? '').startsWith(DISMISS_CONFIRM_PREFIX))
}

/** `${sessionId}:${confirmToken}` — session ids are UUIDs, tokens are opaque. */
function parseVoiceActionValue(value: string | undefined): { sessionId: string; token: string } | null {
  if (!value) return null
  const idx = value.indexOf(':')
  if (idx <= 0 || idx === value.length - 1) return null
  return { sessionId: value.slice(0, idx), token: value.slice(idx + 1) }
}

/** Swap the voice card's button row for an outcome line so a confirmed or
 *  cancelled transcript never keeps offering Confirm/Cancel. */
function voiceBlocksWithOutcome(blocks: unknown[], outcomeText: string): unknown[] {
  const out: unknown[] = []
  let swapped = false
  for (const block of blocks) {
    const b = block as { type?: string; block_id?: string }
    if (!swapped && b.type === 'actions' && String(b.block_id ?? '').startsWith('mushi_voice_')) {
      out.push({ type: 'context', elements: [{ type: 'mrkdwn', text: outcomeText }] })
      swapped = true
      continue
    }
    out.push(block)
  }
  return swapped ? out : [...blocks, { type: 'context', elements: [{ type: 'mrkdwn', text: outcomeText }] }]
}

async function finishVoiceDecision(input: {
  db: SupabaseClient
  decision: 'confirm' | 'cancel'
  sessionId: string
  token: string
  slackUser: string
  /** The Mushi member the click acts as: recorded as the confirmer. */
  memberId: string
  responseUrl?: string
  originalMessage?: { ts?: string; blocks?: unknown[] }
}): Promise<void> {
  const actor = input.memberId
  let outcomeText: string
  if (input.decision === 'confirm') {
    const result = await confirmVoice(input.db, { sessionId: input.sessionId, token: input.token, actor })
    outcomeText = result.ok
      ? `:white_check_mark: *Confirmed* by <@${input.slackUser}> — ${escapeMrkdwn(result.message)}` +
        (result.reportId ? voiceReportLinkSuffix(result.reportId) : '')
      : `:x: Could not confirm — ${escapeMrkdwn(result.message)}`
  } else {
    const result = await cancelVoice(input.db, { sessionId: input.sessionId, token: input.token, actor })
    outcomeText = result.ok
      ? `:wastebasket: *Cancelled* by <@${input.slackUser}> — ${escapeMrkdwn(result.message)}`
      : `:x: Could not cancel — ${escapeMrkdwn(result.message)}`
  }

  if (!input.responseUrl) return
  const blocks = input.originalMessage?.blocks?.length
    ? voiceBlocksWithOutcome(input.originalMessage.blocks, outcomeText)
    : [{ type: 'section', text: { type: 'mrkdwn', text: outcomeText } }]
  await fetch(input.responseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ replace_original: true, text: outcomeText, blocks, ...NO_LINK_PREVIEWS }),
  }).catch((err) => log.error('response_url POST failed', { err: errorForLog(err) }))
}

function voiceReportLinkSuffix(reportId: string): string {
  const link = buildReportDeepLink(reportId)
  return link ? ` · <${link}|open report>` : ` · report \`${reportId.slice(0, 8)}\``
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The project a clicked row belongs to; null when the id is not a row. */
async function projectOf(
  db: SupabaseClient,
  table: 'reports' | 'qa_stories' | 'voice_intake_sessions',
  id: string,
): Promise<string | null> {
  if (!UUID_RE.test(id)) return null
  const { data } = await db.from(table).select('project_id').eq('id', id).maybeSingle()
  return (data as { project_id?: string } | null)?.project_id ?? null
}

/**
 * The member this click acts as on the project (ADR 0093), or the ephemeral
 * text to refuse it with. On success an audit row records the member id
 * before anything runs.
 */
async function actAsMember(
  db: SupabaseClient,
  payload: SlackInteractionPayload,
  projectId: string,
  action: string,
  resourceId: string,
): Promise<{ userId: string } | { refusal: string }> {
  const actor = slackActorOf(payload)
  const member = await slackMemberForProject(db, actor, projectId)
  if (!member.ok) return { refusal: await slackRefusalText(db, actor, member, Deno.env.get('ADMIN_BASE_URL')) }
  await logAudit(db, projectId, member.userId, 'slack.action', 'slack_action', resourceId, {
    action,
    slack_user_id: actor.slackUserId,
    slack_team_id: actor.teamId,
  }).catch((err) => log.warn('slack action audit failed', { action, err: errorForLog(err) }))
  return { userId: member.userId }
}

/** An ephemeral refusal for a click on a row, or null when a linked member may act. */
async function refuseUnlessMember(
  db: SupabaseClient,
  payload: SlackInteractionPayload,
  table: 'reports' | 'qa_stories',
  id: string,
  action: string,
): Promise<Response | null> {
  const projectId = await projectOf(db, table, id)
  if (!projectId) return ephemeral(':x: That item no longer exists.')
  const gate = await actAsMember(db, payload, projectId, action, id)
  return 'refusal' in gate ? ephemeral(gate.refusal) : null
}

/** A modal field error is plain text (no links, at most 150 characters): mrkdwn links become "label: url". */
function modalError(text: string): string {
  return text.replace(/<([^|>]+)\|([^>]+)>/g, '$2: $1').slice(0, 150)
}

async function finishApprovalDecision(input: {
  db: SupabaseClient
  approvalId: string
  decision: 'approve' | 'decline'
  actor: ReturnType<typeof slackActorOf>
  responseUrl?: string
  originalMessage?: { blocks?: unknown[]; text?: string }
}): Promise<void> {
  const result = await decideApprovalFromSlack(
    input.db,
    { approvalId: input.approvalId, decision: input.decision, actor: input.actor },
    { approve: apiApproveRunner(Deno.env.get('SUPABASE_URL'), Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')) },
  )
  let text = result.text
  if (!result.ok && result.refusal) {
    text = await slackRefusalText(input.db, input.actor, result.refusal, Deno.env.get('ADMIN_BASE_URL'))
  }
  if (result.ok) {
    await logAudit(input.db, result.projectId, result.approverUserId, 'slack.action', 'approval', input.approvalId, {
      action: `approval_${input.decision}`,
      slack_user_id: input.actor.slackUserId,
      slack_team_id: input.actor.teamId,
    }).catch((err) => log.warn('slack approval audit failed', { err: errorForLog(err) }))
  }
  if (!input.responseUrl) return
  // A decided card loses its buttons; a refusal is told only to the clicker.
  const blocks = input.originalMessage?.blocks
  const body = result.ok && blocks?.length
    ? {
        replace_original: true,
        text,
        blocks: [
          ...blocks.filter((b) => !String((b as { block_id?: string }).block_id ?? '').startsWith('mushi_approval_')),
          { type: 'context', elements: [{ type: 'mrkdwn', text }] },
        ],
      }
    : { response_type: 'ephemeral', replace_original: false, text }
  await fetch(input.responseUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, ...NO_LINK_PREVIEWS }),
  }).catch((err) => log.error('response_url POST failed', { err: errorForLog(err) }))
}
