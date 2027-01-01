/**
 * What the end of a Linear issue means for the bug report it was opened for.
 *
 * Completed marks an open report `fixed` (shown as Live until a check or a
 * person confirms it, ADR 0139) through applyReportStatusTransition, so its
 * reporter is told and linked issues close as they do from the console.
 * Canceled and duplicate say nothing about a fix: they leave a team note.
 */

import type { SupabaseClient } from 'npm:@supabase/supabase-js@2'
import { cancelCloudAgentAttempt } from './agent-adapters.ts'
import { logAudit } from './audit.ts'
import { isFixUndone } from './fix-report-truth.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { CLOSING_STATUSES, stopWorkOnClose } from './report-close-runs.ts'
import { applyReportStatusTransition, LINEAR_WEBHOOK_ACTOR } from './report-transition.ts'
import { postTeamNote } from './reporter-comms.ts'

const log = rootLog.child('linear-issue-ended')

/** Linear's workflow state types that end an issue (WorkflowState.type). */
const ENDED = new Set(['completed', 'canceled', 'duplicate'])
const SYSTEM_USER = '00000000-0000-0000-0000-000000000000'
const LINKS_PER_PAGE = 100

/** The end this Issue event reports, or null: an edit of an ended issue is not one. */
export function linearIssueEnd(payload: Record<string, unknown>): { id: string | null; identifier: string; completed: boolean; stateName: string; at: number } | null {
  const data = payload.data as { id?: unknown; identifier?: unknown; state?: { type?: unknown; name?: unknown } } | undefined
  const before = payload.updatedFrom as Record<string, unknown> | undefined
  const type = data?.state?.type
  if (payload.action !== 'update' || !before || !('stateId' in before)) return null
  if (typeof type !== 'string' || !ENDED.has(type) || typeof data?.identifier !== 'string') return null
  return {
    id: typeof data.id === 'string' ? data.id : null,
    identifier: data.identifier,
    completed: type === 'completed',
    stateName: typeof data.state?.name === 'string' ? data.state.name : type,
    at: typeof payload.createdAt === 'string' ? Date.parse(payload.createdAt) : NaN,
  }
}

/**
 * Apply an ended issue to the reports it is linked to in `projectId`, the
 * project whose webhook secret verified the delivery: issue keys like "ENG-5"
 * repeat across workspaces, and match Jira keys. Goes through every link, then
 * throws if one could not be handled; running it again repeats nothing.
 */
export async function applyLinearIssueEnd(
  db: SupabaseClient,
  projectId: string,
  end: NonNullable<ReturnType<typeof linearIssueEnd>>,
): Promise<void> {
  // Resolved links too: a report can be reopened and its issue completed again.
  // Similar bugs share one issue, so there can be many.
  const links: Array<{ id: string; report_id: string; resolved_at: string | null }> = []
  for (let more = true; more; ) {
    let page = db
      .from('report_external_issues')
      .select('id, report_id, resolved_at')
      .eq('project_id', projectId)
      .eq('system', 'linear')
      // The Linear agent links by the issue's id, an issue opened from a report by its key.
      .in('external_id', end.id ? [end.identifier, end.id] : [end.identifier])
    const last = links.at(-1)
    if (last) page = page.gt('id', last.id)
    const { data, error } = await page.order('id').limit(LINKS_PER_PAGE)
    if (error) throw new Error(`Reading the linked reports failed: ${error.message}`)
    links.push(...(data ?? []))
    more = (data ?? []).length === LINKS_PER_PAGE
  }

  const endedAt = Number.isNaN(end.at) ? null : new Date(end.at).toISOString()
  let failures = 0
  for (const link of links) {
    const at = { projectId, reportId: link.report_id, linearIssue: end.identifier }
    const { data: report, error: readError } = await db
      .from('reports')
      .select('status, reopened_at')
      .eq('id', link.report_id)
      .eq('project_id', projectId)
      .maybeSingle()
    if (readError) {
      log.error('Reading the report failed, nothing changed', { ...at, err: errorForLog(readError) })
      failures++
      continue
    }
    if (!report || CLOSING_STATUSES.has(report.status)) continue
    // Only a move after the reopening closes it again, not an old message sent once more.
    if (report.reopened_at && isFixUndone({ id: '', report_id: '', merged_at: endedAt }, report)) continue

    let note = `Linear issue ${end.identifier} moved to "${end.stateName}".`
    if (end.completed) {
      // First, so that the close does not move the issue to another done state in Linear.
      if (!link.resolved_at) await db.from('report_external_issues').update({ resolved_at: new Date().toISOString() }).eq('id', link.id)
      const result = await applyReportStatusTransition(db, {
        reportId: link.report_id,
        requestedStatus: 'fixed',
        actor: { kind: 'system', id: LINEAR_WEBHOOK_ACTOR },
      })
      if (!result.ok) {
        failures++
        log.error('The report was not changed', { ...at, err: errorForLog(result.message) })
        continue
      }
      if (!result.changed) continue // someone else closed it in the same moment
      log.info('Report marked fixed, its Linear issue was completed', at)
      await stopWork(db, link.report_id)
    } else {
      note += ' That does not say the bug was fixed, so this report is not closed here.'
      const noted = await notedSince(db, link.report_id, note, end.at)
      if (noted) continue
    }
    const saved = await postTeamNote(db, { projectId, reportId: link.report_id, body: note, authorName: 'Linear' })
    if (saved.ok) continue
    log.warn('The team note was not saved', { ...at, err: errorForLog(saved.error) })
    // For a canceled issue the note is all there is; a closed report is not closed again for its note.
    if (!end.completed) failures++
  }
  if (failures) throw new Error(`${failures} linked report(s) of ${end.identifier} could not be handled`)
}

/** Whether this move already left its note: the delivery was sent again after another link failed. */
async function notedSince(db: SupabaseClient, reportId: string, body: string, at: number): Promise<boolean> {
  if (Number.isNaN(at)) return false
  const { data, error } = await db
    .from('report_comments')
    .select('id')
    .eq('report_id', reportId)
    .eq('body', body)
    .gte('created_at', new Date(at).toISOString())
    .limit(1)
  if (error) throw new Error(`Reading the team notes failed: ${error.message}`)
  return (data ?? []).length > 0
}

/** Closing stops the fix still running on the report, as the console's close does (ADR 0104). */
async function stopWork(db: SupabaseClient, reportId: string): Promise<void> {
  const { stopped } = await stopWorkOnClose(db, [reportId], { now: new Date(), closedAs: 'fixed', cancelCloud: cancelCloudAgentAttempt })
  for (const s of stopped) {
    await logAudit(db, s.projectId, SYSTEM_USER, 'fix_dispatch.cancelled', 'work_claim', s.id, {
      source: 'report_closed', via: 'linear', lane: s.lane, report_id: s.reportId, kind: s.kind, closed_as: 'fixed',
    }, { email: 'webhooks-linear@mushi-mushi', actorType: 'system' }).catch(() => {})
  }
}
