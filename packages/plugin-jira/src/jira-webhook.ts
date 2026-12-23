/**
 * packages/plugin-jira/src/jira-webhook.ts
 *
 * Inbound Jira → Mushi webhook receiver.
 *
 * Jira POSTs a signed event here. The receiver
 *   1. verifies the HMAC signature in `X-Hub-Signature` (`sha256=<hex>`),
 *   2. drops a repeated delivery (`X-Atlassian-Webhook-Identifier` stays the
 *      same across Jira's retries),
 *   3. asks Jira for the issue's `mushi.reportId` property, which client.ts set
 *      when it created the issue. An admin webhook never carries properties:
 *      only Atlassian Connect apps can ask for them (`propertyKeys`),
 *   4. when the issue moved to done and Jira says it was fixed, marks an open
 *      report `fixed` (shown as Live until a check or a person confirms it).
 *      Anything else ("Won't do", "Duplicate", a status name we do not know)
 *      only leaves a team note: closing a report tells its reporter,
 *   5. keeps a new Jira comment as a team note the reporter does not see.
 *
 * Setup in Jira: Settings → System → WebHooks → Create
 *   URL:    https://your-plugin-host/jira/webhook
 *   Secret: the value you pass as `opts.secret`
 *   Events: Issue updated, Comment created. Leave "Exclude body" off.
 *
 * https://developer.atlassian.com/cloud/jira/platform/webhooks/
 */

import { createHmac, timingSafeEqual } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { withRetry } from '@mushi-mushi/plugin-sdk'
import { JiraClient } from './client.js'
import type { JiraTokens } from './oauth.js'

// ─── Public interface ────────────────────────────────────────────────────────

export interface JiraWebhookReceiverOptions {
  /** Webhook secret configured in the Jira WebHook registration form. */
  secret: string
  /** Mushi REST API base URL, e.g. `https://dxptnwrhwsqckaftyymj.supabase.co/functions/v1/api`. */
  apiEndpoint: string
  /** Mushi API key of the project, with the `mcp:write` scope. */
  apiKey: string
  /** Mushi project ID this receiver is operating under. */
  projectId: string
  /** Current Jira tokens (`read:jira-work`). Called per event, so you can refresh an expired one here. */
  getTokens: () => JiraTokens | Promise<JiraTokens>
  /** Override fetch for tests. */
  fetchImpl?: typeof fetch
}

/** Deliveries remembered to recognise Jira's retries (up to five, 5 to 15 minutes apart). */
const REMEMBERED_DELIVERIES = 1_000

/**
 * Creates a Node.js `(req, res)` handler that ingests Jira webhook events and
 * mirrors relevant state changes back to Mushi.
 *
 * Mount it at the path you register in Jira, before any body parser: the
 * signature covers the raw body.
 *   `app.post('/jira/webhook', createJiraWebhookReceiver(opts))`
 *
 * It answers Jira as soon as the signature is checked and works after that, so
 * Jira does not send an event again when a later step fails; the error is logged.
 */
export function createJiraWebhookReceiver(
  opts: JiraWebhookReceiverOptions,
): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const seen = new Set<string>()

  return async function jiraWebhookHandler(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    // Collect request body
    const chunks: Buffer[] = []
    await new Promise<void>((resolve, reject) => {
      req.on('data', (c: Buffer) => chunks.push(c))
      req.on('end', resolve)
      req.on('error', reject)
    })
    const rawBody = Buffer.concat(chunks).toString('utf8')

    if (!rawBody) {
      console.error('[mushi-plugin-jira] a delivery without a body was refused: turn off "Exclude body" on the webhook in Jira')
      respond(res, 400, { ok: false, error: 'no_body' })
      return
    }

    if (!verifyJiraSignature(rawBody, pickHeader(req.headers, 'x-hub-signature') ?? '', opts.secret)) {
      respond(res, 401, { ok: false, error: 'signature_mismatch' })
      return
    }

    let payload: JiraWebhookPayload
    try {
      payload = JSON.parse(rawBody) as JiraWebhookPayload
    } catch {
      respond(res, 400, { ok: false, error: 'invalid_json' })
      return
    }

    respond(res, 200, { ok: true })

    const delivery = pickHeader(req.headers, 'x-atlassian-webhook-identifier')
    if (delivery) {
      if (seen.has(delivery)) return
      seen.add(delivery)
      if (seen.size > REMEMBERED_DELIVERIES) seen.delete(seen.values().next().value!)
    }

    processJiraEvent(payload, opts).catch((err) => {
      console.error('[mushi-plugin-jira] webhook processing error', err instanceof Response ? `HTTP ${err.status}` : String(err))
    })
  }
}

// ─── Internal payload shapes ─────────────────────────────────────────────────

interface JiraWebhookPayload {
  /** When it happened, in milliseconds. */
  timestamp?: number
  webhookEvent?: string
  issue?: {
    key?: string
    fields?: {
      status?: {
        name?: string
        statusCategory?: { key?: string }
      }
      resolution?: { name?: string } | null
    }
  }
  changelog?: {
    items?: Array<{ field?: string }>
  }
  comment?: {
    author?: { displayName?: string }
    body?: unknown
  }
}

// ─── Event processor ─────────────────────────────────────────────────────────

/** A report in one of these is closed: Jira has nothing to add, and `fixed` must not undo a dismissal or a confirmation. */
const CLOSED_REPORT_STATUSES = new Set(['fixed', 'resolved', 'verified', 'dismissed'])
/** Jira's done category also holds "Won't do" and "Duplicate". Only these words, as the resolution or else the status name, say it was fixed. */
const SAYS_FIXED = new Set(['done', 'fixed', 'resolved', 'complete', 'completed'])
const NOT_FIXED_STATUS = /won['’]?t|cancel|duplicate|reject|declin|invalid|reproduce|abandon/i
/** The comment handler.ts writes to Jira on `fix.applied`; Mushi knows that already. */
const OWN_COMMENT = 'Mushi fix applied:'
/** The api's limit for a team note. */
const NOTE_MAX = 4_000

async function processJiraEvent(payload: JiraWebhookPayload, opts: JiraWebhookReceiverOptions): Promise<void> {
  const { webhookEvent: event, issue, comment } = payload
  const key = issue?.key
  if (!key) return

  const status = issue.fields?.status
  const movedToDone =
    event === 'jira:issue_updated' &&
    status?.statusCategory?.key === 'done' &&
    (payload.changelog?.items ?? []).some((i) => i.field === 'status')
  const text = event === 'comment_created' && typeof comment?.body === 'string' ? comment.body : ''
  const newComment = text !== '' && !text.startsWith(OWN_COMMENT)
  if (!movedToDone && !newComment) return

  const f = opts.fetchImpl ?? fetch
  const jira = new JiraClient(await opts.getTokens(), f)
  const reportId = await withRetry(() => jira.getReportId(key))
  if (!reportId) return // not an issue we opened

  const mushi = (method: string, path: string, body?: Record<string, unknown>) =>
    withRetry(async () => {
      const res = await f(`${opts.apiEndpoint.replace(/\/$/, '')}${path}`, {
        method,
        headers: {
          'Content-Type': 'application/json',
          'X-Mushi-Api-Key': opts.apiKey,
          'X-Mushi-Project': opts.projectId,
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      })
      if (!res.ok) throw res
      return (await res.json()) as { data?: { status?: string; reopened_at?: string | null } }
    })
  const update = (body: { status?: 'fixed'; note: string }) =>
    mushi('PATCH', `/v1/admin/reports/${encodeURIComponent(reportId)}`, body)

  if (newComment) {
    const cut = `\n\n[cut, the rest is on ${key} in Jira]`
    const note = `${comment?.author?.displayName ?? 'Someone'} commented on ${key} in Jira:\n\n${text}`
    await update({ note: note.length > NOTE_MAX ? note.slice(0, NOTE_MAX - cut.length) + cut : note })
    return
  }

  const { data: report } = await mushi('GET', `/v1/admin/reports/${encodeURIComponent(reportId)}`)
  if (CLOSED_REPORT_STATUSES.has(report?.status ?? '')) return
  // Someone reopened the report after this move: an old message sent again does not close it.
  if (report?.reopened_at && payload.timestamp && Date.parse(report.reopened_at) > payload.timestamp) return

  const name = status?.name ?? 'Done'
  const resolution = issue.fields?.resolution?.name
  const fixed = !NOT_FIXED_STATUS.test(name) && SAYS_FIXED.has((resolution ?? name).toLowerCase())
  await update(
    fixed
      ? { status: 'fixed', note: `Jira issue ${key} moved to "${name}".` }
      : {
          note:
            `Jira issue ${key} moved to "${name}"${resolution ? ` with the resolution "${resolution}"` : ''}. ` +
            'That does not say the bug was fixed, so this report is not closed here.',
        },
  )
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

/**
 * Verify a Jira HMAC-SHA256 webhook signature.
 *
 * Jira Cloud sends `X-Hub-Signature: method=<hex>`, today always `sha256`. Any
 * other method is refused. The comparison takes constant time.
 */
function verifyJiraSignature(rawBody: string, header: string, secret: string): boolean {
  if (!header.startsWith('sha256=')) return false
  const hexPart = header.slice(7)
  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex')
  if (expected.length !== hexPart.length) return false
  try {
    return timingSafeEqual(
      Buffer.from(expected, 'hex'),
      Buffer.from(hexPart, 'hex'),
    )
  } catch {
    return false
  }
}

function pickHeader(
  headers: IncomingMessage['headers'],
  name: string,
): string | undefined {
  const v = headers[name.toLowerCase()]
  return Array.isArray(v) ? v[0] : v
}

function respond(res: ServerResponse, status: number, body: object): void {
  res.statusCode = status
  res.setHeader('Content-Type', 'application/json')
  res.end(JSON.stringify(body))
}
