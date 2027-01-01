/**
 * FILE: packages/server/supabase/functions/_shared/legal-hold-finish.ts
 * PURPOSE: Finish the erasures that waited for a legal hold (legal review L1,
 *          rule 5). Runs daily, last in retention-sweep.
 *
 * Day 0: the hold has ended. The owner gets one email per app and hold: how
 *   many erasures wait, when they run, and how to stop them. An audit row
 *   records the notice. A failed email leaves no row, so it is tried again the
 *   next day and nothing is erased before a notice went out.
 * Day 7 or later: the erasures run. The owner objects by putting the app back
 *   on hold, which needs a reason and a review date like any hold. When that
 *   hold ends, its end is a new one and needs a new notice.
 *
 * Which holds count: the app's own for an ordinary request; every app of the
 * organization when the organization-wide identity goes too (erase_identity,
 * or the person's own delete, source 'person').
 *
 * The person's own delete keeps their reports, unlinked, so it finishes
 * through erase_end_user, never through a subject erasure.
 *
 * A read that fails throws: nothing is erased that day. The database checks
 * the hold again inside erase_subject and erase_end_user.
 */
import type { getServiceClient } from './db.ts'
import { logAuditRequired } from './audit-required.ts'
import { consolePageUrl } from './console-page-url.ts'
import { emailProviderConfigured, sendTransactionalEmail } from './email.ts'
import { heldProjectsOfOrg, IDENTITY_KEPT, isLegalHoldError, legalHoldFor } from './legal-hold.ts'
import { log as rootLog } from './logger.ts'
import { errorForLog } from './log-error.ts'
import { deleteStoredObject } from './report-objects.ts'
import { type EraseDeps, runSubjectErasure } from './run-subject-erasure.ts'
import { buildBudgetAlertEmail } from './usage-alert-email.ts'

type Db = ReturnType<typeof getServiceClient>

const log = rootLog.child('legal-hold-finish')

const FINISH_AFTER_DAYS = 7
/** Erasures per run, kept small for the database; the rest follow the next day. */
const MAX_PER_RUN = 10
const DAY_MS = 86_400_000
const SYSTEM_ACTOR = '00000000-0000-0000-0000-000000000000'
const NOTICE = 'compliance.dsar.hold_ended_notice' as const

interface WaitingRow {
  id: string
  project_id: string
  subject_id: string
  source: 'console' | 'app_backend' | 'person'
  erase_identity: boolean
  hold_waiting_since: string
  erase_after: string | null
}

interface ProjectRow {
  id: string
  name: string
  organization_id: string | null
  owner_id: string | null
}

export interface HoldFinishDeps extends EraseDeps {
  /** Resolves when the owner was told; throws when that failed. Returns the channel used. */
  tellOwner: (project: ProjectRow, count: number, finishOn: Date) => Promise<'email' | 'console'>
}

export interface HoldFinishStats {
  waiting: number
  notices: number
  finished: number
  failed: number
}

/** The organization-wide identity goes too, so every app's hold counts. */
const isWide = (r: WaitingRow) => r.erase_identity || r.source === 'person'

function must<T>(r: { data: unknown; error: { message: string } | null }, what: string): T {
  if (r.error) throw new Error(`${what}: ${r.error.message}`)
  return (r.data ?? []) as T
}

export async function finishWaitingErasures(db: Db, now: Date, deps: HoldFinishDeps): Promise<HoldFinishStats> {
  const stats: HoldFinishStats = { waiting: 0, notices: 0, finished: 0, failed: 0 }
  const waiting = must<WaitingRow[]>(
    await db.from('data_subject_requests').select('*').eq('status', 'waiting_legal_hold').eq('request_type', 'deletion')
      .order('hold_waiting_since', { ascending: true }).limit(1000),
    'waiting requests',
  )
  stats.waiting = waiting.length
  if (waiting.length === 0) return stats

  const columns = 'id, name, organization_id, owner_id'
  const own = must<ProjectRow[]>(await db.from('projects').select(columns).in('id', [...new Set(waiting.map((r) => r.project_id))]), 'projects')
  const orgIds = [...new Set(own.map((p) => p.organization_id).filter((o): o is string => !!o))]
  const siblings = orgIds.length ? must<ProjectRow[]>(await db.from('projects').select(columns).in('organization_id', orgIds), 'organization projects') : []
  const projects = new Map([...own, ...siblings].map((p) => [p.id, p]))
  const policies = new Map(
    must<Array<{ project_id: string; legal_hold: boolean; legal_hold_ended_at: string | null }>>(
      await db.from('project_retention_policies').select('project_id, legal_hold, legal_hold_ended_at').in('project_id', [...projects.keys()]),
      'holds',
    ).map((p) => [p.project_id, p]),
  )

  // One notice per app and hold end.
  const groups = new Map<string, { project: ProjectRow; heldUntil: string; rows: WaitingRow[] }>()
  for (const row of waiting) {
    const project = projects.get(row.project_id)
    if (!project || !row.subject_id) continue
    const scope = isWide(row) && project.organization_id
      ? [...projects.values()].filter((p) => p.organization_id === project.organization_id).map((p) => p.id)
      : [project.id]
    if (scope.some((id) => policies.get(id)?.legal_hold)) {
      if (row.erase_after) await showRunDate(db, [row], null)
      continue
    }
    const ends = scope.map((id) => policies.get(id)?.legal_hold_ended_at).filter((t): t is string => !!t)
    // With no recorded end after it began to wait, the wait itself is the start.
    const heldUntil = new Date(Math.max(...[...ends, row.hold_waiting_since].map((t) => new Date(t).getTime()))).toISOString()
    const key = `${project.id} ${heldUntil}`
    const group = groups.get(key) ?? { project, heldUntil, rows: [] }
    group.rows.push(row)
    groups.set(key, group)
  }

  let left = MAX_PER_RUN
  const erasedPeople = new Set<string>()
  for (const { project, heldUntil, rows } of groups.values()) {
    const notices = must<Array<{ created_at: string; metadata: { held_until?: string } | null }>>(
      await db.from('audit_logs').select('created_at, metadata').eq('project_id', project.id).eq('action', NOTICE)
        .order('created_at', { ascending: false }).limit(200),
      'notices',
    )
    const told = notices.find((n) => n.metadata?.held_until === heldUntil)
    if (!told) {
      try {
        const channel = await deps.tellOwner(project, rows.length, new Date(now.getTime() + FINISH_AFTER_DAYS * DAY_MS))
        await logAuditRequired(db as never, {
          projectId: project.id, actorId: SYSTEM_ACTOR, actorType: 'system', email: 'retention-sweep@mushi-mushi',
          action: NOTICE, resourceType: 'data_subject_requests', metadata: { held_until: heldUntil, waiting: rows.length, channel },
        })
        await showRunDate(db, rows, new Date(now.getTime() + FINISH_AFTER_DAYS * DAY_MS).toISOString())
        stats.notices++
      } catch (err) {
        stats.failed++
        log.error('hold_ended_notice_failed', { projectId: project.id, err: errorForLog(err) })
      }
      continue
    }
    if (now.getTime() - new Date(told.created_at).getTime() < FINISH_AFTER_DAYS * DAY_MS) continue

    for (const row of rows) {
      if (left <= 0) return stats
      left--
      try {
        if (await finishOne(db, row, project, deps, erasedPeople)) stats.finished++
      } catch (err) {
        stats.failed++
        log.error('hold_erasure_failed', { projectId: project.id, requestId: row.id, err: errorForLog(err) })
      }
    }
  }
  return stats
}

/** The date the Compliance page shows. The notice in the audit log decides, not this column. */
async function showRunDate(db: Db, rows: WaitingRow[], at: string | null): Promise<void> {
  must(await db.from('data_subject_requests').update({ erase_after: at }).in('id', rows.map((r) => r.id)), 'run date')
}

/** True when the request is completed. Anything else leaves it waiting for the next run. */
async function finishOne(db: Db, row: WaitingRow, project: ProjectRow, deps: HoldFinishDeps, erasedPeople: Set<string>): Promise<boolean> {
  // Someone may have put the hold back, or closed the request, since this run began.
  const [current] = must<Array<{ status: string }>>(await db.from('data_subject_requests').select('status').eq('id', row.id), 'request')
  if (current?.status !== 'waiting_legal_hold') return false
  if ((await legalHoldFor(db, project.id)).held) return false
  if (isWide(row) && project.organization_id) {
    const held = await heldProjectsOfOrg(db, project.organization_id)
    if (held === null || held.length > 0) return false
  }

  await logAuditRequired(db as never, {
    projectId: project.id, actorId: SYSTEM_ACTOR, actorType: 'system', email: 'retention-sweep@mushi-mushi',
    action: 'compliance.dsar.erased', resourceType: 'data_subject_requests', resourceId: row.id,
    metadata: { after_legal_hold: true, source: row.source },
  })

  if (row.source === 'person') {
    // The same person may wait under several apps: one erasure closes them all.
    const person = `${project.organization_id} ${row.subject_id}`
    if (!erasedPeople.has(person)) {
      if (!project.organization_id) throw new Error('the app has no organization')
      const found = must<Array<{ id: string }>>(
        await db.from('end_users').select('id').eq('organization_id', project.organization_id).eq('external_user_id', row.subject_id).limit(1),
        'person',
      )
      if (found[0]) {
        const { error } = await db.rpc('erase_end_user', { p_end_user_id: found[0].id })
        if (isLegalHoldError(error)) return false
        if (error) throw new Error(error.message)
      }
      erasedPeople.add(person)
    }
  } else {
    const result = await runSubjectErasure(db, project.id, row.subject_id, row.erase_identity, deps, { source: row.source, requestId: row.id })
    if (!result.body.ok) {
      if (result.body.error.code === 'LEGAL_HOLD') return false
      throw new Error(result.body.error.code)
    }
    // Another app's hold arrived meanwhile: the identity is still to go.
    if (result.body.data.erased.identity === IDENTITY_KEPT) return false
    if (result.body.data.traces.pending > 0) {
      // Erased, but not complete: trace_deletions_result completes it when the last trace is gone.
      must(await db.from('data_subject_requests').update({ status: 'in_progress', erased_at: new Date().toISOString() }).eq('id', row.id).eq('status', 'waiting_legal_hold'), 'mark erased')
      return false
    }
  }

  const { error } = await db.from('data_subject_requests')
    .update({ status: 'completed', fulfilled_at: new Date().toISOString() })
    .eq('id', row.id).eq('status', 'waiting_legal_hold')
  if (error) throw new Error(`mark completed: ${error.message}`)
  return true
}

/** The owner's email: counts and dates only, no ids of the people concerned. @internal Exported for tests. */
export function holdEndedText(appName: string, count: number, finishOn: Date, url: string): { subject: string; text: string } {
  const day = finishOn.toISOString().slice(0, 10)
  const one = count === 1
  return {
    subject: `${appName}: ${count} waiting ${one ? 'erasure runs' : 'erasures run'} on ${day}`,
    text: [
      `A legal hold that covered ${appName} has ended. ${count} ${one ? 'request' : 'requests'} to erase a person's data waited for it.`,
      `On or soon after ${day} Mushi Mushi finishes ${one ? 'it' : 'them'}. Data added since the request goes too. This cannot be undone.`,
      'If you still have to keep this data, place the app on legal hold again before that day, with a reason and a review date. If not, you do not need to do anything.',
      `Data requests: ${url}`,
    ].join('\n\n'),
  }
}

export function holdFinishDeps(db: Db): HoldFinishDeps {
  return {
    deleteObject: deleteStoredObject,
    tellOwner: async (project, count, finishOn) => {
      // An install with no email: the Compliance page shows the waiting erasures and their date.
      if (!emailProviderConfigured()) return 'console'
      const to = await ownerEmail(db, project)
      if (!to) throw new Error('no owner email')
      const { subject, text } = holdEndedText(project.name, count, finishOn, `${consolePageUrl('compliance')}?tab=dsars`)
      const mail = buildBudgetAlertEmail(subject, text)
      const sent = await sendTransactionalEmail({ to, subject: mail.subject, html: mail.html, text: mail.text })
      if (!sent.ok) throw new Error(`email: ${sent.reason}`)
      return 'email'
    },
  }
}

async function ownerEmail(db: Db, project: ProjectRow): Promise<string | null> {
  const ids = project.owner_id ? [project.owner_id] : []
  if (project.organization_id) {
    const owners = must<Array<{ user_id: string }>>(
      await db.from('organization_members').select('user_id').eq('organization_id', project.organization_id).eq('role', 'owner').limit(5),
      'organization owners',
    )
    ids.push(...owners.map((o) => o.user_id))
  }
  for (const id of new Set(ids)) {
    const { data } = await db.rpc('get_user_emails_by_ids', { p_user_ids: [id] })
    const email = ((data ?? []) as Array<{ email?: string }>)[0]?.email
    if (email) return email
  }
  return null
}
