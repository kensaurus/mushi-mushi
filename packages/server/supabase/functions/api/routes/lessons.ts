// ============================================================
// lessons.ts — Mistake clusters + lessons admin endpoints
//
// Admin (JWT, org-scoped):
//   GET  /v1/admin/lessons               — list lessons for a project
//   GET  /v1/admin/lessons/:id           — lesson detail + source reports
//   PATCH /v1/admin/lessons/:id          — retire a lesson or update fields
//   POST /v1/admin/lessons/:id/approve   — owner/admin approves a lesson (ADR 0089 §11)
//   POST /v1/admin/lessons/approve-many  — { ids } the same for many lessons in one request
//   POST /v1/admin/lessons/reject-many   — { ids, reason? } reject many waiting lessons, audited
//   GET  /v1/admin/lessons/:id/reports   — sample reports for a cluster
//   GET  /v1/admin/clusters              — list mistake clusters
//   GET  /v1/admin/clusters/:id          — cluster detail
//   POST /v1/admin/clusters/:id/promote  — manually promote to lesson
//   POST /v1/admin/lessons/query         — token-budget retrieval (lessons.query)
//
// A lesson is written by a model (mistake-clusterer, mistake-summarizer) and is
// served to agents only after an owner or admin approves it: API-key callers,
// lessons.query and /v1/sync/lessons see approved lessons only.
//
// SDK / CI (API-key-authenticated, read-only):
//   GET  /v1/sync/lessons                — pull approved lessons for CLI sync
//                                          Accepts X-Mushi-Api-Key. Used by
//                                          `npx @mushi-mushi/cli sync-lessons`
//                                          and mushi-mcp lessons.query.
// ============================================================

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { z } from 'npm:zod@3'
import { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import { recordLlmUsage } from '../../_shared/llm-usage.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { projectConfigDenied } from '../helpers.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { retirePromotedCluster, type ClusterRetireDb } from '../../_shared/lesson-cluster-retire.ts'
import { jwtAuth, apiKeyAuth, adminOrApiKey, requireApiKeyScope } from '../../_shared/auth.ts'
import {
  assertTargetProjectAccess,
  callerProjectIds,
  dbError,
  intersectOrgAndProjectScope,
  jsonNotFound,
  parseUuidParam,
  resolveOwnedProject,
} from '../shared.ts'

async function assertLessonRowAccess(
  c: Parameters<typeof assertTargetProjectAccess>[0],
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  lessonId: string,
) {
  const { data: lesson } = await db.from('lessons').select('project_id').eq('id', lessonId).maybeSingle()
  if (!lesson?.project_id) return { ok: false as const, response: jsonNotFound(c, 'Lesson not found') }
  const access = await assertTargetProjectAccess(c, db, userId, lesson.project_id as string)
  if (!access.ok) return { ok: false as const, response: access.response }
  return { ok: true as const, projectId: lesson.project_id as string, role: access.role }
}

async function assertClusterRowAccess(
  c: Parameters<typeof assertTargetProjectAccess>[0],
  db: ReturnType<typeof getServiceClient>,
  userId: string,
  clusterId: string,
) {
  const { data: cluster } = await db
    .from('mistake_clusters')
    .select('project_id')
    .eq('id', clusterId)
    .maybeSingle()
  if (!cluster?.project_id) return { ok: false as const, response: jsonNotFound(c, 'Cluster not found') }
  const access = await assertTargetProjectAccess(c, db, userId, cluster.project_id as string)
  if (!access.ok) return { ok: false as const, response: access.response }
  return { ok: true as const, projectId: cluster.project_id as string, role: access.role }
}

/**
 * A paging query param as a bounded integer. parseInt alone turns ?limit=abc
 * into NaN, which then reaches .limit() / .range().
 */
function intParam(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number.parseInt(raw ?? '', 10)
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : fallback
}

/** Lessons one "Approve selected" request may carry: more than a list page (100) shows. */
const APPROVE_MANY_MAX = 200
const LESSON_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NOT_FOUND_REASON = 'Lesson not found.'

/** `{ ids }`: lesson ids, each once, at most APPROVE_MANY_MAX. */
function parseApproveManyBody(raw: unknown, verb: 'approve' | 'reject' = 'approve'): { ok: true; ids: string[] } | { ok: false; message: string } {
  const ids = (raw as { ids?: unknown } | null)?.ids
  if (!Array.isArray(ids) || ids.length === 0) return { ok: false, message: `Send ids: the lessons to ${verb}.` }
  if (ids.length > APPROVE_MANY_MAX) return { ok: false, message: `${verb === 'approve' ? 'Approve' : 'Reject'} at most ${APPROVE_MANY_MAX} lessons at once.` }
  if (!ids.every((id) => typeof id === 'string' && LESSON_ID_RE.test(id))) return { ok: false, message: 'Every id must be a lesson id.' }
  return { ok: true, ids: [...new Set((ids as string[]).map((id) => id.toLowerCase()))] }
}

export function registerLessonsRoutes(app: Hono<{ Variables: Variables }>) {
  // GET /v1/admin/lessons/stats — posture banner + LESSONS SNAPSHOT.
  app.get('/v1/admin/lessons/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();

    const empty = {
      hasAnyProject: false,
      projectId: null as string | null,
      projectName: null as string | null,
      projectCount: 0,
      activeLessons: 0,
      retiredLessons: 0,
      criticalLessons: 0,
      candidateClusters: 0,
      promotedClusters: 0,
      readyToPromote: 0,
      highCoherenceCandidates: 0,
      totalClusterReports: 0,
      lastLessonReinforcedAt: null as string | null,
      waitingApproval: 0,
      topPriority: 'no_project' as
        | 'no_project'
        | 'lessons_waiting'
        | 'candidates_ready'
        | 'critical_lessons'
        | 'no_data'
        | 'no_lessons'
        | 'healthy',
      topPriorityLabel: null as string | null,
      topPriorityTo: null as string | null,
    };

    const projectIds = await callerProjectIds(c, db, userId);
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: empty });
    }

    const resolvedProject = await resolveOwnedProject(c, db, userId, {
      noProjectResponse: () =>
        c.json({
          ok: true,
          data: { ...empty, hasAnyProject: true, projectCount: projectIds.length },
        }),
    });
    if ('response' in resolvedProject) return resolvedProject.response;
    const activeProject = resolvedProject.project;
    const pid = activeProject.id;

    const [activeRes, retiredRes, criticalRes, clustersRes, lastLessonRes, waitingRes] = await Promise.all([
      db.from('lessons').select('id', { count: 'exact', head: true }).eq('project_id', pid).is('retired_at', null),
      db.from('lessons').select('id', { count: 'exact', head: true }).eq('project_id', pid).not('retired_at', 'is', null),
      db
        .from('lessons')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid)
        .eq('severity', 'critical')
        .is('retired_at', null),
      db
        .from('mistake_clusters')
        .select('id, status, cluster_size, judge_coherence_score')
        .eq('project_id', pid),
      db
        .from('lessons')
        .select('last_reinforced_at')
        .eq('project_id', pid)
        .is('retired_at', null)
        .order('last_reinforced_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      db
        .from('lessons')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid)
        .is('retired_at', null)
        .is('approved_at', null),
    ]);

    const clusters = clustersRes.data ?? [];
    const candidateClusters = clusters.filter((cl) => cl.status === 'candidate').length;
    const promotedClusters = clusters.filter((cl) => cl.status === 'promoted').length;
    const readyToPromote = clusters.filter(
      (cl) => cl.status === 'candidate' && (cl.cluster_size ?? 0) >= 3,
    ).length;
    const highCoherenceCandidates = clusters.filter(
      (cl) =>
        cl.status === 'candidate' &&
        (cl.cluster_size ?? 0) >= 3 &&
        (cl.judge_coherence_score ?? 0) >= 0.75,
    ).length;
    const totalClusterReports = clusters.reduce((sum, cl) => sum + (cl.cluster_size ?? 0), 0);

    const activeLessons = activeRes.count ?? 0;
    const retiredLessons = retiredRes.count ?? 0;
    const criticalLessons = criticalRes.count ?? 0;
    const waitingApproval = waitingRes.count ?? 0;

    let topPriority = empty.topPriority;
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = null;

    if (waitingApproval > 0) {
      topPriority = 'lessons_waiting';
      // Every member reads the stats, so the sentence names who approves. Home's
      // Needs you tells owners and admins themselves (lessonsWaitingSentence).
      topPriorityLabel = `${waitingApproval} lesson${waitingApproval === 1 ? ' is' : 's are'} waiting for an owner or admin to approve ${waitingApproval === 1 ? 'it' : 'them'} before agents can use ${waitingApproval === 1 ? 'it' : 'them'}.`;
      topPriorityTo = '/lessons?tab=lessons';
    } else if (highCoherenceCandidates > 0 || readyToPromote > 0) {
      topPriority = 'candidates_ready';
      topPriorityLabel = `${readyToPromote} cluster${readyToPromote === 1 ? '' : 's'} ready to promote${highCoherenceCandidates > 0 ? ` · ${highCoherenceCandidates} above coherence threshold` : ''}.`;
      topPriorityTo = '/lessons?tab=clusters';
    } else if (criticalLessons > 0) {
      topPriority = 'critical_lessons';
      topPriorityLabel = `${criticalLessons} critical lesson${criticalLessons === 1 ? '' : 's'} active — review before PR context injection.`;
      topPriorityTo = '/lessons?tab=lessons';
    } else if (activeLessons === 0 && clusters.length === 0) {
      topPriority = 'no_data';
      topPriorityLabel = 'No clusters or lessons yet — submit bug reports to seed mistake memory.';
      topPriorityTo = '/reports';
    } else if (activeLessons === 0 && candidateClusters > 0) {
      topPriority = 'no_lessons';
      topPriorityLabel = `${candidateClusters} candidate cluster${candidateClusters === 1 ? '' : 's'} forming — promote when coherence ≥ 75%.`;
      topPriorityTo = '/lessons?tab=clusters';
    } else {
      topPriority = 'healthy';
      topPriorityLabel = `${activeLessons} active lesson${activeLessons === 1 ? '' : 's'} · ${candidateClusters} candidate cluster${candidateClusters === 1 ? '' : 's'}.`;
      topPriorityTo = '/lessons?tab=query';
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName: activeProject.name ?? null,
        projectCount: projectIds.length,
        activeLessons,
        retiredLessons,
        criticalLessons,
        waitingApproval,
        candidateClusters,
        promotedClusters,
        readyToPromote,
        highCoherenceCandidates,
        totalClusterReports,
        lastLessonReinforcedAt: lastLessonRes.data?.last_reinforced_at ?? null,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  // ─── List lessons ────────────────────────────────────────────────────────
  app.get('/v1/admin/lessons', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const db = getServiceClient()
    const authMethod = c.get('authMethod') as string | undefined
    const userId = c.get('userId') as string | undefined
    const limit = intParam(c.req.query('limit'), 50, 1, 500)
    const offset = intParam(c.req.query('offset'), 0, 0, Number.MAX_SAFE_INTEGER)
    const severity = c.req.query('severity')
    const retired = c.req.query('retired') === 'true'

    let projectIds: string[] = []
    if (authMethod === 'apiKey') {
      const bound = c.get('projectId') as string | undefined
      projectIds = bound ? [bound] : []
    } else if (userId) {
      projectIds = await intersectOrgAndProjectScope(c, db, userId)
    }

    if (projectIds.length === 0) {
      return c.json({ ok: true, data: [], meta: { total: 0, limit, offset } })
    }

    let query = db
      .from('lessons')
      .select('id, project_id, rule_text, anti_pattern, summary_paragraph, severity, frequency, last_reinforced_at, promoted_at, retired_at, approved_at, cluster_id, mistake_clusters(name, status, judge_coherence_score, cluster_size)', { count: 'exact' })
      .in('project_id', projectIds)
      .order('frequency', { ascending: false })
      .order('last_reinforced_at', { ascending: false })
      .range(offset, offset + limit - 1)

    if (retired) {
      query = query.not('retired_at', 'is', null)
    } else {
      query = query.is('retired_at', null)
    }

    if (severity) query = query.eq('severity', severity)
    // Agents read approved lessons only: every API key, and the MCP tools
    // even when the hosted server passes a person's session through
    // (?approved=only). The console (a signed-in person) also sees the ones
    // waiting for approval.
    if (authMethod !== 'jwt' || c.req.query('approved') === 'only') query = query.not('approved_at', 'is', null)

    const { data, count, error } = await query
    if (error) return c.json({ ok: false, error: error.message }, 500)

    // The console's All apps view names each lesson's app (2026-12-04: 58 waiting lessons across 7 apps were
    // reviewed one app at a time). A failed name read leaves the names out; the lessons still list.
    const inPage = [...new Set(((data ?? []) as Array<{ project_id: string }>).map((l) => l.project_id))]
    let projects: Array<{ id: string; name: string }> = []
    if (authMethod === 'jwt' && inPage.length > 1) {
      const { data: names } = await db.from('projects').select('id, name').in('id', inPage)
      projects = ((names ?? []) as Array<{ id: string; name: string | null }>).map((p) => ({ id: p.id, name: p.name ?? 'Untitled app' }))
    }

    return c.json({ ok: true, data, meta: { total: count ?? 0, limit, offset, projects } })
  })

  // ─── Lesson detail ────────────────────────────────────────────────────────
  app.get('/v1/admin/lessons/:id', jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const idParsed = parseUuidParam(c, 'id')
    if (!idParsed.ok) return idParsed.error
    const rowAccess = await assertLessonRowAccess(c, db, userId, idParsed.value)
    if (!rowAccess.ok) return rowAccess.response

    const { data, error } = await db
      .from('lessons')
      .select('*, mistake_clusters(id, name, summary, suggested_rule, cluster_size, status, judge_coherence_score, first_seen_at, last_seen_at)')
      .eq('id', c.req.param('id')!)
      .single()

    if (error) return c.json({ ok: false, error: error.message }, error.code === 'PGRST116' ? 404 : 500)
    return c.json({ ok: true, data })
  })

  // ─── Retire / update a lesson ─────────────────────────────────────────────
  const patchLessonSchema = z.object({
    retired: z.boolean().optional(),
    /** Why a person rejected, retired or restored it; kept in the audit row only. */
    reason: z.string().trim().max(500).optional(),
    rule_text: z.string().min(1).max(500).optional(),
    severity: z.enum(['info', 'warn', 'critical']).optional(),
  })

  app.patch('/v1/admin/lessons/:id', jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const idParsed = parseUuidParam(c, 'id')
    if (!idParsed.ok) return idParsed.error
    const rowAccess = await assertLessonRowAccess(c, db, userId, idParsed.value)
    if (!rowAccess.ok) return rowAccess.response
    const viewerDenied = denyViewerWrite(c, rowAccess.role, 'retire or edit lessons')
    if (viewerDenied) return viewerDenied

    const body = patchLessonSchema.safeParse(await c.req.json().catch(() => null))
    if (!body.success) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'That lesson change is not valid. Refresh and try again.' } }, 400)
    }

    const updates: Record<string, unknown> = {}
    if (body.data.retired !== undefined) {
      // Rejecting a waiting lesson, retiring an approved one and restoring either
      // change what agents read: the audit row is written first, with the
      // person's reason (2026-12-04: a waiting lesson was "retired" with no trace).
      const { data: before, error: readErr } = await db
        .from('lessons')
        .select('rule_text, approved_at, retired_at')
        .eq('id', idParsed.value)
        .maybeSingle()
      if (readErr) return dbError(c, readErr)
      const prev = before as { rule_text: string | null; approved_at: string | null; retired_at: string | null } | null
      const action = !body.data.retired ? 'lesson.restored' : prev?.approved_at ? 'lesson.retired' : 'lesson.rejected'
      const refused = await requireAudit(c, db, {
        projectId: rowAccess.projectId,
        actorId: userId,
        action,
        resourceType: 'lesson',
        resourceId: idParsed.value,
        metadata: {
          rule_text: String(prev?.rule_text ?? '').slice(0, 200),
          reason: body.data.reason || null,
          was_approved: !!prev?.approved_at,
        },
      })
      if (refused) return refused
      updates.retired_at = body.data.retired ? new Date().toISOString() : null
    }
    if (body.data.rule_text !== undefined) updates.rule_text = body.data.rule_text
    if (body.data.severity !== undefined) updates.severity = body.data.severity

    const { data, error } = await db
      .from('lessons')
      .update(updates)
      .eq('id', c.req.param('id')!)
      .select()
      .single()

    if (error) return dbError(c, error)

    // Retiring the lesson retires the cluster it was promoted from, so real
    // reports stop joining it (the clusterer skips only retired clusters).
    // A failure is returned, not swallowed: retiring again is safe.
    if (body.data.retired === true) {
      const cluster = await retirePromotedCluster(
        db as unknown as ClusterRetireDb,
        (data as { cluster_id?: string | null } | null)?.cluster_id,
        rowAccess.projectId,
      )
      if (cluster.error) return dbError(c, { message: cluster.error })
    }
    return c.json({ ok: true, data })
  })

  // ─── Approve a lesson (ADR 0089 §11) ──────────────────────────────────────
  // A lesson is a model's text; agents read it as advice. An owner or admin
  // approves it, the audit row is written first (no row, no approval), and a
  // later change to its text clears the approval (lessons_approval_guard).
  app.post('/v1/admin/lessons/:id/approve', jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const idParsed = parseUuidParam(c, 'id')
    if (!idParsed.ok) return idParsed.error
    const rowAccess = await assertLessonRowAccess(c, db, userId, idParsed.value)
    if (!rowAccess.ok) return rowAccess.response
    const denied = await projectConfigDenied(c, db, rowAccess.projectId, userId, 'approve lessons')
    if (denied) return denied

    const { data: lesson, error: readErr } = await db
      .from('lessons')
      .select('id, rule_text, severity, approved_at, retired_at, cluster_id')
      .eq('id', idParsed.value)
      .maybeSingle()
    if (readErr) return dbError(c, readErr)
    if (!lesson) return jsonNotFound(c, 'Lesson not found')
    if (lesson.retired_at) {
      return c.json({ ok: false, error: { code: 'RETIRED', message: 'This lesson is retired. Restore it first, then approve it.' } }, 409)
    }
    if (lesson.approved_at) return c.json({ ok: true, data: lesson })

    const refused = await requireAudit(c, db, {
      projectId: rowAccess.projectId,
      actorId: userId,
      action: 'lesson.approved',
      resourceType: 'lesson',
      resourceId: idParsed.value,
      metadata: { rule_text: String(lesson.rule_text ?? '').slice(0, 200), severity: lesson.severity, cluster_id: lesson.cluster_id ?? null },
    })
    if (refused) return refused

    const { data, error } = await db
      .from('lessons')
      .update({ approved_at: new Date().toISOString(), approved_by: userId })
      .eq('id', idParsed.value)
      .is('approved_at', null)
      .select('id, rule_text, severity, approved_at, approved_by')
      .maybeSingle()
    if (error) return dbError(c, error)
    return c.json({ ok: true, data })
  })

  // ─── Approve many lessons at once (the console's "Approve selected") ──────
  // One request for many waiting lessons (an owner had 58, one POST each).
  // The same rule as the single approve, per app: owners and admins only, and
  // one audit row per lesson written first, in one insert (no rows, no
  // approval). The answer names what was approved, what was already
  // approved, and each lesson that was not, with the reason.
  app.post('/v1/admin/lessons/approve-many', jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const parsed = parseApproveManyBody(await c.req.json().catch(() => null))
    if (!parsed.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: parsed.message } }, 400)

    const { data: found, error: readErr } = await db
      .from('lessons')
      .select('id, project_id, rule_text, severity, approved_at, retired_at, cluster_id')
      .in('id', parsed.ids)
    if (readErr) return dbError(c, readErr)
    type Row = { id: string; project_id: string; rule_text: string | null; severity: string | null; approved_at: string | null; retired_at: string | null; cluster_id: string | null }
    const byId = new Map(((found ?? []) as Row[]).map((r) => [r.id, r]))

    // One access check per app, not per lesson. null = may approve; else why not.
    const refusalFor = new Map<string, string | null>()
    for (const projectId of new Set([...byId.values()].map((r) => r.project_id))) {
      const access = await assertTargetProjectAccess(c, db, userId, projectId)
      if (!access.ok) {
        refusalFor.set(projectId, NOT_FOUND_REASON)
        continue
      }
      const denied = await projectConfigDenied(c, db, projectId, userId, 'approve lessons')
      refusalFor.set(projectId, denied ? 'Only project owners and admins can approve lessons.' : null)
    }

    const failed: Array<{ id: string; reason: string }> = []
    const alreadyApproved: string[] = []
    const toApprove: Row[] = []
    for (const id of parsed.ids) {
      const r = byId.get(id)
      // A lesson in an app the caller cannot open reads as not found: its existence is not told.
      const refusal = r ? (refusalFor.get(r.project_id) ?? null) : NOT_FOUND_REASON
      if (refusal) failed.push({ id, reason: refusal })
      else if (r!.retired_at) failed.push({ id, reason: 'This lesson is retired. Restore it first, then approve it.' })
      else if (r!.approved_at) alreadyApproved.push(id)
      else toApprove.push(r!)
    }

    const approved: string[] = []
    if (toApprove.length > 0) {
      const refused = await requireAudit(c, db, toApprove.map((l) => ({
        projectId: l.project_id,
        actorId: userId,
        action: 'lesson.approved' as const,
        resourceType: 'lesson',
        resourceId: l.id,
        metadata: { rule_text: String(l.rule_text ?? '').slice(0, 200), severity: l.severity, cluster_id: l.cluster_id ?? null, bulk: true },
      })))
      if (refused) return refused
      const { data, error } = await db
        .from('lessons')
        .update({ approved_at: new Date().toISOString(), approved_by: userId })
        .in('id', toApprove.map((l) => l.id))
        .is('approved_at', null)
        .select('id')
      if (error) return dbError(c, error)
      approved.push(...((data ?? []) as Array<{ id: string }>).map((r) => r.id))
      // Approved by someone else between the read and the write: already approved, not a failure.
      for (const l of toApprove) if (!approved.includes(l.id)) alreadyApproved.push(l.id)
    }
    return c.json({ ok: true, data: { approved, alreadyApproved, failed } })
  })

  // ─── Reject many waiting lessons (2026-12-04) ─────────────────────────────
  // The bulk twin of PATCH { retired: true } on a lesson no one approved yet:
  // each app is checked once, viewers cannot reject, approved or retired ones
  // are skipped with why, and one lesson.rejected audit row per lesson (with
  // the reason) is written before the change (no rows, no change).
  app.post('/v1/admin/lessons/reject-many', jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const raw = await c.req.json().catch(() => null)
    const parsed = parseApproveManyBody(raw, 'reject')
    if (!parsed.ok) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: parsed.message } }, 400)
    const reasonRaw = (raw as { reason?: unknown } | null)?.reason
    if (reasonRaw !== undefined && (typeof reasonRaw !== 'string' || reasonRaw.length > 500)) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'reason is text of at most 500 characters.' } }, 400)
    }
    const reason = typeof reasonRaw === 'string' && reasonRaw.trim() ? reasonRaw.trim() : null

    const { data: found, error: readErr } = await db
      .from('lessons')
      .select('id, project_id, rule_text, approved_at, retired_at, cluster_id')
      .in('id', parsed.ids)
    if (readErr) return dbError(c, readErr)
    type Row = { id: string; project_id: string; rule_text: string | null; approved_at: string | null; retired_at: string | null; cluster_id: string | null }
    const byId = new Map(((found ?? []) as Row[]).map((r) => [r.id, r]))

    const refusalFor = new Map<string, string | null>()
    for (const projectId of new Set([...byId.values()].map((r) => r.project_id))) {
      const access = await assertTargetProjectAccess(c, db, userId, projectId)
      if (!access.ok) refusalFor.set(projectId, NOT_FOUND_REASON)
      else refusalFor.set(projectId, access.role === 'viewer' ? 'Viewers can read lessons but cannot reject them.' : null)
    }

    const failed: Array<{ id: string; reason: string }> = []
    const alreadyRetired: string[] = []
    const toReject: Row[] = []
    for (const id of parsed.ids) {
      const r = byId.get(id)
      const refusal = r ? (refusalFor.get(r.project_id) ?? null) : NOT_FOUND_REASON
      if (refusal) failed.push({ id, reason: refusal })
      else if (r!.retired_at) alreadyRetired.push(id)
      else if (r!.approved_at) failed.push({ id, reason: 'This lesson is approved and in use. Retire it on its row instead.' })
      else toReject.push(r!)
    }

    const rejected: string[] = []
    if (toReject.length > 0) {
      const refused = await requireAudit(c, db, toReject.map((l) => ({
        projectId: l.project_id,
        actorId: userId,
        action: 'lesson.rejected' as const,
        resourceType: 'lesson',
        resourceId: l.id,
        metadata: { rule_text: String(l.rule_text ?? '').slice(0, 200), reason, was_approved: false, bulk: true },
      })))
      if (refused) return refused
      const { data, error } = await db
        .from('lessons')
        .update({ retired_at: new Date().toISOString() })
        .in('id', toReject.map((l) => l.id))
        .is('retired_at', null)
        .is('approved_at', null)
        .select('id, cluster_id')
      if (error) return dbError(c, error)
      for (const row of (data ?? []) as Array<{ id: string; cluster_id: string | null }>) {
        rejected.push(row.id)
        // As on one lesson: its cluster stops collecting reports. A failure is named, not swallowed.
        const owner = toReject.find((l) => l.id === row.id)!
        const cluster = await retirePromotedCluster(db as unknown as ClusterRetireDb, row.cluster_id, owner.project_id)
        if (cluster.error) failed.push({ id: row.id, reason: `Rejected, but its pattern kept collecting reports: ${cluster.error}` })
      }
      for (const l of toReject) if (!rejected.includes(l.id) && !failed.some((f) => f.id === l.id)) alreadyRetired.push(l.id)
    }
    return c.json({ ok: true, data: { rejected, alreadyRetired, failed } })
  })

  // ─── Source reports for a lesson's cluster ────────────────────────────────
  app.get('/v1/admin/lessons/:id/reports', jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const idParsed = parseUuidParam(c, 'id')
    if (!idParsed.ok) return idParsed.error
    const rowAccess = await assertLessonRowAccess(c, db, userId, idParsed.value)
    if (!rowAccess.ok) return rowAccess.response

    const { data: lesson } = await db
      .from('lessons')
      .select('cluster_id, sample_report_ids')
      .eq('id', c.req.param('id')!)
      .single()

    if (!lesson) return c.json({ ok: false, error: 'not found' }, 404)

    const sampleIds = (lesson.sample_report_ids as string[]) ?? []
    if (sampleIds.length === 0) return c.json({ ok: true, data: [] })

    const { data, error } = await db
      .from('reports')
      .select('id, title, description, severity, category, status, created_at')
      .in('id', sampleIds)

    if (error) return c.json({ ok: false, error: error.message }, 500)
    return c.json({ ok: true, data })
  })

  // ─── List clusters ────────────────────────────────────────────────────────
  app.get('/v1/admin/clusters', jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const projectIds = await intersectOrgAndProjectScope(c, db, userId)
    if (projectIds.length === 0) {
      return c.json({ ok: true, data: [], meta: { total: 0, limit: 50, offset: 0 } })
    }

    const limit = intParam(c.req.query('limit'), 50, 1, 200)
    const offset = intParam(c.req.query('offset'), 0, 0, Number.MAX_SAFE_INTEGER)
    const status = c.req.query('status') // 'candidate' | 'promoted' | 'retired'

    let query = db
      .from('mistake_clusters')
      .select('id, project_id, cluster_size, severity_distribution, first_seen_at, last_seen_at, status, name, summary, suggested_rule, judge_coherence_score', { count: 'exact' })
      .in('project_id', projectIds)
      .order('cluster_size', { ascending: false })
      .range(offset, offset + limit - 1)

    if (status) query = query.eq('status', status)

    const { data, count, error } = await query
    if (error) return c.json({ ok: false, error: error.message }, 500)
    return c.json({ ok: true, data, meta: { total: count ?? 0, limit, offset } })
  })

  // ─── Cluster detail ────────────────────────────────────────────────────────
  app.get('/v1/admin/clusters/:id', jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const idParsed = parseUuidParam(c, 'id')
    if (!idParsed.ok) return idParsed.error
    const rowAccess = await assertClusterRowAccess(c, db, userId, idParsed.value)
    if (!rowAccess.ok) return rowAccess.response

    const [clusterRes, membersRes] = await Promise.all([
      db.from('mistake_clusters').select('*').eq('id', c.req.param('id')!).single(),
      db.from('report_cluster_membership')
        .select('report_id, distance, assigned_at, reports!inner(id, title, severity, category, status, created_at)')
        .eq('cluster_id', c.req.param('id')!)
        .order('distance', { ascending: true })
        .limit(20),
    ])

    if (clusterRes.error) return c.json({ ok: false, error: clusterRes.error.message }, 404)
    return c.json({ ok: true, data: { ...clusterRes.data, members: membersRes.data ?? [] } })
  })

  // ─── Manually promote cluster to lesson ───────────────────────────────────
  app.post('/v1/admin/clusters/:id/promote', jwtAuth, async (c) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const idParsed = parseUuidParam(c, 'id')
    if (!idParsed.ok) return idParsed.error
    const rowAccess = await assertClusterRowAccess(c, db, userId, idParsed.value)
    if (!rowAccess.ok) return rowAccess.response
    const viewerDenied = denyViewerWrite(c, rowAccess.role, 'promote clusters to lessons')
    if (viewerDenied) return viewerDenied

    const body = await c.req.json().catch(() => ({}))

    // Claim the cluster first: only a `candidate` flips to `promoted`, so a
    // second click (or a concurrent one) gets no row back and inserts no
    // duplicate lesson. A read-then-check would still race.
    const { data: claimed, error: claimErr } = await db
      .from('mistake_clusters')
      .update({ status: 'promoted' })
      .eq('id', idParsed.value)
      .eq('status', 'candidate')
      .select('*')
      .maybeSingle()
    if (claimErr) return dbError(c, claimErr)
    if (!claimed) {
      return c.json(
        { ok: false, error: { code: 'ALREADY_PROMOTED', message: 'This cluster is already a lesson. Refresh to see it under Lessons.' } },
        409,
      )
    }

    const rule = body.rule_text ?? claimed.suggested_rule ?? 'No rule suggested'
    const { data: lesson, error } = await db.from('lessons').insert({
      project_id: claimed.project_id,
      cluster_id: claimed.id,
      rule_text: rule,
      summary_paragraph: claimed.summary,
      severity: 'warn',
      frequency: claimed.cluster_size,
    }).select().single()

    if (error) {
      // Give the claim back so the operator can retry.
      await db.from('mistake_clusters').update({ status: 'candidate' }).eq('id', idParsed.value)
      return dbError(c, error)
    }
    return c.json({ ok: true, data: lesson })
  })

  // ─── Token-budget lessons.query ────────────────────────────────────────────
  // Called by the MCP tool and PR review context injection.
  // Accepts diff_text, returns ranked lessons packed within max_tokens.
  const querySchema = z.object({
    diff_text: z.string().max(50_000),
    max_tokens: z.number().int().min(100).max(8000).default(3000),
    project_id: z.string().uuid().optional(),
    top_k: z.number().int().min(1).max(50).default(15),
  })

  app.post('/v1/admin/lessons/query', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const body = querySchema.safeParse(await c.req.json())
    if (!body.success) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Paste up to 50,000 characters and keep the token budget between 100 and 8,000.' } }, 400)
    }

    const authMethod = c.get('authMethod') as string | undefined
    const callerProjectId = c.get('projectId') as string | undefined
    const { diff_text, max_tokens, top_k } = body.data
    // Console callers name the project in the body, or (older builds) only
    // through the X-Mushi-Project-Id header apiFetch always sends.
    const project_id = authMethod === 'apiKey' && callerProjectId
      ? callerProjectId
      : (body.data.project_id ?? c.req.query('project_id') ?? c.req.header('x-mushi-project-id') ?? undefined)
    const db = getServiceClient()

    // match_lessons treats a null project as "every project", and the body's
    // project_id is caller-chosen, so both must resolve to a project the
    // caller can reach.
    if (!project_id) {
      return c.json({ ok: false, error: { code: 'PROJECT_REQUIRED', message: 'Pick a project in the header switcher, then query again.' } }, 400)
    }
    const allowed = await callerProjectIds(c, db, c.get('userId') as string)
    if (!allowed.includes(project_id)) {
      return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'No access to this project' } }, 403)
    }

    // Embed the diff text
    const openaiKey = Deno.env.get('OPENAI_API_KEY')
    if (!openaiKey) {
      return c.json({ ok: false, error: { code: 'EMBEDDINGS_UNAVAILABLE', message: 'Lesson search is not set up on this server (no embeddings key). Ask the operator to configure it.' } }, 503)
    }

    // Platform key, so key_source 'env'; embeddings record cost but are not
    // debited from the hosted wallet (skipHostedBilling).
    const embedUsage = {
      functionName: 'lessons-query',
      stage: 'embedding',
      projectId: project_id,
      model: 'text-embedding-3-small',
      keySource: 'env',
      startedAt: Date.now(),
      skipHostedBilling: true,
    } as const
    const embedRes = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${openaiKey}` },
      body: JSON.stringify({ model: 'text-embedding-3-small', input: diff_text.slice(0, 8000) }),
    })

    if (!embedRes.ok) {
      const err = await embedRes.text()
      log.warn('lessons_query_embedding_failed', { status: embedRes.status, body: err.slice(0, 300) })
      void recordLlmUsage(db, embedUsage, { error: new Error(`Embedding API error: ${embedRes.status}`) })
      return c.json({ ok: false, error: { code: 'EMBEDDINGS_FAILED', message: 'The search service did not answer. Try again in a minute.' } }, 502)
    }

    const embedData = await embedRes.json() as { data: Array<{ embedding: number[] }>; usage?: { prompt_tokens?: number } }
    void recordLlmUsage(db, embedUsage, { result: embedData, usage: { outputTokens: 0 } })
    const queryEmbedding = embedData.data[0]?.embedding
    if (!queryEmbedding) {
      return c.json({ ok: false, error: { code: 'EMBEDDINGS_FAILED', message: 'The search service did not answer. Try again in a minute.' } }, 502)
    }

    // Stage 1: bi-encoder retrieval via match_lessons RPC
    const { data: stage1 } = await db.rpc('match_lessons', {
      query_embedding: queryEmbedding,
      match_threshold: 0.60,
      match_count: top_k * 3, // over-fetch for reranking
      p_project_id: project_id ?? null,
    })

    if (!stage1?.length) return c.json({ ok: true, data: { lessons: [], tokens_used: 0 } })

    // Stage 2: score = 0.5*similarity + 0.3*severity_weight + 0.2*recency_decay
    const now = Date.now()
    const severityWeight: Record<string, number> = { critical: 1.0, warn: 0.6, info: 0.2 }

    const scored = stage1.map((lesson: Record<string, unknown>) => {
      const ageDays = (now - new Date((lesson.last_reinforced_at as string | number | undefined) ?? now).getTime()) / (1000 * 60 * 60 * 24)
      const recencyDecay = Math.log(1 + Math.max(0, 1 / (1 + ageDays)))
      const score =
        0.5 * (lesson.similarity as number) +
        0.3 * (severityWeight[lesson.severity as string] ?? 0.4) +
        0.2 * recencyDecay
      return { ...lesson, final_score: score }
    })
    scored.sort((a: { final_score: number }, b: { final_score: number }) => b.final_score - a.final_score)

    // Token budget packing — estimate ~4 chars per token
    const charsPerToken = 4
    const budgetChars = max_tokens * charsPerToken
    const packed: typeof scored = []
    let totalChars = 0

    for (const lesson of scored.slice(0, top_k)) {
      const text = `[${lesson.severity.toUpperCase()}] ${lesson.rule_text}\n${lesson.anti_pattern ?? ''}\n`
      if (totalChars + text.length > budgetChars) {
        // Hierarchical fallback: drop to rule_text only
        const shortText = `[${lesson.severity.toUpperCase()}] ${lesson.rule_text}\n`
        if (totalChars + shortText.length > budgetChars) break
        totalChars += shortText.length
      } else {
        totalChars += text.length
      }
      packed.push(lesson)
    }

    return c.json({
      ok: true,
      data: {
        lessons: packed,
        tokens_used: Math.ceil(totalChars / charsPerToken),
        total_candidates: stage1.length,
      },
    })
  })

  // ─── SDK / CI sync endpoint (API-key-authenticated, read-only) ──────────
  // Used by `npx @mushi-mushi/cli sync-lessons` and Cursor MCP `lessons.query`.
  // Unlike the admin lessons endpoints (which require a Supabase user JWT),
  // this accepts the project's API key so CI pipelines and the MCP server
  // can pull lessons without requiring an interactive login.
  //
  // Security: apiKeyAuth validates the key against `project_api_keys`, so
  // only requests with a valid, active key for the exact project can read
  // that project's lessons. No cross-project access is possible.
  app.get('/v1/sync/lessons', apiKeyAuth, requireApiKeyScope('mcp:read'), async (c) => {
    const db = getServiceClient()
    const projectId = c.get('projectId') as string

    if (!projectId) {
      return c.json({ ok: false, error: { code: 'MISSING_PROJECT', message: 'projectId could not be resolved from API key' } }, 400)
    }

    const limit = intParam(c.req.query('limit'), 500, 1, 1000)
    const severity = c.req.query('severity')

    let query = db
      .from('lessons')
      .select('id, rule_text, anti_pattern, severity, frequency, last_reinforced_at, cluster_id')
      .eq('project_id', projectId)
      .is('retired_at', null)
      .not('approved_at', 'is', null)
      .order('frequency', { ascending: false })
      .order('last_reinforced_at', { ascending: false })
      .limit(limit)

    if (severity) query = query.eq('severity', severity)

    const { data, error } = await query
    if (error) {
      return c.json({ ok: false, error: { code: 'DB_ERROR', message: error.message } }, 500)
    }

    return c.json({
      ok: true,
      data: data ?? [],
      meta: { project_id: projectId, count: (data ?? []).length, limit },
    })
  })
}
