// ============================================================
// sync.ts — SDK / CLI sync endpoints (API-key authenticated, no JWT required)
//
// All routes here are authenticated via `apiKeyAuth` only.
// The API key is validated against `project_api_keys` and the projectId is
// resolved from the key's DB row — no JWT or scope check needed.
//
// Routes:
//   GET  /v1/sync/whoami              — verify key + return project info
//   GET  /v1/sync/stats               — project stats (report counts, fixes)
//   GET  /v1/sync/reports             — list reports with filters + search
//   GET  /v1/sync/reports/:id         — single report detail
//   PATCH /v1/sync/reports/:id        — triage: status, severity, note
//   POST /v1/sync/reports/:id/reply   — send a visible reply to the reporter widget
//   POST /v1/sync/codebase/upload     — upload a source file to the RAG index
//   GET  /v1/sync/lessons/:id         — single lesson detail
//
// Note: /v1/sync/lessons (list) is registered in lessons.ts to co-locate
//       all lesson logic. /v1/sync/lessons/:id is here to avoid spreading
//       sync routing across files unnecessarily.
// ============================================================

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { z } from 'npm:zod@3'
import { ingestKeyExposure } from '../../_shared/key-exposure.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { adminOrApiKey, apiKeyAuth, requireApiKeyScope } from '../../_shared/auth.ts'
import { agentNoticesOf, agentNoticeText } from '../../_shared/ai-addressed-text.ts'
import { limitBody } from '../../_shared/body-limit.ts'
import { parseUuidParam, dbError, callerCanAccessProject } from '../shared.ts'
import { cancelCloudAgentAttempt } from '../../_shared/cloud-agent-stop.ts'
import { logAudit } from '../../_shared/audit.ts'
import { log } from '../../_shared/logger.ts'
import { closesReport, stopWorkOnClose } from '../../_shared/report-close-runs.ts'
import { withCloseNotice, type CloseNoticeRecord } from '../../_shared/close-notice.ts'
import { closeNoticeFor, readReporterUpdateSettings } from '../../_shared/close-notice-db.ts'
import { runStatusTransitionSideEffects, VERIFIED_IS_A_PERSONS } from '../../_shared/report-transition.ts'
import {
  CANONICAL_REPORT_STATUSES,
  normalizeSyncStatus,
  toStoredStatus,
} from '../../_shared/report-status.ts'
import { pgSafeSlice, pgSafeText } from '../../_shared/pg-text.ts'
import { buildUnifiedReportTimeline } from '../../_shared/unified-timeline.ts'
import { postReporterReply, postTeamNote, computeTwoWayHealth } from '../../_shared/reporter-comms.ts'
import { isSdkKey } from '../../_shared/setup-signals.ts'
import { REQUIRED_SETUP_STEPS, requiredSetupProgress, requiredStepsDone } from '../../_shared/setup-steps.ts'
import { signStoredObject } from '../../_shared/report-objects.ts'

// ─── Zod schemas ──────────────────────────────────────────────────────────────

const TriageBody = z.object({
  status: z
    .enum(['new', 'triaged', 'in_progress', 'resolved', 'dismissed', 'verified', 'reopened', 'fixed'])
    .optional(),
  severity: z.enum(['critical', 'high', 'medium', 'low']).optional(),
  note: z.string().max(2000).optional(),
}).refine((b) => b.status !== undefined || b.severity !== undefined || b.note !== undefined, {
  message: 'Provide at least one of status, severity, or note',
})

const CodebaseUploadBody = z.object({
  filePath: z.string().max(1000),
  source: z.string().max(600_000),
  /** The path an older `mushi index` stored this file under; its entry goes (clearFormerUpload). */
  formerPath: z.string().max(1000).optional(),
  projectId: z.string().optional(), // ignored: projectId comes from the API key
})

/** What a status change from the CLI or MCP sets off: the same as one in the console, said to be by a key. */
async function afterStatusChange(
  db: ReturnType<typeof getServiceClient>,
  change: { reportId: string; projectId: string; keyId: string; previousStatus: string; newStatus: string; reporterTokenHash: string | null; closeNotice: CloseNoticeRecord | null },
): Promise<void> {
  const { reportId, projectId, keyId, previousStatus, newStatus } = change
  runStatusTransitionSideEffects(db, { ...change, actor: { kind: 'api_key', id: keyId }, closedReason: null })
  const audit = (action: 'report.status_changed' | 'fix_dispatch.cancelled', type: string, id: string, meta: Record<string, unknown>) =>
    logAudit(db, projectId, keyId, action, type, id, meta, { actorType: 'api_key' })
  await audit('report.status_changed', 'report', reportId, { from: previousStatus, to: newStatus, via: 'api_key' })
  if (!closesReport(toStoredStatus(previousStatus), newStatus)) return
  const { byReport, stopped } = await stopWorkOnClose(db, [reportId], { now: new Date(), callerApiKeyId: keyId, closedAs: newStatus, cancelCloud: cancelCloudAgentAttempt })
  if (byReport.get(reportId)?.failed) log.error('The report was closed, but a fix still running on it could not be stopped', { reportId, projectId })
  for (const s of stopped) {
    await audit('fix_dispatch.cancelled', 'work_claim', s.id, { source: 'report_closed', lane: s.lane, report_id: s.reportId, kind: s.kind, closed_as: newStatus })
  }
}

// ─── Route registration ───────────────────────────────────────────────────────

export function registerSyncRoutes(app: Hono<{ Variables: Variables }>) {
  // ── GET /v1/sync/whoami ────────────────────────────────────────────────────
  // Verify the API key is valid and return which project it belongs to.
  // Used by `mushi whoami` and by any CI step that needs to confirm credentials.
  // The key inside an app gets the project, its name and the key's scopes;
  // counts and linked repos are for a private agent key.
  app.get('/v1/sync/whoami', apiKeyAuth, async (c) => {
    const db = getServiceClient()
    const projectId = c.get('projectId') as string
    const projectName = c.get('projectName') as string
    const identity = {
      project_id: projectId,
      project_name: projectName,
      // The key's own scopes, so a client can tell an SDK key (report:write)
      // from an MCP/CLI key before calling a route that needs mcp:read.
      scopes: (c.get('apiKeyScopes') as string[] | undefined) ?? [],
    }
    if (ingestKeyExposure(c)) return c.json({ ok: true, data: identity })

    // Fetch a lightweight stats snapshot alongside the identity info, and the
    // repos the project is linked to (primary first): `mushi work` refuses a
    // clone that is none of them, so one project's reports never get "fixed"
    // in another app's repo (found 2026-11-11).
    const [totalResult, openResult, reposResult] = await Promise.all([
      db.from('reports').select('id', { count: 'exact', head: true }).eq('project_id', projectId),
      db.from('reports').select('id', { count: 'exact', head: true })
        .eq('project_id', projectId)
        .in('status', ['new', 'triaged', 'in_progress']),
      db.from('project_repos').select('repo_url, is_primary, created_at')
        .eq('project_id', projectId)
        .order('is_primary', { ascending: false, nullsFirst: false })
        .order('created_at', { ascending: true })
        .limit(50),
    ])
    const countErr = totalResult.error ?? openResult.error ?? reposResult.error
    if (countErr) {
      return dbError(c, countErr)
    }
    const repoUrls = ((reposResult.data ?? []) as Array<{ repo_url: string | null }>)
      .map((r) => (typeof r.repo_url === 'string' ? r.repo_url.trim() : ''))
      .filter((u) => u.length > 0)

    return c.json({
      ok: true,
      data: {
        ...identity,
        // The project's linked repos, primary first; empty when none is linked.
        repo_urls: repoUrls,
        stats: {
          total_reports: totalResult.count ?? 0,
          open_reports: openResult.count ?? 0,
        },
      },
    })
  })

  // ── GET /v1/sync/stats ────────────────────────────────────────────────────
  // Summarised project health: report counts by status and severity, fix and
  // lesson totals. Powers `mushi status` in the CLI.
  app.get('/v1/sync/stats', apiKeyAuth, requireApiKeyScope('mcp:read'), async (c) => {
    const db = getServiceClient()
    const projectId = c.get('projectId') as string
    const projectName = c.get('projectName') as string

    // Use DB-level HEAD count queries (no row data returned) so the counts are
    // always accurate even when a project has > max_rows (Supabase default 1000)
    // reports. Running them all in parallel keeps the latency equivalent to a
    // single round-trip.
    //
    // One bucket per value the reports_status_check constraint allows
    // (CANONICAL_REPORT_STATUSES), keyed by the raw status: the pipeline ones
    // plus triaged / in_progress / resolved / verified / reopened, which the
    // CLI's PATCH and the reporter verify flow write.
    const STATUS_BUCKETS = CANONICAL_REPORT_STATUSES
    // Severity can be NULL for reports that haven't been classified yet.
    // We count each named bucket plus an explicit 'unset' bucket for NULLs.
    const SEVERITY_BUCKETS = ['critical', 'high', 'medium', 'low'] as const

    // Each status/severity bucket query throws on DB error so Promise.all rejects
    // fast. Fix/lesson queries use the non-throwing pattern and are checked below.
    let statusResults: Array<{ key: string; count: number }>
    let severityResults: Array<{ key: string; count: number }>
    let unsetSeverityCount: number
    let fixCount: number
    let mergedFixCount: number
    let lessonCount: number
    try {
      const [sRes, sevRes, unsetSevRes, fixCountRes, mergedFixRes, lessonCountRes] = await Promise.all([
        Promise.all(
          STATUS_BUCKETS.map((s) =>
            db.from('reports').select('id', { count: 'exact', head: true })
              .eq('project_id', projectId).eq('status', s)
              .then((r) => {
                if (r.error) throw new Error(`stats status ${s}: ${r.error.message}`)
                return { key: s as string, count: r.count ?? 0 }
              }),
          ),
        ),
        Promise.all(
          SEVERITY_BUCKETS.map((sev) =>
            db.from('reports').select('id', { count: 'exact', head: true })
              .eq('project_id', projectId).eq('severity', sev)
              .then((r) => {
                if (r.error) throw new Error(`stats severity ${sev}: ${r.error.message}`)
                return { key: sev as string, count: r.count ?? 0 }
              }),
          ),
        ),
        // Count reports with no severity assigned yet (NULL severity).
        db.from('reports').select('id', { count: 'exact', head: true })
          .eq('project_id', projectId).is('severity', null)
          .then((r) => {
            if (r.error) throw new Error(`stats severity unset: ${r.error.message}`)
            return r
          }),
        // Fix attempts live in fix_attempts; a merged one has merged_at (there is no 'merged' status).
        db.from('fix_attempts').select('id', { count: 'exact', head: true }).eq('project_id', projectId),
        db.from('fix_attempts').select('id', { count: 'exact', head: true }).eq('project_id', projectId).not('merged_at', 'is', null),
        db.from('lessons').select('id', { count: 'exact', head: true }).eq('project_id', projectId).is('retired_at', null),
      ])

      if (fixCountRes.error) throw new Error(`stats fixes: ${fixCountRes.error.message}`)
      if (mergedFixRes.error) throw new Error(`stats fixes_merged: ${mergedFixRes.error.message}`)
      if (lessonCountRes.error) throw new Error(`stats lessons: ${lessonCountRes.error.message}`)

      statusResults = sRes
      severityResults = sevRes
      unsetSeverityCount = unsetSevRes.count ?? 0
      fixCount = fixCountRes.count ?? 0
      mergedFixCount = mergedFixRes.count ?? 0
      lessonCount = lessonCountRes.count ?? 0
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      return dbError(c, { message: msg })
    }

    const byStatus = Object.fromEntries(statusResults.map((r) => [r.key, r.count]))
    const bySeverity = {
      ...Object.fromEntries(severityResults.map((r) => [r.key, r.count])),
      unset: unsetSeverityCount,
    }

    return c.json({
      ok: true,
      data: {
        project_id: projectId,
        project_name: projectName,
        by_status: byStatus,
        by_severity: bySeverity,
        fixes_count: fixCount,
        fixes_merged: mergedFixCount,
        lessons_count: lessonCount,
      },
    })
  })

  // ── GET /v1/sync/reports ──────────────────────────────────────────────────
  // List reports for the project. Supports pagination, status/severity filters,
  // and full-text search (ilike on summary and description).
  app.get('/v1/sync/reports', apiKeyAuth, requireApiKeyScope('mcp:read'), async (c) => {
    const db = getServiceClient()
    const projectId = c.get('projectId') as string

    // ?limit=abc must not put NaN into .range(); clamp both to sane bounds.
    const limitRaw = Number.parseInt(c.req.query('limit') ?? '20', 10)
    const offsetRaw = Number.parseInt(c.req.query('offset') ?? '0', 10)
    const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, limitRaw)) : 20
    const offset = Number.isFinite(offsetRaw) ? Math.max(0, offsetRaw) : 0
    const status = c.req.query('status')
    const severity = c.req.query('severity')
    const search = c.req.query('search')?.trim()

    let query = db
      .from('reports')
      .select(
        'id, project_id, description, category, severity, summary, status, created_at, ' +
        'environment, screenshot_path, component, tags, sentry_event_id, sentry_release',
        { count: 'exact' },
      )
      .eq('project_id', projectId)
      .order('created_at', { ascending: false })
      .range(offset, offset + limit - 1)

    if (status) query = query.eq('status', status)
    if (severity) query = query.eq('severity', severity)
    if (search) {
      // Bilateral ILIKE search across summary and description fields.
      // Escape the LIKE wildcards % and _, and blank out the PostgREST .or()
      // syntax: `,` splits the expression, `(` `)` close the group early and
      // `"` opens a quoted value (the set routes/reports.ts strips). Left in,
      // a search like "crash (android)" answered 500 DB_ERROR.
      const escaped = search.replace(/[%_,()"]/g, (c) => (c === '%' || c === '_' ? `\\${c}` : ' '))
      query = query.or(`summary.ilike.%${escaped}%,description.ilike.%${escaped}%`)
    }

    const { data, count, error } = await query
    if (error) {
      return dbError(c, error)
    }

    return c.json({
      ok: true,
      data: {
        // A list carries no screenshot link: open the report for one (signed for an hour).
        reports: ((data ?? []) as unknown as Array<Record<string, unknown>>).map(({ screenshot_path, ...row }) => ({ ...row, screenshot_url: null, has_screenshot: Boolean(screenshot_path) })),
        total: count ?? 0,
        limit,
        offset,
      },
    })
  })

  // ── GET /v1/sync/reports/:id ──────────────────────────────────────────────
  // Full report detail. Includes environment, tags, breadcrumbs, linked fix.
  app.get('/v1/sync/reports/:id', apiKeyAuth, requireApiKeyScope('mcp:read'), async (c) => {
    const db = getServiceClient()
    const projectId = c.get('projectId') as string
    const idParam = parseUuidParam(c)
    if (!idParam.ok) return idParam.error
    const id = idParam.value

    const { data, error } = await db
      .from('reports')
      .select(
        'id, project_id, description, category, severity, summary, status, created_at, ' +
        'environment, screenshot_path, component, tags, breadcrumbs, ' +
        'sentry_event_id, sentry_release, sentry_environment, sentry_replay_id, ' +
        'report_group_id, last_reporter_reply_at, last_admin_reply_at, ' +
        // Read for the two warnings only (AGENT_NOTICE_COLUMNS); not part of the answer.
        'console_logs, network_logs',
      )
      .eq('id', id)
      .eq('project_id', projectId)   // prevent cross-project read
      .maybeSingle()

    if (error) {
      return dbError(c, error)
    }
    if (!data) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: `Report ${id} not found` } }, 404)
    }

    // Attach linked fix ID if present, via the report_groups table.
    // Scope to project_id to prevent cross-project data leakage if a
    // report_group_id is ever corrupted or guessed.
    const row = data as unknown as Record<string, unknown>
    let fix_id: string | null = null
    if (row.report_group_id) {
      const { data: group } = await db
        .from('report_groups')
        .select('fix_id')
        .eq('id', row.report_group_id as string)
        .eq('project_id', projectId)
        .maybeSingle()
      fix_id = group?.fix_id ?? null
    }

    const { screenshot_path, console_logs: _console, network_logs: _network, ...rest } = row
    const screenshot_url = await signStoredObject(db, projectId, screenshot_path as string | null)
    const notices = agentNoticesOf(row)
    return c.json({ ok: true, data: { ...rest, ...notices, agent_notice: agentNoticeText(notices, ['description', 'page address', 'steps before the bug']), screenshot_url, fix_id } })
  })

  // ── GET /v1/sync/reports/:id/timeline ─────────────────────────────────────
  // Unified developer-facing timeline across comments, fixes, QA, pipelines, Ask Mushi.
  app.get('/v1/sync/reports/:id/timeline', apiKeyAuth, requireApiKeyScope('mcp:read'), async (c) => {
    const db = getServiceClient()
    const projectId = c.get('projectId') as string
    const idParam = parseUuidParam(c)
    if (!idParam.ok) return idParam.error
    const id = idParam.value

    const { data: exists } = await db
      .from('reports')
      .select('id')
      .eq('id', id)
      .eq('project_id', projectId)
      .maybeSingle()

    if (!exists) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: `Report ${id} not found` } }, 404)
    }

    const timeline = await buildUnifiedReportTimeline(db, projectId, id)
    return c.json({ ok: true, data: { report_id: id, timeline } })
  })

  // ── PATCH /v1/sync/reports/:id ────────────────────────────────────────────
  // Update report status, severity, and/or add an internal note.
  // Maps to `mushi reports triage/resolve/reopen/dismiss` CLI commands.
  app.patch('/v1/sync/reports/:id', apiKeyAuth, requireApiKeyScope('mcp:write'), limitBody('report'), async (c) => {
    const db = getServiceClient()
    const projectId = c.get('projectId') as string
    const idParam = parseUuidParam(c)
    if (!idParam.ok) return idParam.error
    const id = idParam.value

    let rawBody: unknown
    try { rawBody = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid JSON body' } }, 400)
    }

    const parsed = TriageBody.safeParse(rawBody)
    if (!parsed.success) {
      return c.json({
        ok: false,
        error: { code: 'VALIDATION_ERROR', message: parsed.error.issues.map((i) => i.message).join('; ') },
      }, 422)
    }

    const { status, severity, note } = parsed.data
    if (status === 'verified') {
      return c.json({ ok: false, error: { code: 'PERSON_ONLY', message: VERIFIED_IS_A_PERSONS } }, 403)
    }

    const next = status === undefined ? undefined : toStoredStatus(normalizeSyncStatus(status) ?? status)!
    const keyId = c.get('apiKeyId') as string
    let updated: Record<string, unknown> | null = null
    for (let round = 1; ; round++) {
      // Verify the report belongs to this project before mutating.
      const { data: existing, error: fetchErr } = await db
        .from('reports')
        // With the columns close-notice-db.ts closeNoticeFor reads; a literal keeps the row typed.
        .select('id, status, severity, reporter_token_hash, reporter_kind, source, custom_metadata')
        .eq('id', id)
        .eq('project_id', projectId)
        .maybeSingle()

      if (fetchErr) {
        return dbError(c, fetchErr)
      }
      if (!existing) {
        return c.json({ ok: false, error: { code: 'NOT_FOUND', message: `Report ${id} not found` } }, 404)
      }

      // Build the update payload, only setting fields explicitly provided.
      const now = new Date()
      const before: string = existing.status
      const updates: Record<string, unknown> = { updated_at: now.toISOString() }
      if (severity !== undefined) updates['severity'] = severity
      // Compared in the stored form: a legacy `resolved` row set to `fixed` is rewritten, not closed again.
      const changed = next !== undefined && toStoredStatus(before) !== next
      let closeNotice: CloseNoticeRecord | null = null
      if (next !== undefined && next !== before) updates['status'] = next
      if (changed) {
        // This route takes no close reason, so an old one must not explain this change.
        updates['closed_reason'] = null
        if (next === 'fixed') updates['fixed_at'] = now.toISOString()
        else if (next !== 'dismissed') updates['fixed_at'] = null
        if (next === 'reopened') updates['reopened_at'] = now.toISOString()
        if (next === 'dismissed') {
          updates['closed_via'] = 'agent'
          // A dismiss from the CLI or MCP tells an end user's reporter the default line,
          // and records it with the close (close-notice.ts): no end user's report closes in silence.
          closeNotice = closeNoticeFor({
            row: existing as never,
            closedReason: null,
            settings: await readReporterUpdateSettings(db, projectId),
            by: 'agent',
            now,
          })
          const meta = withCloseNotice(existing.custom_metadata, closeNotice)
          if (meta) updates['custom_metadata'] = meta
        }
      }

      let write = db.from('reports').update(updates).eq('id', id).eq('project_id', projectId)
      // Only the call that really changed the status goes on to its effects: of two at once, one
      // no longer finds the status it read, reads again and has nothing left to change.
      if ('status' in updates) write = write.eq('status', before)
      const { data, error: updateErr } = await write
        .select(
          'id, project_id, description, summary, severity, status, category, created_at, ' +
          'environment, component, tags, sentry_event_id',
        )
        .maybeSingle()
      if (updateErr) {
        return dbError(c, updateErr)
      }
      if (!data && 'status' in updates) {
        if (round < 5) continue
        return c.json({ ok: false, error: { code: 'CONFLICT', message: 'The report was changed by others at the same moment. Try again.' } }, 409)
      }
      updated = data as Record<string, unknown> | null
      if (changed) await afterStatusChange(db, { reportId: id, projectId, keyId, previousStatus: before, newStatus: next, reporterTokenHash: existing.reporter_token_hash ?? null, closeNotice })
      break
    }

    // The note becomes a team note on the report: the console's "Triage
    // note", internal and never sent to the reporter. A note-only request
    // fails loudly when it is not saved; with a status or severity change it
    // is reported as note_saved:false instead of failing the change.
    let noteSaved: boolean | undefined
    if (note) {
      const saved = await postTeamNote(db, { projectId, reportId: id, body: note, authorName: 'CLI / MCP note' })
      noteSaved = saved.ok
      if (!saved.ok && status === undefined && severity === undefined) {
        return c.json({ ok: false, error: { code: 'NOTE_NOT_SAVED', message: saved.error } }, 500)
      }
    }

    return c.json({ ok: true, data: updated, ...(noteSaved === undefined ? {} : { note_saved: noteSaved }) })
  })

  // ── POST /v1/sync/reports/:id/reply ──────────────────────────────────────
  // Send a message to the end-user reporter widget. Creates a comment that is
  // visible in the widget and fires a reporter_notification for the "New reply"
  // badge. Used by `mushi reports reply <id> "message"` and the reply_to_reporter
  // MCP tool so triage can happen from the Cursor IDE without opening the admin UI.
  app.post('/v1/sync/reports/:id/reply', apiKeyAuth, requireApiKeyScope('mcp:write'), limitBody('report'), async (c) => {
    const db = getServiceClient()
    const projectId = c.get('projectId') as string
    const idParam = parseUuidParam(c)
    if (!idParam.ok) return idParam.error
    const id = idParam.value

    let rawBody: unknown
    try { rawBody = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid JSON body' } }, 400)
    }

    const ReplyBody = z.object({
      message: z.string().min(1).max(10_000),
      author_name: z.string().max(100).optional().default('Mushi Mushi Admin'),
    })

    const parsed = ReplyBody.safeParse(rawBody)
    if (!parsed.success) {
      return c.json({
        ok: false,
        error: { code: 'VALIDATION_ERROR', message: parsed.error.issues.map((i) => i.message).join('; ') },
      }, 422)
    }

    const { message, author_name } = parsed.data

    const result = await postReporterReply(db, { projectId, reportId: id, message, authorName: author_name })
    return c.json(result.body, result.status)
  })

  // ── GET /v1/sync/lessons/:id ──────────────────────────────────────────────
  // Single lesson detail including the full summary paragraph.
  // Used by `mushi lessons show <id>`.
  app.get('/v1/sync/lessons/:id', apiKeyAuth, requireApiKeyScope('mcp:read'), async (c) => {
    const db = getServiceClient()
    const projectId = c.get('projectId') as string
    const idParam = parseUuidParam(c)
    if (!idParam.ok) return idParam.error
    const id = idParam.value

    const { data, error } = await db
      .from('lessons')
      .select('id, rule_text, anti_pattern, summary_paragraph, severity, frequency, last_reinforced_at, cluster_id, promoted_at')
      .eq('id', id)
      .eq('project_id', projectId)   // prevent cross-project read
      .not('approved_at', 'is', null) // ADR 0089 §11: approved lessons only
      .maybeSingle()

    if (error) {
      return dbError(c, error)
    }
    if (!data) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: `Lesson ${id} not found` } }, 404)
    }

    return c.json({ ok: true, data })
  })

  // ── POST /v1/sync/codebase/upload ─────────────────────────────────────────
  // Ingest a single source file into the Mushi RAG vector index.
  // Used by `mushi index <path>`. The admin route (/v1/admin/codebase/upload)
  // requires a Supabase JWT — this sync variant accepts the SDK API key so
  // that CI pipelines don't need a browser session.
  //
  // Delegates to the same code-indexer + createEmbedding pipeline as the admin
  // route so both write to `project_codebase_files` with proper embeddings.
  app.post('/v1/sync/codebase/upload', apiKeyAuth, requireApiKeyScope('mcp:write'), limitBody('report'), async (c) => {
    const db = getServiceClient()
    const projectId = c.get('projectId') as string

    let rawBody: unknown
    try { rawBody = await c.req.json() } catch {
      return c.json({ ok: false, error: { code: 'BAD_REQUEST', message: 'Invalid JSON body' } }, 400)
    }

    const parsed = CodebaseUploadBody.safeParse(rawBody)
    if (!parsed.success) {
      return c.json({
        ok: false,
        error: { code: 'VALIDATION_ERROR', message: parsed.error.issues.map((i) => i.message).join('; ') },
      }, 422)
    }

    const { filePath, source, formerPath } = parsed.data

    if (source.length > 500_000) {
      return c.json({ ok: false, error: { code: 'TOO_LARGE', message: 'Source > 500 KB; skip large generated files' } }, 413)
    }

    const { chunk, shouldIndex, sha256Hex } = await import('../../_shared/code-indexer.ts')
    const { createEmbedding } = await import('../../_shared/embeddings.ts')
    const { upsertCodebaseChunks } = await import('../../_shared/codebase-chunk-upsert.ts')
    const { extractImportSpecifiers } = await import('../../_shared/import-resolve.ts')
    const { clearFormerUpload, noteUploadedFile } = await import('../../_shared/codebase-index-run.ts')

    if (!shouldIndex(filePath)) {
      return c.json({ ok: true, data: { chunks: 0, file_path: filePath, skipped: 'unsupported_extension' } })
    }

    const safeSource = pgSafeText(source)
    const chunks = chunk(filePath, safeSource)
    const imports = extractImportSpecifiers(safeSource)
    let inserted = 0
    const chunkErrors: string[] = []
    for (const ch of chunks) {
      try {
        const text = `${filePath}::${ch.symbolName ?? 'whole'}\n${ch.body}`
        const embedding = await createEmbedding(text, { projectId, functionName: 'codebase-sync' })
        const contentHash = await sha256Hex(ch.body)
        // Through upsert_codebase_chunks like the GitHub indexer: it stores
        // only the 768-d search vector (embedding_768), never the legacy
        // 1536-d `embedding` column (2026-11-11 cost audit).
        const { error } = await upsertCodebaseChunks(db, [
          {
            project_id: projectId,
            file_path: filePath,
            symbol_name: ch.symbolName,
            signature: ch.signature,
            line_start: ch.lineStart,
            line_end: ch.lineEnd,
            language: ch.language,
            content_hash: contentHash,
            content_preview: pgSafeSlice(ch.body, 500),
            imports,
            embedding,
            last_modified: new Date().toISOString(),
            tombstoned_at: null,
          },
        ])
        if (error) {
          chunkErrors.push(`${filePath}#${ch.symbolName ?? 'whole'}: ${error.message}`)
        } else {
          inserted++
        }
      } catch (err) {
        // Individual chunk failures don't abort the whole file. Collect errors
        // so the response includes a partial-success payload and callers can
        // detect degraded indexing without silent data loss.
        const msg = err instanceof Error ? err.message : String(err)
        chunkErrors.push(`${filePath}#${ch.symbolName ?? 'whole'}: ${msg}`)
      }
    }

    if (inserted > 0) {
      await noteUploadedFile(db, projectId, filePath)
      if (formerPath) await clearFormerUpload(db, projectId, filePath, formerPath)
    }

    return c.json({
      ok: true,
      data: {
        chunks: inserted,
        file_path: filePath,
        ...(chunkErrors.length > 0 ? { chunk_errors: chunkErrors } : {}),
      },
    })
  })

  // ── GET /v1/sync/ingest-setup ─────────────────────────────────────────────
  // API-key view of the four **required ingest** steps (key → SDK heartbeat →
  // first report). Distinct from GET /v1/admin/projects/:id/preflight which
  // covers dispatch readiness (GitHub, codebase, BYOK, autofix). Powers
  // `mushi connect --wait`, `mushi doctor --ingest`, and MCP diagnose_setup (mode=ingest).
  // The key inside an app gets the steps and when an app checked in; where from is for a private agent key.
  app.get('/v1/sync/ingest-setup', apiKeyAuth, (c) =>
    ingestSetup(c, c.get('projectId') as string, c.get('projectName') as string, ingestKeyExposure(c) !== null))

  // ── GET /v1/admin/projects/:id/ingest-setup ───────────────────────────────
  // The same view for an account key or a console session, which names the
  // project instead of being one. The SDK route above refuses account keys
  // (they cannot ingest), so MCP diagnose_setup on an account key used to fail
  // outright with ORG_KEY_NOT_ALLOWED instead of diagnosing.
  app.get('/v1/admin/projects/:id/ingest-setup', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const projectId = c.req.param('id')!
    if (!UUID_RE.test(projectId)) {
      return c.json({ ok: false, error: { code: 'INVALID_PROJECT_ID', message: 'Project id must be a UUID' } }, 400)
    }
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, c.get('userId') as string, projectId)
    if (!access.allowed) {
      return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
    }
    const { data: project } = await db.from('projects').select('name').eq('id', projectId).maybeSingle()
    return ingestSetup(c, projectId, (project as { name?: string } | null)?.name ?? '')
  })

  // ── GET /v1/sync/two-way-health ───────────────────────────────────────────
  app.get('/v1/sync/two-way-health', apiKeyAuth, requireApiKeyScope('mcp:read'), async (c) => {
    const db = getServiceClient()
    const projectId = c.get('projectId') as string
    return c.json({ ok: true, data: await computeTwoWayHealth(db, projectId) })
  })
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/**
 * The last check-in as the key inside an app may read it. `mushi init` polls with that key: it
 * must tell an app's check-in from a terminal's (heartbeat-wait.ts, checkInSource), and names the
 * address only of an app on the developer's own computer.
 */
function checkInForAppKey(origin: string | null, userAgent: string | null): { origin: string | null; userAgent: string | null } {
  const own = origin && /^https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(origin) ? origin : null
  if (!origin && !userAgent) return { origin: null, userAgent: null }
  const terminal = !origin && /^(?:node|undici|mushi-cli)\b/i.test(userAgent ?? '')
  return { origin: own, userAgent: terminal ? 'node' : 'app' }
}

/** The required setup steps for one project (_shared/setup-steps.ts: project, key, SDK heartbeat, first report). */
async function ingestSetup(c: Context<{ Variables: Variables }>, projectId: string, projectName: string, forAppKey = false) {
    const db = getServiceClient()

    const adminHost = (() => {
      try {
        return new URL(c.req.url).host || null
      } catch {
        return null
      }
    })()

    const [keysRes, reportsRes, projectRes] = await Promise.all([
      db
        .from('project_api_keys')
        .select('scopes, last_seen_at, last_seen_origin, last_seen_user_agent, last_seen_endpoint_host')
        .eq('project_id', projectId)
        .eq('is_active', true)
        .order('last_seen_at', { ascending: false, nullsFirst: false })
        .limit(50),
      db
        .from('reports')
        .select('id, environment, created_at')
        .eq('project_id', projectId)
        .order('created_at', { ascending: false })
        .limit(20),
      db.from('projects').select('slug').eq('id', projectId).maybeSingle(),
    ])

    // A failed query must not masquerade as a confident "step incomplete"
    // diagnosis — pollers would tell the user their SDK isn't installed.
    if (keysRes.error || reportsRes.error) {
      const detail = keysRes.error?.message ?? reportsRes.error?.message ?? 'query failed'
      return c.json(
        { ok: false, error: { code: 'DB_ERROR', message: `ingest-setup lookup failed: ${detail}` } },
        500,
      )
    }

    // The freshest SDK key (a CLI or MCP key's calls are not the app's SDK).
    const heartbeat = (keysRes.data ?? []).find((k) => isSdkKey((k as { scopes?: string[] | null }).scopes)) as {
      last_seen_at?: string | null
      last_seen_origin?: string | null
      last_seen_user_agent?: string | null
      last_seen_endpoint_host?: string | null
    } | undefined

    const reportCount = (reportsRes.data ?? []).length
    const checkIn = { origin: heartbeat?.last_seen_origin ?? null, userAgent: heartbeat?.last_seen_user_agent ?? null }
    const from = forAppKey ? checkInForAppKey(checkIn.origin, checkIn.userAgent) : checkIn

    const hasKey = (keysRes.data?.length ?? 0) > 0
    // Only an SDK-key check-in installs the SDK: test reports, site audits and
    // repo scans also carry a platform, and counted apps that never checked in.
    const hasSdk = Boolean(heartbeat?.last_seen_at)

    // The required steps of the one step list (_shared/setup-steps.ts), in the
    // wording the CLI and MCP print. Only the required steps: this view is the
    // ingest path, and its count is the one /v1/admin/setup shows.
    const signals = { hasKey, hasSdk, reportCount }
    const done = requiredStepsDone(signals)
    const steps = REQUIRED_SETUP_STEPS.map((step) => {
      const complete = done.has(step.id)
      return {
        id: step.id,
        label: step.ingest.label,
        complete,
        required: true,
        hint: complete ? step.ingest.doneHint : step.ingest.todoHint,
      }
    })
    const progress = requiredSetupProgress(signals)

    return c.json({
      ok: true,
      data: {
        project_id: projectId,
        project_name: projectName,
        project_slug: projectRes.data?.slug ?? null,
        ready: progress.setupDone,
        required_total: progress.requiredTotal,
        required_complete: progress.requiredComplete,
        steps,
        recent_report_count: forAppKey ? Math.min(reportCount, 1) : reportCount,
        diagnostic: {
          last_sdk_seen_at: heartbeat?.last_seen_at ?? null,
          last_sdk_origin: from.origin,
          last_sdk_user_agent: from.userAgent,
          last_sdk_endpoint_host: forAppKey ? null : heartbeat?.last_seen_endpoint_host ?? null,
          admin_endpoint_host: adminHost,
        },
      },
    })
}
