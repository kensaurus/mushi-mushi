/**
 * FILE: packages/server/supabase/functions/_shared/refused-report-alarm.ts
 * PURPOSE: Tell an app's team in their chat when a user's report is refused (2026-12-30: an app
 *          lost reports three days in a row, counted in `report_ingest_rejections`, and nobody
 *          was told). One message per app and UTC day.
 *
 *          The ops sweep reads the counter every five minutes, so report intake does not carry the
 *          chat code (it did not fit the upload limit). The ops event is both the message and the
 *          memory: its dedupe key is unique in the database, so any number of refusals and sweeps
 *          records one. It goes to the workspace's alerts channel; where there is none, to the chat
 *          the app's report cards use. Home shows the refusals of the last 7 days itself
 *          (pipeline-view.ts intakeGroup).
 *
 *          Only for a payload that names one of our SDKs: without one, a developer is trying the
 *          API and has the answer on their screen.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { consolePageUrl } from './console-page-url.ts'
import { log as rootLog } from './logger.ts'
import { deliverOpsEvent, recordOpsEvent, type OpsDeps } from './ops-events.ts'
import { projectOrgRow } from './project-org.ts'

const log = rootLog.child('refused-report-alarm')

/** A refusal is told up to a day later, so a sweep that was down for a while loses none. */
const LOOK_BACK_MS = 24 * 60 * 60_000

/** Every app with a refused report of the last day: how many were told now. */
export async function alarmRefusedReports(db: SupabaseClient, now: Date, deps: OpsDeps = {}): Promise<number> {
  const { data, error } = await db
    .from('report_ingest_rejections')
    .select('project_id, day, reason, count')
    .neq('sdk_package', '')
    .gte('last_at', new Date(now.getTime() - LOOK_BACK_MS).toISOString())
    .order('count', { ascending: false })
    .limit(500)
  if (error) {
    log.warn('refused reports read failed', { err: String(error.message ?? '').slice(0, 200) })
    return 0
  }
  // One per app and day, with the reason that refused most.
  const first = new Map<string, { project_id: string; day: string; reason: string }>()
  for (const r of (data as Array<{ project_id: string; day: string; reason: string }> | null) ?? []) {
    const key = `${r.project_id}:${r.day}`
    if (!first.has(key)) first.set(key, r)
  }
  let told = 0
  for (const r of first.values()) if (await tell(db, r.project_id, r.day, r.reason, deps)) told++
  return told
}

/** `reason` is the counter's `path:code` (report-rejection.ts): never a value a user typed. */
async function tell(db: SupabaseClient, projectId: string, day: string, reason: string, deps: OpsDeps): Promise<boolean> {
  try {
    const { data: project, error } = await projectOrgRow(db, projectId)
    const organizationId = (project as { organization_id?: string | null } | null)?.organization_id
    if (error) throw new Error(error.message)
    if (!organizationId) return false
    const title = 'A report from a user was refused and is lost'
    const body = `The server could not accept it (${reason}). More can be lost until this is fixed: update the Mushi Mushi SDK in this app, or send us this message.`
    const url = consolePageUrl(`pipeline?project=${encodeURIComponent(projectId)}&group=intake_rejected`)
    const recorded = await recordOpsEvent(
      db as never,
      {
        organizationId,
        projectId,
        // The day is in the thread key too: tomorrow's first refusal is a new message, not an edit of today's.
        input: { category: 'alerts', severity: 'urgent', kind: 'reports.refused', title, body, url, threadKey: `reports-refused:${day}`, dedupeKey: `reports-refused:${projectId}:${day}`, source: 'mushi' },
      },
      deps,
    )
    if (recorded.status === 'error') throw new Error(recorded.error)
    if (recorded.status !== 'created') return false
    const sent = await deliverOpsEvent(db as never, recorded.event, deps)
    // Muted is a choice; no working alerts channel is not.
    if (!sent.delivered && sent.reason !== 'muted' && sent.reason !== 'held') {
      // Loaded only here: it brings the report cards' whole code along.
      const { notifyTeamText } = await import('./team-notify.ts')
      await notifyTeamText(db, projectId, title, body, url)
    }
    return true
  } catch (err) {
    log.warn('refused report alarm failed', { projectId, err: String(err instanceof Error ? err.message : err).slice(0, 200) })
    return false
  }
}
