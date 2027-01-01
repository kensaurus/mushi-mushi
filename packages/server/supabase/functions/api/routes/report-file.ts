/**
 * FILE: packages/server/supabase/functions/api/routes/report-file.ts
 * PURPOSE: POST /v1/admin/projects/:id/reports — file a free-form report for
 *          one app from the console, the CLI (`mushi reports file`) or MCP
 *          (`file_report`). A console session or an `mcp:write` API key;
 *          viewers are read-only. At most FILED_REPORTS_PER_HOUR per app an
 *          hour, and inside the app's monthly report quota (checkIngestQuota,
 *          402 QUOTA_EXCEEDED like SDK ingest); each filed report is metered
 *          as `reports_ingested` the way SDK ingest meters one. The report is stored with source 'api', queued for stage-1
 *          triage and classified like any other report; the audit log records
 *          who filed it and how.
 *
 *          `queue: { laneId }` also puts it at the end of one of the caller's
 *          local worker lanes (ADR 0048). A local worker's own key
 *          (worker:run) may file too, and queue only into its own lanes.
 *
 *          How it is known (ADR 0143, _shared/report-provenance.ts), all optional: `knownBy`, `riskKind`,
 *          `auditRun: { id, finding }` and `reproduced` (the steps). "Verified" is never taken from the
 *          caller: it comes from the verdict a model of another family stored on that finding
 *          (audit-verdicts.ts).
 *
 *          What an audit finds is filed only as fast as the app closes bugs (ADR 0145, filing-limit.ts):
 *          over the day's places it answers 429 FILING_LIMIT and files nothing. A checked security hole
 *          or data loss is never held, nor is what someone ran into.
 *
 *          PUT /v1/admin/projects/:id/reports/:reportId/evidence  (same fields, same callers): the
 *          same for a report that is already filed. It never lowers a level.
 *
 *          `hold: { until, reason }` files it on hold: no automatic fix and no
 *          notice outside the console until that day.
 *
 *          `screenshotDataUrl` goes with it: a PNG or JPEG of at most 1.5 MB, from a console session only
 *          (403 PICTURE_NEEDS_SIGN_IN with an API key). It is checked before anything is counted, and
 *          stored before the report is, without what a photo carries beside the picture. A picture that
 *          cannot be stored files nothing, so nobody believes it went along.
 *
 *          An `Idempotency-Key` header (a UUID) becomes the report's id, so a caller that heard
 *          no answer may send again: it gets the report it already filed (`Idempotency-Replayed: true`),
 *          and nothing is counted or stored twice.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { limitBody } from '../../_shared/body-limit.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { log as rootLog } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { logAudit } from '../../_shared/audit.ts'
import { callerCanAccessProject, dbError } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { triggerClassification } from '../helpers.ts'
import { checkIngestQuota } from '../../_shared/quota.ts'
import { runInBackground } from '../../_shared/background.ts'
import { isAgentAccount } from '../../_shared/fix-decisions.ts'
import { auditVerdict } from '../../_shared/audit-verdicts.ts'
import { levelOf, evidenceMetadata, provenanceColumns, provenanceConflict, provenanceFields, type AuditVerdict, type ProvenanceInput } from '../../_shared/report-provenance.ts'
import { countsToLimit, filedEvidence } from '../../_shared/filing-limit.ts'
import { claimFiling, detectorsFor } from '../../_shared/filing-limit-db.ts'
import { z } from 'npm:zod@3'
import { enqueueReports, isWorkerOnlyKey, laneForQueue, type QueueLane } from '../../_shared/work-claims.ts'
import { getStorageAdapter } from '../../_shared/storage.ts'
import { deleteStoredObject } from '../../_shared/report-objects.ts'
import { readPicture } from '../../_shared/report-picture.ts'
import { FILE_REPORT_RATE_SCOPE, FILED_REPORTS_PER_HOUR } from '../../_shared/report-file-rate.ts'
import {
  filedReportRow,
  parseFileReportBody,
  type FiledVia,
} from '../../_shared/report-file.ts'

const log = rootLog.child('report-file')

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type FiledRow = { id: string; project_id: string; title: string | null; status: string; severity: string | null; component: string | null; known_by: string | null; evidence_level: string | null; custom_metadata: { source?: string; filed_by?: string } | null }

/** The report this key filed, when it is this person's and in this app; 'taken' when the id is anything else's. */
async function filedBefore(db: ReturnType<typeof getServiceClient>, id: string, projectId: string, userId: string): Promise<{ row: FiledRow | null | 'taken'; error: { message?: string } | null }> {
  const { data, error } = await db.from('reports').select('id, project_id, title, status, severity, component, known_by, evidence_level, custom_metadata').eq('id', id).maybeSingle()
  const row = data as FiledRow | null
  if (error || !row) return { row: null, error }
  const own = row.project_id === projectId && row.custom_metadata?.source === 'admin_file' && row.custom_metadata.filed_by === userId
  return { row: own ? row : 'taken', error: null }
}

function answerFiled(c: Context, row: FiledRow | 'taken'): Response {
  if (row === 'taken') return c.json({ ok: false, error: { code: 'IDEMPOTENCY_KEY_REUSED', message: 'This Idempotency-Key was used for something else. Send a new one.' } }, 409)
  c.header('Idempotency-Replayed', 'true')
  return c.json({ ok: true, data: { reportId: row.id, projectId: row.project_id, title: row.title, status: row.status, severity: row.severity, component: row.component, known_by: row.known_by, evidence_level: row.evidence_level, queued: null } }, 201)
}

const evidenceSchema = z.object(provenanceFields).strict().refine((v) => Object.values(v).some((x) => x !== undefined), 'send knownBy, riskKind, auditRun or reproduced')

/** The stored verdict on the finding the caller names, null when it names none, or why it cannot be used. */
async function readAudit(db: ReturnType<typeof getServiceClient>, projectId: string, input: ProvenanceInput): Promise<{ audit: AuditVerdict | null } | { error: { code: string; message: string }; status: 422 | 503 }> {
  if (!input.auditRun) return { audit: null }
  const audit = await auditVerdict(db, projectId, input.auditRun.id, input.auditRun.finding)
  if (audit === 'not_found') return { error: { code: 'AUDIT_RUN_NOT_FOUND', message: 'No audit run of this app has that id. For a verification, name the run it verified.' }, status: 422 }
  if (audit === 'unavailable') return { error: { code: 'AUDIT_RUN_UNAVAILABLE', message: 'Mushi Mushi could not read that audit run. Try again in a moment.' }, status: 503 }
  return { audit }
}

export function registerReportFileRoutes(app: Hono<{ Variables: Variables }>): void {
  app.post('/v1/admin/projects/:id/reports', adminOrApiKey({ scope: ['mcp:write', 'worker:run'] }), limitBody('report'), async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('id') ?? ''
    if (!UUID_RE.test(projectId)) {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'project id must be a UUID' } }, 400)
    }

    let rawBody: unknown
    try {
      rawBody = await c.req.json()
    } catch {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid JSON body' } }, 400)
    }
    const parsed = parseFileReportBody(rawBody)
    if (!parsed.ok) return c.json({ ok: false, error: parsed.error }, 422)

    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403)
    }
    const viewerDenied = denyViewerWrite(c, access.role, 'file reports')
    if (viewerDenied) return viewerDenied

    if (parsed.value.screenshotDataUrl !== undefined && c.get('authMethod') === 'apiKey') {
      return c.json({ ok: false, error: { code: 'PICTURE_NEEDS_SIGN_IN', message: 'An API key cannot send a picture. Nothing was filed. Send the report without it, or file it in the console with the picture.' } }, 403)
    }

    const key = c.req.header('Idempotency-Key')?.trim().toLowerCase()
    if (key && !UUID_RE.test(key)) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Idempotency-Key must be a UUID' } }, 400)
    if (key) {
      const before = await filedBefore(db, key, projectId, userId)
      if (before.error) return dbError(c, before.error)
      if (before.row) return answerFiled(c, before.row)
    }

    const picture = parsed.value.screenshotDataUrl === undefined ? null : readPicture(parsed.value.screenshotDataUrl)
    if (picture && !picture.ok) return c.json({ ok: false, error: { code: picture.code, message: picture.message } }, picture.code === 'PICTURE_TOO_LARGE' ? 413 : 422)

    // The lane is checked before anything is filed: a wrong lane files nothing.
    let lane: QueueLane | null = null
    if (parsed.value.queue) {
      const found = await laneForQueue(db, parsed.value.queue.laneId, {
        projectId,
        userId,
        apiKeyId: isWorkerOnlyKey(c) ? (c.get('apiKeyId') as string | undefined) ?? '' : null,
      })
      if ('error' in found) return c.json({ ok: false, error: { code: found.status === 409 ? 'LANE_MODE' : 'LANE_NOT_FOUND', message: found.error } }, found.status)
      lane = found.lane
    }

    const found = await readAudit(db, projectId, parsed.value)
    if ('error' in found) return c.json({ ok: false, error: found.error }, found.status)

    const agent = isAgentAccount(userId)
    const via: FiledVia = c.get('authMethod') === 'apiKey' ? 'api_key' : 'console'
    const known = provenanceColumns(parsed.value, { agent: agent || via === 'api_key', audit: found.audit })
    // An audit whose findings are often left alone files as suspected (its record over the owner's apps).
    const record = known.detector ? await detectorsFor(db, projectId, { detector: known.detector }) : []
    const evidence = filedEvidence(known.evidence_checks, record === null || record.some((d) => d.suspectedOnly))
    const level = evidence?.evidence_level
    if (countsToLimit({ byAudit: agent || found.audit !== null, knownBy: known.known_by, riskKind: known.risk_kind, evidenceLevel: level })) {
      const claim = await claimFiling(db, projectId)
      if (!claim.ok) {
        return claim.code === 'UNAVAILABLE'
          ? c.json({ ok: false, error: { code: 'RATE_LIMIT_UNAVAILABLE', message: 'The report was not filed. Retry in a moment.' } }, 503)
          : c.json({
              ok: false,
              error: {
                code: 'FILING_LIMIT',
                message: `Not filed: audits may file ${claim.allowedToday} a day on this app, because it closed ${claim.closedPerDay} a day over the last week. The finding stays with its audit run. A checked security hole or data loss is always filed.`,
                allowedToday: claim.allowedToday,
                closedPerDay: claim.closedPerDay,
              },
            }, 429)
      }
    }

    // Per app, shared by every caller. A limiter error refuses the request
    // rather than letting an unbounded number of diagnoses through.
    const { error: rateErr } = await db.rpc('scoped_rate_limit_claim', {
      p_user_id: projectId,
      p_scope: FILE_REPORT_RATE_SCOPE,
      p_max_per_window: FILED_REPORTS_PER_HOUR,
      p_window: '1 hour',
    })
    if (rateErr) {
      const limited = (rateErr.message ?? '').includes('rate_limit_exceeded')
      if (limited) c.header('Retry-After', '3600')
      if (!limited) log.warn('report file rate limit check failed', { projectId, err: errorForLog(rateErr) })
      return c.json(
        {
          ok: false,
          error: {
            code: limited ? 'RATE_LIMITED' : 'RATE_LIMIT_UNAVAILABLE',
            message: limited
              ? `This app already had ${FILED_REPORTS_PER_HOUR} reports filed in the last hour. Try again later.`
              : 'The report was not filed. Retry in a moment.',
          },
        },
        limited ? 429 : 503,
      )
    }

    // A filed report is a stored report that buys a classification: it
    // counts against the plan's monthly quota like an SDK report.
    const quota = await checkIngestQuota(db, projectId)
    if (!quota.allowed) {
      c.header('Retry-After', String(quota.retryAfterSeconds ?? 3600))
      return c.json(
        {
          ok: false,
          error: {
            code: 'QUOTA_EXCEEDED',
            message: `${quota.plan.display_name} plan quota of ${quota.limit?.toLocaleString() ?? 'n/a'} reports/month exceeded. Upgrade or wait until ${quota.periodResetsAt}.`,
            used: quota.used,
            limit: quota.limit,
            plan: quota.plan,
            reason: quota.reason,
            periodResetsAt: quota.periodResetsAt,
          },
        },
        402,
      )
    }

    const reportId = key ?? crypto.randomUUID()
    let screenshotPath: string | null = null
    if (picture) {
      try {
        const adapter = await getStorageAdapter(projectId)
        const stored = await adapter.upload({ key: `${projectId}/${crypto.randomUUID()}.${picture.ext}`, body: picture.bytes, contentType: picture.contentType })
        screenshotPath = stored.storagePath
      } catch (err) {
        log.error('picture of a filed report not stored', { projectId, err: errorForLog(err) })
        return c.json({ ok: false, error: { code: 'PICTURE_NOT_STORED', message: 'The picture could not be stored, so nothing was filed. Try again in a moment.' } }, 503)
      }
    }
    const row = {
      ...filedReportRow(parsed.value, { reportId, projectId, actorId: userId, via, agent, audit: found.audit, now: new Date(), screenshotPath }),
      ...(evidence ?? {}),
    }
    const { error: insertError } = await db.from('reports').insert(row)
    if (insertError) {
      // No report, so nobody could ever find or delete the picture.
      if (screenshotPath) await deleteStoredObject(db, projectId, screenshotPath).catch((err) => log.warn('picture of an unfiled report left behind', { projectId, err: errorForLog(err) }))
      // The same report, sent twice at once: the other one was first.
      const other = key && (insertError as { code?: string }).code === '23505' ? await filedBefore(db, key, projectId, userId) : null
      if (other?.row) return answerFiled(c, other.row)
      return dbError(c, insertError)
    }

    // The same triage an SDK report gets: a stage-1 queue row (the reconciler
    // retries from it) and the fast-filter call.
    const { error: queueError } = await db
      .from('processing_queue')
      .upsert(
        { report_id: reportId, project_id: projectId, stage: 'stage1', status: 'pending' },
        { onConflict: 'report_id,stage', ignoreDuplicates: true },
      )
    if (queueError && (queueError as { code?: string }).code !== '23505') {
      log.error('filed report not queued for classification', { reportId, errMsg: errorForLog(queueError) })
    }
    triggerClassification(reportId, projectId)

    let queued: { laneId: string } | null = null
    if (lane) {
      const q = await enqueueReports(db, lane, [reportId], { source: 'report_file', addedBy: userId })
      if ('error' in q) log.warn('filed report not queued for its lane', { reportId, laneId: lane.id, err: errorForLog(q.error) })
      else queued = { laneId: lane.id }
    }

    // Metered like SDK ingest (helpers.ts ingestReport): kept alive past the
    // response; the usage-aggregator cron rolls these up for billing.
    runInBackground(
      Promise.resolve(
        db.from('usage_events').insert({
          project_id: projectId,
          event_name: 'reports_ingested',
          quantity: 1,
          metadata: { report_id: reportId, source: 'admin_file' },
        }),
      ).then(({ error }) => {
        if (error) log.warn('usage event insert failed', { reportId, err: errorForLog(error) })
      }),
      'usage_events insert',
    )

    await logAudit(
      db,
      projectId,
      userId,
      'report.created',
      'report',
      reportId,
      { source: 'admin_file', via, severity: parsed.value.severity ?? null, component: parsed.value.component ?? null, ...(parsed.value.hold ? { hold: parsed.value.hold } : {}) },
      { actorType: via === 'api_key' ? 'api_key' : 'user' },
    )
    log.info('report filed', { projectId, reportId, via })

    return c.json(
      {
        ok: true,
        data: {
          reportId,
          projectId,
          title: parsed.value.title,
          status: 'new',
          severity: parsed.value.severity ?? null,
          component: parsed.value.component ?? null,
          known_by: (row as { known_by?: string }).known_by ?? null,
          evidence_level: (row as { evidence_level?: string }).evidence_level ?? null,
          queued,
        },
      },
      201,
    )
  })

  app.put('/v1/admin/projects/:id/reports/:reportId/evidence', adminOrApiKey({ scope: ['mcp:write', 'worker:run'] }), async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('id') ?? ''
    const reportId = c.req.param('reportId') ?? ''
    if (!UUID_RE.test(projectId) || !UUID_RE.test(reportId)) return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'project id and report id must be UUIDs' } }, 400)
    const parsed = evidenceSchema.safeParse(await c.req.json().catch(() => null))
    const bad = parsed.success ? provenanceConflict(parsed.data) : parsed.error.issues.map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)).join('; ')
    if (!parsed.success || bad) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: bad ?? 'Nothing to store.' } }, 422)

    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Not a member of this project' } }, 403)
    const viewerDenied = denyViewerWrite(c, access.role, 'change how a report is known')
    if (viewerDenied) return viewerDenied
    const { data, error } = await db.from('reports').select('id, known_by, evidence_level, evidence_checks, author_model, checked_by, risk_kind, detector, reporter_kind, custom_metadata').eq('id', reportId).eq('project_id', projectId).maybeSingle()
    if (error) return dbError(c, error)
    const report = data as { known_by: string | null; evidence_level: string | null; evidence_checks: string[] | null; author_model: string | null; reporter_kind: string | null; custom_metadata: Record<string, unknown> | null } | null
    if (!report) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Report not found.' } }, 404)
    // A report a person wrote is what they lived: an agent cannot relabel it, and nobody relabels a user's
    // or a tester's. Either would take a real user's report out of the promises.
    const via: FiledVia = c.get('authMethod') === 'apiKey' ? 'api_key' : 'console'
    const theirs = report.reporter_kind === 'end_user' || report.reporter_kind === 'tester' || (report.reporter_kind === 'operator' && (via === 'api_key' || isAgentAccount(userId)))
    if (theirs && (parsed.data.knownBy || parsed.data.riskKind)) {
      return c.json({ ok: false, error: { code: 'PERSON_REPORT', message: 'A person wrote this report, so how it is known stays as they lived it. You can add an audit run or the steps that reproduce it.' } }, 409)
    }
    const found = await readAudit(db, projectId, parsed.data)
    if ('error' in found) return c.json({ ok: false, error: found.error }, found.status)

    const patch: Record<string, unknown> = { ...provenanceColumns(parsed.data, { agent: false, audit: found.audit }) }
    if (!parsed.data.knownBy && report.known_by) delete patch.known_by
    // Checks only add up: naming an unchecked finding never takes away what was checked before.
    const checks = [...new Set([...(report.evidence_checks ?? []), ...((patch.evidence_checks as string[] | undefined) ?? [])])]
    if (checks.length || report.evidence_level) Object.assign(patch, { evidence_checks: checks, evidence_level: levelOf(checks) })
    else delete patch.evidence_level
    if (report.author_model) delete patch.author_model
    if (!patch.checked_by) delete patch.checked_by
    const evidence = evidenceMetadata(parsed.data, found.audit)
    if (evidence) patch.custom_metadata = { ...(report.custom_metadata ?? {}), evidence: { ...((report.custom_metadata?.evidence as Record<string, unknown> | undefined) ?? {}), ...evidence } }
    const { data: saved, error: upErr } = await db.from('reports').update(patch).eq('id', reportId).eq('project_id', projectId).select('id, known_by, evidence_level, evidence_checks, author_model, checked_by, risk_kind, detector').single()
    if (upErr) return dbError(c, upErr)
    await logAudit(db, projectId, userId, 'report.evidence_set', 'report', reportId, { evidence: { known_by: patch.known_by ?? null, level: patch.evidence_level ?? null, risk_kind: patch.risk_kind ?? null, run_id: parsed.data.auditRun?.id ?? null, reproduced: !!parsed.data.reproduced }, via }, { actorType: via === 'api_key' ? 'api_key' : 'user' })
    return c.json({ ok: true, data: saved })
  })
}
