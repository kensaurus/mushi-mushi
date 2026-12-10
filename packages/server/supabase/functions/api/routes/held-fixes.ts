/**
 * FILE: packages/server/supabase/functions/api/routes/held-fixes.ts
 * PURPOSE: Fixes the AI review held, and a person's decision on each (review r3 P0-2; D22 as
 *          changed by the lead, on the owner's delegation, 2026-12-10). In 31 days 202 held fixes
 *          shipped inside batch PRs with no person deciding; 49 touched a high-risk path.
 *
 *   GET  /v1/admin/projects/:id/held-fixes[?held=<attemptId>]
 *        "Shipped past a hold" (Fixes): the held fixes that shipped inside a batch in the last 30
 *        days, high-risk first (the quality gate's path classifier on their files), each with its
 *        diff link, the AI review's summary and where it stands with a person. `held`: one fix to
 *        show first even before it ships (the Mushi check's "Decide it here" link).
 *   POST /v1/admin/projects/:id/held-fixes/:attemptId/decide  { outcome: 'fine' | 'needs_fix', note? }
 *        A person's decision. "fine" clears the hold on the fix's current head (owner or admin);
 *        "needs_fix" (any member who can write; a note says what is wrong) reopens a shipped report
 *        with the note. Either way the open batches that carry the fix are checked again.
 *
 *   A person only: a console session (jwtAuth, never an API key or MCP), and a console that reports
 *   automation (navigator.webdriver, a headless or driver user agent) is refused, the same rule as
 *   every person decision (fix-decisions.ts deciderFromConsoleSignals). Audited first (ADR 0090).
 *   Served by api-more (api, api-ext and api-loop are at their upload budgets); `api` forwards.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { logAudit } from '../../_shared/audit.ts'
import { jsonError, parseUuidParam, userCanAccessProject } from '../shared.ts'
import { consoleSignalsOf, deciderFromConsoleSignals } from '../../_shared/fix-decisions.ts'
import { isHeldVerdict } from '../../_shared/fold-holds.ts'
import { batchChecksCarrying, HELD_SHIPS_DAYS, loadHeldShips, recordHoldDecision } from '../../_shared/hold-decisions-db.ts'
import { checkPullNow } from '../../_shared/pr-check-db.ts'
import { liveDetailsUrl, liveGithub } from '../../_shared/pr-check-github.ts'
import { postTeamNote } from '../../_shared/reporter-comms.ts'

type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const NOTE_MAX = 2000
/** Report states a "needs a fix" leaves alone: it is open already. */
const OPEN = new Set(['new', 'pending', 'submitted', 'queued', 'classified', 'grouped', 'triaged', 'in_progress', 'reopened', 'fixing'])

async function access(c: Ctx, db: Db): Promise<{ projectId: string; role: string | null } | Response> {
  const parsed = parseUuidParam(c)
  if (!parsed.ok) return parsed.error
  const a = await userCanAccessProject(db, c.get('userId') as string, parsed.value)
  if (!a.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found.', 404)
  return { projectId: parsed.value, role: a.role ?? null }
}

/** The body of a decision, or the reason it is not one. */
function parseHoldDecision(body: unknown): { ok: true; outcome: 'fine' | 'needs_fix'; note: string | null } | { ok: false; message: string } {
  const b = (body && typeof body === 'object' ? body : {}) as { outcome?: unknown; note?: unknown }
  if (b.outcome !== 'fine' && b.outcome !== 'needs_fix') return { ok: false, message: 'Choose "fine" or "needs_fix".' }
  const note = typeof b.note === 'string' ? b.note.trim() : ''
  if (note.length > NOTE_MAX) return { ok: false, message: `The note is at most ${NOTE_MAX} characters.` }
  if (b.outcome === 'needs_fix' && note.length < 3) return { ok: false, message: 'Say what needs fixing (a few words).' }
  return { ok: true, outcome: b.outcome, note: note || null }
}

export function registerHeldFixesRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/held-fixes', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const a = await access(c, db)
    if (a instanceof Response) return a
    const heldRaw = c.req.query('held') ?? ''
    const focus = UUID_RE.test(heldRaw) ? heldRaw : null
    try {
      const out = await loadHeldShips(db, a.projectId, { focus })
      return c.json({ ok: true, data: { projectId: a.projectId, days: HELD_SHIPS_DAYS, ...out } })
    } catch (err) {
      return jsonError(c, 'READ_FAILED', `Mushi Mushi could not read the held fixes: ${(err instanceof Error ? err.message : String(err)).slice(0, 160)}`, 500)
    }
  })

  app.post('/v1/admin/projects/:id/held-fixes/:attemptId/decide', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const a = await access(c, db)
    if (a instanceof Response) return a
    const aid = parseUuidParam(c, 'attemptId')
    if (!aid.ok) return aid.error
    const body = await c.req.json().catch(() => null)
    const parsed = parseHoldDecision(body)
    if (!parsed.ok) return jsonError(c, 'VALIDATION_ERROR', parsed.message, 400)
    if (a.role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot decide a held fix.', 403)
    if (parsed.outcome === 'fine' && a.role !== 'owner' && a.role !== 'admin') {
      return jsonError(c, 'FORBIDDEN', 'Only an owner or admin can say a held fix is fine to ship.', 403)
    }
    const userId = c.get('userId') as string
    // A person, not an agent driving the console: an automated or unverified console never decides.
    const decider = deciderFromConsoleSignals(userId, consoleSignalsOf(body, c.req.header('User-Agent')))
    if (decider.kind !== 'person') {
      return jsonError(c, 'PERSON_ONLY', 'A person decides a held fix. This browser reports automation, so Mushi Mushi did not record it.', 403)
    }

    const { data: attempt, error } = await db
      .from('fix_attempts')
      .select('id, project_id, report_id, pr_number, pr_url, merged_via_pr_number, shipped_at, commit_sha')
      .eq('id', aid.value)
      .eq('project_id', a.projectId)
      .maybeSingle()
    if (error) return jsonError(c, 'READ_FAILED', 'Mushi Mushi could not read this fix.', 500)
    const at = attempt as { id: string; project_id: string; report_id: string; pr_number: number | null; pr_url: string | null; merged_via_pr_number: number | null; shipped_at: string | null; commit_sha: string | null } | null
    if (!at) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    const { data: review } = await db
      .from('fix_reviews')
      .select('verdict')
      .eq('fix_attempt_id', at.id)
      .eq('status', 'completed')
      .not('verdict', 'is', null)
      .order('completed_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    const verdict = (review as { verdict?: unknown } | null)?.verdict
    if (!isHeldVerdict(verdict)) return jsonError(c, 'NOT_HELD', 'The AI review did not hold this fix, so there is nothing to decide.', 409)

    // Audit first (ADR 0090): "fine" lets a held fix ship.
    const refused = await requireAudit(c, db, {
      projectId: at.project_id,
      actorId: userId,
      action: 'fix.reviewed',
      resourceType: 'fix_attempt',
      resourceId: at.id,
      metadata: { hold_decision: parsed.outcome, head_sha: at.commit_sha, shipped: !!at.shipped_at, batch_pr: at.merged_via_pr_number, verdict },
    })
    if (refused) return refused
    const rec = await recordHoldDecision(db, { attemptId: at.id, outcome: parsed.outcome, userId, note: parsed.note })
    if (!rec.ok) {
      await logAudit(db, at.project_id, userId, 'fix.reviewed', 'fix_attempt', at.id, { hold_decision: parsed.outcome, outcome: 'failed' }).catch(() => {})
      return jsonError(c, 'NOT_RECORDED', 'Mushi Mushi could not record the decision. Try again.', 503)
    }

    const shipped = !!at.shipped_at
    const label = shipped
      ? parsed.outcome === 'fine' ? 'A person read it after it shipped: fine' : 'A person read it after it shipped: needs a fix'
      : parsed.outcome === 'fine' ? "A person decided the AI review's hold: fine to ship" : 'A person said it needs a fix before it ships'
    await db.from('fix_events').insert({
      fix_attempt_id: at.id,
      project_id: at.project_id,
      kind: 'reviewed',
      status: parsed.outcome === 'fine' ? 'ok' : 'fail',
      label,
      detail: parsed.note,
      at: new Date().toISOString(),
      dedupe_key: `hold_decision:${at.id}:${at.commit_sha ?? 'none'}:${parsed.outcome}`,
      payload: { hold_decision: parsed.outcome, head_sha: at.commit_sha, shipped },
    }).then(() => undefined, () => undefined)

    let reopened = false
    if (parsed.outcome === 'needs_fix') {
      const prRef = at.pr_number ? `#${at.pr_number}` : 'the fix'
      const where = at.merged_via_pr_number ? ` after it shipped in #${at.merged_via_pr_number}` : ''
      await postTeamNote(db, { projectId: at.project_id, reportId: at.report_id, body: `A person read ${prRef}${where}: it needs a fix.\n\n${parsed.note ?? ''}`.trim(), authorName: 'Team' }).catch(() => null)
      if (shipped) {
        const { data: rep } = await db.from('reports').select('status').eq('id', at.report_id).maybeSingle()
        const status = (rep as { status?: string } | null)?.status ?? null
        if (status && !OPEN.has(status)) {
          const now = new Date().toISOString()
          const { error: upErr } = await db.from('reports').update({ status: 'reopened', reopened_at: now, fixed_at: null, closed_reason: null }).eq('id', at.report_id).eq('status', status)
          reopened = !upErr
        }
      }
    }

    // The open batches that carry this fix: check them again so their Mushi check shows the decision.
    const rechecked: number[] = []
    const deps = { gh: liveGithub(), detailsUrl: liveDetailsUrl, now: new Date() }
    for (const pr of await batchChecksCarrying(db, at.project_id, at.id)) {
      const out = await checkPullNow(db, deps, { projectId: at.project_id, repo: pr.repo, prNumber: pr.prNumber }).catch(() => null)
      if (out?.ok) rechecked.push(pr.prNumber)
    }
    return c.json({ ok: true, data: { attemptId: at.id, outcome: parsed.outcome, headSha: at.commit_sha, reopened, rechecked } })
  })
}
