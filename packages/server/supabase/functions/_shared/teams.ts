/**
 * FILE: _shared/teams.ts
 * PURPOSE: Microsoft Teams incoming webhook notification helper.
 *
 * OVERVIEW:
 * Supports both the legacy "Connector card" format (used by Office 365
 * Connectors) and the newer Power Automate / Workflows webhook format.
 * Both accept a simple JSON body; the `@type: MessageCard` schema is the
 * lowest-common-denominator that works with both.
 *
 * DEPENDENCIES: None (Deno fetch)
 *
 * USAGE:
 *   await sendTeamsNotification(webhookUrl, { projectName, category, severity, summary, reportId })
 */

import { aiNamedField, type AiPart } from './ai-text-mark.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { noAnswer } from './no-answer.ts'
import { textOnly } from './outbound-text.ts'

const teamsLog = log.child('teams')

const SEVERITY_COLORS: Record<string, string> = {
  critical: 'FF0000',
  high:     'FF6600',
  medium:   'FFCC00',
  low:      '00CC66',
}

export interface TeamsPayload {
  projectName: string
  category: string
  severity?: string
  summary?: string
  component?: string
  reportId: string
  /** Project UUID — scopes the console deep link (`?project=`). */
  projectId?: string | null
  reportUrl?: string
  /** The part an AI wrote (the summary); adds the AI-generated fact (EU AI Act Art. 50). */
  ai?: AiPart
}

/**
 * Sends a structured MessageCard to a Microsoft Teams incoming webhook.
 * Compatible with both legacy Office 365 Connectors and Power Automate
 * "Post message in a chat or channel" webhooks.
 */
export async function sendTeamsNotification(
  webhookUrl: string,
  payload: TeamsPayload,
): Promise<{ ok: boolean; error?: string }> {
  if (!webhookUrl) return { ok: false, error: 'no_webhook_url' }

  const adminBase = Deno.env.get('ADMIN_BASE_URL')?.replace(/\/$/, '') ?? null
  const reportUrl =
    payload.reportUrl ??
    (adminBase
      ? `${adminBase}/reports/${encodeURIComponent(payload.reportId)}${
          payload.projectId ? `?project=${encodeURIComponent(payload.projectId)}` : ''
        }`
      : null)

  const color = SEVERITY_COLORS[payload.severity ?? 'low'] ?? '7C3AED'

  const card: Record<string, unknown> = {
    '@type': 'MessageCard',
    '@context': 'https://schema.org/extensions',
    themeColor: color,
    summary: `New ${payload.category} report in ${payload.projectName}`,
    sections: [
      {
        activityTitle: `🐛 New ${payload.category} report`,
        activitySubtitle: payload.projectName,
        activityText: textOnly(payload.summary ?? 'No summary available'),
        facts: [
          { name: 'Severity', value: payload.severity ?? 'unset' },
          { name: 'Component', value: textOnly(payload.component ?? 'unknown') },
          { name: 'Report ID', value: payload.reportId.slice(0, 8) },
          ...(payload.ai ? [aiNamedField(payload.ai)] : []),
        ],
      },
    ],
  }

  if (reportUrl) {
    (card as Record<string, unknown>).potentialAction = [
      {
        '@type': 'OpenUri',
        name: 'View report',
        targets: [{ os: 'default', uri: reportUrl }],
      },
    ]
  }

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(card),
    })
    if (res.ok || res.status === 200) return { ok: true }
    const body = await res.text().catch(() => '')
    teamsLog.warn('teams webhook error', { status: res.status, body: body.slice(0, 200) })
    return { ok: false, error: `HTTP ${res.status}` }
  } catch (err) {
    teamsLog.warn('teams webhook got no answer', { err: errorForLog(err) })
    return { ok: false, error: noAnswer('Microsoft Teams', err, { address: true }) }
  }
}

/**
 * Sends a titled plain-text message (a digest, a summary) to a Teams webhook.
 * Same MessageCard shape as the report card, without report facts. The
 * remote body is never returned to the caller (status code only).
 */
export async function sendTeamsText(
  webhookUrl: string,
  title: string,
  text: string,
  /** The part an AI wrote; adds the AI-generated fact. */
  ai?: AiPart,
): Promise<{ ok: boolean; error?: string }> {
  if (!webhookUrl) return { ok: false, error: 'no_webhook_url' }
  const card = {
    '@type': 'MessageCard',
    '@context': 'https://schema.org/extensions',
    themeColor: '7C3AED',
    summary: title.slice(0, 200),
    sections: [{ activityTitle: title.slice(0, 200), text: textOnly(text).slice(0, 20_000).replace(/\n/g, '\n\n'), ...(ai ? { facts: [aiNamedField(ai)] } : {}) }],
  }
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(card),
      signal: AbortSignal.timeout(15_000),
    })
    if (res.ok) return { ok: true }
    await res.body?.cancel().catch(() => {})
    teamsLog.warn('teams webhook error', { status: res.status })
    return { ok: false, error: `HTTP ${res.status}` }
  } catch (err) {
    teamsLog.warn('teams webhook got no answer', { err: errorForLog(err) })
    return { ok: false, error: noAnswer('Microsoft Teams', err, { address: true }) }
  }
}

/**
 * Sends a plain-text test message to a Teams webhook.
 * Used by the console "Send test" button.
 */
export async function sendTeamsTestMessage(
  webhookUrl: string,
  projectName: string,
): Promise<{ ok: boolean; error?: string }> {
  const card = {
    '@type': 'MessageCard',
    '@context': 'https://schema.org/extensions',
    themeColor: '7C3AED',
    summary: `Mushi Mushi test — Teams is wired up for ${projectName}`,
    sections: [
      {
        activityTitle: '✅ Mushi Mushi test message',
        activityText: `Teams is wired up for **${projectName}**. You will receive report and QA alerts here.`,
      },
    ],
  }
  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(card),
    })
    if (res.ok || res.status === 200) return { ok: true }
    // SECURITY: never reflect the remote response body back to the caller.
    // The webhook URL is operator-supplied and fetched server-side; returning
    // the body would turn a misconfigured/internal URL into an SSRF exfil
    // channel. Surface the status code only (matches the Slack/Discord path).
    await res.body?.cancel().catch(() => {})
    return { ok: false, error: `HTTP ${res.status}` }
  } catch (err) {
    teamsLog.warn('teams webhook got no answer', { err: errorForLog(err) })
    return { ok: false, error: noAnswer('Microsoft Teams', err, { address: true }) }
  }
}
