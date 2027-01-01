import { aiNamedField, type AiPart } from './ai-text-mark.ts'
import { DISCORD_NO_MENTIONS, discordText } from './chat-text.ts'
import { log } from './logger.ts'
import { errorForLog } from './log-error.ts'

const discordLog = log.child('discord')

const SEVERITY_COLORS: Record<string, number> = {
  critical: 0xFF0000,
  high: 0xFF6600,
  medium: 0xFFCC00,
  low: 0x00CC66,
}

/** Severity in words a reader acts on. */
const SEVERITY_WORDS: Record<string, string> = {
  critical: 'Critical: users are blocked',
  high: 'High: a main flow is broken',
  medium: 'Medium: something works badly',
  low: 'Low: a small problem',
}

export interface DiscordPayload {
  /** What happened, for a follow-up (fix merged, reply). Without it: a new report. */
  title?: string
  projectName: string
  category: string
  severity?: string
  summary?: string
  component?: string
  reportId: string
  reportUrl?: string
  /** The part an AI wrote (the summary); adds the AI-generated field (EU AI Act Art. 50). */
  ai?: AiPart
}

export async function sendDiscordNotification(
  webhookUrl: string,
  payload: DiscordPayload,
): Promise<void> {
  const adminBase = Deno.env.get('ADMIN_BASE_URL')?.replace(/\/$/, '') ?? null
  const reportUrl =
    payload.reportUrl ??
    (adminBase ? `${adminBase}/reports/${encodeURIComponent(payload.reportId)}` : null)

  const severity = payload.severity?.trim()
  const component = payload.component?.trim()
  // Only what is known: an "unset" severity or an "unknown" component reads as noise.
  const fields: Array<Record<string, unknown>> = [
    ...(severity ? [{ name: 'How bad', value: SEVERITY_WORDS[severity] ?? discordText(severity, 60), inline: true }] : []),
    ...(component ? [{ name: 'Where in the app', value: discordText(component, 300), inline: true }] : []),
    { name: 'Report', value: `\`${payload.reportId}\``, inline: true },
    ...(payload.ai ? [aiNamedField(payload.ai)] : []),
  ]
  const summary = payload.summary?.trim() && discordText(payload.summary, 4000)
  const embed: Record<string, unknown> = {
    author: { name: `Mushi Mushi · ${payload.projectName}` },
    title: (payload.title ?? `🐛 New ${payload.category} report in ${payload.projectName}`).slice(0, 256),
    description: summary || (payload.title ? 'Open the report for the details.' : 'A user sent a report. The plain-English diagnosis appears in the console within a minute or two.'),
    fields,
    color: SEVERITY_COLORS[severity ?? 'low'] ?? 0x7C3AED,
    timestamp: new Date().toISOString(),
  }
  if (reportUrl) embed.url = reportUrl

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ embeds: [embed], allowed_mentions: DISCORD_NO_MENTIONS }),
    })

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      discordLog.error('Webhook failed', { status: res.status, body: text.slice(0, 400) })
    }
  } catch (err) {
    discordLog.error('Webhook delivery failed', { err: errorForLog(err) })
  }
}
