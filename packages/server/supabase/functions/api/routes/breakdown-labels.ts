/**
 * FILE: packages/server/supabase/functions/api/routes/breakdown-labels.ts
 * PURPOSE: The Judge page's "Label blind" queue (ADR 0138): the labels a person makes without
 *          seeing Jev's or Stage 2's answer, toward the 200 that promoting Jev needs.
 *   GET  /v1/admin/projects/:id/breakdown-labels/next  one report: Stage 1's extract and the
 *        reporter's choice only, plus the counts
 *   POST /v1/admin/projects/:id/breakdown-labels       { report_id, code, personProof? }: the caller's label
 *
 *   R4-2 (lead, on the owner's delegation, 2026-12-10): a label counts toward the 200 only with a
 *   fresh passkey or authenticator proof (evidence 'person_verified'): an agent driving the owner's
 *   signed-in browser could otherwise label for them. A label without proof is kept as
 *   'console_unverified', never counted, and leaves the person's queue like any label. Sending the
 *   same report again with proof upgrades the row (still one per person per report).
 *
 *   Never returns a code, a summary, a title, or anyone else's label. The labeller is the session
 *   user, never a body field; one label per person per report (a unique constraint).
 *   Order and stored reason: the grader's latest breakdown grade disagreed first, then Stage 1/
 *   Stage 2 splits, then the newest (_shared/person-labels.ts). The grade read failing fails the
 *   request: a wrong reason would put a disputed report into ADR 0138's random sample.
 *   Served by api-more (api's and api-loop's upload budgets); `api` forwards the paths.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { accessibleProjectIds, parseUuidParam, userCanAccessProject } from '../shared.ts'
import { claimPersonProof } from '../../_shared/person-proof-db.ts'
import { isAgentAccount } from '../../_shared/fix-decisions.ts'
import { wantsProof } from '../../_shared/person-proof.ts'
import {
  isPersonLabelCode,
  latestBreakdownGrades,
  labelEligible,
  labelExtract,
  labelQueue,
  PERSON_LABEL_TARGET,
  PERSON_LABELS_PER_WEEK,
  queueReasonOf,
  type LabelCandidate,
} from '../../_shared/person-labels.ts'

type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>

/** Newest diagnosed reports read to build the queue. */
const CANDIDATES_MAX = 500
/** Labels read for the counts. */
const LABELS_MAX = 5000
const CANDIDATE_COLUMNS = 'id, created_at, eb_primary, stage1_classification, experience'
/** Grades read for the queue's order, newest first: more than the candidates, since a report may be graded twice. */
const GRADES_MAX = 2000
/** The breakdown grade judge-batch stores (judge-breakdown.ts): the code it graded and whether it agreed. */
const GRADE_COLUMNS = 'report_id, created_at, graded:suggested_correction->breakdown->>graded, agreed:suggested_correction->breakdown->agreed'
type GradeRow = { report_id: string | null; created_at: string; graded?: unknown; agreed?: unknown }

/** The table is missing until its migration is applied (Postgres 42P01, PostgREST PGRST205). */
const missingTable = (e: { code?: string } | null | undefined) => e?.code === '42P01' || e?.code === 'PGRST205'

const err = (c: Ctx, code: string, message: string, status: 400 | 404 | 409 | 500 | 503) => c.json({ ok: false, error: { code, message } }, status)

async function member(c: Ctx, db: Db): Promise<{ projectId: string; userId: string } | Response> {
  const parsed = parseUuidParam(c)
  if (!parsed.ok) return parsed.error
  const userId = c.get('userId') as string
  const a = await userCanAccessProject(db, userId, parsed.value)
  if (!a.allowed) return err(c, 'NOT_FOUND', 'Project not found.', 404)
  return { projectId: parsed.value, userId }
}

/** Reports diagnosed by Stage 2 (or relabelled after it), newest first, with a Jev answer. */
function candidates(db: Db, projectId: string) {
  return db
    .from('reports')
    .select(CANDIDATE_COLUMNS)
    .eq('project_id', projectId)
    .is('restricted_at', null)
    .in('experience->>source', ['stage2', 'person'])
    .not('experience->sys1->>choice', 'is', null)
    .order('created_at', { ascending: false })
    .limit(CANDIDATES_MAX)
}

/** The app's grades, newest first (latestBreakdownGrades keeps each report's latest with a breakdown). */
function grades(db: Db, projectId: string, reportId?: string) {
  let q = db.from('classification_evaluations').select(GRADE_COLUMNS).eq('project_id', projectId)
  if (reportId) q = q.eq('report_id', reportId)
  return q.order('created_at', { ascending: false }).limit(GRADES_MAX)
}

export function registerBreakdownLabelRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/breakdown-labels/next', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const m = await member(c, db)
    if (m instanceof Response) return m
    const projects = await accessibleProjectIds(db, m.userId)
    const [rows, mine, all, graded] = await Promise.all([
      candidates(db, m.projectId),
      db.from('breakdown_person_labels').select('report_id, created_at, evidence').eq('labeller_id', m.userId).eq('project_id', m.projectId).limit(LABELS_MAX),
      db.from('breakdown_person_labels').select('report_id, code, evidence').in('project_id', projects.length ? projects : [m.projectId]).limit(LABELS_MAX),
      grades(db, m.projectId),
    ])
    if (missingTable(mine.error) || missingTable(all.error)) return err(c, 'NOT_READY', 'Blind labels are not set up on this server yet.', 503)
    if (rows.error || mine.error || all.error || graded.error) return err(c, 'DB_ERROR', 'Could not read the queue.', 500)

    // Only verified labels count (R4-2). Every report the person labelled leaves their queue, verified
    // or not, so an unverified label never loops back; it stays recorded and uncounted.
    const mineRows = (mine.data ?? []) as Array<{ report_id: string; created_at: string; evidence?: string | null }>
    const mineVerified = mineRows.filter((r) => r.evidence === 'person_verified')
    const myIds = new Set(mineRows.map((r) => r.report_id))
    const queue = labelQueue((rows.data ?? []) as LabelCandidate[], myIds, latestBreakdownGrades((graded.data ?? []) as GradeRow[]))
    const weekAgo = Date.now() - 7 * 86_400_000
    const mineThisWeek = mineVerified.filter((r) => Date.parse(r.created_at) >= weekAgo).length
    // Distinct reports with a real, verified label, across every app the caller can open: "Can't tell" is not one.
    const allRows = (all.data ?? []) as Array<{ report_id: string; code: string; evidence?: string | null }>
    const labelled = new Set(allRows.filter((r) => r.code !== 'cant_tell' && r.evidence === 'person_verified').map((r) => r.report_id)).size
    const unverified = allRows.filter((r) => r.evidence !== 'person_verified').length

    let item: Record<string, unknown> | null = null
    const next = queue[0]
    if (next) {
      const { data: extra } = await db.from('reports').select('reporter_feeling').eq('id', next.row.id).maybeSingle()
      item = {
        reportId: next.row.id,
        extract: labelExtract(next.row.stage1_classification, (extra as { reporter_feeling?: unknown } | null)?.reporter_feeling),
      }
    }
    return c.json({
      ok: true,
      data: {
        item,
        remaining: queue.length,
        counts: { labelled, target: PERSON_LABEL_TARGET, mineThisWeek, perWeek: PERSON_LABELS_PER_WEEK, unverified },
      },
    })
  })

  app.post('/v1/admin/projects/:id/breakdown-labels', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const m = await member(c, db)
    if (m instanceof Response) return m
    const body = (await c.req.json().catch(() => ({}))) as { report_id?: unknown; code?: unknown; personProof?: unknown }
    if (typeof body.report_id !== 'string' || !/^[0-9a-f-]{36}$/i.test(body.report_id)) return err(c, 'VALIDATION_ERROR', 'report_id must be a UUID', 400)
    if (!isPersonLabelCode(body.code)) return err(c, 'VALIDATION_ERROR', 'code is not a breakdown label', 400)

    const { data: report, error: readErr } = await db
      .from('reports')
      .select(CANDIDATE_COLUMNS)
      .eq('id', body.report_id)
      .eq('project_id', m.projectId)
      .is('restricted_at', null)
      .maybeSingle()
    if (readErr) return err(c, 'DB_ERROR', 'Could not read the report.', 500)
    if (!report || !labelEligible(report as LabelCandidate)) return err(c, 'NOT_FOUND', 'That report is not in the queue.', 404)
    // The reason is decided now, as the queue decided it: an unread grade fails rather than guesses.
    const graded = await grades(db, m.projectId, body.report_id)
    if (graded.error) return err(c, 'DB_ERROR', 'Could not read the report.', 500)
    const grade = latestBreakdownGrades((graded.data ?? []) as GradeRow[]).get(body.report_id)

    // R4-2: the console's "Verify it's you" for this label; without it the label is kept, unverified.
    const proof = wantsProof(body) ? await claimPersonProof(c, db, { purpose: 'blind_label', items: [body.report_id] }) : null
    const proofId = proof?.ok ? proof.proofId : null
    // An AI agent's own account labels as an agent: kept, never counted (owner's decision, 2026-12-10).
    const evidence = isAgentAccount(m.userId) ? 'agent_account' : proofId ? 'person_verified' : 'console_unverified'
    const { error } = await db.from('breakdown_person_labels').insert({
      project_id: m.projectId,
      report_id: body.report_id,
      labeller_id: m.userId,
      code: body.code,
      queue_reason: queueReasonOf(report as LabelCandidate, grade),
      evidence,
      proof_id: proofId,
    })
    if (error?.code === '23505') {
      // The same person labelling, with proof, a report they labelled without: the row becomes verified.
      if (proofId) {
        const { data: up, error: upErr } = await db.from('breakdown_person_labels')
          .update({ code: body.code, evidence, proof_id: proofId, created_at: new Date().toISOString() })
          .eq('report_id', body.report_id).eq('labeller_id', m.userId).eq('evidence', 'console_unverified')
          .select('id')
        if (upErr) return err(c, 'DB_ERROR', 'Could not save the label.', 500)
        if ((up ?? []).length === 1) return c.json({ ok: true, data: { saved: true, verified: true, upgraded: true } })
      }
      return err(c, 'ALREADY_LABELLED', 'You already labelled this report.', 409)
    }
    if (missingTable(error)) return err(c, 'NOT_READY', 'Blind labels are not set up on this server yet.', 503)
    if (error) return err(c, 'DB_ERROR', 'Could not save the label.', 500)
    return c.json({ ok: true, data: { saved: true, verified: !!proofId, ...(proof && !proof.ok ? { proof: proof.code } : {}) } })
  })
}
