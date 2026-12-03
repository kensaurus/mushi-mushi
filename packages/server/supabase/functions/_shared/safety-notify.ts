/**
 * FILE: packages/server/supabase/functions/_shared/safety-notify.ts
 * PURPOSE: The real channels for safety stop and drift messages (ADR 0092):
 *          the same email kit, project Slack bot and operator ping the AI
 *          budget alerts use (usage-alerts). Needs you on Home reads the open
 *          stops directly (project-home), so it needs nothing sent.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { sendTransactionalEmail } from './email.ts'
import { sendBotMessage } from './slack.ts'
import { notifyOperator } from './operator-notify.ts'
import { buildBudgetAlertEmail } from './usage-alert-email.ts'
import { consolePageUrl } from './console-page-url.ts'
import { log } from './logger.ts'
import { notifySafetyStopsWith, type SafetyNotifyDeps } from './safety-sweep.ts'
import type { TrippedStop } from './safety-stops.ts'

const nlog = log.child('safety-notify')

export function safetyNotifyDeps(db: SupabaseClient): SafetyNotifyDeps {
  return {
    consoleUrl: (Deno.env.get('MUSHI_CONSOLE_URL') ?? consolePageUrl('')).replace(/\/+$/, ''),
    email: async (to, subject, text) => {
      let mail
      try {
        mail = buildBudgetAlertEmail(subject, text)
      } catch (err) {
        throw new Error(`email not built: ${err instanceof Error ? err.message : String(err)}`)
      }
      const r = await sendTransactionalEmail({ to, subject: mail.subject, html: mail.html, text: mail.text })
      if (!r.ok) throw new Error(`email: ${r.reason ?? r.error ?? 'failed'}`)
    },
    slack: async (projectId, channel, text) => {
      const r = await sendBotMessage({ db, projectId, channel, text })
      if (!r.ok) throw new Error(`slack: ${r.error}`)
    },
    operator: async (title, text, projectName, url) => {
      await notifyOperator({ category: 'alerts', title, body: text, level: 'urgent', fields: [{ label: 'Project', value: projectName }], url })
    },
    ownerEmail: async (projectId) => {
      const { data: owner } = await db.from('project_members').select('user_id').eq('project_id', projectId).eq('role', 'owner').limit(1).maybeSingle()
      const uid = (owner as { user_id?: string } | null)?.user_id
      if (!uid) return null
      const { data } = await db.rpc('get_user_emails_by_ids', { p_user_ids: [uid] })
      return ((data ?? []) as Array<{ email?: string }>)[0]?.email ?? null
    },
  }
}

/** Called right after a check opened stops; the hourly sweep sends what this misses. */
export async function notifySafetyStops(db: SupabaseClient, projectId: string, stops: TrippedStop[]): Promise<void> {
  const sent = await notifySafetyStopsWith(db, projectId, stops, safetyNotifyDeps(db))
  nlog.info('safety stops notified', { projectId, stops: stops.length, sent })
}
