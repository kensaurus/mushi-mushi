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
 *        show first even before it ships (the Mushi check's "Decide it here" link). `view=counts`:
 *        the counts only, no rows (Home's "shipped past a hold" row, review r7 S5).
 *   POST /v1/admin/projects/:id/held-fixes/:attemptId/decide  { outcome: 'fine' | 'needs_fix', note? }
 *        A person's decision. "fine" clears the hold on the fix's current head (owner or admin);
 *        "needs_fix" (any member who can write; a note says what is wrong) reopens a shipped report
 *        with the note. Either way the open batches that carry the fix are checked again.
 *
 *   POST /v1/admin/projects/:id/held-fixes/decide-batch  { items: [{ attemptId, outcome, note? }], personProof }
 *        The same for a batch the person saw listed, with one verification (R4-2). Review r4 P0-1
 *        (2026-12-15): high-risk and unknown-risk fixes are never in a batch (400 ONE_AT_A_TIME); each
 *        is decided on its own, and its "fine" counts as a read only when its diff was opened first
 *        (a console view of a minute or more of that head, or a GitHub review: diff-read-db.ts).
 *        Without one the "fine" is recorded as acknowledged (read_via 'none'): it never clears the
 *        hold, never counts as read and never lets the merge queue merge.
 *
 *   A person only: a console session (jwtAuth, never an API key or MCP), and a console that reports
 *   automation (navigator.webdriver, a headless or driver user agent) is refused, the same rule as
 *   every person decision (fix-decisions.ts consoleAutomationOf). Since R4-2 (2026-12-10) "fine"
 *   also needs a fresh passkey or authenticator proof (person-proof.ts): an agent driving the
 *   owner's signed-in browser has none. "Needs a fix" without proof is recorded as unverified.
 *   Audited first (ADR 0090).
 *   Served by api-more (api, api-ext and api-loop are at their upload budgets); `api` forwards.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { logAudit } from '../../_shared/audit.ts'
import { jsonError, parseUuidParam, userCanAccessProject } from '../shared.ts'
import { consoleAutomationOf, consoleSignalsOf, isAgentAccount } from '../../_shared/fix-decisions.ts'
import { claimPersonProof, proofRefusalBody } from '../../_shared/person-proof-db.ts'
import { PROOF_ITEMS_MAX, wantsProof, type ProofOutcome } from '../../_shared/person-proof.ts'
import { isHeldVerdict } from '../../_shared/fold-holds.ts'
import { batchChecksCarrying, HELD_SHIPS_DAYS, heldRiskOf, loadHeldShips, recordHoldDecision, type HoldReadVia } from '../../_shared/hold-decisions-db.ts'
import { checkPullNow } from '../../_shared/pr-check-db.ts'
import { readDiffReadEvidence, requeueAfterRead } from '../../_shared/diff-read-db.ts'
import { recordVerifiedReads } from '../../_shared/verified-read.ts'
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
    // Home's "shipped past a hold" row (review r7 S5): the same counts, without the rows' reads.
    const countsOnly = c.req.query('view') === 'counts'
    try {
      const out = await loadHeldShips(db, a.projectId, countsOnly ? { countsOnly } : { focus })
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
    const refused = refuseCaller(c, a.role, [parsed.outcome], body)
    if (refused) return refused
    const userId = c.get('userId') as string
    const held = await readHeldAttempt(db, a.projectId, aid.value)
    if (held === 'read_failed') return jsonError(c, 'READ_FAILED', 'Mushi Mushi could not read this fix.', 500)
    if (!held) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    if (held === 'not_held') return jsonError(c, 'NOT_HELD', HELD_MESSAGE, 409)

    // R4-2: "fine" lets a held fix ship, so it needs a person's fresh proof; "needs a fix" is
    // recorded without one, as unverified. One proof, one decision.
    const proof = parsed.outcome === 'fine' || wantsProof(body)
      ? await claimPersonProof(c, db, { purpose: `hold_${parsed.outcome}`, items: [held.attempt.id] })
      : null
    if (parsed.outcome === 'fine' && !proof?.ok) return proofRequired(c, proof)
    const out = await decideOne(c, db, held, { outcome: parsed.outcome, note: parsed.note }, userId, proof?.ok ? proof.proofId : null)
    if (out instanceof Response) return out
    return c.json({ ok: true, data: out })
  })

  /**
   * One verification for a batch the person saw listed (R4-2): { items: [{ attemptId, outcome, note? }],
   * personProof: true }, at most PROOF_ITEMS_MAX. Every item is checked before anything is recorded;
   * a "fine" anywhere needs the proof. Items are decided in order; the answer lists each.
   */
  app.post('/v1/admin/projects/:id/held-fixes/decide-batch', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const a = await access(c, db)
    if (a instanceof Response) return a
    const body = await c.req.json().catch(() => null)
    const raw = (body && typeof body === 'object' ? (body as { items?: unknown }).items : null)
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > PROOF_ITEMS_MAX) {
      return jsonError(c, 'VALIDATION_ERROR', `Send 1 to ${PROOF_ITEMS_MAX} decisions.`, 400)
    }
    const items: Array<{ attemptId: string; outcome: 'fine' | 'needs_fix'; note: string | null }> = []
    for (const it of raw) {
      const id = (it && typeof it === 'object' ? (it as { attemptId?: unknown }).attemptId : null)
      if (typeof id !== 'string' || !UUID_RE.test(id)) return jsonError(c, 'VALIDATION_ERROR', 'Each decision needs an attemptId.', 400)
      const parsed = parseHoldDecision(it)
      if (!parsed.ok) return jsonError(c, 'VALIDATION_ERROR', parsed.message, 400)
      if (items.some((x) => x.attemptId === id)) return jsonError(c, 'VALIDATION_ERROR', 'Each fix once per batch.', 400)
      items.push({ attemptId: id, outcome: parsed.outcome, note: parsed.note })
    }
    const refused = refuseCaller(c, a.role, items.map((i) => i.outcome), body)
    if (refused) return refused
    const userId = c.get('userId') as string
    const helds: HeldAttempt[] = []
    for (const it of items) {
      const held = await readHeldAttempt(db, a.projectId, it.attemptId)
      if (held === 'read_failed') return jsonError(c, 'READ_FAILED', 'Mushi Mushi could not read this fix.', 500)
      if (!held) return jsonError(c, 'NOT_FOUND', `Fix ${it.attemptId.slice(0, 8)} not found.`, 404)
      if (held === 'not_held') return jsonError(c, 'NOT_HELD', `${HELD_MESSAGE} (${it.attemptId.slice(0, 8)})`, 409)
      helds.push(held)
    }
    // r4 P0-1: one proof for many is for low-risk fixes only; a high-risk one needs its own read.
    const risky = helds.filter((h) => h.high)
    if (risky.length > 0) {
      return jsonError(
        c,
        'ONE_AT_A_TIME',
        `High-risk and unknown-risk fixes are decided one at a time, after reading the diff (${risky.length === 1 ? '1 fix' : `${risky.length} fixes`} in this batch: ${risky.slice(0, 3).map((h) => h.attempt.id.slice(0, 8)).join(', ')}).`,
        400,
      )
    }
    const needsProof = items.some((i) => i.outcome === 'fine')
    const proof = needsProof || wantsProof(body)
      ? await claimPersonProof(c, db, { purpose: 'hold_batch', items: items.map((i) => i.attemptId) })
      : null
    if (needsProof && !proof?.ok) return proofRequired(c, proof)
    const results: Array<Record<string, unknown>> = []
    for (let i = 0; i < items.length; i++) {
      const out = await decideOne(c, db, helds[i], items[i], userId, proof?.ok ? proof.proofId : null)
      if (out instanceof Response) {
        const err = ((await out.json().catch(() => null)) as { error?: { message?: string } } | null)?.error
        results.push({ attemptId: items[i].attemptId, ok: false, message: err?.message ?? 'Not recorded.' })
      } else {
        results.push({ ok: true, ...out })
      }
    }
    return c.json({ ok: true, data: { results, verified: !!proof?.ok } })
  })
}

const HELD_MESSAGE = 'The AI review did not hold this fix, so there is nothing to decide.'

/** Viewers never decide; "fine" is an owner's or admin's; an automated console never decides. */
function refuseCaller(c: Ctx, role: string | null, outcomes: readonly ('fine' | 'needs_fix')[], body: unknown): Response | null {
  if (role === 'viewer') return jsonError(c, 'FORBIDDEN', 'Viewers cannot decide a held fix.', 403)
  // An AI agent's own account never says a held fix is fine (owner's decision, 2026-12-10).
  if (outcomes.includes('fine') && isAgentAccount(c.get('userId') as string)) {
    return c.json({ ok: false, error: proofRefusalBody('agent_account', 'to decide held fixes') }, 403)
  }
  if (outcomes.includes('fine') && role !== 'owner' && role !== 'admin') {
    return jsonError(c, 'FORBIDDEN', 'Only an owner or admin can say a held fix is fine to ship.', 403)
  }
  // An agent driving the console never decides (release 9). Proof is checked separately (R4-2).
  if (consoleAutomationOf(consoleSignalsOf(body, c.req.header('User-Agent'))) !== null) {
    return jsonError(c, 'PERSON_ONLY', 'A person decides a held fix. This browser reports automation, so Mushi Mushi did not record it.', 403)
  }
  return null
}

/** The gate's answer without proof: 403 PERSON_PROOF_REQUIRED (or AGENT_ACCOUNT), with why (the console's dialog reads `reason`). */
function proofRequired(c: Ctx, proof: ProofOutcome | null): Response {
  return c.json({ ok: false, error: proofRefusalBody(proof && !proof.ok ? proof.code : null, 'to decide held fixes') }, 403)
}

interface HeldAttempt {
  attempt: { id: string; project_id: string; report_id: string; pr_number: number | null; pr_url: string | null; merged_via_pr_number: number | null; shipped_at: string | null; commit_sha: string | null }
  verdict: string
  /** High or unknown risk (hold-decisions-db.ts heldRiskOf, the list's own rule). */
  high: boolean
}

/** The attempt and its hold; null when missing, 'not_held' when the AI review did not hold it. */
async function readHeldAttempt(db: Db, projectId: string, attemptId: string): Promise<HeldAttempt | 'not_held' | 'read_failed' | null> {
  const { data: attempt, error } = await db
    .from('fix_attempts')
    .select('id, project_id, report_id, pr_number, pr_url, merged_via_pr_number, shipped_at, commit_sha, files_changed, expectation')
    .eq('id', attemptId)
    .eq('project_id', projectId)
    .maybeSingle()
  if (error) return 'read_failed'
  const at = attempt as (HeldAttempt['attempt'] & { files_changed?: unknown; expectation?: unknown }) | null
  if (!at) return null
  const files = Array.isArray(at.files_changed) ? at.files_changed.filter((f): f is string => typeof f === 'string') : []
  const high = heldRiskOf(files, at.expectation).isHigh
  delete at.files_changed
  delete at.expectation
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
  if (!isHeldVerdict(verdict)) return 'not_held'
  return { attempt: at, verdict, high }
}

/** Record one decision (audit first, ADR 0090), its timeline event, a reopen, and re-check the batches. */
async function decideOne(
  c: Ctx,
  db: Db,
  held: HeldAttempt,
  decision: { outcome: 'fine' | 'needs_fix'; note: string | null },
  userId: string,
  proofId: string | null,
): Promise<Record<string, unknown> | Response> {
  const at = held.attempt
  const verified = !!proofId
  const agent = isAgentAccount(userId)
  const refused = await requireAudit(c, db, {
    projectId: at.project_id,
    actorId: userId,
    action: 'fix.reviewed',
    resourceType: 'fix_attempt',
    resourceId: at.id,
    metadata: { hold_decision: decision.outcome, head_sha: at.commit_sha, shipped: !!at.shipped_at, batch_pr: at.merged_via_pr_number, verdict: held.verdict, evidence: agent ? 'agent_account' : proofId ? 'person_verified' : 'console_unverified', ...(proofId ? { proof_id: proofId } : {}) },
  })
  if (refused) return refused

  // r4 P0-1: how the person read it, decided BEFORE the write and stored with it (one statement):
  // a high-risk "fine" is a read only when its diff was opened on this head first; otherwise it is
  // acknowledged (read_via 'none'), never a read. Evidence that cannot be read counts as not read.
  let read = decision.outcome !== 'fine' || !held.high
  let readVia: HoldReadVia | null = null
  if (proofId && !agent && decision.outcome === 'fine') {
    readVia = 'not_required'
    if (held.high) {
      const ev = await readDiffReadEvidence(db, { projectId: at.project_id, attemptIds: [at.id], headSha: at.commit_sha }).catch(() => null)
      readVia = ev?.status === 'read' && ev.via ? ev.via : 'none'
      read = readVia !== 'none'
    }
  }
  const rec = await recordHoldDecision(db, { attemptId: at.id, outcome: decision.outcome, userId, note: decision.note, proofId: agent ? null : proofId, agent, readVia })
  if (!rec.ok) {
    await logAudit(db, at.project_id, userId, 'fix.reviewed', 'fix_attempt', at.id, { hold_decision: decision.outcome, outcome: 'failed' }).catch(() => {})
    return jsonError(c, 'NOT_RECORDED', 'Mushi Mushi could not record the decision. Try again.', 503)
  }


  const shipped = !!at.shipped_at
  const who = agent ? 'An agent account' : verified ? 'A person' : 'Someone in the console (not verified)'
  const label = shipped
    ? decision.outcome === 'fine'
      ? read ? `${who} read it after it shipped: fine` : `${who} said fine without opening the diff (not counted as read)`
      : `${who} read it after it shipped: needs a fix`
    : decision.outcome === 'fine' ? `${who} decided the AI review's hold: fine to ship` : `${who} said it needs a fix before it ships`
  await db.from('fix_events').insert({
    fix_attempt_id: at.id,
    project_id: at.project_id,
    kind: 'reviewed',
    status: decision.outcome === 'fine' ? 'ok' : 'fail',
    label,
    detail: decision.note,
    at: new Date().toISOString(),
    dedupe_key: `hold_decision:${at.id}:${at.commit_sha ?? 'none'}:${decision.outcome}:${verified ? 'v' : 'u'}${read ? '' : ':ack'}`,
    payload: { hold_decision: decision.outcome, head_sha: at.commit_sha, shipped, evidence: agent ? 'agent_account' : proofId ? 'person_verified' : 'console_unverified', read },
  }).then(() => undefined, () => undefined)

  let reopened = false
  if (decision.outcome === 'needs_fix') {
    const prRef = at.pr_number ? `#${at.pr_number}` : 'the fix'
    const where = at.merged_via_pr_number ? ` after it shipped in #${at.merged_via_pr_number}` : ''
    await postTeamNote(db, { projectId: at.project_id, reportId: at.report_id, body: `${who} read ${prRef}${where}: it needs a fix.\n\n${decision.note ?? ''}`.trim(), authorName: 'Team' }).catch(() => null)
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

  // R4-2: a verified "fine" that is a read of this head: the merge queue and trains may now merge it.
  if (proofId && decision.outcome === 'fine' && read) {
    const recorded = await recordVerifiedReads(db, { attemptIds: [at.id], proofId, userId, via: 'hold_fine' })
    if (recorded.length) await requeueAfterRead(db, recorded)
  }

  // The open batches that carry this fix: check them again so their Mushi check shows the decision.
  const rechecked: number[] = []
  const deps = { gh: liveGithub(), detailsUrl: liveDetailsUrl, now: new Date() }
  for (const pr of await batchChecksCarrying(db, at.project_id, at.id)) {
    const out = await checkPullNow(db, deps, { projectId: at.project_id, repo: pr.repo, prNumber: pr.prNumber }).catch(() => null)
    if (out?.ok) rechecked.push(pr.prNumber)
  }
  return { attemptId: at.id, outcome: decision.outcome, headSha: at.commit_sha, reopened, rechecked, verified, read }
}
