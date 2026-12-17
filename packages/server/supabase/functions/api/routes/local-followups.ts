/**
 * FILE: packages/server/supabase/functions/api/routes/local-followups.ts
 * PURPOSE: Review follow-ups for pull requests a local agent opened through
 *          `mushi work` (ADR 0032 amendment 2026-10-24), served by `api-ext`
 *          (deploy size limit; `api` forwards these paths).
 *
 *   GET  /v1/admin/projects/:id/local-followups   local fixes whose latest AI review says "fix first" on their head
 *   POST /v1/admin/fixes/:id/local-followup       claim one round: live checks, then the screened prompt
 *   POST /v1/admin/fixes/:id/local-followup/done  { headBefore, headAfter?, note? } record the outcome; a push re-queues the review
 *
 * A round is either the Opus "fix first" findings, or a CI repair (a "merge"
 * review whose head fails CI on the code) that a person handed to the local
 * lanes from the console (/pipeline, while cloud follow-ups cannot run).
 *
 * The rules are the cloud follow-up's (_shared/local-followup.ts): the PR's
 * live head is the reviewed one, at most 2 rounds per PR, once per head, no
 * forks, and only findings that pass screenFindings reach the agent. A round
 * is claimed with a deduped fix_events row, so two CLIs cannot both run it.
 *
 * A local worker's key (worker:run, `mushi work --daemon`, ADR 0048) reaches
 * these three routes as an mcp:write CLI key does.
 */

import { activeAskRefusal } from '../../_shared/person-changes-db.ts';
import type { Context, Hono } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { adminOrApiKey } from '../../_shared/auth.ts';
import { log } from '../../_shared/logger.ts';
import { sanitizeForLLM } from '../../_shared/sanitize.ts';
import { readFixCiInfra } from '../../_shared/ci-infra.ts';
import { loadFixReviewRow, enqueueFixReview } from '../../_shared/fix-review-db.ts';
import { parsePullRequestUrl } from '../../_shared/pr-substance.ts';
import {
  fetchPullRequestDetails,
  fetchPullRequestFiles,
  installationIdForAttempt,
  resolveProjectGithubToken,
} from '../../_shared/github.ts';
import {
  buildCiRepairPrompt,
  buildFollowupPrompt,
  ciHeadState,
  CI_REPAIR_MAX_CHECKS,
  CI_REPAIR_MAX_EXCERPTS,
  extractCiLogExcerpt,
  screenFindings,
  type CiHeadState,
  type CiRepairCheck,
  type FollowupFinding,
} from '../../_shared/review-followup.ts';
import { ciJobsForHeads } from '../../_shared/review-followup-db.ts';
import { ciGithub, fetchJobLogTail } from '../../_shared/ci-jobs.ts';
import {
  CLOUD_FIX_AGENTS,
  LOCAL_FIX_AGENT,
  localFollowupAllowedFor,
  localFollowupDedupe,
  localFollowupGate,
  localFollowupSkipDedupe,
} from '../../_shared/local-followup.ts';
import { dbError, callerCanAccessProject, parseUuidParam } from '../shared.ts';
import { codeWorkRefusal, hostFollowupRefusal, hostRunsUnsandboxed, isHostIdHash, isSecurityWork, unsandboxedRefusal, workerFollowupRefusal, type CodeWorkRefusal } from '../../_shared/work-lanes.ts';
import { isWorkerOnlyKey } from '../../_shared/work-claims.ts';
import { safetyCheck } from '../../_shared/safety-stops.ts';

const llog = log.child('local-followups');

type Ctx = Context<{ Variables: Variables }>;

/** The machine (and lane) a worker names on a follow-up call: its daemon identity (CLI release 5). */
type FollowupCaller = { hostId?: unknown; laneId?: unknown };

const NOT_A_LIVE_MACHINE: CodeWorkRefusal = {
  kind: 'sandbox_required',
  reason: 'This machine is not a live worker of this key (revoked, or not seen yet), so it runs no review follow-ups. Set it up again with mushi worker install.',
};

/**
 * Whether the calling worker may run a review follow-up (a coding agent on the repo) for this
 * app, by the one rule for code work (codeWorkRefusal). 2026-12-05: a "Captures only" lane on a
 * machine without the sandbox started one.
 *   - The call names its machine (hostId, and laneId when it has one; CLI release 5): that
 *     machine must be a live one of this key, and its lane for the app is judged
 *     (hostFollowupRefusal). Other machines of the key do not matter.
 *   - It names none (an older CLI): the key may when any of its live machines may
 *     (workerFollowupRefusal), not only when all of them may.
 * A worker-only key with no live machine (revoked, or never reported) has no sandbox on record:
 * refused. A person, or an MCP key that names no machine, is not refused.
 */
async function followupRefusal(c: Ctx, db: ReturnType<typeof getServiceClient>, projectId: string, caller: FollowupCaller = {}): Promise<CodeWorkRefusal | null | { error: string }> {
  const keyId = c.get('apiKeyId') as string | undefined;
  if (!keyId) return null;
  const named = isHostIdHash(caller.hostId) ? caller.hostId : null;
  let hostQuery = db.from('work_hosts').select('id, hostname, status, unsandboxed_decision').eq('api_key_id', keyId).is('revoked_at', null);
  if (named) hostQuery = hostQuery.eq('host_id', named);
  const hosts = await hostQuery;
  if (hosts.error) return { error: hosts.error.message };
  const rows = (hosts.data ?? []) as Array<{ id: string; hostname: string | null; status: unknown; unsandboxed_decision?: string | null }>;
  if (named && rows.length === 0) return NOT_A_LIVE_MACHINE;
  if (rows.length === 0) return isWorkerOnlyKey(c) ? codeWorkRefusal({}, null) : null;
  const lanes = await db.from('work_lanes').select('id, host_id, min_severity').in('host_id', rows.map((h) => h.id)).eq('project_id', projectId);
  if (lanes.error) return { error: lanes.error.message };
  const laneRows = (lanes.data ?? []) as Array<{ id: string; host_id: string; min_severity: string | null }>;
  const withLanes = rows.map((h) => ({ ...h, lanes: laneRows.filter((l) => l.host_id === h.id) }));
  if (!named) return workerFollowupRefusal(withLanes);
  const one = withLanes[0]!;
  const laneId = typeof caller.laneId === 'string' && UUID_RE.test(caller.laneId) ? caller.laneId : null;
  return hostFollowupRefusal(laneId ? { ...one, lanes: one.lanes.filter((l) => l.id === laneId) } : one);
}

/**
 * C2: whether the calling worker runs its agents without the sandbox, and its
 * name. The machine it names, or, when it names none (an older CLI), any live
 * machine of its key: a follow-up on a security report runs only on a
 * sandboxed machine. A person or an MCP key with no machine is not a worker.
 */
async function callerUnsandboxed(c: Ctx, db: ReturnType<typeof getServiceClient>, caller: FollowupCaller = {}): Promise<{ hostname: string | null } | null | { error: string }> {
  const keyId = c.get('apiKeyId') as string | undefined;
  if (!keyId) return null;
  const named = isHostIdHash(caller.hostId) ? caller.hostId : null;
  let q = db.from('work_hosts').select('hostname, status').eq('api_key_id', keyId).is('revoked_at', null);
  if (named) q = q.eq('host_id', named);
  const { data, error } = await q;
  if (error) return { error: error.message };
  const off = ((data ?? []) as Array<{ hostname: string | null; status: unknown }>).find((h) => hostRunsUnsandboxed(h.status));
  return off ? { hostname: off.hostname } : null;
}

/** The ids among `reportIds` that are security reports (isSecurityWork). */
async function securityReports(db: ReturnType<typeof getServiceClient>, reportIds: readonly string[]): Promise<Set<string> | { error: string }> {
  const ids = [...new Set(reportIds)];
  if (ids.length === 0) return new Set();
  const { data, error } = await db.from('reports').select('id, source, category, custom_metadata').in('id', ids);
  if (error) return { error: error.message };
  return new Set(((data ?? []) as Array<{ id: string; source: string | null; category: string | null; custom_metadata: unknown }>).filter(isSecurityWork).map((r) => r.id));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHA_RE = /^[0-9a-f]{40}$/i;
const ATTEMPT_COLUMNS = 'id, project_id, report_id, agent, pr_url, pr_number, pr_state, merged_at, repo_id, commit_sha, ci_infra';
/** Local PRs older than this are not offered for a follow-up. */
const LIST_WINDOW_DAYS = 30;
/** Newest local / cloud-agent PRs the list considers. */
const LIST_ATTEMPTS_MAX = 100;

interface AttemptRow {
  id: string;
  project_id: string;
  report_id: string | null;
  agent: string | null;
  pr_url: string | null;
  pr_number: number | null;
  pr_state: string | null;
  merged_at: string | null;
  repo_id: string | null;
  commit_sha: string | null;
  ci_infra: unknown;
}

function asFindings(raw: unknown): FollowupFinding[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((f): f is Record<string, unknown> => !!f && typeof f === 'object')
    .map((f) => ({
      severity: String(f.severity ?? 'minor'),
      file: String(f.file ?? '(general)'),
      line: typeof f.line === 'number' ? f.line : null,
      issue: String(f.issue ?? ''),
      suggested_fix: String(f.suggested_fix ?? ''),
    }))
    .filter((f) => f.issue.trim() !== '');
}

/**
 * Heads a follow-up round already ran for, per fix: local rounds (claimed
 * events) and cloud rounds whose agent started, so one PR gets at most
 * FOLLOWUP_MAX_PER_PR rounds whichever worker ran them.
 *
 * Also read by the console hand-off (pipeline.ts), so both count rounds the same way.
 */
export async function roundHeadsFor(db: ReturnType<typeof getServiceClient>, fixIds: string[]): Promise<Map<string, string[]> | { error: string }> {
  if (fixIds.length === 0) return new Map();
  const [local, cloud] = await Promise.all([
    db.from('fix_events').select('fix_attempt_id, dedupe_key').in('fix_attempt_id', fixIds).eq('kind', 'followup').like('dedupe_key', 'local-followup:%'),
    db.from('fix_review_followups').select('fix_attempt_id, head_sha_before').in('fix_attempt_id', fixIds).not('cursor_agent_id', 'is', null),
  ]);
  if (local.error) return { error: local.error.message };
  if (cloud.error) return { error: cloud.error.message };
  return headsFrom((local.data ?? []) as EventRow[], (cloud.data ?? []) as CloudRoundRow[]);
}

type EventRow = { fix_attempt_id: string; dedupe_key: string; kind?: string | null };
type CloudRoundRow = { fix_attempt_id: string; head_sha_before: string | null };
type ReviewRow = { fix_attempt_id: string; status: string; verdict: string | null; head_sha: string | null; findings: unknown };

/** roundHeadsFor's answer from its rows: local claimed rounds, then cloud rounds whose agent started. */
function headsFrom(local: readonly EventRow[], cloud: readonly CloudRoundRow[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  const add = (fixId: string, head: string | null | undefined) => {
    if (!head) return;
    const heads = out.get(fixId) ?? [];
    if (!heads.includes(head)) out.set(fixId, [...heads, head]);
  };
  for (const row of local) add(row.fix_attempt_id, row.dedupe_key.split(':')[2]);
  for (const row of cloud) add(row.fix_attempt_id, row.head_sha_before);
  return out;
}

/** `fix:head` keys of skip / CI-repair-request events (dedupe_key `<prefix>:<fix>:<head>`). */
const fixHeadKeys = (rows: readonly EventRow[]) => new Set(rows.map((e) => `${e.fix_attempt_id}:${e.dedupe_key.split(':')[2] ?? ''}`));

/** What the follow-up list reads once it knows which attempts are open. */
interface ListRows {
  reviews: ReviewRow[];
  localRounds: EventRow[];
  cloudRounds: CloudRoundRow[];
  skips: EventRow[];
  requests: EventRow[];
}

/**
 * Every row the follow-up list reads, in one `local_followup_inputs` call
 * (migration 20261130150000) instead of ~6 PostgREST calls (3,408 for 561
 * lists in 12 h, 2026-11-29/30). Null when the function is missing or
 * failed: the caller then reads table by table, so the answer never changes.
 */
async function listInputsInOneCall(
  db: ReturnType<typeof getServiceClient>,
  projectId: string,
  since: string,
): Promise<(ListRows & { attempts: AttemptRow[] }) | null> {
  if (typeof db.rpc !== 'function') return null;
  const { data, error } = await db.rpc('local_followup_inputs', {
    p_project_id: projectId,
    p_agents: [LOCAL_FIX_AGENT, ...CLOUD_FIX_AGENTS],
    p_since: since,
    p_limit: LIST_ATTEMPTS_MAX,
  });
  if (error || !data || typeof data !== 'object' || !Array.isArray((data as { attempts?: unknown }).attempts)) {
    if (error) llog.warn('local_followup_inputs failed; reading table by table', { projectId, code: error.code, err: error.message });
    return null;
  }
  const d = data as { attempts: AttemptRow[]; reviews?: ReviewRow[]; events?: EventRow[]; cloud_rounds?: CloudRoundRow[] };
  const events = d.events ?? [];
  return {
    attempts: d.attempts,
    reviews: d.reviews ?? [],
    // The same filters as the table reads in listRowsByTable.
    localRounds: events.filter((e) => e.kind === 'followup' && e.dedupe_key.startsWith('local-followup:')),
    cloudRounds: d.cloud_rounds ?? [],
    skips: events.filter((e) => e.dedupe_key.startsWith('local-followup-skip:')),
    requests: events.filter((e) => e.dedupe_key.startsWith('local-ci-repair-request:')),
  };
}

/** The same rows as listInputsInOneCall, table by table (the path before that function existed). */
async function listRowsByTable(db: ReturnType<typeof getServiceClient>, ids: string[]): Promise<ListRows | { error: { message: string; code?: string } }> {
  const [reviews, local, cloud, skips, requests] = await Promise.all([
    db.from('fix_reviews').select('fix_attempt_id, status, verdict, head_sha, findings, needs_human_decision').in('fix_attempt_id', ids),
    db.from('fix_events').select('fix_attempt_id, dedupe_key').in('fix_attempt_id', ids).eq('kind', 'followup').like('dedupe_key', 'local-followup:%'),
    db.from('fix_review_followups').select('fix_attempt_id, head_sha_before').in('fix_attempt_id', ids).not('cursor_agent_id', 'is', null),
    db.from('fix_events').select('fix_attempt_id, dedupe_key').in('fix_attempt_id', ids).like('dedupe_key', 'local-followup-skip:%'),
    db.from('fix_events').select('fix_attempt_id, dedupe_key').in('fix_attempt_id', ids).like('dedupe_key', 'local-ci-repair-request:%'),
  ]);
  for (const r of [reviews, local, cloud, skips, requests]) if (r.error) return { error: r.error };
  return {
    reviews: (reviews.data ?? []) as ReviewRow[],
    localRounds: (local.data ?? []) as EventRow[],
    cloudRounds: (cloud.data ?? []) as CloudRoundRow[],
    skips: (skips.data ?? []) as EventRow[],
    requests: (requests.data ?? []) as EventRow[],
  };
}

/** Heads a person handed a CI repair to the local lanes at, per fix (localCiRepairRequestDedupe). */
async function ciRepairRequests(db: ReturnType<typeof getServiceClient>, fixIds: string[]): Promise<Set<string> | { error: string }> {
  const out = new Set<string>();
  if (fixIds.length === 0) return out;
  const { data, error } = await db.from('fix_events').select('fix_attempt_id, dedupe_key').in('fix_attempt_id', fixIds).like('dedupe_key', 'local-ci-repair-request:%');
  if (error) return { error: error.message };
  for (const row of (data ?? []) as Array<{ fix_attempt_id: string; dedupe_key: string }>) out.add(`${row.fix_attempt_id}:${row.dedupe_key.split(':')[2] ?? ''}`);
  return out;
}

/** CI on these heads (ci_jobs, latest attempt per job); a read error is unknown (null), never red. */
async function ciStates(db: ReturnType<typeof getServiceClient>, projectId: string, heads: string[]): Promise<Map<string, CiHeadState> | null> {
  try {
    const jobs = await ciJobsForHeads(db, [projectId], heads);
    return new Map(heads.map((h) => [h, ciHeadState(jobs.get(h) ?? [])]));
  } catch (err) {
    llog.warn('ci jobs read failed', { projectId, err: err instanceof Error ? err.message : String(err) });
    return null;
  }
}

/** Whether the project's team runs cloud review follow-ups (then cloud-agent PRs are theirs, not a local agent's). */
async function cloudFollowupsOn(db: ReturnType<typeof getServiceClient>, projectId: string): Promise<boolean | { error: string }> {
  const { data, error } = await db.from('projects').select('organizations!projects_organization_id_fkey(review_followup_enabled)').eq('id', projectId).maybeSingle();
  if (error) return { error: error.message };
  const org = (data as { organizations?: { review_followup_enabled?: boolean | null } | null } | null)?.organizations;
  return org?.review_followup_enabled === true;
}

/** The fix, if the caller may change it (members; viewers only read). */
async function writableFix(c: Ctx, db: ReturnType<typeof getServiceClient>): Promise<{ attempt: AttemptRow } | { response: Response }> {
  const fixId = c.req.param('id') ?? '';
  if (!UUID_RE.test(fixId)) return { response: c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'The fix id is not a uuid.' } }, 400) };
  const { data, error } = await db.from('fix_attempts').select(ATTEMPT_COLUMNS).eq('id', fixId).maybeSingle();
  if (error) return { response: dbError(c, error) };
  const attempt = data as AttemptRow | null;
  if (!attempt) return { response: c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Fix not found.' } }, 404) };
  const access = await callerCanAccessProject(c, db, c.get('userId') as string, attempt.project_id);
  if (!access.allowed) return { response: c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Fix not found.' } }, 404) };
  if (access.role === 'viewer') {
    return { response: c.json({ ok: false, error: { code: 'FORBIDDEN', message: 'Viewers cannot run follow-ups. Ask an app admin for member access.' } }, 403) };
  }
  return { attempt };
}

export function registerLocalFollowupRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/local-followups', adminOrApiKey({ scope: ['mcp:read', 'worker:run'] }), async (c: Ctx) => {
    const parsed = parseUuidParam(c);
    if (!parsed.ok) return parsed.error;
    const projectId = parsed.value;
    const db = getServiceClient();
    const access = await callerCanAccessProject(c, db, c.get('userId') as string, projectId);
    if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found.' } }, 404);
    // A worker that may run no code for this app is offered no follow-up (it would run an agent).
    const noCode = await followupRefusal(c, db, projectId, { hostId: c.req.query('hostId'), laneId: c.req.query('laneId') });
    if (noCode && 'error' in noCode) return c.json({ ok: false, error: { code: 'DB_ERROR', message: noCode.error } }, 500);
    if (noCode) return c.json({ ok: true, data: { fixes: [] } });

    const since = new Date(Date.now() - LIST_WINDOW_DAYS * 86_400_000).toISOString();
    // One call for every row this list reads (local_followup_inputs); the
    // table-by-table reads are the fallback while it is missing.
    const inOneCall = await listInputsInOneCall(db, projectId, since);
    let attempts: AttemptRow[];
    if (inOneCall) {
      attempts = inOneCall.attempts;
    } else {
      const { data, error } = await db
        .from('fix_attempts')
        .select(ATTEMPT_COLUMNS)
        .eq('project_id', projectId)
        .in('agent', [LOCAL_FIX_AGENT, ...CLOUD_FIX_AGENTS])
        .not('pr_url', 'is', null)
        .is('merged_at', null)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(LIST_ATTEMPTS_MAX);
      if (error) return dbError(c, error);
      attempts = (data ?? []) as AttemptRow[];
    }
    let live = attempts.filter((a) => a.pr_state !== 'merged' && a.pr_state !== 'closed');
    // C2: a machine running its agents without the sandbox is offered no follow-up on a security report.
    const unsandboxed = await callerUnsandboxed(c, db, { hostId: c.req.query('hostId') });
    if (unsandboxed && 'error' in unsandboxed) return c.json({ ok: false, error: { code: 'DB_ERROR', message: unsandboxed.error } }, 500);
    if (unsandboxed) {
      const security = await securityReports(db, live.map((a) => a.report_id).filter((id): id is string => !!id));
      if ('error' in security) return c.json({ ok: false, error: { code: 'DB_ERROR', message: security.error } }, 500);
      live = live.filter((a) => !a.report_id || !security.has(a.report_id));
    }
    // The org's cloud follow-up switch only decides cloud-agent PRs, so it is
    // read only when one is open. `mushi work --daemon` lists this every
    // 15 min per lane (~1.1k a day); on 2026-11-30 no lane's app had an open
    // cloud-agent PR, so every list paid a projects read for nothing.
    const cloudOn = live.some((a) => a.agent !== LOCAL_FIX_AGENT) ? await cloudFollowupsOn(db, projectId) : false;
    if (typeof cloudOn !== 'boolean') return c.json({ ok: false, error: { code: 'DB_ERROR', message: cloudOn.error } }, 500);
    const open = live.filter((a) => localFollowupAllowedFor(a.agent, cloudOn));
    if (open.length === 0) return c.json({ ok: true, data: { fixes: [] } });

    const rows = inOneCall ?? (await listRowsByTable(db, open.map((a) => a.id)));
    if ('error' in rows) return dbError(c, rows.error);
    const heads = headsFrom(rows.localRounds, rows.cloudRounds);
    // Heads whose findings the safety screen dropped entirely: no round can run there.
    const skipped = fixHeadKeys(rows.skips);
    const requests = fixHeadKeys(rows.requests);
    const byFix = new Map(rows.reviews.map((r) => [r.fix_attempt_id, r]));

    // CI repairs a person handed to the local lanes: only while CI still fails on the code at that head.
    const repairHeads = open
      .map((a) => byFix.get(a.id))
      .filter((r) => !!r && r.status === 'completed' && r.verdict === 'merge' && !!r.head_sha && requests.has(`${r.fix_attempt_id}:${r.head_sha}`))
      .map((r) => r!.head_sha as string);
    const ci = repairHeads.length ? await ciStates(db, projectId, repairHeads) : new Map<string, CiHeadState>();

    const fixes = [];
    for (const a of open) {
      const r = byFix.get(a.id);
      if (r && r.status === 'completed' && r.verdict === 'merge' && r.head_sha && requests.has(`${a.id}:${r.head_sha}`)) {
        const state = ci?.get(r.head_sha);
        const done = heads.get(a.id) ?? [];
        if (state?.state === 'code_failure' && (!a.commit_sha || a.commit_sha === r.head_sha) && !done.includes(r.head_sha) && done.length < 2) {
          fixes.push({ fixId: a.id, reportId: a.report_id, prUrl: a.pr_url, prNumber: a.pr_number, headSha: r.head_sha, kind: 'ci_repair', findings: state.failing.length, round: done.length + 1 });
        }
        continue;
      }
      if (!r || r.status !== 'completed' || r.verdict !== 'fix_first' || !r.head_sha) continue;
      // commit_sha follows pushes (pull_request.synchronize); the claim re-reads the head live.
      if (a.commit_sha && a.commit_sha !== r.head_sha) continue;
      const done = heads.get(a.id) ?? [];
      if (done.includes(r.head_sha) || done.length >= 2) continue;
      // A "fix first" with no findings gives the agent nothing to do; the claim refuses it (NO_FINDINGS).
      const findings = asFindings(r.findings).length;
      if (findings === 0 || skipped.has(`${a.id}:${r.head_sha}`)) continue;
      fixes.push({
        fixId: a.id,
        reportId: a.report_id,
        prUrl: a.pr_url,
        prNumber: a.pr_number,
        headSha: r.head_sha,
        kind: 'findings',
        findings,
        round: done.length + 1,
      });
    }
    // A pull request a person asked for changes to is still listed (this list is one call, polled by every
    // lane); its claim is refused while an agent makes them (MB-007).
    return c.json({ ok: true, data: { fixes } });
  });

  app.post('/v1/admin/fixes/:id/local-followup', adminOrApiKey({ scope: ['mcp:write', 'worker:run'] }), async (c: Ctx) => {
    const db = getServiceClient();
    const found = await writableFix(c, db);
    if ('response' in found) return found.response;
    const { attempt } = found;
    const caller = ((await c.req.json().catch(() => null)) ?? {}) as FollowupCaller;
    const noCode = await followupRefusal(c, db, attempt.project_id, typeof caller === 'object' ? caller : {});
    if (noCode && 'error' in noCode) return c.json({ ok: false, error: { code: 'DB_ERROR', message: noCode.error } }, 500);
    // The claim's order: "Captures only" first, then (a safety stop, then) no sandbox.
    if (noCode?.kind === 'captures_only') return c.json({ ok: false, error: { code: 'LANE_MODE', message: noCode.reason } }, 409);
    // "Pause: Coding agents" and the app's safety stops (ADR 0092): a round
    // pushes to the PR branch, as a fix does. No fix_events row is written, so
    // the same round runs once the pause is lifted.
    const safety = await safetyCheck(db, attempt.project_id, 'fix', { log: llog });
    if (!safety.allowed) return c.json({ ok: false, error: { code: safety.code, message: safety.reason } }, 409);
    if (noCode) return c.json({ ok: false, error: { code: 'SANDBOX_REQUIRED', message: noCode.reason } }, 409);
    // C2: a follow-up on a security report runs only on a sandboxed machine.
    if (attempt.report_id) {
      const unsandboxed = await callerUnsandboxed(c, db, typeof caller === 'object' ? caller : {});
      if (unsandboxed && 'error' in unsandboxed) return c.json({ ok: false, error: { code: 'DB_ERROR', message: unsandboxed.error } }, 500);
      if (unsandboxed) {
        const security = await securityReports(db, [attempt.report_id]);
        if ('error' in security) return c.json({ ok: false, error: { code: 'DB_ERROR', message: security.error } }, 500);
        if (security.has(attempt.report_id)) {
          return c.json({ ok: false, error: { code: 'SANDBOX_REQUIRED', message: unsandboxedRefusal(unsandboxed.hostname, 'security') } }, 409);
        }
      }
    }

    const asked = await activeAskRefusal(db, [attempt.id], null);
    if (asked) return c.json({ ok: false, error: { code: asked.code, message: 'A person asked for changes to this pull request, and an agent is making them (or Mushi Mushi could not check). Try again once they are in.' } }, 409);

    const review = await loadFixReviewRow(db, attempt.id);
    if (review.error) return c.json({ ok: false, error: { code: 'REVIEW_UNAVAILABLE', message: 'Could not read the review. Try again in a minute.' } }, 503);
    const heads = await roundHeadsFor(db, [attempt.id]);
    if ('error' in heads) return c.json({ ok: false, error: { code: 'DB_ERROR', message: heads.error } }, 500);

    const ref = attempt.pr_url ? parsePullRequestUrl(attempt.pr_url) : null;
    let token: string | null = null;
    let livePr: Parameters<typeof localFollowupGate>[0]['livePr'] = null;
    if (ref) {
      try {
        token = await resolveProjectGithubToken(db, attempt.project_id, await installationIdForAttempt(db, attempt));
        const pr = token ? await fetchPullRequestDetails(token, { owner: ref.owner, repo: ref.repo }, ref.number) : null;
        if (pr) {
          livePr = {
            open: pr.state === 'open' && !pr.merged,
            headSha: pr.headSha ?? null,
            headRef: pr.headRef ?? null,
            headRepoId: pr.headRepoId ?? null,
            baseRepoId: pr.baseRepoId ?? null,
          };
        }
      } catch (err) {
        llog.warn('PR read failed', { fixId: attempt.id, err: err instanceof Error ? err.message : String(err) });
      }
    }

    const cloudOn = await cloudFollowupsOn(db, attempt.project_id);
    if (typeof cloudOn !== 'boolean') return c.json({ ok: false, error: { code: 'DB_ERROR', message: cloudOn.error } }, 500);
    // A CI repair handed over from the console, at the live head: CI there must still fail on the code.
    const liveHead = livePr?.headSha ?? null;
    let ciRepairRequested = false;
    let ciState: CiHeadState | null = null;
    if (liveHead && review.row?.verdict === 'merge') {
      const requests = await ciRepairRequests(db, [attempt.id]);
      if ('error' in requests) return c.json({ ok: false, error: { code: 'DB_ERROR', message: requests.error } }, 500);
      ciRepairRequested = requests.has(`${attempt.id}:${liveHead}`);
      if (ciRepairRequested) {
        ciState = (await ciStates(db, attempt.project_id, [liveHead]))?.get(liveHead) ?? null;
        if (!ciState) return c.json({ ok: false, error: { code: 'CI_UNREADABLE', message: 'CI on the pull request could not be read; try again in a minute.' } }, 503);
      }
    }
    const gate = localFollowupGate({
      attempt,
      review: review.row,
      livePr,
      roundHeads: heads.get(attempt.id) ?? [],
      cloudFollowupsOn: cloudOn,
      ciRepairRequested,
      ciCodeRed: ciState ? ciState.state === 'code_failure' : undefined,
    });
    if (!gate.ok) {
      if (gate.code === 'PERSON_DECIDES' && review.row?.head_sha) {
        const { error: skipErr } = await db.from('fix_events').insert({
          fix_attempt_id: attempt.id, project_id: attempt.project_id, kind: 'followup', status: 'skipped', label: 'Local follow-up skipped',
          detail: gate.message, at: new Date().toISOString(), dedupe_key: localFollowupSkipDedupe(attempt.id, review.row.head_sha), payload: { local: true, headSha: review.row.head_sha, personDecides: true },
        });
        if (skipErr && skipErr.code !== '23505') llog.warn('local-followup skip not recorded', { fixId: attempt.id, err: skipErr.message });
      }
      return c.json({ ok: false, error: { code: gate.code, message: gate.message } }, gate.status);
    }

    if (gate.kind === 'ci_repair' && ciState?.state === 'code_failure') {
      return claimCiRepair(c, db, attempt, gate, ciState, token);
    }

    // Only findings about files this PR changed, with no URL, command or
    // instruction in them, reach the agent (the cloud follow-up's screen).
    const listed = token && ref ? await fetchPullRequestFiles(token, { owner: ref.owner, repo: ref.repo }, ref.number).catch(() => null) : null;
    if (!listed) return c.json({ ok: false, error: { code: 'PR_UNREADABLE', message: "The pull request's changed files could not be read; try again in a minute." } }, 503);
    const all = asFindings(review.row?.findings);
    if (all.length === 0) return c.json({ ok: false, error: { code: 'NO_FINDINGS', message: 'The "fix first" review lists no findings to fix.' } }, 409);
    const screened = screenFindings(
      all,
      {
        files: listed.files.map((f) => ({ filename: f.filename, previousFilename: f.previousFilename ?? null })),
        complete: listed.complete,
        patches: listed.files.map((f) => f.patch ?? ''),
      },
      { ciInfra: readFixCiInfra(attempt.ci_infra)?.infra === true },
    );
    const d = screened.dropped;
    const droppedCount = d.url + d.command + d.injection + d.ciConfig + d.notInPr + d.ciInfra;
    if (screened.kept.length === 0) {
      // Remember it for this head, so the list stops offering a round the screen will always refuse.
      const { error: skipErr } = await db.from('fix_events').insert({
        fix_attempt_id: attempt.id,
        project_id: attempt.project_id,
        kind: 'followup',
        status: 'fail',
        label: 'Local follow-up skipped',
        detail: `All ${droppedCount} AI review findings were left out by the safety screen; a person decides this one.`,
        at: new Date().toISOString(),
        dedupe_key: localFollowupSkipDedupe(attempt.id, gate.headSha),
        payload: { local: true, headSha: gate.headSha, dropped: droppedCount },
      });
      if (skipErr && skipErr.code !== '23505') llog.warn('local-followup skip not recorded', { fixId: attempt.id, err: skipErr.message });
      return c.json(
        {
          ok: false,
          error: {
            code: 'NO_USABLE_FINDINGS',
            message: `All ${droppedCount} findings were left out by the safety screen: ${d.injection} reading as instructions, ${d.ciConfig} about CI or deploy config, ${d.command} with a command or a leak, ${d.url} with a foreign URL, ${d.notInPr} about files outside the PR, ${d.ciInfra} only saying CI stopped on the test machine. A person decides this one.`,
          },
        },
        409,
      );
    }

    let report: Record<string, unknown> | null = null;
    if (attempt.report_id) {
      const { data } = await db.from('reports').select('summary, component, stage2_analysis').eq('id', attempt.report_id).maybeSingle();
      report = (data as Record<string, unknown> | null) ?? null;
    }
    const s2 = ((report?.stage2_analysis ?? null) as Record<string, unknown> | null) ?? {};
    const prompt = buildFollowupPrompt({
      report: {
        id: attempt.report_id,
        summary: (report?.summary as string | null) ?? null,
        component: (report?.component as string | null) ?? null,
        rootCause: typeof s2.rootCause === 'string' ? s2.rootCause : null,
        suggestedFix: typeof s2.suggestedFix === 'string' ? s2.suggestedFix : null,
      },
      prUrl: attempt.pr_url!,
      branch: gate.branch,
      headSha: gate.headSha,
      findings: screened.kept,
      scrub: (t) => sanitizeForLLM(t).text,
      local: true,
    });

    // The claim: one fix_events row per (fix, head); a second CLI gets 409.
    const { error: claimErr } = await db.from('fix_events').insert({
      fix_attempt_id: attempt.id,
      project_id: attempt.project_id,
      kind: 'followup',
      status: 'pending',
      label: 'Local follow-up started',
      detail: `${prompt.findingsSent} AI review finding(s) sent to a local agent (mushi work), round ${gate.round}${droppedCount > 0 ? `; ${droppedCount} left out by the safety screen` : ''}.`,
      at: new Date().toISOString(),
      dedupe_key: localFollowupDedupe(attempt.id, gate.headSha),
      payload: { local: true, headSha: gate.headSha, round: gate.round, findings: prompt.findingsSent, dropped: droppedCount },
    });
    if (claimErr) {
      if (claimErr.code === '23505') {
        return c.json({ ok: false, error: { code: 'ALREADY_FOLLOWED_UP', message: `A follow-up already ran for ${gate.headSha.slice(0, 7)}.` } }, 409);
      }
      return dbError(c, claimErr);
    }
    llog.info('local-followup.claimed', { fixId: attempt.id, projectId: attempt.project_id, round: gate.round, findings: prompt.findingsSent, dropped: droppedCount });
    return c.json({
      ok: true,
      data: {
        fixId: attempt.id,
        prUrl: attempt.pr_url,
        branch: gate.branch,
        headSha: gate.headSha,
        round: gate.round,
        findingsSent: prompt.findingsSent,
        findingsDropped: droppedCount,
        prompt: prompt.text,
      },
    });
  });

  app.post('/v1/admin/fixes/:id/local-followup/done', adminOrApiKey({ scope: ['mcp:write', 'worker:run'] }), async (c: Ctx) => {
    const db = getServiceClient();
    const found = await writableFix(c, db);
    if ('response' in found) return found.response;
    const { attempt } = found;
    const body = (await c.req.json().catch(() => null)) as { headBefore?: unknown; headAfter?: unknown; note?: unknown } | null;
    const headBefore = typeof body?.headBefore === 'string' && SHA_RE.test(body.headBefore) ? body.headBefore : null;
    const headAfter = typeof body?.headAfter === 'string' && SHA_RE.test(body.headAfter) ? body.headAfter : null;
    if (!headBefore) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'headBefore must be the 40-character commit the round started from.' } }, 400);
    const heads = await roundHeadsFor(db, [attempt.id]);
    if ('error' in heads) return c.json({ ok: false, error: { code: 'DB_ERROR', message: heads.error } }, 500);
    if (!(heads.get(attempt.id) ?? []).includes(headBefore)) {
      return c.json({ ok: false, error: { code: 'NO_ROUND', message: `No local follow-up was started for ${headBefore.slice(0, 7)}.` } }, 409);
    }
    const note = typeof body?.note === 'string' ? sanitizeForLLM(body.note).text.slice(0, 300) : '';
    const pushed = !!headAfter && headAfter !== headBefore;
    const { error } = await db.from('fix_events').insert({
      fix_attempt_id: attempt.id,
      project_id: attempt.project_id,
      kind: 'followup',
      status: pushed ? 'ok' : 'fail',
      label: pushed ? 'Local follow-up pushed' : 'Local follow-up made no change',
      detail: pushed
        ? `New commit ${headAfter!.slice(0, 7)} on the pull request; AI reviews it again.`
        : note ? `The local agent pushed nothing: ${note}` : 'The local agent pushed nothing.',
      at: new Date().toISOString(),
      dedupe_key: `local-followup-done:${attempt.id}:${headBefore}`,
      payload: { local: true, headBefore, headAfter },
    });
    if (error && error.code !== '23505') return dbError(c, error);
    let review: 'queued' | 'not_queued' | 'not_pushed' = 'not_pushed';
    if (pushed) {
      // The pull_request.synchronize webhook re-queues the review too, but it
      // may be missing on the repo: queue it here as well.
      const res = await enqueueFixReview(db, { fixAttemptId: attempt.id, projectId: attempt.project_id, reportId: attempt.report_id, prUrl: attempt.pr_url }, { force: true, headSha: headAfter });
      review = res.queued ? 'queued' : 'not_queued';
    }
    return c.json({ ok: true, data: { pushed, review } });
  });
}

/**
 * Claim a local CI-repair round: the failing checks and screened log
 * excerpts in the cloud worker's prompt (buildCiRepairPrompt), claimed with
 * the same per-head fix_events row as a findings round.
 */
async function claimCiRepair(
  c: Ctx,
  db: ReturnType<typeof getServiceClient>,
  attempt: AttemptRow,
  gate: { headSha: string; branch: string; round: number },
  ci: Extract<CiHeadState, { state: 'code_failure' }>,
  token: string | null,
): Promise<Response> {
  const failing = ci.failing.slice(0, CI_REPAIR_MAX_CHECKS);
  const checks: CiRepairCheck[] = [];
  for (const [i, job] of failing.entries()) {
    let excerpt: string | null = null;
    if (token && i < CI_REPAIR_MAX_EXCERPTS) {
      try {
        const raw = await fetchJobLogTail(ciGithub(token, 1), job.repo, job.jobId);
        if (raw) excerpt = extractCiLogExcerpt(raw).text || null;
      } catch (err) {
        llog.warn('CI job log read failed (sent without it)', { fixId: attempt.id, jobId: job.jobId, err: err instanceof Error ? err.message : String(err) });
      }
    }
    checks.push({ name: job.name, workflow: job.workflow, failedSteps: job.failedSteps, excerpt });
  }
  let report: Record<string, unknown> | null = null;
  if (attempt.report_id) {
    const { data } = await db.from('reports').select('summary, component').eq('id', attempt.report_id).maybeSingle();
    report = (data as Record<string, unknown> | null) ?? null;
  }
  const prompt = buildCiRepairPrompt({
    report: {
      id: attempt.report_id,
      summary: (report?.summary as string | null) ?? null,
      component: (report?.component as string | null) ?? null,
      rootCause: null,
      suggestedFix: null,
    },
    prUrl: attempt.pr_url!,
    branch: gate.branch,
    headSha: gate.headSha,
    checks,
    alsoFailingOnBase: ci.onBase,
    scrub: (t) => sanitizeForLLM(t).text,
  });
  const names = checks.map((k) => (k.workflow ? `${k.workflow} / ${k.name}` : k.name));
  const { error: claimErr } = await db.from('fix_events').insert({
    fix_attempt_id: attempt.id,
    project_id: attempt.project_id,
    kind: 'followup',
    status: 'pending',
    label: 'Local CI repair started',
    detail: `${prompt.checksSent} failing check(s) sent to a local agent (mushi work), round ${gate.round}: ${names.slice(0, 4).join(', ')}.`,
    at: new Date().toISOString(),
    dedupe_key: localFollowupDedupe(attempt.id, gate.headSha),
    payload: { local: true, kind: 'ci_repair', headSha: gate.headSha, round: gate.round, checks: names },
  });
  if (claimErr) {
    if (claimErr.code === '23505') {
      return c.json({ ok: false, error: { code: 'ALREADY_FOLLOWED_UP', message: `A follow-up already ran for ${gate.headSha.slice(0, 7)}.` } }, 409);
    }
    return dbError(c, claimErr);
  }
  llog.info('local-followup.claimed', { fixId: attempt.id, projectId: attempt.project_id, round: gate.round, kind: 'ci_repair', checks: prompt.checksSent });
  return c.json({
    ok: true,
    data: {
      fixId: attempt.id,
      prUrl: attempt.pr_url,
      branch: gate.branch,
      headSha: gate.headSha,
      round: gate.round,
      kind: 'ci_repair',
      findingsSent: prompt.checksSent,
      findingsDropped: 0,
      prompt: prompt.text,
    },
  });
}
