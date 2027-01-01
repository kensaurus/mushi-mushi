/**
 * FILE: packages/server/supabase/functions/_shared/slack.ts
 * PURPOSE: Slack delivery helper. Two delivery paths:
 *
 *   1. WEBHOOK PATH (legacy, still supported for backwards-compat):
 *      `sendSlackNotification(webhookUrl, payload)` / `sendSlackText(webhookUrl, text)`
 *      Uses incoming webhook URLs stored per project in `slack_webhook_url`.
 *      Pros: simple, no auth. Cons: no thread replies, no `ts` tracking.
 *
 *   2. BOT PATH (recommended, new default):
 *      `sendBotMessage({ channel, blocks, text, threadTs? })`
 *      Uses `chat.postMessage` with SLACK_BOT_TOKEN (xoxb-).
 *      Returns `{ ok, ts }` — the `ts` can be stored on the report row
 *      and used to post threaded follow-up messages (fix dispatched, PR link).
 *
 * Threading flow
 * --------------
 *   classify-report/fast-filter
 *     → sendBotMessage → stores ts → reports.slack_message_ts
 *   slack-interactions (Dispatch fix button)
 *     → sendBotMessage({ threadTs: report.slack_message_ts })  ← threaded reply
 *   fix-worker / copilot
 *     → sendBotMessage({ threadTs }) once PR is opened
 *
 * Block layout (report notifications)
 * ------------------------------------
 *   header          — severity + category + project (the one visible heading)
 *   section         — bold summary (+ optional screenshot)
 *   context         — icon chips: location, confidence, reporter, env, page link
 *   actions         — Triage →, Dispatch fix (or Install GitHub App / Enable
 *                     Autofix), Resolve ✓, and a ⋯ menu: Reply to reporter, Dismiss…
 *   context         — report id (+ session id)
 *
 * Delivery posts top-level blocks, never a legacy attachment (2026-11-20): with
 * an attachment Slack renders the top-level `text` as a visible line above the
 * card, so the heading showed twice. `text` stays the notification fallback.
 *
 * Reporter (2026-11-20): the project owner as "kenji (owner)", anyone else by
 * initials ("K. S.") or "a user", an anonymous reporter as "anonymous", a
 * Sentry report as "Sentry". A full name never reaches the channel.
 *
 * Security note:
 *   SLACK_BOT_TOKEN must be the Bot User OAuth Token (xoxb-*) for `chat.postMessage`.
 *   Do NOT put it in the repo or in project_settings — keep it as a Supabase secret.
 */

import { AI_PART, hasSlackAiBlock, slackAiBlock, slackAiMetadata, slackTextAiBlocks, withPlainAiNotice, aiNamedField, type AiPart } from './ai-text-mark.ts'
import { DISCORD_NO_MENTIONS, escapeMrkdwn, oneLine, slackCode, slackCodeBlock, slackLink, slackText } from './chat-text.ts'
import { contextLine, mrkdwn } from './slack-rich.ts'
import { fetchWithTimeout } from './http.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { isOperatorProject } from './operator-gate.ts'
import { noAnswer } from './no-answer.ts'
import { NO_LINK_PREVIEWS } from './ops-slack.ts'

const slackLog = log.child('slack')

export interface SlackReportPayload {
  projectName: string
  category: string
  severity: string
  summary: string
  reporterToken: string
  pageUrl: string
  reportId: string
  /** Project UUID — scopes the Triage deep link (`?project=`) and resolves
   *  the per-project vaulted bot token. */
  projectId?: string | null
  /** Optional fields for richer messages (added in production-hardening pass) */
  /** The report has a screenshot. The card names it and links to the report; it never carries the image or a link to it. */
  hasScreenshot?: boolean
  /** Human-readable display name from end_users.display_name */
  reporterDisplayName?: string | null
  /** True when identity is JWT-verified */
  reporterVerified?: boolean
  /** True when the reporter is the project's owner (end_users.email_hash = the owner's): the only name shown. */
  reporterIsOwner?: boolean
  sessionId?: string | null
  confidence?: number | null
  component?: string | null
  /** How many times this fingerprint has been seen (dedup count) */
  dedupCount?: number
  /** Sentry issue URL for cross-linking */
  sentryIssueUrl?: string | null
  /** Is the GitHub App installed? Drives Dispatch fix button preflight */
  githubAppInstalled?: boolean
  /** Is autofix enabled? */
  autofixEnabled?: boolean
  /** Stage-2 plain-language headline ("Checkout button does nothing"). */
  title?: string | null
  /** Coarse product-area tag from Stage 2 ("Checkout", "Auth", …). */
  area?: string | null
  /** One-line likely root cause from Stage 2. */
  rootCause?: string | null
  /** Reporter's app version + SDK provenance. */
  appVersion?: string | null
  sdkPackage?: string | null
  sdkVersion?: string | null
  /** Release/environment from the linked Sentry event, when present. */
  sentryRelease?: string | null
  sentryEnvironment?: string | null
  /** Evidence volume — chips render only when > 0. */
  consoleErrorCount?: number
  failedRequestCount?: number
  reproStepsCount?: number
  /**
   * False when no model wrote the summary (a heuristic classification).
   * Otherwise the card carries the AI-generated line (EU AI Act Art. 50).
   */
  aiWritten?: boolean
}

interface SlackTextPayload {
  text: string
  /** The part of `text` an AI wrote; the message then carries the AI-generated line and marker. */
  ai?: AiPart
}

type SlackPayload = SlackReportPayload | SlackTextPayload

const SEVERITY_EMOJI: Record<string, string> = {
  critical: '\u{1F6A8}',
  high: '\u{1F534}',
  medium: '\u{1F7E1}',
  low: '\u{1F535}',
}

function isReportPayload(p: SlackPayload): p is SlackReportPayload {
  return typeof (p as SlackReportPayload).reportId === 'string'
}

function adminBaseUrl(): string | null {
  const raw = Deno.env.get('ADMIN_BASE_URL')
  if (!raw) return null
  return raw.replace(/\/$/, '')
}

/** Human-readable severity label for headers and fallback text. */
function titleCaseSeverity(severity: string): string {
  if (!severity) return 'Unknown'
  return severity.charAt(0).toUpperCase() + severity.slice(1).toLowerCase()
}

/** True for a page on Sentry itself: the issue, not the page the bug is on. */
function isSentryPage(pageUrl: string): boolean {
  try {
    return /(^|\.)sentry\.io$/.test(new URL(pageUrl).hostname.toLowerCase())
  } catch {
    return false
  }
}

/** The environment Sentry gave, else a guess from the reporter's page; null when neither says. */
function environmentLabel(payload: Pick<SlackReportPayload, 'pageUrl' | 'sentryEnvironment'>): string | null {
  const stated = payload.sentryEnvironment?.trim()
  if (stated) return `:globe_with_meridians: ${slackText(stated.charAt(0).toUpperCase() + stated.slice(1), 40)}`
  if (!payload.pageUrl || isSentryPage(payload.pageUrl)) return null
  try {
    const host = new URL(payload.pageUrl).hostname.toLowerCase()
    if (host === 'localhost' || host === '127.0.0.1' || host.endsWith('.local')) {
      return ':hammer_and_wrench: Local'
    }
    if (/staging|stage|preview|dev\.|sandbox|test\./.test(host)) {
      return ':test_tube: Staging'
    }
    return ':globe_with_meridians: Production'
  } catch {
    return null
  }
}

/** The affected page: site and path, so the reader sees where the link goes. */
function pageLink(pageUrl: string): string {
  let url: URL
  try {
    url = new URL(pageUrl)
  } catch {
    return slackText(pageUrl, 48)
  }
  if (!/^https?:$/.test(url.protocol)) return slackText(pageUrl, 60)
  // A long site keeps its end, the part that says whose it is.
  const site = url.host.length > 60 ? `…${url.host.slice(-59)}` : url.host
  const tab = url.searchParams.get('tab')
  const label = `${site}${url.pathname === '/' ? '' : url.pathname}${tab ? ` › ${tab}` : ''}`
  return slackLink(pageUrl, slackText(label, 160))
}

/** Initials of a display name ("Kenji Sakuramoto" → "K. S."), or null when it has no letters. */
function initials(name: string): string | null {
  const firsts = name
    .trim()
    .split(/\s+/)
    .map((w) => Array.from(w.replace(/[^\p{L}\p{N}]/gu, ''))[0])
    .filter((ch): ch is string => Boolean(ch))
  return firsts.length ? firsts.slice(0, 3).map((ch) => `${ch.toUpperCase()}.`).join(' ') : null
}

/**
 * Who reported it, without a stranger's name: the project owner by first name
 * ("kenji (owner)"), anyone else by initials or "a user", no identity as
 * "anonymous", Mushi Mushi's own intakes by their source.
 * @internal Exported for tests.
 */
export function reporterLabel(payload: Pick<SlackReportPayload, 'reporterDisplayName' | 'reporterIsOwner' | 'reporterToken'>): string {
  const token = payload.reporterToken ?? ''
  if (token === 'sentry-webhook') return 'Sentry'
  if (token === 'voice-intake') return 'voice note'
  if (token.startsWith('cron:')) return 'scheduled check'
  const name = payload.reporterDisplayName?.trim()
  if (name && payload.reporterIsOwner) return `${name.split(/\s+/)[0].toLowerCase()} (owner)`
  if (name) return initials(name) ?? 'a user'
  return 'anonymous'
}

/** What broke, in one line: the plain-language title, else the technical summary. */
function reportHeadline(payload: SlackReportPayload): string {
  return oneLine(payload.title ?? '') || oneLine(payload.summary ?? '') || `New ${oneLine(payload.category)} report`
}

/** The one line a push notification shows: the app and what broke, then how bad it is. */
export function buildReportFallbackText(payload: SlackReportPayload): string {
  const emoji = SEVERITY_EMOJI[payload.severity] ?? '\u{26AA}'
  const dedup = payload.dedupCount && payload.dedupCount > 1 ? `, ${payload.dedupCount}×` : ''
  return `${emoji} ${slackText(payload.projectName, 100)}: ${slackText(reportHeadline(payload), 150)} (${slackText(`${payload.severity} ${payload.category}`, 60)}${dedup})`
}

/** How bad, which app, where in it: the line under the title. */
function buildTriageLine(payload: SlackReportPayload): string {
  const parts = [`*${slackText(`${titleCaseSeverity(payload.severity)} ${payload.category}`, 60)}*`, slackText(payload.projectName, 100)]
  if (payload.dedupCount && payload.dedupCount > 1) parts.push(`:repeat: ${payload.dedupCount}×`)
  if (payload.area) parts.push(`:round_pushpin: ${slackText(payload.area, 150)}`)
  const env = environmentLabel(payload)
  if (env) parts.push(env)
  return parts.join('  ·  ')
}

/** Who reported it and where to look. Only what is known. */
function buildDetailLine(payload: SlackReportPayload): string {
  const parts = [`:bust_in_silhouette: ${slackText(reporterLabel(payload), 60)}`]
  // ADR 0133: the model's own confidence is never shown as a number, here either.
  const sentryPage = isSentryPage(payload.pageUrl)
  if (payload.pageUrl && !sentryPage) parts.push(`:link: ${pageLink(payload.pageUrl)}`)
  if (payload.component && payload.component !== payload.area) parts.push(`:file_folder: ${slackText(payload.component, 150)}`)
  const sentryUrl = payload.sentryIssueUrl ?? (sentryPage ? payload.pageUrl : null)
  if (sentryUrl) parts.push(`:rotating_light: ${slackLink(sentryUrl, 'Sentry issue')}`)
  const release = payload.sentryRelease ?? payload.appVersion
  if (release) parts.push(`:package: \`${slackCode(release, 100)}\``)
  return parts.join('  ·  ')
}

/** The evidence waiting in the report, or '' when it came without any. */
function buildEvidenceLine(payload: SlackReportPayload): string {
  const parts: string[] = []
  if (payload.consoleErrorCount && payload.consoleErrorCount > 0) parts.push(`:x: ${payload.consoleErrorCount} console error${payload.consoleErrorCount === 1 ? '' : 's'}`)
  if (payload.failedRequestCount && payload.failedRequestCount > 0) parts.push(`:no_entry: ${payload.failedRequestCount} failed request${payload.failedRequestCount === 1 ? '' : 's'}`)
  if (payload.reproStepsCount && payload.reproStepsCount > 0) parts.push(`:footprints: ${payload.reproStepsCount}-step repro`)
  if (payload.hasScreenshot) parts.push(':camera_with_flash: screenshot')
  return parts.join('  ·  ')
}

/** A model that found no cause says so in words ("The root cause is unknown…"): nothing for the card. */
const NO_CAUSE = /^(?:(?:the )?(?:likely |exact )?(?:root )?cause (?:is |remains |cannot |could not )?(?:unknown|unclear|undetermined|not (?:known|clear|determined)|be determined)\b|(?:unknown|unclear|undetermined|n\/a|none)(?=\s*(?:$|[.,;:\u2014-]|from\b|based on\b|without\b)))/i

/** Admin deep link for a report; carries `?project=` so the console opens in
 *  the right project context instead of the viewer's last-pinned one. */
export function buildReportDeepLink(reportId: string, projectId?: string | null): string | null {
  const base = adminBaseUrl()
  if (!base) return null
  const url = `${base}/reports/${encodeURIComponent(reportId)}`
  return projectId ? `${url}?project=${encodeURIComponent(projectId)}` : url
}

export function buildReportBlocks(payload: SlackReportPayload): unknown[] {
  const base = adminBaseUrl()
  const reportUrl = buildReportDeepLink(payload.reportId, payload.projectId)
  const severityBadge = SEVERITY_EMOJI[payload.severity] ?? '\u{26AA}'
  const canDispatch = payload.githubAppInstalled !== false && payload.autofixEnabled !== false
  const setupUrl = base ? `${base}/integrations/config` : null

  // What broke is the heading; how bad and where is the line under it.
  const headline = reportHeadline(payload)
  const blocks: unknown[] = [
    { type: 'header', text: { type: 'plain_text', text: truncate(`${severityBadge} ${headline}`, 150), emoji: true } },
    contextLine(buildTriageLine(payload)),
  ]

  const title = payload.title?.trim()
  const summary = payload.summary?.trim()
  const cause = payload.rootCause?.trim()
  const lines: string[] = []
  // The heading is cut at 150 characters: a longer one is in full here.
  if (summary && (summary !== headline || summary.length > 140)) lines.push(slackText(summary, 300))
  if (cause && !NO_CAUSE.test(cause)) lines.push(`> *Likely cause*\n> ${slackText(cause, 220)}`)
  if (lines.length) blocks.push({ type: 'section', text: mrkdwn(lines.join('\n')) })

  blocks.push(contextLine(buildDetailLine(payload)))
  const evidence = buildEvidenceLine(payload)
  if (evidence) blocks.push(contextLine(evidence))

  // CTAs: Triage always; Dispatch or Setup as second button
  if (reportUrl) {
    const actionElements: unknown[] = [
      {
        type: 'button',
        style: 'primary',
        text: { type: 'plain_text', text: 'Triage →', emoji: true },
        url: reportUrl,
        action_id: `open_report:${payload.reportId}`,
      },
    ]

    if (canDispatch) {
      actionElements.push({
        type: 'button',
        text: { type: 'plain_text', text: 'Start a fix', emoji: true },
        action_id: `dispatch_fix:${payload.reportId}`,
        value: payload.reportId,
        confirm: {
          title: { type: 'plain_text', text: 'Start an automatic fix?' },
          text: {
            type: 'mrkdwn',
            text: `Open a draft PR for this report?`,
          },
          confirm: { type: 'plain_text', text: 'Dispatch' },
          deny: { type: 'plain_text', text: 'Cancel' },
        },
      })
    } else if (setupUrl) {
      actionElements.push({
        type: 'button',
        text: {
          type: 'plain_text',
          text: payload.githubAppInstalled === false
            ? 'Install GitHub App'
            : 'Enable Autofix',
          emoji: true,
        },
        url: setupUrl,
        action_id: `setup_autofix:${payload.reportId}`,
      })
    }

    // Routine calls straight from the channel — no console round-trip.
    // Handled by the slack-interactions edge function via the shared
    // report-transition contract (same side effects as the console PATCH).
    actionElements.push({
      type: 'button',
      text: { type: 'plain_text', text: 'Resolve ✓', emoji: true },
      action_id: `resolve_report:${payload.reportId}`,
      value: payload.reportId,
    })

    // Three buttons at most; the rest in a ⋯ menu. A menu option carries no
    // confirm, so Dismiss… adds a "Dismiss / Cancel" row under the card's
    // buttons first (slack-interactions, `dismiss_report_ask`).
    const more: unknown[] = []
    // Answer the person who reported it, from the channel (Plan 018 §3).
    // Only for reports filed through the SDK widget: nobody else can read it.
    if (/^rk1_[0-9a-f]{64}$/.test(payload.reporterToken ?? '')) {
      more.push({ text: { type: 'plain_text', text: 'Reply to reporter', emoji: true }, value: `reply_reporter:${payload.reportId}` })
    }
    more.push({ text: { type: 'plain_text', text: 'Dismiss…', emoji: true }, value: `dismiss_report_ask:${payload.reportId}` })
    // Slack refuses an overflow menu with fewer than two options (invalid_blocks).
    if (more.length < 2) more.push({ text: { type: 'plain_text', text: 'Open in Mushi Mushi', emoji: true }, value: `open_report:${payload.reportId}`, url: reportUrl })
    actionElements.push({ type: 'overflow', action_id: `report_more:${payload.reportId}`, options: more })

    blocks.push({
      type: 'actions',
      block_id: `mushi_report_${payload.reportId}`,
      elements: actionElements,
    })
  }

  // Without a console link the id is the only way to find the report.
  if (!reportUrl) blocks.push({ type: 'context', elements: [{ type: 'mrkdwn', text: `Report \`${payload.reportId.slice(0, 8)}…\`` }] })

  // The headline, summary and root cause are model-written (EU AI Act
  // Art. 50(2)). The block_id is the marker; chat.update keeps the block.
  if (payload.aiWritten !== false && (title || summary || payload.rootCause?.trim())) {
    blocks.push(slackAiBlock(AI_PART.summary))
  }

  return blocks
}


// ─── QA story run Block Kit builder ───────────────────────────────────────────

export interface QaRunPayload {
  storyId: string
  storyName: string
  projectName: string
  runId: string
  status: 'failed' | 'error'
  provider: string
  latencyMs: number | null
  summary: string | null
  errorMessage: string | null
  assertionFailures: Array<{ step: string; expected: string | null; actual: string | null }>
  consecutiveFailures: number
  runUrl: string | null
}

const STATUS_EMOJI: Record<string, string> = {
  failed: '\u274C', // ❌
  error: '\u26A0\uFE0F', // ⚠️
  passed: '\u2705', // ✅
  recovered: '\u{1F7E2}', // 🟢
}

export function buildQaStoryRunBlocks(payload: QaRunPayload): unknown[] {
  const statusEmoji = STATUS_EMOJI[payload.status] ?? '\u26AA'
  const isError = payload.status === 'error'
  const base = adminBaseUrl()

  const blocks: unknown[] = [
    // Header
    {
      type: 'header',
      text: {
        type: 'plain_text',
        text: truncate(`${statusEmoji} QA ${isError ? 'Error' : 'Failure'} · ${payload.storyName}`, 150),
        emoji: true,
      },
    },
    // Context: project / provider / latency / consecutive count
    {
      type: 'context',
      elements: [
        {
          type: 'mrkdwn',
          text: [
            `:file_folder: *${slackText(payload.projectName, 100)}*`,
            `:gear: ${slackText(payload.provider, 60)}`,
            payload.latencyMs === null ? null : `:stopwatch: ${(payload.latencyMs / 1000).toFixed(1)}s`,
            payload.consecutiveFailures > 1
              ? `:repeat: *${payload.consecutiveFailures}× consecutive failures*`
              : null,
          ]
            .filter(Boolean)
            .join('  ·  '),
        },
      ],
    },
  ]

  // Summary / error message
  const bodyText = payload.errorMessage
    ? `*${slackText(payload.summary ?? 'Error', 1000)}*\n\`\`\`${slackCodeBlock(payload.errorMessage, 300)}\`\`\``
    : `*${slackText(payload.summary ?? 'QA story failed', 1000)}*`

  const summaryBlock: Record<string, unknown> = {
    type: 'section',
    text: { type: 'mrkdwn', text: bodyText },
  }

  blocks.push(summaryBlock)

  // Assertion failures (up to 5)
  if (payload.assertionFailures.length > 0) {
    const failLines = payload.assertionFailures.slice(0, 5).map(
      (f) => `• *${slackText(f.step, 180)}* — expected \`${slackCode(f.expected ?? '?', 160)}\`, got \`${slackCode(f.actual ?? '(not found)', 160)}\``,
    )
    if (payload.assertionFailures.length > 5) {
      failLines.push(`…and ${payload.assertionFailures.length - 5} more`)
    }
    blocks.push({
      type: 'section',
      text: { type: 'mrkdwn', text: failLines.join('\n') },
    })
  }

  // Actions
  const actionElements: unknown[] = []

  if (payload.runUrl) {
    actionElements.push({
      type: 'button',
      style: 'primary',
      text: { type: 'plain_text', text: 'View run \u2192', emoji: true },
      url: payload.runUrl,
      action_id: `open_qa_run:${payload.runId}`,
    })
  }

  actionElements.push({
    type: 'button',
    text: { type: 'plain_text', text: ':pause_button: Pause story', emoji: true },
    action_id: `pause_story:${payload.storyId}`,
    value: payload.storyId,
    confirm: {
      title: { type: 'plain_text', text: 'Pause this story?' },
      text: {
        type: 'mrkdwn',
        text: `*${slackText(payload.storyName, 150)}* will stop running on its schedule until you re-enable it in the console.`,
      },
      confirm: { type: 'plain_text', text: 'Pause' },
      deny: { type: 'plain_text', text: 'Cancel' },
    },
  })

  actionElements.push({
    type: 'button',
    text: { type: 'plain_text', text: ':robot_face: Improve with AI', emoji: true },
    action_id: `improve_story:${payload.storyId}`,
    value: payload.storyId,
  })

  blocks.push({
    type: 'actions',
    block_id: `mushi_qa_${payload.storyId}`,
    elements: actionElements,
  })

  blocks.push({
    type: 'context',
    elements: [{
      type: 'mrkdwn',
      text: `Run \`${payload.runId.slice(0, 8)}…\`  ·  Story \`${payload.storyId.slice(0, 8)}…\`  ·  via Mushi Mushi QA`,
    }],
  })

  blocks.push({ type: 'divider' })

  return blocks
}

// ─── Legacy webhook path ──────────────────────────────────────────────────────

async function postToSlack(webhookUrl: string, body: object): Promise<void> {
  try {
    const res = await fetchWithTimeout(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...body, ...NO_LINK_PREVIEWS }),
    })
    if (!res.ok) {
      const text = await res.text().catch(() => '')
      slackLog.error('Webhook non-2xx', { status: res.status, body: text.slice(0, 400) })
    }
  } catch (err) {
    slackLog.error('Webhook delivery failed', { err: errorForLog(err) })
  }
}

export async function sendSlackNotification(webhookUrl: string, payload: SlackPayload): Promise<void> {
  if (isReportPayload(payload)) {
    // Top-level blocks: an attachment would show `text` as a second heading.
    await postToSlack(webhookUrl, { text: buildReportFallbackText(payload), blocks: buildReportBlocks(payload) })
    return
  }
  await postToSlack(webhookUrl, payload.ai ? { text: payload.text, blocks: slackTextAiBlocks(payload.text, payload.ai) } : { text: payload.text })
}

/**
 * Typed passthrough for plain-text callers (judge drift alerts, intelligence
 * reports). Pass `ai` when an AI wrote part of the text.
 */
export async function sendSlackText(webhookUrl: string, text: string, ai?: AiPart): Promise<void> {
  await postToSlack(webhookUrl, ai ? { text, blocks: slackTextAiBlocks(text, ai) } : { text })
}

// ─── Bot token path (chat.postMessage) ───────────────────────────────────────

export interface BotMessageOptions {
  /** Slack channel ID (e.g. C0B82A322RW). Falls back to SLACK_CHANNEL_ID env var. */
  channel?: string
  /** Block Kit blocks array. Prefer `attachments` for severity-colored report cards. */
  blocks?: unknown[]
  /** Legacy attachments wrapper (color bar + nested blocks). */
  attachments?: unknown[]
  /** Plain-text fallback (required by Slack if blocks are provided). */
  text: string
  /** When set, posts as a threaded reply to this message timestamp. */
  threadTs?: string | null
  /** Override the bot token. Falls back to per-project vault, then SLACK_BOT_TOKEN env var. */
  token?: string
  /**
   * Optional Supabase client + projectId for per-project token resolution.
   * When provided, the vaulted `slack_bot_token_ref` from `project_settings` is
   * tried before the global SLACK_BOT_TOKEN env var.
   */
  db?: unknown
  projectId?: string
  /**
   * The part of the message an AI wrote. Adds the AI-generated block (and
   * message metadata) so a person and a parser can tell (EU AI Act Art. 50).
   */
  ai?: AiPart
}

export interface BotMessageResult {
  ok: boolean
  /** The Slack message timestamp — store on the report for threading follow-ups. */
  ts: string | null
  error?: string
}

/**
 * Post a message via the Slack Bot API (`chat.postMessage`).
 * Returns `{ ok, ts }` — when `ok`, `ts` is the message's unique timestamp
 * which can be stored on the report row and used to post threaded replies.
 *
 * Token resolution order:
 *   1. `opts.token` (explicit override)
 *   2. Per-project vaulted token via `opts.db` + `opts.projectId`
 *   3. Global `SLACK_BOT_TOKEN` env var
 */
/**
 * The project's Slack bot token: the per-project vaulted token, else the
 * global `SLACK_BOT_TOKEN`. Null when neither exists. Never throws.
 */
export async function resolveSlackBotToken(db: unknown, projectId: string | null | undefined): Promise<string | null> {
  return (await resolveSlackBot(db, projectId))?.token ?? null
}

/**
 * The project's bot token and where it came from. The env SLACK_BOT_TOKEN is
 * the operator workspace's bot: a project the operator does not own may not
 * fall back to it (operator-gate.ts isOperatorProject). Without this, a report
 * from another team's project with no Slack of its own was posted into the
 * operator's channel (seen once, 2026-11-10). Without a db or project to check
 * (operator-level messages), the env bot is used as before.
 */
async function resolveSlackBot(db: unknown, projectId: string | null | undefined): Promise<{ token: string; source: 'project' | 'operator' } | null> {
  const envToken = Deno.env.get('SLACK_BOT_TOKEN') ?? null
  if (db && projectId) {
    try {
      const { data: ps } = await (db as { from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => { maybeSingle: () => Promise<{ data: unknown }> } } } })
        .from('project_settings')
        .select('slack_bot_token_ref')
        .eq('project_id', projectId)
        .maybeSingle()
      const ref = (ps as Record<string, unknown> | null)?.slack_bot_token_ref as string | null
      if (ref) {
        const { data: secret } = await (db as { rpc: (fn: string, args: Record<string, unknown>) => Promise<{ data: unknown }> })
          .rpc('vault_get_secret', { secret_id: ref })
        if (typeof secret === 'string') return { token: secret, source: 'project' }
      }
    } catch { /* fall through to env */ }
    if (!envToken) return null
    return (await isOperatorProject(db as never, projectId)) ? { token: envToken, source: 'operator' } : null
  }
  return envToken ? { token: envToken, source: 'operator' } : null
}

/**
 * chat.postMessage / conversations.info errors that mean the configured
 * channel cannot take a post however often it is retried: it was deleted or
 * never existed for this bot, it is archived, or it is private and the bot
 * is not in it. A setup gap, not a fault: the stored channel of three
 * projects was not found on every send, 426 Sentry errors in four days
 * (MUSHI-MUSHI-SERVER-3A, 2026-10-31).
 */
const SLACK_CHANNEL_UNUSABLE_ERRORS: readonly string[] = ['channel_not_found', 'is_archived', 'not_in_channel']

export function isSlackChannelUnusable(error: string | null | undefined): boolean {
  return !!error && SLACK_CHANNEL_UNUSABLE_ERRORS.includes(error)
}

/** How long this worker skips a channel Slack refused. The health probe re-checks it every 15 min. */
const UNUSABLE_CHANNEL_SKIP_MS = 60 * 60 * 1000

/** Per worker: `<token tail>:<channel>` → when to try it again, and Slack's error. */
const unusableChannels = new Map<string, { until: number; error: string }>()

export async function sendBotMessage(opts: BotMessageOptions): Promise<BotMessageResult> {
  // Explicit token, else the per-project vaulted token, else SLACK_BOT_TOKEN.
  const resolved = opts.token ? { token: opts.token, source: 'project' as const } : await resolveSlackBot(opts.db, opts.projectId)
  const token = resolved?.token ?? null
  // The env channel belongs to the operator's workspace: only the operator's bot posts there.
  const channel = opts.channel ?? (resolved?.source === 'operator' || opts.token ? Deno.env.get('SLACK_CHANNEL_ID') : undefined)

  if (!token) {
    slackLog.warn('sendBotMessage: no bot token available (set SLACK_BOT_TOKEN or connect via OAuth) — skipping')
    return { ok: false, ts: null, error: 'no_bot_token' }
  }
  if (!channel) {
    slackLog.warn('sendBotMessage: no channel — skipping')
    return { ok: false, ts: null, error: 'no_channel' }
  }

  const channelKey = `${token.slice(-6)}:${channel}`
  const refused = unusableChannels.get(channelKey)
  if (refused && refused.until > Date.now()) {
    return { ok: false, ts: null, error: refused.error }
  }

  const body: Record<string, unknown> = {
    channel,
    text: opts.text,
    ...NO_LINK_PREVIEWS,
  }
  if (opts.attachments?.length) body.attachments = opts.attachments
  else if (opts.blocks?.length) body.blocks = opts.blocks
  if (opts.threadTs) body.thread_ts = opts.threadTs
  if (opts.ai) {
    if (body.blocks) {
      if (!hasSlackAiBlock(body.blocks as unknown[])) body.blocks = [...(body.blocks as unknown[]), slackAiBlock(opts.ai)]
    } else {
      body.blocks = slackTextAiBlocks(opts.text, opts.ai)
    }
    body.metadata = slackAiMetadata(opts.ai)
  }

  try {
    const post = (b: Record<string, unknown>) =>
      fetchWithTimeout('https://slack.com/api/chat.postMessage', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(b),
      })
    let json = await (await post(body)).json() as { ok: boolean; ts?: string; error?: string }
    if (!json.ok && body.metadata && /metadata/.test(json.error ?? '')) {
      // A workspace that refuses message metadata still gets the message;
      // the AI-generated block stays as the marker.
      const rest = { ...body }
      delete rest.metadata
      json = await (await post(rest)).json() as { ok: boolean; ts?: string; error?: string }
    }
    if (!json.ok) {
      if (isSlackChannelUnusable(json.error)) {
        // The integration health probe reports this channel as down and the
        // Slack setup gap tells the owner to fix it; paging on every send
        // added nothing (MUSHI-MUSHI-SERVER-3A).
        unusableChannels.set(channelKey, { until: Date.now() + UNUSABLE_CHANNEL_SKIP_MS, error: json.error! })
        slackLog.warn('chat.postMessage: channel cannot take posts — skipping it for an hour', {
          slackError: json.error,
          channel,
          projectId: opts.projectId ?? null,
        })
        return { ok: false, ts: null, error: json.error }
      }
      slackLog.error('chat.postMessage failed', { slackError: json.error })
      return { ok: false, ts: null, error: json.error }
    }
    return { ok: true, ts: json.ts ?? null }
  } catch (err) {
    slackLog.error('chat.postMessage exception', { err: String(err) })
    return { ok: false, ts: null, error: String(err) }
  }
}

/**
 * Convenience wrapper: build report blocks and post via bot.
 * Falls back to webhook if no bot token is configured.
 * Returns the Slack message ts for threading (null when falling back to webhook).
 */
export async function sendReportNotification(
  payload: SlackReportPayload,
  opts: {
    channelId?: string
    webhookUrl?: string
    /** Supabase client + projectId enable the per-project vaulted bot token
     *  (project_settings.slack_bot_token_ref). Without them only the global
     *  SLACK_BOT_TOKEN works and per-project Slack workspaces silently fall
     *  back to the webhook path. */
    db?: unknown
    projectId?: string
  },
): Promise<string | null> {
  // Top-level blocks, never an attachment: with one, Slack shows `text` as a
  // visible line above the card and the heading reads twice.
  const blocks = buildReportBlocks(payload)
  const fallback = buildReportFallbackText(payload)

  // Try the bot path first: sendBotMessage resolves explicit token → per-
  // project vault → SLACK_BOT_TOKEN env, so a project-scoped OAuth install
  // works even when the global env token is absent.
  const canTryBot = Boolean(
    Deno.env.get('SLACK_BOT_TOKEN') || (opts.db && (opts.projectId ?? payload.projectId)),
  )
  if (canTryBot) {
    const result = await sendBotMessage({
      channel: opts.channelId ?? undefined,
      blocks,
      text: fallback,
      db: opts.db,
      projectId: opts.projectId ?? payload.projectId ?? undefined,
      ai: hasSlackAiBlock(blocks) ? AI_PART.summary : undefined,
    })
    if (result.ok) return result.ts
    // Bot resolution failed (no token in vault/env) — fall through to webhook.
  }
  // Legacy webhook fallback
  if (opts.webhookUrl) {
    await postToSlack(opts.webhookUrl, { text: fallback, blocks })
  }
  return null
}

/**
 * Rewrite an already-posted report card in place (`chat.update`) so channel
 * state tracks reality: after Resolve/Dismiss/Dispatch the card shows the
 * outcome instead of offering the same buttons forever.
 *
 * `channel` is required and never defaulted: chat.update addresses a message
 * by (channel, ts), so it must be the channel the card was actually posted
 * in — the interaction payload's channel id — not SLACK_CHANNEL_ID.
 */
export async function updateReportMessage(opts: {
  channel: string
  ts: string
  attachments?: unknown[]
  blocks?: unknown[]
  text: string
  db?: unknown
  projectId?: string
  token?: string
}): Promise<{ ok: boolean; error?: string }> {
  // The same rule as sendBotMessage: the operator's bot only serves the operator's own apps.
  const token = opts.token ?? (await resolveSlackBotToken(opts.db, opts.projectId))
  const channel = opts.channel
  if (!token || !channel) return { ok: false, error: token ? 'no_channel' : 'no_bot_token' }

  const body: Record<string, unknown> = { channel, ts: opts.ts, text: opts.text }
  if (opts.attachments?.length) body.attachments = opts.attachments
  else if (opts.blocks?.length) body.blocks = opts.blocks

  try {
    const res = await fetchWithTimeout('https://slack.com/api/chat.update', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    })
    const json = await res.json() as { ok: boolean; error?: string }
    if (!json.ok) {
      // Someone deleted the card in Slack (MUSHI-MUSHI-SERVER-4N). Both
      // callers leave a card they cannot reach as it is, so there is nothing
      // to repost; any other Slack error stays an error.
      if (json.error === 'message_not_found') slackLog.warn('chat.update skipped: the card was deleted in Slack', { channel })
      else slackLog.error('chat.update failed', { slackError: json.error })
      return { ok: false, error: json.error }
    }
    return { ok: true }
  } catch (err) {
    slackLog.error('chat.update exception', { err: String(err) })
    return { ok: false, error: String(err) }
  }
}

/**
 * ADR 0120: when a report closes anywhere (console, MCP, a merged fix), its
 * team card in Slack is rewritten to say so, instead of offering the same
 * buttons forever. Only cards Mushi posted (reports.slack_message_ts) in the
 * project's channel (or the operator's, for the operator's own projects).
 * Never throws; a card it cannot reach is left as it is.
 */
export async function markReportCardClosed(db: unknown, input: { reportId: string; projectId: string; status: string }): Promise<{ ok: boolean; error?: string }> {
  try {
    const q = db as { from: (t: string) => { select: (c: string) => { eq: (k: string, v: string) => { maybeSingle: () => Promise<{ data: unknown }> } } } }
    const { data: report } = await q.from('reports').select('slack_message_ts, title, summary, severity, category').eq('id', input.reportId).maybeSingle()
    const r = report as { slack_message_ts?: string | null; title?: string | null; summary?: string | null; severity?: string | null; category?: string | null } | null
    if (!r?.slack_message_ts) return { ok: false, error: 'no_card' }
    const { data: ps } = await q.from('project_settings').select('slack_channel_id').eq('project_id', input.projectId).maybeSingle()
    const bot = await resolveSlackBot(db, input.projectId)
    if (!bot) return { ok: false, error: 'no_bot_token' }
    const channel = (ps as { slack_channel_id?: string | null } | null)?.slack_channel_id ?? (bot.source === 'operator' ? Deno.env.get('SLACK_CHANNEL_ID') ?? null : null)
    if (!channel) return { ok: false, error: 'no_channel' }
    const done = input.status === 'dismissed' ? { mark: '\u{1F6AB}', word: 'Closed' } : { mark: '\u2705', word: 'Fixed' }
    const what = truncate((r.title ?? r.summary ?? 'Bug report').trim() || 'Bug report', 140)
    const link = buildReportDeepLink(input.reportId, input.projectId)
    const blocks: unknown[] = [
      { type: 'header', text: { type: 'plain_text', text: truncate(`${done.mark} ${done.word}: ${what}`, 150), emoji: true } },
      { type: 'context', elements: [{ type: 'mrkdwn', text: `${slackText(titleCaseSeverity(r.severity ?? 'low'), 20)} ${slackText(r.category ?? 'bug', 60)}  ·  status: *${input.status}*` }] },
    ]
    if (link) blocks.push({ type: 'actions', elements: [{ type: 'button', action_id: `open_report:${input.reportId}`, text: { type: 'plain_text', text: 'Open in Mushi Mushi', emoji: true }, url: link }] })
    return await updateReportMessage({ channel, ts: r.slack_message_ts, blocks, text: `${done.mark} ${done.word}: ${escapeMrkdwn(what)}`, token: bot.token })
  } catch (err) {
    slackLog.warn('markReportCardClosed failed', { err: String(err).slice(0, 200) })
    return { ok: false, error: String(err) }
  }
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function truncate(input: string, max: number): string {
  if (input.length <= max) return input
  return input.slice(0, max - 1) + '\u2026'
}

// ─── Discord webhook helper ───────────────────────────────────────────────────
// Posts a plain text or embed message directly to a Discord webhook URL.
// Converts a Slack-style `text` string into a Discord message. No library needed.

/**
 * Slack mrkdwn in Discord markdown: `<url|label>` links become `[label](url)` and
 * `*bold*` becomes `**bold**` (as in Slack, only with a non-space next to each `*`,
 * so "2 * 3 * 4" stays as typed). Callers often build one text for both chats;
 * without this Discord showed "<https://…|View run>" as raw text (owner, 2026-12-14).
 * A value escaped for Slack (chat-text.ts) reads normally again, after the links are made.
 * Text already in Discord form (`**bold**`, `[label](url)`) passes through unchanged.
 * @internal Exported for tests.
 */
export function slackToDiscordMarkdown(text: string): string {
  return text
    .replace(/<(https?:\/\/[^|>\s]+)\|([^>]+)>/g, '[$2]($1)')
    .replace(/(^|[^*\w])\*([^*\s](?:[^*\n]*[^*\s])?)\*(?![*\w])/g, '$1**$2**')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/** Discord's SUPPRESS_EMBEDS: no link preview under the message. */
const DISCORD_NO_LINK_PREVIEWS = 1 << 2

export async function sendDiscordNotification(
  webhookUrl: string,
  rawText: string,
  /** `ai`: the part an AI wrote; adds the AI-generated field (or line, without a title). */
  opts: { title?: string; color?: number; ai?: AiPart } = {},
): Promise<{ ok: boolean; error?: string }> {
  if (!webhookUrl) return { ok: false, error: 'no_webhook_url' }
  const text = slackToDiscordMarkdown(rawText)
  try {
    const payload: Record<string, unknown> = opts.title
      ? { embeds: [{ title: opts.title, description: text, color: opts.color ?? 0x57f287, ...(opts.ai ? { fields: [aiNamedField(opts.ai)] } : {}) }] }
      // Plain content only: on an embed the same flag would hide the embed itself.
      : { content: opts.ai ? withPlainAiNotice(truncate(text, 1900), opts.ai) : text, flags: DISCORD_NO_LINK_PREVIEWS }

    const res = await fetchWithTimeout(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...payload, allowed_mentions: DISCORD_NO_MENTIONS }),
    })
    if (res.status === 204 || res.ok) return { ok: true }
    const body = await res.text().catch(() => '')
    slackLog.warn('discord webhook error', { status: res.status, body: body.slice(0, 200) })
    return { ok: false, error: `HTTP ${res.status}` }
  } catch (err) {
    slackLog.warn('discord webhook got no answer', { err: errorForLog(err) })
    return { ok: false, error: noAnswer('Discord', err, { address: true }) }
  }
}
