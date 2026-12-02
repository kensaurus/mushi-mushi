import { aiNamedField, type AiPart } from './ai-text-mark.ts'
import { log } from './logger.ts'

const discordLog = log.child('discord')

const SEVERITY_COLORS: Record<string, number> = {
  critical: 0xFF0000,
  high: 0xFF6600,
  medium: 0xFFCC00,
  low: 0x00CC66,
}

export interface DiscordPayload {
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

  const embed: Record<string, unknown> = {
    title: `New ${payload.category} report in ${payload.projectName}`,
    description: payload.summary ?? 'No summary available',
    fields: [
      { name: 'Severity', value: payload.severity ?? 'unset', inline: true },
      { name: 'Component', value: payload.component ?? 'unknown', inline: true },
      { name: 'Report ID', value: `\`${payload.reportId.slice(0, 8)}...\``, inline: true },
      ...(payload.ai ? [aiNamedField(payload.ai)] : []),
    ],
    color: SEVERITY_COLORS[payload.severity ?? 'low'] ?? 0x7C3AED,
    timestamp: new Date().toISOString(),
  }
  if (reportUrl) embed.url = reportUrl

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ embeds: [embed] }),
    })

    if (!res.ok) {
      const text = await res.text().catch(() => '')
      discordLog.error('Webhook failed', { status: res.status, body: text.slice(0, 400) })
    }
  } catch (err) {
    discordLog.error('Webhook delivery failed', { err: String(err) })
  }
}
