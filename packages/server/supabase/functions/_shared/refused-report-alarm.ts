/**
 * FILE: packages/server/supabase/functions/_shared/refused-report-alarm.ts
 * PURPOSE: Tell an app's team in their chat when a user's report is refused (2026-12-30: an app
 *          lost reports three days in a row, counted in `report_ingest_rejections`, and nobody
 *          was told). One message per app and UTC day.
 *
 *          The ops event is both the message and the memory: its dedupe key is unique in the
 *          database, so any number of refusals, on any instance, records one. It goes to the
 *          workspace's alerts channel; where there is none, to the chat the app's report cards
 *          use. Home shows the refusals of the last 7 days itself (pipeline-view.ts intakeGroup).
 *
 *          Only for a payload that names one of our SDKs: without one, a developer is trying the
 *          API and has the answer on their screen. The caller checks that.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { consolePageUrl } from './console-page-url.ts'
import { log as rootLog } from './logger.ts'
import { deliverOpsEvent, recordOpsEvent, type OpsDeps } from './ops-events.ts'
import { projectOrgRow } from './project-org.ts'
import { notifyTeamText } from './team-notify.ts'

const log = rootLog.child('refused-report-alarm')

/** `app:day` this instance has already dealt with, so a burst of refusals reads nothing more. */
const seen = new Set<string>()

/** `reason` is the counter's `path:code` (report-rejection.ts): never a value a user typed. */
export async function alarmRefusedReport(db: SupabaseClient, projectId: string, reason: string, deps: OpsDeps = {}): Promise<void> {
  const day = (deps.now ?? (() => new Date()))().toISOString().slice(0, 10)
  const key = `${projectId}:${day}`
  if (seen.has(key)) return
  if (seen.size > 500) seen.clear()
  seen.add(key)
  try {
    const { data: project, error } = await projectOrgRow(db, projectId)
    const organizationId = (project as { organization_id?: string | null } | null)?.organization_id
    if (error) throw new Error(error.message)
    if (!organizationId) return
    const title = 'A report from a user was refused and is lost'
    const body = `The server could not accept it (${reason}). More can be lost until this is fixed: update the Mushi Mushi SDK in this app, or send us this message.`
    const url = consolePageUrl(`pipeline?project=${encodeURIComponent(projectId)}&group=intake_rejected`)
    const recorded = await recordOpsEvent(
      db as never,
      {
        organizationId,
        projectId,
        // The day is in the thread key too: tomorrow's first refusal is a new message, not an edit of today's.
        input: { category: 'alerts', severity: 'urgent', kind: 'reports.refused', title, body, url, threadKey: `reports-refused:${day}`, dedupeKey: `reports-refused:${key}`, source: 'mushi' },
      },
      deps,
    )
    if (recorded.status === 'error') throw new Error(recorded.error)
    if (recorded.status !== 'created') return
    const sent = await deliverOpsEvent(db as never, recorded.event, deps)
    // Muted is a choice; no working alerts channel is not.
    if (!sent.delivered && sent.reason !== 'muted' && sent.reason !== 'held') await notifyTeamText(db, projectId, title, body, url)
  } catch (err) {
    seen.delete(key)
    log.warn('refused report alarm failed', { projectId, err: String(err instanceof Error ? err.message : err).slice(0, 200) })
  }
}
