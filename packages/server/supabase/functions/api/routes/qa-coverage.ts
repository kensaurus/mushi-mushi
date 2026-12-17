/**
 * FILE: packages/server/supabase/functions/api/routes/qa-coverage.ts
 * PURPOSE: REST endpoints backing the QA Coverage Suite — CRUD for qa_stories,
 *          runs history, evidence, aggregated coverage stats, platform health
 *          rollup, and manual "run now" trigger.
 *
 * OVERVIEW:
 * - GET  /v1/admin/projects/:id/qa-coverage          → list stories with 24h stats and a 7-day pass/fail strip
 * - GET  /v1/admin/projects/:id/qa-coverage-summary  → tile summary (total/pass/fail/top_failing)
 * - GET  /v1/admin/projects/:id/qa-stories/:sid      → single story detail
 * - POST /v1/admin/projects/:id/qa-stories           → create story
 * - PATCH /v1/admin/projects/:id/qa-stories/:sid     → update story (name/script/schedule/enabled)
 * - DELETE /v1/admin/projects/:id/qa-stories/:sid    → delete story
 * - GET  /v1/admin/projects/:id/qa-stories/:sid/runs                → recent runs (all columns)
 * - POST /v1/admin/projects/:id/qa-stories/:sid/run               → queue a manual run
 *   (adminOrApiKey, mcp:write — an org-scoped account key can start a run;
 *   GET /qa-coverage stays on jwtOrApiKey)
 * - GET  /v1/admin/projects/:id/qa-stories/:sid/runs/:rid/evidence → evidence artefacts + signed URLs
 * - GET  /v1/admin/projects/:id/platform-rollup                   → platform health tile data
 *
 * DEPENDENCIES:
 * - qa_stories, qa_story_runs, qa_story_coverage_24h, qa_platform_rollup_24h (migration 20260514)
 * - jwtAuth, adminOrApiKey, ownedProjectIds, dbError
 */

import type { Hono } from 'npm:hono@4';
import type { Context, Next } from 'npm:hono@4';
import type { Variables } from '../types.ts';
import { z } from 'npm:zod@3';
import { jwtAuth, apiKeyAuth, requireApiKeyScope, adminOrApiKey } from '../../_shared/auth.ts';
import { boundKeyTargetsOtherProject } from '../../_shared/bound-key.ts';
import { getServiceClient } from '../../_shared/db.ts';
import { dbError, ownedProjectIds, jsonError, userCanAccessProject } from '../shared.ts';
import { denyViewerWrite } from '../viewer-gate.ts';
import { acceptanceApprovalGate, stampsAcceptanceApproval, type AcceptanceApprovalRow } from '../../_shared/acceptance-approval.ts';
import { toPublicSupabaseUrl } from '../../_shared/public-url.ts';
import { DID_NOT_RUN_ERRORS } from '../../_shared/check-outcome.ts';

/** Days in each story's pass/fail strip on /qa-coverage. */
const STRIP_DAYS = 7;
/** PostgREST returns at most 1,000 rows a request; read pages up to this many rows. */
const STRIP_PAGE = 1000;
const STRIP_MAX_ROWS = 10_000;

/** `skipped` counts runs the runner skipped (local provider, rate limit): never a failure, but the console says why a day has no result. */
type StripDay = { day: string; passed: number; failed: number; skipped: number };

/**
 * One entry per UTC day (oldest first, today last) per story. A run counts as
 * passed or failed only when it finished that way, so a skipped story is never
 * drawn as failing. Skipped runs are counted on their own (2026-11-19: a story
 * that only skipped drew seven empty days under "24 runs · 24h"); pending and
 * running runs are left out.
 */
export function buildRunStrips(
  rows: ReadonlyArray<{ story_id: string; status: string; started_at: string }>,
  now: number,
): Map<string, StripDay[]> {
  const days = blankRunStrip(now).map((d) => d.day);
  const out = new Map<string, StripDay[]>();
  for (const r of rows) {
    const passed = r.status === 'passed';
    const failed = r.status === 'failed' || r.status === 'error' || r.status === 'timeout';
    const skipped = r.status === 'skipped';
    if (!passed && !failed && !skipped) continue;
    const idx = days.indexOf(String(r.started_at).slice(0, 10));
    if (idx < 0) continue;
    let strip = out.get(r.story_id);
    if (!strip) {
      strip = days.map((day) => ({ day, passed: 0, failed: 0, skipped: 0 }));
      out.set(r.story_id, strip);
    }
    if (passed) strip[idx]!.passed += 1;
    else if (failed) strip[idx]!.failed += 1;
    else strip[idx]!.skipped += 1;
  }
  return out;
}

/**
 * A story's 24h pass rate over runs that finished (passed, failed, error).
 * The view's pass_rate_pct divides by every run, skipped ones included, so a
 * story that only skipped read 0% and was counted failing (1d625b63). Null
 * when nothing finished.
 */
export function finishedPassRate(m: Record<string, unknown> | undefined): number | null {
  const passed = Number(m?.passed_24h ?? 0);
  const finished = passed + Number(m?.failed_24h ?? 0) + Number(m?.error_24h ?? 0);
  if (finished === 0) return null;
  return Math.round((1000 * passed) / finished) / 10;
}

/** The STRIP_DAYS UTC days ending today, oldest first, with no runs. */
export function blankRunStrip(now: number): StripDay[] {
  const d = new Date(now);
  const today = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  return Array.from({ length: STRIP_DAYS }, (_, i) => ({
    day: new Date(today - (STRIP_DAYS - 1 - i) * 86_400_000).toISOString().slice(0, 10),
    passed: 0,
    failed: 0,
    skipped: 0,
  }));
}

const CRON_FIELD = /^(\*(\/\d+)?|\d+(-\d+)?(,\d+(-\d+)?)*)(\/\d+)?$/;

const qaStoryCreateSchema = z.object({
  name: z.string().trim().min(1).max(200),
  prompt: z.string().max(20_000).nullable().optional(),
  script: z.string().max(200_000).nullable().optional(),
  target_url: z.string().url().nullable().optional(),
  browser_provider: z.enum(['firecrawl_actions', 'browserbase', 'local']).optional(),
  schedule_cron: z
    .string()
    .max(120)
    .refine((v) => {
      const parts = v.trim().split(/\s+/);
      return parts.length === 5 && parts.every((p) => CRON_FIELD.test(p));
    }, 'schedule_cron must be a 5-field cron expression')
    .optional(),
  byok_provider: z.string().max(64).nullable().optional(),
});

/**
 * PATCH body: every create field is optional, plus `enabled`. Validated like
 * the create body so a bad cron or a non-URL target is a 400, not a silent
 * write the runner later chokes on.
 */
export const qaStoryPatchSchema = qaStoryCreateSchema.partial().extend({
  enabled: z.boolean().optional(),
});

/** Row written by POST …/qa-stories. `target_url` is what the runner navigates to. */
export function buildQaStoryInsert(projectId: string, body: z.infer<typeof qaStoryCreateSchema>) {
  return {
    project_id: projectId,
    name: body.name,
    prompt: body.prompt ?? null,
    script: body.script ?? null,
    target_url: body.target_url ?? null,
    script_lang: 'playwright-js',
    browser_provider: body.browser_provider ?? 'firecrawl_actions',
    schedule_cron: body.schedule_cron ?? '0 * * * *',
    byok_provider: body.byok_provider ?? null,
    enabled: true,
  };
}

/**
 * Column patch for PATCH …/qa-stories/:sid. Turning a story on also approves
 * it. The scheduled runner executes only approval_status = 'approved', so a
 * pending or rejected story that was merely enabled would stay off the schedule.
 */
export function buildQaStoryPatch(body: z.infer<typeof qaStoryPatchSchema>): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  for (const key of ['name', 'prompt', 'script', 'target_url', 'schedule_cron', 'browser_provider', 'byok_provider', 'enabled'] as const) {
    if (body[key] !== undefined) patch[key] = body[key];
  }
  if (body.enabled === true) patch.approval_status = 'approved';
  return patch;
}

function validationError(c: Context, issues: z.ZodIssue[], fallback: string) {
  const first = issues[0];
  return jsonError(
    c,
    'VALIDATION_ERROR',
    first ? `${first.path.join('.')}: ${first.message}` : fallback,
    400,
    { fieldErrors: Object.fromEntries(issues.map((i) => [i.path.join('.') || '_', i.message])) },
  );
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function assertUuid(c: Context, value: string, name: string) {
  if (!UUID_RE.test(value)) {
    return c.json({ ok: false, error: { code: 'INVALID_UUID', message: `${name} must be a full UUID (got: "${value}"). Use 'mushi qa stories' to get the complete story ID.` } }, 400);
  }
  return null;
}

// Dual-auth middleware for CLI + browser: accepts either a Supabase JWT (browser)
// or a project API key (X-Mushi-Api-Key). The API key must belong to the same project.
async function jwtOrApiKey(c: Context<{ Variables: Variables }>, next: Next) {
  const apiKey = c.req.header('X-Mushi-Api-Key');
  if (apiKey) {
    // Delegate to apiKeyAuth to validate and set projectId
    let called = false;
    const rejected = await apiKeyAuth(c as never, async () => { called = true; });
    if (!called) return rejected; // apiKeyAuth rejected
    // A project key alone is not enough: the public SDK key (report:write)
    // ships in every customer's browser bundle. Reads need mcp:read and
    // anything that starts or changes a run needs mcp:write, like the other
    // CLI/MCP admin routes.
    let scoped = false;
    const needed = c.req.method === 'GET' ? 'mcp:read' : 'mcp:write';
    const denied = await requireApiKeyScope(needed)(c as never, async () => { scoped = true; });
    if (!scoped) return denied;
    // Verify the route's :pid matches the key's project
    const keyProjectId = c.get('projectId' as keyof Variables) as string | undefined;
    const routePid = c.req.param('pid');
    if (keyProjectId && routePid && keyProjectId !== routePid) {
      return c.json({ error: { code: 'FORBIDDEN', message: 'API key does not belong to this project' } }, 403);
    }
    // Set userId to empty string so downstream handlers don't crash
    c.set('userId' as keyof Variables, '' as never);
    await next();
    return;
  }
  // Fall back to Supabase JWT auth. Its refusal is the answer: dropped, the caller got no reason.
  return await jwtAuth(c as never, next);
}

/**
 * Per story: the reason its newest run in the strip's window did not run (a `DID_NOT_RUN_ERRORS`
 * skip), when that run is the newest. `newestFirst` is the strip's rows (newest first); null when
 * that read failed, and then nothing is said. A failed read of the skips says nothing either: the
 * card keeps the story's own status, as before this read existed.
 */
async function newestDidNotRun(
  db: ReturnType<typeof getServiceClient>,
  pid: string,
  since: string,
  newestFirst: ReadonlyArray<{ story_id: string; status: string; started_at: string }> | null,
): Promise<Map<string, { reason: string; at: string }>> {
  const out = new Map<string, { reason: string; at: string }>();
  if (!newestFirst) return out;
  const newest = new Map<string, { status: string; started_at: string }>();
  for (const r of newestFirst) if (!newest.has(r.story_id)) newest.set(r.story_id, r);
  if (![...newest.values()].some((r) => r.status === 'skipped')) return out;
  const { data, error } = await db
    .from('qa_story_runs')
    .select('story_id, error_message, started_at')
    .eq('project_id', pid)
    .eq('status', 'skipped')
    .in('error_message', [...DID_NOT_RUN_ERRORS])
    .gte('started_at', since)
    .order('started_at', { ascending: false })
    .limit(STRIP_PAGE);
  if (error) return out;
  for (const r of (data ?? []) as Array<{ story_id: string; error_message: string; started_at: string }>) {
    const n = newest.get(r.story_id);
    if (!out.has(r.story_id) && n?.status === 'skipped' && n.started_at === r.started_at) out.set(r.story_id, { reason: r.error_message, at: r.started_at });
  }
  return out;
}

export function registerQaCoverageRoutes(app: Hono<{ Variables: Variables }>): void {

  // ── helper ────────────────────────────────────────────────────────────────
  // When authenticated via API key, userId is '' and projectId is already validated
  // by the middleware above. When authenticated via JWT, userId is a real UUID and
  // we check project ownership the normal way.
  async function resolveProject(db: ReturnType<typeof getServiceClient>, userId: string, projectId: string, contextProjectId?: string) {
    // API key path: middleware already validated project ownership
    if (!userId && contextProjectId === projectId) return projectId;
    if (!userId && contextProjectId && contextProjectId !== projectId) return null;
    if (!userId) return null;
    // JWT path: check via ownership table
    const ids = await ownedProjectIds(db, userId);
    if (!ids.includes(projectId)) return null;
    return projectId;
  }

  // Viewers read QA coverage. Creating, editing, deleting or running a story
  // changes the project (a run also spends crawl credits). A project-bound API
  // key was already scoped by the middleware: jwtOrApiKey leaves userId empty,
  // and adminOrApiKey sets the key owner, so a bound key (not an account key)
  // is skipped the same way. An account key carries its owner's real role.
  async function qaViewerDenied(c: Context, db: ReturnType<typeof getServiceClient>, userId: string, projectId: string, action: string) {
    if (!userId) return null;
    if (c.get('authMethod') === 'apiKey' && !c.get('isOrgScopedKey')) return null;
    const access = await userCanAccessProject(db, userId, projectId);
    return denyViewerWrite(c, access.role, action);
  }

  // GET /v1/admin/projects/:pid/qa-coverage/stats — posture banner + QA SNAPSHOT.
  app.get('/v1/admin/projects/:pid/qa-coverage/stats', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const pid = c.req.param('pid')!;
    const db = getServiceClient();
    if (!(await resolveProject(db, userId, pid))) {
      return c.json({ ok: true, data: {
        hasAnyProject: false,
        projectId: null,
        projectName: null,
        totalStories: 0,
        enabledStories: 0,
        disabledStories: 0,
        passingStories: 0,
        failingStories: 0,
        noDataStories: 0,
        avgPassRatePct: null,
        totalRuns24h: 0,
        pendingRuns: 0,
        lastRunAt: null,
        topFailingStoryId: null,
        topFailingStoryName: null,
        topFailingPassRatePct: null,
        topPriority: 'no_project',
        topPriorityLabel: null,
        topPriorityTo: null,
      } });
    }

    const { data: project } = await db
      .from('projects')
      .select('id, name')
      .eq('id', pid)
      .maybeSingle();

    const [storiesRes, mvRes, pendingRes, lastRunRes] = await Promise.all([
      db.from('qa_stories').select('id, name, enabled').eq('project_id', pid),
      db.from('qa_story_coverage_24h').select('*').eq('project_id', pid),
      db
        .from('qa_story_runs')
        .select('id', { count: 'exact', head: true })
        .eq('project_id', pid)
        .in('status', ['pending', 'running']),
      db
        .from('qa_story_runs')
        .select('started_at')
        .eq('project_id', pid)
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);

    const stories = storiesRes.data ?? [];
    const mvRows = mvRes.data ?? [];
    const mvMap = new Map(mvRows.map((r: Record<string, unknown>) => [r.story_id as string, r]));

    let totalRuns24h = 0;
    let passingStories = 0;
    let failingStories = 0;
    let noDataStories = 0;
    const passRates: number[] = [];
    let topFailing: { id: string; name: string; rate: number } | null = null;

    for (const s of stories) {
      const m = mvMap.get(s.id) as Record<string, unknown> | undefined;
      const runs24h = Number(m?.runs_24h ?? 0);
      const passRate = finishedPassRate(m);
      totalRuns24h += runs24h;

      // Only skipped (or still running) runs: no result yet, not a failure.
      if (passRate === null) {
        noDataStories += 1;
      } else if (passRate != null && passRate >= 80) {
        passingStories += 1;
        passRates.push(passRate);
      } else if (passRate != null && passRate < 80) {
        failingStories += 1;
        passRates.push(passRate);
        if (!topFailing || passRate < topFailing.rate) {
          topFailing = { id: s.id as string, name: s.name as string, rate: passRate };
        }
      }
    }

    const enabledStories = stories.filter((s) => s.enabled).length;
    const disabledStories = stories.length - enabledStories;
    const avgPassRatePct =
      passRates.length > 0
        ? Math.round((passRates.reduce((a, b) => a + b, 0) / passRates.length) * 10) / 10
        : null;
    const pendingRuns = pendingRes.count ?? 0;
    const lastRunAt = lastRunRes.data?.started_at ?? null;

    const scoped = (path: string) =>
      `${path}${path.includes('?') ? '&' : '?'}project=${encodeURIComponent(pid)}`;

    let topPriority: 'no_stories' | 'failing' | 'pending' | 'no_runs' | 'disabled_all' | 'healthy' = 'healthy';
    let topPriorityLabel: string | null = null;
    let topPriorityTo: string | null = null;

    if (stories.length === 0) {
      topPriority = 'no_stories';
      topPriorityLabel = 'No automated tests yet — write a user-flow check that runs on a schedule.';
      topPriorityTo = scoped('/qa-coverage?tab=overview');
    } else if (failingStories > 0) {
      topPriority = 'failing';
      topPriorityLabel = `${failingStories} test${failingStories === 1 ? '' : 's'} below 80% pass rate in the last 24h${topFailing ? ` — worst: ${topFailing.name} (${topFailing.rate}%)` : ''}.`;
      topPriorityTo = topFailing
        ? scoped(`/qa-coverage?tab=failing&highlight=${topFailing.id}`)
        : scoped('/qa-coverage?tab=failing');
    } else if (pendingRuns > 0) {
      topPriority = 'pending';
      topPriorityLabel = `${pendingRuns} run${pendingRuns === 1 ? '' : 's'} in progress — open a story to watch screenshots and logs.`;
      topPriorityTo = scoped('/qa-coverage?tab=stories');
    } else if (enabledStories === 0) {
      // Check disabled_all BEFORE no_runs: if all stories are disabled, "Run now"
      // is impossible — surfacing no_runs would give an unactionable instruction.
      topPriority = 'disabled_all';
      topPriorityLabel = 'All tests are turned off — open a story and turn it on to resume scheduled checks.';
      topPriorityTo = scoped('/qa-coverage?tab=disabled');
    } else if (totalRuns24h === 0) {
      topPriority = 'no_runs';
      topPriorityLabel = `${stories.length} ${stories.length === 1 ? 'story' : 'stories'} configured but nothing ran in 24h — click Run now on a story.`;
      topPriorityTo = scoped('/qa-coverage?tab=stories');
    } else {
      topPriority = 'healthy';
      topPriorityLabel = `${passingStories}/${stories.length} stories passing · ${totalRuns24h} runs in 24h · avg ${avgPassRatePct ?? 100}% pass rate.`;
      topPriorityTo = scoped('/qa-coverage?tab=stories');
    }

    return c.json({
      ok: true,
      data: {
        hasAnyProject: true,
        projectId: pid,
        projectName: project?.name ?? null,
        totalStories: stories.length,
        enabledStories,
        disabledStories,
        passingStories,
        failingStories,
        noDataStories,
        avgPassRatePct,
        totalRuns24h,
        pendingRuns,
        lastRunAt,
        topFailingStoryId: topFailing?.id ?? null,
        topFailingStoryName: topFailing?.name ?? null,
        topFailingPassRatePct: topFailing?.rate ?? null,
        topPriority,
        topPriorityLabel,
        topPriorityTo,
      },
    });
  });

  // ── List stories + 24h coverage stats ────────────────────────────────────
  app.get('/v1/admin/projects/:pid/qa-coverage', jwtOrApiKey, async (c) => {
    const userId = c.get('userId') as string;
    const pid = c.req.param('pid')!;
    const contextPid = c.get('projectId' as keyof Variables) as string | undefined;
    const db = getServiceClient();
    if (!(await resolveProject(db, userId, pid, contextPid))) return c.json({ error: 'Not found' }, 404);

    // The 7-day strip: finished runs since the start of the oldest day, in
    // pages (PostgREST stops at 1,000 rows). A failed read leaves the strip
    // out (null) rather than drawing empty days as "no runs".
    const stripSince = `${blankRunStrip(Date.now())[0]!.day}T00:00:00.000Z`;
    const stripRows: Array<{ story_id: string; status: string; started_at: string }> = [];
    let stripOk = true;
    for (let from = 0; from < STRIP_MAX_ROWS; from += STRIP_PAGE) {
      const { data: page, error: stripErr } = await db
        .from('qa_story_runs')
        .select('story_id, status, started_at')
        .eq('project_id', pid)
        .gte('started_at', stripSince)
        .order('started_at', { ascending: false })
        .range(from, from + STRIP_PAGE - 1);
      if (stripErr) {
        stripOk = false;
        break;
      }
      stripRows.push(...((page ?? []) as typeof stripRows));
      if ((page ?? []).length < STRIP_PAGE) break;
    }
    const now = Date.now();
    const strips = stripOk ? buildRunStrips(stripRows, now) : null;
    // A story's newest run, when the outside service stopped it (Firecrawl out of credits or the key
    // refused): it did not run, and the card says why instead of its older status (G5, review
    // 2026-12-14 M3). Such a skip leaves qa_stories.last_run_status as it was, so only the runs say it.
    const didNotRun = await newestDidNotRun(db, pid, stripSince, stripOk ? stripRows : null);
    const withStrip = <T extends { story_id: string }>(row: T) => ({
      ...row,
      // Over finished runs only, like the stats banner: skipped runs are not failures.
      pass_rate_pct: finishedPassRate(row as unknown as Record<string, unknown>),
      last_7d: strips ? strips.get(row.story_id) ?? blankRunStrip(now) : null,
      last_did_not_run: didNotRun.get(row.story_id) ?? null,
    });

    // Left-join stories against MV to get live 24h stats
    const { data, error } = await db.rpc('get_qa_coverage', { p_project_id: pid });
    if (error) {
      // Fallback: direct query when the RPC doesn't exist yet
      const { data: stories, error: e2 } = await db
        .from('qa_stories')
        // Include live status columns so the card reflects a manual run
        // immediately — the MV (qa_story_coverage_24h) only refreshes every
        // 15 min, so without these the "Passing/Failing" badge and the
        // timestamp can lag by up to 15 min after a run completes.
        .select('id, project_id, name, enabled, browser_provider, last_run_status, updated_at, script')
        .eq('project_id', pid)
        .order('created_at');
      if (e2) return dbError(c, e2);
      // Attempt to get coverage from MV
      const { data: mv } = await db
        .from('qa_story_coverage_24h')
        .select('*')
        .eq('project_id', pid);
      const mvMap = new Map((mv ?? []).map((r: Record<string, unknown>) => [r.story_id as string, r]));
      const coverage = (stories ?? []).map((s) => {
        const m = mvMap.get(s.id) as Record<string, unknown> | undefined;
        // Prefer live qa_stories.updated_at as the timestamp when
        // last_run_status is set — it reflects the most recent run write
        // without waiting for the MV refresh cycle.
        const liveAt = (s as Record<string, unknown>).updated_at as string | null ?? null
        const mvAt = m?.last_run_at as string | null ?? null
        // Use the more recent of live vs MV timestamps
        const last_run_at = liveAt && mvAt
          ? (liveAt > mvAt ? liveAt : mvAt)
          : liveAt ?? mvAt

        // Detect directFetch mode from script for content-only metadata
        let is_direct_fetch = false
        const script = (s as Record<string, unknown>).script as string | null ?? null
        if (script && !script.startsWith('http')) {
          try {
            const parsed = JSON.parse(script) as Record<string, unknown>
            is_direct_fetch = parsed.directFetch === true
          } catch { /* ignore */ }
        }

        return {
          story_id: s.id,
          project_id: s.project_id,
          name: s.name,
          enabled: s.enabled,
          browser_provider: s.browser_provider,
          // Live status from qa_stories (updated immediately after each run)
          last_run_status: (s as Record<string, unknown>).last_run_status as string | null ?? null,
          // Content-only flag for UI evidence label
          is_direct_fetch,
          runs_24h: Number(m?.runs_24h ?? 0),
          passed_24h: Number(m?.passed_24h ?? 0),
          failed_24h: Number(m?.failed_24h ?? 0),
          error_24h: Number(m?.error_24h ?? 0),
          pass_rate_pct: m?.pass_rate_pct != null ? Number(m.pass_rate_pct) : null,
          last_run_at,
          last_failure_url: m?.last_failure_url ?? null,
        };
      });
      return c.json({ ok: true, data: { coverage: coverage.map(withStrip) } });
    }
    return c.json({ ok: true, data: { coverage: ((data ?? []) as Array<{ story_id: string }>).map(withStrip) } });
  });

  // ── Dashboard tile summary ────────────────────────────────────────────────
  app.get('/v1/admin/projects/:pid/qa-coverage-summary', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const pid = c.req.param('pid')!;
    const db = getServiceClient();
    if (!(await resolveProject(db, userId, pid))) return c.json({ error: 'Not found' }, 404);

    const { data: mv } = await db
      .from('qa_story_coverage_24h')
      .select('story_id, name, passed_24h, failed_24h, error_24h')
      .eq('project_id', pid);

    // Same finished-run rate as the banner. The view's pass_rate_pct counts
    // skipped runs, so a story that only skipped was 0% and looked failing.
    const rows = (mv ?? []).map((r) => ({
      story_id: r.story_id as string,
      name: r.name as string,
      pass_rate_pct: finishedPassRate(r as Record<string, unknown>),
    }));
    rows.sort((a, b) => (a.pass_rate_pct ?? 101) - (b.pass_rate_pct ?? 101));
    const total = rows.length;
    const passing = rows.filter((r) => r.pass_rate_pct != null && r.pass_rate_pct >= 80).length;
    const failing = rows.filter((r) => r.pass_rate_pct != null && r.pass_rate_pct < 80).length;
    const error_count = 0; // MV doesn't separate error from fail at summary level
    const top_failing = rows
      .filter((r) => r.pass_rate_pct != null && r.pass_rate_pct < 80)
      .slice(0, 3)
      .map((r) => ({ story_id: r.story_id, name: r.name, pass_rate_pct: r.pass_rate_pct }));

    return c.json({ ok: true, data: { total, passing, failing, error: error_count, top_failing } });
  });

  // ── Get single story ──────────────────────────────────────────────────────
  app.get('/v1/admin/projects/:pid/qa-stories/:sid', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const pid = c.req.param('pid')!;
    const sid = c.req.param('sid')!;
    const db = getServiceClient();
    if (!(await resolveProject(db, userId, pid))) return c.json({ error: 'Not found' }, 404);

    const { data, error } = await db
      .from('qa_stories')
      .select('*')
      .eq('id', sid)
      .eq('project_id', pid)
      .single();
    if (error || !data) return c.json({ error: 'Not found' }, 404);
    return c.json({ ok: true, data });
  });

  // ── Create story ──────────────────────────────────────────────────────────
  app.post('/v1/admin/projects/:pid/qa-stories', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const pid = c.req.param('pid')!;
    const db = getServiceClient();
    if (!(await resolveProject(db, userId, pid))) return c.json({ error: 'Not found' }, 404);
    const qaDenied = await qaViewerDenied(c, db, userId, pid, 'add QA stories');
    if (qaDenied) return qaDenied;

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return jsonError(c, 'BAD_JSON', 'Invalid JSON body', 400);
    }
    const parsed = qaStoryCreateSchema.safeParse(raw);
    if (!parsed.success) return validationError(c, parsed.error.issues, 'Invalid story payload');

    const { data, error } = await db
      .from('qa_stories')
      .insert(buildQaStoryInsert(pid, parsed.data))
      .select()
      .single();
    if (error) return dbError(c, error);
    return c.json({ ok: true, data }, 201);
  });

  // ── Update story ──────────────────────────────────────────────────────────
  app.patch('/v1/admin/projects/:pid/qa-stories/:sid', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const pid = c.req.param('pid')!;
    const sid = c.req.param('sid')!;
    const db = getServiceClient();
    if (!(await resolveProject(db, userId, pid))) return c.json({ error: 'Not found' }, 404);
    const qaDenied = await qaViewerDenied(c, db, userId, pid, 'change QA stories');
    if (qaDenied) return qaDenied;

    let raw: unknown;
    try {
      raw = await c.req.json();
    } catch {
      return jsonError(c, 'BAD_JSON', 'Invalid JSON body', 400);
    }
    const parsed = qaStoryPatchSchema.safeParse(raw);
    if (!parsed.success) return validationError(c, parsed.error.issues, 'Invalid story update');
    const patch = buildQaStoryPatch(parsed.data);

    if (Object.keys(patch).length === 0) return jsonError(c, 'VALIDATION_ERROR', 'Nothing to update', 400);

    // D20: turning on an acceptance check no person approved yet is its approval for E4, so it
    // passes the person gate first (2026-12-11, acceptance-approval.ts): never an agent's account
    // or an automated console, and only with a fresh passkey or authenticator check. Read before
    // writing, so a refusal changes nothing. 42703: the migration is pending.
    let stamp = false;
    if (patch.enabled === true) {
      const { data: cur, error: readErr } = await db
        .from('qa_stories')
        .select('acceptance_check, acceptance_approved_at')
        .eq('id', sid)
        .eq('project_id', pid)
        .maybeSingle();
      if (readErr && readErr.code !== '42703') return dbError(c, readErr);
      if (!readErr && stampsAcceptanceApproval(cur as AcceptanceApprovalRow | null, { enable: true })) {
        const gate = await acceptanceApprovalGate(c, db, raw, sid);
        if (!gate.ok) return c.json({ ok: false, error: gate.error }, gate.status);
        stamp = true;
      }
    }

    const { data, error } = await db
      .from('qa_stories')
      .update(patch)
      .eq('id', sid)
      .eq('project_id', pid)
      .select()
      .single();
    if (error) return dbError(c, error);
    // The person passed the gate above: stamp who and when. The first approval stands.
    const row = data as { acceptance_check?: boolean; acceptance_approved_at?: string | null } | null;
    if (stamp && row?.acceptance_check === true && !row.acceptance_approved_at) {
      const at = new Date().toISOString();
      const { error: stampErr } = await db
        .from('qa_stories')
        .update({ acceptance_approved_by: userId, acceptance_approved_at: at })
        .eq('id', sid)
        .eq('project_id', pid)
        .is('acceptance_approved_at', null);
      if (stampErr && stampErr.code !== '42703') return dbError(c, stampErr);
      if (!stampErr) Object.assign(row, { acceptance_approved_by: userId, acceptance_approved_at: at });
    }
    return c.json({ ok: true, data });
  });

  // ── Delete story ──────────────────────────────────────────────────────────
  app.delete('/v1/admin/projects/:pid/qa-stories/:sid', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const pid = c.req.param('pid')!;
    const sid = c.req.param('sid')!;
    const db = getServiceClient();
    if (!(await resolveProject(db, userId, pid))) return c.json({ error: 'Not found' }, 404);
    const qaDenied = await qaViewerDenied(c, db, userId, pid, 'delete QA stories');
    if (qaDenied) return qaDenied;

    const { error } = await db
      .from('qa_stories')
      .delete()
      .eq('id', sid)
      .eq('project_id', pid);
    if (error) return dbError(c, error);
    // JSON, not 204: the console's apiFetch parses every 2xx body.
    return c.json({ ok: true, data: { deleted: true } });
  });

  // ── List runs for a story ─────────────────────────────────────────────────
  // Account keys (MCP account connection) are rejected by apiKeyAuth, which
  // jwtOrApiKey uses, so this read uses adminOrApiKey. Creating a story stays
  // on jwtAuth. Starting a run is adminOrApiKey too (mcp:write). The coverage
  // list stays on jwtOrApiKey. mcp:read (mcp:write implies it). A project key
  // stays pinned to its project.
  app.get('/v1/admin/projects/:pid/qa-stories/:sid/runs', adminOrApiKey({ scope: 'mcp:read' }), async (c) => {
    const userId = c.get('userId') as string;
    const pid = c.req.param('pid')!;
    const sid = c.req.param('sid')!;
    const uuidErr = assertUuid(c, sid, 'story_id') ?? assertUuid(c, pid, 'project_id');
    if (uuidErr) return uuidErr;
    const limit = Math.min(Number(c.req.query('limit')) || 20, 50);
    const db = getServiceClient();
    const boundProjectId = c.get('projectId');
    if (boundKeyTargetsOtherProject(c.get('authMethod'), boundProjectId, pid)) {
      return c.json({ error: { code: 'FORBIDDEN', message: 'API key does not belong to this project' } }, 403);
    }
    // Project key: the middleware pinned it to this project. Account key and
    // console session: membership, including a selected-projects limit.
    const pinnedKey = c.get('authMethod') === 'apiKey' && typeof boundProjectId === 'string' && boundProjectId === pid;
    if (!pinnedKey && !(userId && (await ownedProjectIds(db, userId)).includes(pid))) {
      return c.json({ error: 'Not found' }, 404);
    }

    const { data, error } = await db
      .from('qa_story_runs')
      .select('id, story_id, status, latency_ms, started_at, finished_at, provider, provider_session_url, summary, assertion_failures, error_message, triggered_by, created_at')
      .eq('story_id', sid)
      .eq('project_id', pid)
      .order('started_at', { ascending: false })
      .limit(limit);
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { runs: data ?? [] } });
  });

  // ── Evidence for a single run (with signed Storage URLs for image/video) ──
  app.get('/v1/admin/projects/:pid/qa-stories/:sid/runs/:rid/evidence', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const pid = c.req.param('pid')!;
    const rid = c.req.param('rid')!;
    const db = getServiceClient();
    if (!(await resolveProject(db, userId, pid))) return c.json({ error: 'Not found' }, 404);

    // Verify the run belongs to this project
    const { data: run, error: runErr } = await db
      .from('qa_story_runs')
      .select('id, project_id')
      .eq('id', rid)
      .eq('project_id', pid)
      .single();
    if (runErr || !run) return c.json({ error: 'Run not found' }, 404);

    const { data: evidence, error: evErr } = await db
      .from('qa_story_evidence')
      .select('id, kind, storage_path, mime, step_label, captured_at')
      .eq('run_id', rid)
      .order('captured_at', { ascending: true });
    if (evErr) return dbError(c, evErr);

    // A row is evidence only when its file exists: every kind gets a 1-hour signed URL, and a row
    // without one is left out. Older runs recorded rows for files that were never uploaded
    // (27,066 on 2026-12-07); they stay in the table but are never shown.
    // storage_path is "qa-evidence/{pid}/{runId}/{filename}" (with the bucket prefix); createSignedUrl
    // wants the path inside the bucket.
    const withUrls = (
      await Promise.all(
        (evidence ?? []).map(async (ev) => {
          const inBucketPath = ev.storage_path.replace(/^qa-evidence\//, '');
          const { data: urlData } = await db.storage.from('qa-evidence').createSignedUrl(inBucketPath, 3600);
          const signed_url = toPublicSupabaseUrl(urlData?.signedUrl ?? null);
          return signed_url ? { ...ev, signed_url } : null;
        }),
      )
    ).filter((ev): ev is NonNullable<typeof ev> => ev !== null);

    return c.json({ ok: true, data: { evidence: withUrls } });
  });

  // ── Manual run trigger ────────────────────────────────────────────────────
  // MCP run_qa_story and `mushi qa run` call this. jwtOrApiKey delegates to
  // apiKeyAuth, which rejects every org-scoped account key before the scope
  // check (ORG_KEY_NOT_ALLOWED, "cannot be used for SDK ingest"). A manual
  // run is an admin action, so this route uses adminOrApiKey. GET /qa-coverage
  // keeps jwtOrApiKey: that list was not part of the bug.
  app.post('/v1/admin/projects/:pid/qa-stories/:sid/run', adminOrApiKey({ scope: 'mcp:write' }), async (c) => {
    const userId = c.get('userId') as string;
    const pid = c.req.param('pid')!;
    const sid = c.req.param('sid')!;
    const uuidErr = assertUuid(c, sid, 'story_id') ?? assertUuid(c, pid, 'project_id');
    if (uuidErr) return uuidErr;
    const db = getServiceClient();
    // adminOrApiKey authenticates a project key as its owner. Without this
    // pin, resolveProject would follow that owner onto every app they can open.
    if (boundKeyTargetsOtherProject(c.get('authMethod'), c.get('projectId'), pid)) {
      return c.json({ error: { code: 'FORBIDDEN', message: 'API key does not belong to this project' } }, 403);
    }
    const contextPid = c.get('projectId' as keyof Variables) as string | undefined;
    const pinnedKey = c.get('authMethod') === 'apiKey' && !c.get('isOrgScopedKey')
      && typeof contextPid === 'string' && contextPid === pid;
    if (!pinnedKey && !(await resolveProject(db, userId, pid, contextPid))) return c.json({ error: 'Not found' }, 404);
    const qaDenied = await qaViewerDenied(c, db, userId, pid, 'run QA stories');
    if (qaDenied) return qaDenied;

    // Verify story exists, belongs to project, and is enabled
    const { data: story, error: storyErr } = await db
      .from('qa_stories')
      .select('id, browser_provider, script, prompt, enabled')
      .eq('id', sid)
      .eq('project_id', pid)
      .single();
    if (storyErr || !story) return c.json({ error: 'Story not found' }, 404);
    if (!story.enabled) return c.json({ error: 'Story is disabled' }, 409);

    // Insert a pending run record — the qa-story-runner edge fn picks it up
    const { data: run, error: runErr } = await db
      .from('qa_story_runs')
      .insert({
        story_id: sid,
        project_id: pid,
        status: 'pending',
        provider: story.browser_provider,
        triggered_by: 'manual',
      })
      .select('id')
      .single();
    if (runErr) return dbError(c, runErr);

    // Fire-and-forget: invoke the runner function for immediate execution
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    if (supabaseUrl && serviceKey) {
      fetch(`${supabaseUrl}/functions/v1/qa-story-runner`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${serviceKey}`,
        },
        body: JSON.stringify({ trigger: 'manual', story_id: sid, run_id: run.id }),
      }).catch(() => {/* fire and forget */});
    }

    return c.json({ ok: true, data: { run_id: run.id, queued: true } }, 202);
  });

  // ── Platform health rollup (for PlatformHealthTile) ───────────────────────
  app.get('/v1/admin/projects/:pid/platform-rollup', jwtAuth, async (c) => {
    const userId = c.get('userId') as string;
    const pid = c.req.param('pid')!;
    const db = getServiceClient();
    if (!(await resolveProject(db, userId, pid))) return c.json({ error: 'Not found' }, 404);

    const { data, error } = await db
      .from('qa_platform_rollup_24h')
      .select('*')
      .eq('project_id', pid)
      .order('reports_24h', { ascending: false });
    if (error) return dbError(c, error);
    return c.json({ ok: true, data: { platforms: data ?? [] } });
  });
}
