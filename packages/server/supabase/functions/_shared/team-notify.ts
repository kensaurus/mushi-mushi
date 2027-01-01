/**
 * FILE: _shared/team-notify.ts
 * PURPOSE: Team-channel (Slack / Discord / Teams) notifications for the FIX
 * lifecycle — PR opened, fix failed, fix merged.
 *
 * The report-created/classified card already goes out from classify-report
 * and fast-filter, and `reports.slack_message_ts` is stored precisely so
 * follow-ups can thread onto it — but until this module nothing ever posted
 * those follow-ups (the threading flow documented in _shared/slack.ts was
 * aspirational). Result: teams saw "new critical bug" in Slack and then
 * silence, even when Mushi opened and merged a fix.
 *
 * Channel resolution mirrors classify-report: per-project
 * `project_settings.slack_channel_id` (bot path, threaded) with
 * `slack_webhook_url` fallback, plus `discord_webhook_url` and
 * `teams_webhook_url`. Everything here is fail-soft — callers fire-and-forget.
 *
 * A report on hold is not announced (team-card-gate.ts reportHeld), also when a
 * person starts its fix or its reporter writes back.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { AI_PART } from './ai-text-mark.ts'
import { escapeMrkdwn, slackCodeBlock, slackLink, slackText } from './chat-text.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { sendBotMessage, sendDiscordNotification as sendDiscordText, sendSlackText } from './slack.ts'
import { sendDiscordNotification } from './discord.ts'
import { sendTeamsNotification, sendTeamsText } from './teams.ts'
import { reportHeld } from './team-card-gate.ts'
import { notifyVoiceSessionsForReport } from './voice-return.ts'

const teamNotifyLog = log.child('team-notify')

export type TeamFixEvent = 'fix_dispatched' | 'fix_pr_opened' | 'fix_failed' | 'fix_merged'

/** Every event this module posts: the fix lifecycle plus a reporter's reply. */
type TeamEvent = TeamFixEvent | 'reporter_replied'

/** notification_prefs keys (NotificationPrefsMatrix): `false` suppresses, absent = enabled. */
const EVENT_PREF_KEY: Record<TeamEvent, string> = {
  fix_dispatched: 'fix.dispatched',
  fix_pr_opened: 'fix.pr_opened',
  fix_failed: 'fix.failed',
  fix_merged: 'fix.merged',
  reporter_replied: 'report.reporter_replied',
}

export interface TeamFixDetails {
  prUrl?: string | null
  prNumber?: number | null
  branch?: string | null
  error?: string | null
  failureCategory?: string | null
  /** The reporter's words, for `reporter_replied` (already clipped by the caller). */
  replyText?: string | null
}

const EVENT_EMOJI: Record<TeamEvent, string> = {
  fix_dispatched: '\u{1F680}', // 🚀
  fix_pr_opened: '\u{1F527}', // 🔧
  fix_failed: '❌', // ❌
  fix_merged: '✅', // ✅
  reporter_replied: '\u{1F4AC}', // 💬
}

/** The Discord embed title per event: what happened, never "New … report" (owner 2026-12-14). */
const EVENT_TITLE: Record<TeamEvent, string> = {
  fix_dispatched: 'Fix started',
  fix_pr_opened: 'Fix ready for review',
  fix_failed: 'Fix attempt failed',
  fix_merged: 'Fix merged',
  reporter_replied: 'The reporter replied',
}

/** Values are escaped (chat-text.ts); our own links are added after that. */
function eventText(
  event: TeamEvent,
  reportSummary: string,
  details: TeamFixDetails,
  reportUrl: string | null,
): string {
  const emoji = EVENT_EMOJI[event]
  const summary = slackText(reportSummary, 1000)
  const pr = details.prUrl
    ? details.prNumber
      ? slackLink(details.prUrl, `PR #${details.prNumber}`)
      : slackLink(details.prUrl, 'draft PR')
    : null
  switch (event) {
    case 'fix_dispatched':
      return `${emoji} Auto-fix dispatched for *${summary}*${reportUrl ? ` — <${reportUrl}|follow along>` : ''}`
    case 'fix_pr_opened':
      return `${emoji} Fix ${pr ?? 'PR'} opened for *${summary}*${reportUrl ? ` — <${reportUrl}|review in console>` : ''}`
    case 'fix_failed':
      return `${emoji} Fix attempt failed for *${summary}*${details.failureCategory ? ` (${escapeMrkdwn(details.failureCategory)})` : ''}${details.error ? `\n\`\`\`${slackCodeBlock(details.error, 300)}\`\`\`` : ''}${reportUrl ? `\n<${reportUrl}|Open report>` : ''}`
    case 'fix_merged':
      return `${emoji} Fix merged for *${summary}*${pr ? ` — ${pr}` : ''}`
    case 'reporter_replied':
      return `${emoji} The reporter replied on *${summary}*${details.replyText ? `\n> ${escapeMrkdwn(details.replyText).replace(/\n/g, '\n> ')}` : ''}${reportUrl ? `\n<${reportUrl}|Answer in console>` : ''}`
  }
}

/** Slack links, bold and escaped characters as plain text, for Discord and Teams. */
function toPlainText(slackText: string): string {
  return slackText
    .replace(/<([^|>]+)\|([^>]+)>/g, '$2 ($1)')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

/**
 * Post a fix-lifecycle update to every team channel the project has
 * configured, then reply to any voice session that requested this fix
 * (Slack thread / Telegram chat / web push — `_shared/voice-return.ts`).
 * Threads onto the report's original Slack card when the bot path stored a
 * `slack_message_ts`. Both halves are fail-soft; the voice reply runs even
 * when the project has no team channel at all.
 */
export async function notifyTeamFixEvent(
  db: SupabaseClient,
  projectId: string,
  reportId: string,
  event: TeamFixEvent,
  details: TeamFixDetails = {},
): Promise<void> {
  if (await reportHeld(db, reportId).catch(() => true)) return
  await notifyTeamChannels(db, projectId, reportId, event, details)
  try {
    await notifyVoiceSessionsForReport(db, projectId, reportId, event, {
      prUrl: details.prUrl ?? undefined,
      error: details.error ?? undefined,
    })
  } catch (err) {
    teamNotifyLog.warn('voice return notification failed', {
      projectId,
      reportId,
      event,
      err: errorForLog(err),
    })
  }
}

/**
 * Thread a reporter's reply onto the report's Slack card (and Discord /
 * Teams), so the team hears back without opening the console. Muted per
 * project by `notification_prefs['report.reporter_replied'] = false`.
 */
export async function notifyTeamReporterReply(
  db: SupabaseClient,
  projectId: string,
  reportId: string,
  replyText: string,
): Promise<void> {
  await notifyTeamChannels(db, projectId, reportId, 'reporter_replied', { replyText })
}

/** One plain message about the app, not about one report, to every team channel it has set. Fail-soft. */
export async function notifyTeamText(db: SupabaseClient, projectId: string, title: string, body: string, url: string): Promise<void> {
  try {
    const [{ data: settings }, { data: project }] = await Promise.all([
      db.from('project_settings').select('slack_channel_id, slack_webhook_url, discord_webhook_url, teams_webhook_url').eq('project_id', projectId).maybeSingle(),
      db.from('projects').select('name').eq('id', projectId).maybeSingle(),
    ])
    const s = (settings ?? {}) as Partial<Record<'slack_channel_id' | 'slack_webhook_url' | 'discord_webhook_url' | 'teams_webhook_url', string | null>>
    const heading = `${(project as { name?: string | null } | null)?.name ?? 'Your app'}: ${title}`
    const text = `*${escapeMrkdwn(heading)}*\n${escapeMrkdwn(body)}\n${slackLink(url, 'Open in console')}`
    const bySlack = async () => {
      const posted = s.slack_channel_id ? await sendBotMessage({ channel: s.slack_channel_id, text, db, projectId }) : null
      if (!posted?.ok && s.slack_webhook_url) await sendSlackText(s.slack_webhook_url, text)
    }
    await Promise.all([
      bySlack(),
      s.discord_webhook_url ? sendDiscordText(s.discord_webhook_url, text) : null,
      s.teams_webhook_url ? sendTeamsText(s.teams_webhook_url, heading, `${body}\n${url}`) : null,
    ])
  } catch (err) {
    teamNotifyLog.warn('team message failed', { projectId, err: errorForLog(err) })
  }
}

async function notifyTeamChannels(
  db: SupabaseClient,
  projectId: string,
  reportId: string,
  event: TeamEvent,
  details: TeamFixDetails,
): Promise<void> {
  try {
    const [{ data: settings }, { data: report }, { data: project }] = await Promise.all([
      db
        .from('project_settings')
        .select('slack_channel_id, slack_webhook_url, discord_webhook_url, teams_webhook_url, notification_prefs')
        .eq('project_id', projectId)
        .maybeSingle(),
      db
        .from('reports')
        .select('summary, category, severity, slack_message_ts')
        .eq('id', reportId)
        .eq('project_id', projectId)
        .maybeSingle(),
      db.from('projects').select('name').eq('id', projectId).maybeSingle(),
    ])

    const s = settings as {
      slack_channel_id?: string | null
      slack_webhook_url?: string | null
      discord_webhook_url?: string | null
      teams_webhook_url?: string | null
      notification_prefs?: Record<string, unknown> | null
    } | null
    if (!s?.slack_channel_id && !s?.slack_webhook_url && !s?.discord_webhook_url && !s?.teams_webhook_url) {
      return
    }

    // Honor the console's per-event toggles (same convention as qa-story-runner:
    // explicit false suppresses, absent means enabled).
    if ((s.notification_prefs ?? {})[EVENT_PREF_KEY[event]] === false) {
      teamNotifyLog.info('team fix notification suppressed by notification_prefs', {
        projectId,
        event,
      })
      return
    }

    const r = report as {
      summary?: string | null
      category?: string | null
      severity?: string | null
      slack_message_ts?: string | null
    } | null
    const projectName = (project as { name?: string | null } | null)?.name ?? 'project'
    const summary = r?.summary?.trim() || `report ${reportId.slice(0, 8)}…`
    const adminBase = Deno.env.get('ADMIN_BASE_URL')?.replace(/\/$/, '') ?? null
    const reportUrl = adminBase
      ? `${adminBase}/reports/${encodeURIComponent(reportId)}?project=${encodeURIComponent(projectId)}`
      : null
    const text = eventText(event, summary, details, reportUrl)
    // The report summary is the classifier's (EU AI Act Art. 50(2)).
    const ai = r?.summary?.trim() ? AI_PART.summary : undefined

    const tasks: Promise<unknown>[] = []

    if (s.slack_channel_id) {
      tasks.push(
        sendBotMessage({
          channel: s.slack_channel_id,
          text,
          threadTs: r?.slack_message_ts ?? null,
          db,
          projectId,
          ai,
        }).then((res) => {
          // Bot path unavailable (no token) — fall back to the webhook.
          if (!res.ok && s.slack_webhook_url) return sendSlackText(s.slack_webhook_url, text, ai)
        }),
      )
    } else if (s.slack_webhook_url) {
      tasks.push(sendSlackText(s.slack_webhook_url, text, ai))
    }

    if (s.discord_webhook_url) {
      tasks.push(
        sendDiscordNotification(s.discord_webhook_url, {
          title: `${EVENT_EMOJI[event]} ${EVENT_TITLE[event]} in ${projectName}`,
          projectName,
          category: r?.category ?? 'bug',
          severity: r?.severity ?? undefined,
          summary: toPlainText(text),
          reportId,
          reportUrl: reportUrl ?? undefined,
          ai,
        }),
      )
    }

    if (s.teams_webhook_url) {
      tasks.push(
        sendTeamsNotification(s.teams_webhook_url, {
          projectName,
          category: r?.category ?? 'bug',
          severity: r?.severity ?? undefined,
          summary: toPlainText(text),
          reportId,
          reportUrl: reportUrl ?? undefined,
          ai,
        }),
      )
    }

    await Promise.all(tasks)
  } catch (err) {
    teamNotifyLog.warn('team fix notification failed', {
      projectId,
      reportId,
      event,
      err: errorForLog(err),
    })
  }
}
