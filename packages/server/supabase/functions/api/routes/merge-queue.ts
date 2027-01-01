/**
 * FILE: packages/server/supabase/functions/api/routes/merge-queue.ts
 * PURPOSE: "Merge when ready" (ADR 0041), served by `api-ext` (deploy size
 *          limit; `api` forwards these paths).
 *
 *   POST   /v1/admin/merge-queue        { fixIds: string[] } queue fixes' PRs to merge when they can
 *   GET    /v1/admin/merge-queue        ?projectId= the queue (active rows, and merges of the last 24 h), and upkeep to take along (ADR 0161)
 *   DELETE /v1/admin/merge-queue/:id    take a PR out of the queue
 *   POST   /v1/admin/merge-queue/:id/restore  put it back (Undo), within 15 minutes of taking it out
 *   PUT    /v1/admin/projects/:id/release-settings  { mode: 'train' | 'each', intervalMinutes?, maxMembers?, autoDecide?, mergeWithoutCi?, reason? } (ADR 0044, 0055, 0083; reason required to turn autoDecide on)
 *
 * The worker is `merge-queue` (cron every 5 minutes, and right after a
 * queue). It merges only what the review gate lets a service caller merge:
 * an Opus "merge" verdict on the exact head, CI green (ADR 0030, 0035), and
 * some CI that ran at all unless the app turned on "Merge without CI" (ADR
 * 0083). Each row carries the proof state of its head (`proof`, show-only).
 */

import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { jwtAuth } from '../../_shared/auth.ts';
import { log } from '../../_shared/logger.ts';
import { errorForLog } from '../../_shared/log-error.ts';
import { logAudit } from '../../_shared/audit.ts';
import { runInBackground } from '../../_shared/background.ts';
import { parsePrRepoRef } from '../../_shared/fix-merge.ts';
import { dbError, enumerateAccessibleProjectIds, userCanAccessProject } from '../shared.ts';
import { denyViewerWrite } from '../viewer-gate.ts';
import { proofStateOf } from '../../_shared/fix-verify.ts';
import { settleClosedQueueRows } from '../../_shared/merge-queue-settle.ts';
import type { SettingChange } from '../../_shared/setting-guard.ts';
import { guardSettings, markSettings } from '../../_shared/setting-marks-db.ts';
import { autoDecideReason, latestAutoDecideChanges } from '../../_shared/auto-decide-change.ts';
import { resolveUserDisplays } from '../../_shared/user-display.ts';
import { consoleAutomationOf, consoleSignalsOf, isAgentAccount } from '../../_shared/fix-decisions.ts';
import { loosenRefusal } from '../../_shared/loosen-rule.ts';
import { OWNER_MERGES_MESSAGE, ownerMergesOnly } from '../../_shared/owner-merges.ts';
import { claimPersonProof, proofRefusalBody } from '../../_shared/person-proof-db.ts';
import { wantsProof } from '../../_shared/person-proof.ts';
import { recordVerifiedReads } from '../../_shared/verified-read.ts';
import { UPKEEP_MOVED_ON, UPKEEP_PERSON_ONLY } from '../../_shared/upkeep-link.ts';
import { isUpkeepFix, isUpkeepFixId, upkeepAmongFixes, wrongUpkeepCommits } from '../../_shared/upkeep-link-db.ts';
import { upkeepOffers } from '../../_shared/upkeep-offer.ts';

const qlog = log.child('merge-queue-routes');

type Ctx = Context<{ Variables: Variables }>;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_PER_REQUEST = 200;
const ROW_COLUMNS =
  'id, fix_attempt_id, project_id, repo, pr_number, state, detail, head_sha, queued_at, updated_at, merged_at, conflict_agents, train_id, claimed_until';
/** The detail a person's Remove writes; only such a row can be put back. */
const REMOVED_BY_PERSON = 'Taken out of the queue.';
/** How long after Remove a person can put the PR back with Undo. */
const RESTORE_WINDOW_MS = 15 * 60_000;

function runSoon(projectId: string): void {
  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
  if (!supabaseUrl || !serviceKey) return;
  runInBackground(
    fetch(`${supabaseUrl}/functions/v1/merge-queue`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${serviceKey}` },
      body: JSON.stringify({ projectId }),
    })
      .then(() => undefined)
      .catch((err) => qlog.warn('merge-queue trigger failed', { err: errorForLog(err) })),
    'merge-queue-run',
  );
}

const RELEASE_COLUMNS = 'project_id, release_mode, train_interval_minutes, train_max_members, auto_decide_enabled';

/**
 * Each app's release settings. Before migration 20261202160000 there is no
 * `merge_without_ci` column: read without it, so the panel keeps working.
 */
async function releaseSettings(db: ReturnType<typeof getServiceClient>, projectIds: string[]): Promise<{ data: unknown[] | null }> {
  // Newest column first: each read before its migration drops it and asks again.
  for (const cols of [`${RELEASE_COLUMNS}, merge_without_ci, ready_local_worker_drafts, owner_merges_only`, `${RELEASE_COLUMNS}, merge_without_ci, ready_local_worker_drafts`, `${RELEASE_COLUMNS}, merge_without_ci`, RELEASE_COLUMNS]) {
    const res = await db.from('project_settings').select(cols).in('project_id', projectIds);
    if (!res.error) return { data: res.data };
    const code = (res.error as { code?: string }).code;
    if (code !== '42703' && code !== 'PGRST204') return { data: null };
  }
  return { data: null };
}

/**
 * The proof state of each row's head (fix_merge_gates, ADR 0035), keyed
 * `fixAttemptId:headSha`. Show-only. A failed read shows "not run".
 */
async function rowProofs(
  db: ReturnType<typeof getServiceClient>,
  rows: Array<{ fix_attempt_id: string; head_sha: string | null }>,
): Promise<Map<string, ReturnType<typeof proofStateOf>>> {
  const out = new Map<string, ReturnType<typeof proofStateOf>>();
  const ids = [...new Set(rows.filter((r) => r.head_sha).map((r) => r.fix_attempt_id))];
  for (let i = 0; i < ids.length; i += 100) {
    const { data, error } = await db.from('fix_merge_gates').select('fix_attempt_id, head_sha, gates').in('fix_attempt_id', ids.slice(i, i + 100));
    if (error) return out;
    for (const g of (data ?? []) as Array<{ fix_attempt_id: string; head_sha: string; gates: unknown }>) {
      out.set(`${g.fix_attempt_id}:${g.head_sha}`, proofStateOf(g.gates));
    }
  }
  return out;
}

export function registerMergeQueueRoutes(app: Hono<{ Variables: Variables }>): void {
  app.post('/v1/admin/merge-queue', jwtAuth, async (c: Ctx) => {
    const userId = c.get('userId') as string;
    const body = (await c.req.json().catch(() => ({}))) as { fixIds?: unknown; personProof?: unknown; commits?: unknown };
    const fixIds = Array.isArray(body.fixIds) ? [...new Set(body.fixIds.filter((x): x is string => typeof x === 'string' && UUID_RE.test(x)))] : [];
    if (fixIds.length === 0 || fixIds.length > MAX_PER_REQUEST) {
      return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: `Send 1 to ${MAX_PER_REQUEST} fix ids.` } }, 400);
    }
    const db = getServiceClient();
    const { data: attempts, error } = await db
      .from('fix_attempts')
      .select('id, project_id, pr_url, pr_number, merged_at, pr_state, agent')
      .in('id', fixIds);
    if (error) return dbError(c, error);
    // Only a person sends upkeep on, and for the commit their page showed (ADR 0161).
    const { upkeep } = await upkeepAmongFixes(db, attempts ?? []);
    const commits = (body.commits && typeof body.commits === 'object' ? body.commits : {}) as Record<string, unknown>;

    const agent = isAgentAccount(userId);
    const wrongCommit = agent ? new Map<string, string>() : await wrongUpkeepCommits(db, [...upkeep], commits);
    const roles = new Map<string, string | null>();
    const rules = new Map<string, Awaited<ReturnType<typeof ownerMergesOnly>>>();
    const skipped: Array<{ fixId: string; reason: string }> = [];
    const rows: Array<Record<string, unknown>> = [];
    for (const id of fixIds) {
      const a = (attempts ?? []).find((x) => x.id === id) as
        | { id: string; project_id: string; pr_url: string | null; pr_number: number | null; merged_at: string | null; pr_state: string | null }
        | undefined;
      if (!a) {
        skipped.push({ fixId: id, reason: 'Fix not found.' });
        continue;
      }
      if (!roles.has(a.project_id)) {
        const access = await userCanAccessProject(db, userId, a.project_id);
        roles.set(a.project_id, access.allowed ? access.role ?? 'member' : null);
      }
      const role = roles.get(a.project_id);
      if (!role) {
        skipped.push({ fixId: id, reason: 'Not a member of this app.' });
        continue;
      }
      if (role === 'viewer') {
        skipped.push({ fixId: id, reason: 'Viewers cannot merge.' });
        continue;
      }
      if (a.merged_at || a.pr_state === 'merged') {
        skipped.push({ fixId: id, reason: 'Already merged.' });
        continue;
      }
      if (upkeep.has(a.id) && (agent || wrongCommit.has(a.id))) {
        skipped.push({ fixId: id, reason: agent ? UPKEEP_PERSON_ONLY : wrongCommit.get(a.id)! });
        continue;
      }
      const ref = parsePrRepoRef(a.pr_url);
      if (!ref || !a.pr_number) {
        skipped.push({ fixId: id, reason: 'No pull request.' });
        continue;
      }
      if (!rules.has(a.project_id)) rules.set(a.project_id, await ownerMergesOnly(db, a.project_id));
      if (rules.get(a.project_id) !== 'off') {
        skipped.push({ fixId: id, reason: OWNER_MERGES_MESSAGE });
        continue;
      }
      rows.push({
        fix_attempt_id: a.id,
        project_id: a.project_id,
        repo: `${ref.owner}/${ref.repo}`.toLowerCase(),
        pr_number: a.pr_number,
        state: 'queued',
        detail: null,
        queued_by: userId,
        queued_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
        cursor_agent_id: null,
        claimed_until: null,
      });
    }
    // R4-2: "Verify it's you" for the fixes the person queued (one check for the listed batch). With
    // it, each merge is that person's verified decision and a high-risk fix may merge on its own
    // (a verified read of its head); without it the queue still runs, unverified. An automated
    // console never proves anything.
    let queuedProof: string | null = null;
    // An AI agent's own account queues as an agent: no proof (its merges are recorded as an agent's).
    if (rows.length > 0 && wantsProof(body) && !isAgentAccount(userId) && consoleAutomationOf(consoleSignalsOf(body, c.req.header('User-Agent'))) === null) {
      const proof = await claimPersonProof(c, db, { purpose: 'queue_merge', items: rows.map((r) => r.fix_attempt_id as string) });
      if (!proof.ok) {
        return c.json({ ok: false, error: proofRefusalBody(proof.code, 'to queue these fixes') }, 403);
      }
      queuedProof = proof.proofId;
    }
    // Always written, so a row queued again never keeps the check of the time before.
    for (const r of rows) r.queued_proof_id = queuedProof;
    if (rows.length > 0) {
      // Re-queueing a row that was blocked or taken out starts it again; its
      // conflict-agent count stays (the cap is per PR). Upkeep goes in its own write, with the commit the person
      // saw: the queue may have seen another one since we read the row, and then it waits.
      const sentOn: Array<Record<string, unknown> & { head_sha: string }> = rows.filter((r) => upkeep.has(r.fix_attempt_id as string)).map((r) => ({ ...r, head_sha: commits[r.fix_attempt_id as string] as string }));
      for (const some of [rows.filter((r) => !upkeep.has(r.fix_attempt_id as string)), sentOn]) {
        if (some.length === 0) continue;
        const put = (list: Array<Record<string, unknown>>) => db.from('fix_merge_queue').upsert(list, { onConflict: 'fix_attempt_id' });
        let { error: upErr } = await put(some);
        // A database from before migration 20261216180000 has no place for a check, so it keeps none.
        if (upErr && !queuedProof && ['42703', 'PGRST204'].includes((upErr as { code?: string }).code ?? '')) {
          ({ error: upErr } = await put(some.map(({ queued_proof_id: _none, ...r }) => r)));
        }
        if (upErr) return dbError(c, upErr);
      }
      if (queuedProof) {
        await recordVerifiedReads(db, { attemptIds: rows.map((r) => r.fix_attempt_id as string), proofId: queuedProof, userId, via: 'queue', heads: Object.fromEntries(sentOn.map((r) => [r.fix_attempt_id as string, r.head_sha])) });
      }
      const projects = [...new Set(rows.map((r) => r.project_id as string))];
      for (const p of projects) {
        await logAudit(db, p, userId, 'settings.updated', 'fix_merge_queue', undefined, { queued: rows.filter((r) => r.project_id === p).length }).catch(() => {});
        runSoon(p);
      }
    }
    return c.json({ ok: true, data: { queued: rows.length, skipped, verified: !!queuedProof } });
  });

  app.get('/v1/admin/merge-queue', jwtAuth, async (c: Ctx) => {
    const userId = c.get('userId') as string;
    const db = getServiceClient();
    const requested = c.req.query('projectId');
    let projectIds: string[];
    if (requested) {
      if (!UUID_RE.test(requested)) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'projectId is not a uuid.' } }, 400);
      const access = await userCanAccessProject(db, userId, requested);
      if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
      projectIds = [requested];
    } else {
      projectIds = await enumerateAccessibleProjectIds(c, db, userId);
    }
    if (projectIds.length === 0) return c.json({ ok: true, data: { rows: [] } });
    const since = new Date(Date.now() - 24 * 3600_000).toISOString();
    const { data, error } = await db
      .from('fix_merge_queue')
      .select(ROW_COLUMNS)
      .in('project_id', projectIds)
      .or(`state.in.(queued,waiting,resolving,blocked),updated_at.gte.${since}`)
      .order('queued_at', { ascending: true })
      .limit(500);
    if (error) return dbError(c, error);
    // A PR closed or merged since it was queued leaves the queue now, so the
    // panel and its "next train leaves" line never count it (2026-12-04).
    type QueueRead = Record<string, unknown> & {
      id: string;
      fix_attempt_id: string;
      state: string;
      head_sha: string | null;
      train_id?: string | null;
      claimed_until?: string | null;
    };
    const read = (data ?? []) as QueueRead[];
    const settled = await settleClosedQueueRows(db, read).catch(() => new Map<string, never>());
    const current: QueueRead[] = read.map((r) => {
      const s = settled.get(r.id);
      return s ? { ...r, state: s.state, detail: s.detail, merged_at: s.merged_at } : r;
    });
    // Release trains (ADR 0044): the active ones and those of the last 24 h, and each app's cadence.
    const [{ data: trains }, { data: settings }] = await Promise.all([
      db
        .from('release_trains')
        .select('id, project_id, repo, pr_number, state, members, attempt, detail, created_at, updated_at, merged_at, merge_sha')
        .in('project_id', projectIds)
        .or(`state.in.(building,testing),updated_at.gte.${since}`)
        .order('created_at', { ascending: false })
        .limit(100),
      releaseSettings(db, projectIds),
    ]);
    // Who turned Decide for me on or off last, when, and why (shown on the panel).
    const { data: changeRows } = await db
      .from('audit_logs')
      .select('project_id, actor_email, actor_id, created_at, metadata')
      .in('project_id', projectIds)
      .eq('resource_type', 'release_settings')
      .not('metadata->>auto_decide_enabled', 'is', null)
      .order('created_at', { ascending: false })
      .limit(200);
    const changeList = (changeRows ?? []) as Array<{ project_id: string | null; actor_email: string | null; actor_id: string | null; created_at: string; metadata: unknown }>;
    // Name the person when the row logged only their id (a console change): one lookup per person.
    const changeNames = await resolveUserDisplays(
      db as unknown as Parameters<typeof resolveUserDisplays>[0],
      changeList.filter((r) => !r.actor_email).map((r) => r.actor_id),
    ).catch(() => new Map());
    const changes = latestAutoDecideChanges(changeList, changeNames);
    const [proofs, upkeep] = await Promise.all([rowProofs(db, current), upkeepOffers(db, projectIds)]);
    return c.json({
      ok: true,
      data: {
        rows: current.map((r) => ({
          ...r,
          proof: proofs.get(`${r.fix_attempt_id}:${r.head_sha ?? ''}`) ?? { state: 'not_run', label: 'Proof: not run' },
        })),
        trains: ((trains ?? []) as Array<Record<string, unknown>>).map((t) => ({ ...t, members: Array.isArray(t.members) ? (t.members as Array<{ prNumber: number }>).map((m) => m.prNumber) : [] })),
        release: ((settings ?? []) as Array<{ project_id: string; release_mode: string | null; train_interval_minutes: number | null; train_max_members: number | null; auto_decide_enabled?: boolean | null; merge_without_ci?: boolean | null; ready_local_worker_drafts?: boolean | null; owner_merges_only?: boolean | null }>).map((s) => ({
          projectId: s.project_id,
          mode: s.release_mode ?? 'train',
          intervalMinutes: s.train_interval_minutes ?? 360,
          maxMembers: s.train_max_members ?? 15,
          autoDecide: s.auto_decide_enabled === true,
          autoDecideChange: changes.get(s.project_id) ?? null,
          mergeWithoutCi: s.merge_without_ci === true,
          readyLocalDrafts: s.ready_local_worker_drafts === true,
          ownerMergesOnly: s.owner_merges_only === true,
        })),
        upkeep,
      },
    });
  });

  app.put('/v1/admin/projects/:id/release-settings', jwtAuth, async (c: Ctx) => {
    const userId = c.get('userId') as string;
    const projectId = c.req.param('id') ?? '';
    if (!UUID_RE.test(projectId)) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Not a project id.' } }, 400);
    const db = getServiceClient();
    const access = await userCanAccessProject(db, userId, projectId);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404);
    const denied = denyViewerWrite(c, access.role, 'change how fixes are released');
    if (denied) return denied;
    const body = (await c.req.json().catch(() => ({}))) as { mode?: unknown; intervalMinutes?: unknown; maxMembers?: unknown; autoDecide?: unknown; mergeWithoutCi?: unknown; readyLocalDrafts?: unknown; ownerMergesOnly?: unknown; reason?: unknown };
    let reason: string | null = null;
    const patch: Record<string, unknown> = {};
    if (body.mode !== undefined) {
      if (body.mode !== 'train' && body.mode !== 'each') return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'mode is train or each.' } }, 400);
      patch.release_mode = body.mode;
    }
    if (body.intervalMinutes !== undefined) {
      const n = Number(body.intervalMinutes);
      if (!Number.isInteger(n) || n < 15 || n > 10080) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'intervalMinutes is 15 to 10080.' } }, 400);
      patch.train_interval_minutes = n;
    }
    if (body.maxMembers !== undefined) {
      const n = Number(body.maxMembers);
      if (!Number.isInteger(n) || n < 1 || n > 50) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'maxMembers is 1 to 50.' } }, 400);
      patch.train_max_members = n;
    }
    if (body.autoDecide !== undefined) {
      if (typeof body.autoDecide !== 'boolean') return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'autoDecide is true or false.' } }, 400);
      // Decide for me (ADR 0055) merges and closes PRs without a person: owners and admins only.
      if (access.role !== 'owner' && access.role !== 'admin') {
        return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only an owner or admin can let Mushi Mushi decide for this app.' } }, 403);
      }
      // Why: required to turn it on (Mushi then merges without a person), optional to turn it off.
      const why = autoDecideReason(body.reason, body.autoDecide);
      if (!why.ok) return c.json({ ok: false, error: { code: 'REASON_REQUIRED', message: why.message } }, 400);
      reason = why.reason;
      patch.auto_decide_enabled = body.autoDecide;
    }
    if (body.mergeWithoutCi !== undefined) {
      if (typeof body.mergeWithoutCi !== 'boolean') return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'mergeWithoutCi is true or false.' } }, 400);
      // Merging what no CI tested (ADR 0083): owners and admins only.
      if (access.role !== 'owner' && access.role !== 'admin') {
        return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only an owner or admin can let Mushi Mushi merge without CI.' } }, 403);
      }
      patch.merge_without_ci = body.mergeWithoutCi;
    }
    if (body.readyLocalDrafts !== undefined) {
      if (typeof body.readyLocalDrafts !== 'boolean') return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'readyLocalDrafts is true or false.' } }, 400);
      // A ready PR is one Decide for me and the trains may merge: owners and admins only.
      if (access.role !== 'owner' && access.role !== 'admin') {
        return c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Only an owner or admin can let Mushi Mushi mark local worker drafts ready.' } }, 403);
      }
      patch.ready_local_worker_drafts = body.readyLocalDrafts;
    }
    if (body.ownerMergesOnly !== undefined) {
      if (typeof body.ownerMergesOnly !== 'boolean') return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'ownerMergesOnly is true or false.' } }, 400);
      // Turning it on only tightens: an owner or admin. Turning it off is the owner's (loosen-rule.ts).
      if (body.ownerMergesOnly ? access.role !== 'owner' && access.role !== 'admin' : true) {
        const refusal = body.ownerMergesOnly
          ? { code: 'FORBIDDEN', message: 'Only an owner or admin can say who merges in this app.' }
          : await loosenRefusal({ rule: 'owner_merges_only', projectId, userId, role: access.role });
        if (refusal) return c.json({ ok: false, error: refusal }, 403);
      }
      patch.owner_merges_only = body.ownerMergesOnly;
    }
    if (!Object.keys(patch).length) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Nothing to change.' } }, 400);
    // Two questions, each asked once. Who may loosen a rule: the role checks above, and loosen-rule.ts
    // for the owner's own rules. Whether it is really that person: turning on Decide for me, merging
    // without CI or marking local drafts ready, or turning off Only the owner merges, needs a fresh
    // authenticator check bound to exactly that change (ADR 0144), one check for the whole save.
    // Tightening never asks. This route runs in api-repo, so the check runs here, not over HTTP.
    const changes: SettingChange[] = [];
    const guarded = ([['auto_decide_enabled', 'decide_for_me'], ['merge_without_ci', 'merge_without_ci'], ['ready_local_worker_drafts', 'ready_local_drafts'], ['owner_merges_only', 'owner_merges_only']] as const).filter(([column]) => typeof patch[column] === 'boolean');
    if (guarded.length) {
      const { data: now, error: nowError } = await db.from('project_settings').select(guarded.map(([column]) => column).join(', ')).eq('project_id', projectId).maybeSingle();
      if (nowError) return dbError(c, nowError);
      const stored = (now ?? {}) as unknown as Record<string, boolean | null>;
      for (const [column, key] of guarded) changes.push({ key, from: stored[column] === true, to: patch[column] as boolean });
    }
    const guard = await guardSettings(c, db, { projectId, userId }, changes);
    if (guard instanceof Response) return guard;
    const { error } = await db.from('project_settings').update(patch).eq('project_id', projectId);
    if (error) return dbError(c, error);
    await markSettings(db, { projectId, userId }, changes, guard.proofId);
    await logAudit(db, projectId, userId, 'settings.updated', 'release_settings', undefined, reason ? { ...patch, reason } : patch).catch(() => {});
    return c.json({ ok: true, data: { projectId, ...patch } });
  });

  app.delete('/v1/admin/merge-queue/:id', jwtAuth, async (c: Ctx) => {
    const userId = c.get('userId') as string;
    const id = c.req.param('id') ?? '';
    if (!UUID_RE.test(id)) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Not a queue id.' } }, 400);
    const db = getServiceClient();
    const { data: row, error } = await db.from('fix_merge_queue').select('id, project_id, state, repo, pr_number, fix_attempt_id').eq('id', id).maybeSingle();
    if (error) return dbError(c, error);
    if (!row) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not in the queue.' } }, 404);
    const access = await userCanAccessProject(db, userId, row.project_id);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not in the queue.' } }, 404);
    const denied = denyViewerWrite(c, access.role, 'change the merge queue');
    if (denied) return denied;
    if (row.state === 'merged') return c.json({ ok: false, error: { code: 'ALREADY_MERGED', message: 'This pull request is already merged.' } }, 409);
    const fromState = row.state;
    const { error: upErr } = await db
      .from('fix_merge_queue')
      .update({ state: 'removed', detail: REMOVED_BY_PERSON, updated_at: new Date().toISOString(), claimed_until: null })
      .eq('id', id);
    if (upErr) return dbError(c, upErr);
    // Taking a PR out of the queue changes what Mushi merges on its own: audited like queueing it (2026-12-04).
    await logAudit(db, row.project_id, userId, 'settings.updated', 'fix_merge_queue', id, {
      removed: true,
      repo: row.repo ?? null,
      pr_number: row.pr_number ?? null,
      fix_attempt_id: row.fix_attempt_id ?? null,
      from_state: fromState,
    }).catch(() => {});
    return c.json({ ok: true, data: { id, state: 'removed', restoreWithinMinutes: RESTORE_WINDOW_MS / 60_000 } });
  });

  // Undo for Remove (2026-12-04): a PR a person took out goes back in the
  // queue, audited, within RESTORE_WINDOW_MS and only while it is still open.
  app.post('/v1/admin/merge-queue/:id/restore', jwtAuth, async (c: Ctx) => {
    const userId = c.get('userId') as string;
    const id = c.req.param('id') ?? '';
    if (!UUID_RE.test(id)) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'Not a queue id.' } }, 400);
    const db = getServiceClient();
    const { data: row, error } = await db
      .from('fix_merge_queue')
      .select('id, project_id, state, detail, updated_at, repo, pr_number, fix_attempt_id, head_sha')
      .eq('id', id)
      .maybeSingle();
    if (error) return dbError(c, error);
    if (!row) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not in the queue.' } }, 404);
    const access = await userCanAccessProject(db, userId, row.project_id);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Not in the queue.' } }, 404);
    const denied = denyViewerWrite(c, access.role, 'change the merge queue');
    if (denied) return denied;
    if (row.state !== 'removed' || row.detail !== REMOVED_BY_PERSON) {
      return c.json({ ok: false, error: { code: 'NOT_RESTORABLE', message: 'Only a pull request someone took out of the queue can be put back.' } }, 409);
    }
    if (isAgentAccount(userId) && (await isUpkeepFixId(db, row.fix_attempt_id))) {
      return c.json({ ok: false, error: { code: 'PERSON_ONLY', message: UPKEEP_PERSON_ONLY } }, 403);
    }
    const removedAt = Date.parse(row.updated_at ?? '');
    if (!Number.isFinite(removedAt) || Date.now() - removedAt > RESTORE_WINDOW_MS) {
      return c.json({ ok: false, error: { code: 'RESTORE_EXPIRED', message: `Undo works for ${RESTORE_WINDOW_MS / 60_000} minutes. Queue the fix again from its row.` } }, 409);
    }
    const { data: attempt, error: aErr } = await db.from('fix_attempts').select('pr_state, merged_at, agent').eq('id', row.fix_attempt_id).maybeSingle();
    if (aErr) return dbError(c, aErr);
    if (attempt?.merged_at || attempt?.pr_state === 'merged') {
      return c.json({ ok: false, error: { code: 'ALREADY_MERGED', message: 'This pull request is already merged.' } }, 409);
    }
    if (attempt?.pr_state === 'closed') {
      return c.json({ ok: false, error: { code: 'PR_CLOSED', message: 'This pull request is closed. Reopen it on GitHub, then queue the fix again.' } }, 409);
    }
    // Undo gives back what was there, so it is no press (upkeep-link.ts); the page still has to know the row's commit.
    const { commit } = (await c.req.json().catch(() => ({}))) as { commit?: unknown };
    if ((commit ?? null) !== (row.head_sha ?? null) && (await isUpkeepFix(db, { id: row.fix_attempt_id, agent: attempt?.agent ?? null }))) {
      return c.json({ ok: false, error: { code: 'NEW_COMMIT', message: UPKEEP_MOVED_ON } }, 409);
    }
    // Compare-and-set: a second Undo, or a re-queue in between, changes nothing.
    const { data: back, error: upErr } = await db
      .from('fix_merge_queue')
      .update({ state: 'queued', detail: 'Put back in the queue.', updated_at: new Date().toISOString(), claimed_until: null })
      .eq('id', id)
      .eq('state', 'removed')
      .select('id');
    if (upErr) return dbError(c, upErr);
    if (!back || (back as unknown[]).length === 0) {
      return c.json({ ok: false, error: { code: 'NOT_RESTORABLE', message: 'Only a pull request someone took out of the queue can be put back.' } }, 409);
    }
    await logAudit(db, row.project_id, userId, 'settings.updated', 'fix_merge_queue', id, {
      restored: true,
      repo: row.repo ?? null,
      pr_number: row.pr_number ?? null,
      fix_attempt_id: row.fix_attempt_id ?? null,
    }).catch(() => {});
    runSoon(row.project_id);
    return c.json({ ok: true, data: { id, state: 'queued' } });
  });
}
