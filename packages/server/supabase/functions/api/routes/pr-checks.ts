/**
 * FILE: packages/server/supabase/functions/api/routes/pr-checks.ts
 * PURPOSE: "Mushi check" on every pull request (ADR 0116), served by api-more
 *          (api forwards these paths; api's upload budget).
 *
 *   GET  /v1/admin/projects/:id/pr-checks   the app's setting, the newest checks of its PRs (every outcome and
 *                                           override), and what the check needs: may the GitHub App post checks
 *                                           on each repo, is "Mushi check" required there, a serve command, a
 *                                           worker that serves branches
 *   GET  /v1/admin/projects/:id/pr-checks/:checkId/screens  a check's pages, before and after, with short-lived
 *                                           links, and why a page was not compared
 *   POST /v1/admin/pr-checks/:id/recheck    check that head again now (members who can write)
 *   POST /v1/admin/projects/:id/pr-checks/run  { repo, number }: check an open PR now (one that was open before
 *                                           Mushi check was on has no check until its next commit)
 *   POST /v1/admin/pr-checks/:id/override   owner/admin: let this one head merge, with a reason (3-500)
 *
 * The mode and the floor are changed with PUT /v1/admin/projects/:id/quality-policy (prCheckMode, screensFloor,
 * reason), audited as pr_check.mode_changed. Console session (jwtAuth) only: these post on GitHub for the app.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { requireAudit } from '../../_shared/audit-required.ts'
import { dbError, jsonError, userCanAccessProject } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'
import { loadQualityPolicy } from '../../_shared/quality-gate-db.ts'
import { branchWorkerOnline, checkPullNow, overridePrCheck, recheckPrCheck } from '../../_shared/pr-check-db.ts'
import { checksWithPictures, mushiCheckView, PR_CHECK_COLUMNS, type PrCheckRow } from '../../_shared/pr-check-read.ts'
import { screensOfCheck } from '../../_shared/pr-check-screens.ts'
import { PR_CHECK_NAME, policiesCoverage, screensCoverage } from '../../_shared/pr-check.ts'
import { liveDetailsUrl, liveGithub } from '../../_shared/pr-check-github.ts'
import { requiredChecks } from '../../_shared/github-pr-checks.ts'
import { parseGithubRepoUrl } from '../../_shared/github.ts'
import { SPEC_CHECK_WINDOW_DAYS } from '../../_shared/api-contract-item.ts'

type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const RECENT = 30
/** The newest of them say whether their pictures are stored; the console lists 8. */
const WITH_PICTURES = 10

const deps = () => ({ gh: liveGithub(), detailsUrl: liveDetailsUrl, now: new Date() })

/** The check and the caller's role on its app, or the error response. */
async function checkFor(c: Ctx, db: Db): Promise<{ row: PrCheckRow; role: string | null } | Response> {
  const id = c.req.param('id') ?? ''
  if (!UUID_RE.test(id)) return jsonError(c, 'VALIDATION_ERROR', 'Not a check id.', 400)
  const { data, error } = await db.from('pr_checks').select(PR_CHECK_COLUMNS).eq('id', id).maybeSingle()
  if (error) return dbError(c, error)
  if (!data) return jsonError(c, 'NOT_FOUND', 'Check not found.', 404)
  const row = data as PrCheckRow
  const access = await userCanAccessProject(db, c.get('userId') as string, row.project_id)
  if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Check not found.', 404)
  return { row, role: access.role ?? null }
}

/** Display names of the people who overrode, by user id (their account name, or the part of the email before the @). */
async function names(db: Db, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (const id of [...new Set(ids)].slice(0, 20)) {
    const { data } = await db.auth.admin.getUserById(id).catch(() => ({ data: null }))
    const u = data?.user
    const meta = (u?.user_metadata ?? {}) as { full_name?: unknown; name?: unknown }
    const name = [meta.full_name, meta.name].find((v): v is string => typeof v === 'string' && v.trim().length > 0)
    out.set(id, (name ?? u?.email?.split('@')[0] ?? 'a member').slice(0, 60))
  }
  return out
}

/**
 * What Mushi check needs on each connected repo, read live (a few GitHub calls; the console asks once per visit).
 * @internal Exported for unit tests only.
 */
export async function setupFor(db: Db, projectId: string, now: Date) {
  const { data: repos } = await db
    .from('project_repos')
    .select('repo_url, default_branch, github_app_installation_id')
    .eq('project_id', projectId)
    .limit(5)
  const gh = liveGithub()
  const repoLines = await Promise.all(
    ((repos ?? []) as Array<{ repo_url: string; default_branch: string | null; github_app_installation_id: number | null }>).map(async (r) => {
      const ref = parseGithubRepoUrl(r.repo_url)
      const name = ref ? `${ref.owner}/${ref.repo}` : r.repo_url
      if (!ref || !r.github_app_installation_id) {
        return { repo: name, app: false, canPostChecks: false, required: null as boolean | null, rulesUrl: null as string | null, branch: r.default_branch }
      }
      const branch = r.default_branch || 'main'
      try {
        const access = await gh.access(r.github_app_installation_id, name)
        const req = await requiredChecks(access.token, ref, branch).catch(() => null)
        return { repo: name, app: true, canPostChecks: access.canPostChecks, required: req ? req.includes(PR_CHECK_NAME) : null, rulesUrl: `https://github.com/${name}/settings/rules`, branch }
      } catch {
        return { repo: name, app: true, canPostChecks: false, required: null, rulesUrl: `https://github.com/${name}/settings/rules`, branch }
      }
    }),
  )
  const { data: s } = await db.from('project_settings').select('screens_serve_command').eq('project_id', projectId).maybeSingle()
  // The API contract item's one-time setup tip (release 8): is a spec check (mcp-ci spec-drift) posting results?
  const specSince = new Date(now.getTime() - SPEC_CHECK_WINDOW_DAYS * 24 * 3600_000).toISOString()
  const { data: specRuns, error: specErr } = await db.from('gate_runs').select('id').eq('project_id', projectId).eq('gate', 'spec_drift').gte('started_at', specSince).limit(1)
  return {
    repos: repoLines,
    serveCommand: Boolean((s as { screens_serve_command?: string | null } | null)?.screens_serve_command),
    // A worker that takes branch captures on a lane that is running now (not paused, draining or stopped).
    branchWorker: await branchWorkerOnline(db as never, projectId, now).catch(() => false),
    // null: not read (never shown as "not set up").
    apiSpec: specErr ? null : ((specRuns ?? []) as unknown[]).length > 0,
  }
}

export function registerPrCheckRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:id/pr-checks', jwtAuth, async (c: Ctx) => {
    const projectId = c.req.param('id') ?? ''
    if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'Not a project id.', 400)
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
    const policy = await loadQualityPolicy(db, projectId).catch(() => null)
    const { data, error } = await db.from('pr_checks').select(PR_CHECK_COLUMNS).eq('project_id', projectId).order('created_at', { ascending: false }).limit(RECENT)
    // Before the migration the table is missing: Mushi check is simply not set up yet.
    const rows = error ? [] : ((data ?? []) as PrCheckRow[])
    const newest = rows.slice(0, WITH_PICTURES)
    const [who, pictures] = await Promise.all([
      names(db, rows.map((r) => r.override_by).filter((v): v is string => typeof v === 'string')),
      checksWithPictures(db, projectId, newest),
    ])
    const now = new Date()
    const setup = c.req.query('setup') === '1' ? await setupFor(db, projectId, now).catch(() => null) : null
    return c.json({
      ok: true,
      data: {
        projectId,
        mode: policy?.prCheckMode ?? 'off',
        floor: policy?.screensFloor ?? 0,
        scoreDrop: policy?.scoreDrop ?? 2,
        checkName: PR_CHECK_NAME,
        checks: rows.map((r) => ({
          ...mushiCheckView(r, null),
          ...(newest.includes(r) ? { hasScreens: pictures.has(r.id) } : {}),
          repo: r.repo,
          prNumber: r.pr_number,
          title: r.title,
          author: r.author,
          overrideBy: r.override_by ? who.get(r.override_by) ?? 'a member' : null,
        })),
        setup,
        // ADR 0116 Block promotion: how often screens and policies were really checked, so a setup gap stays visible.
        screensCoverage: screensCoverage(rows as never),
        policiesCoverage: policiesCoverage(rows as never),
      },
    })
  })

  app.get('/v1/admin/projects/:id/pr-checks/:checkId/screens', jwtAuth, async (c: Ctx) => {
    const projectId = c.req.param('id') ?? ''
    const checkId = c.req.param('checkId') ?? ''
    if (!UUID_RE.test(projectId) || !UUID_RE.test(checkId)) return jsonError(c, 'VALIDATION_ERROR', 'Not a check id.', 400)
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
    const { data, error } = await db.from('pr_checks').select('head_sha, screens_run_id, checks').eq('project_id', projectId).eq('id', checkId).maybeSingle()
    if (error) return dbError(c, error)
    if (!data) return jsonError(c, 'NOT_FOUND', 'Check not found.', 404)
    const row = data as Pick<PrCheckRow, 'head_sha' | 'screens_run_id' | 'checks'>
    const pages = await screensOfCheck(db, projectId, row)
    if (!pages) return jsonError(c, 'DB_ERROR', 'Could not read the pictures of this check.', 500)
    // The links are for the person who asked and stop working soon.
    c.header('Cache-Control', 'private, no-store')
    return c.json({ ok: true, data: { headSha: row.head_sha, pages } })
  })

  app.post('/v1/admin/projects/:id/pr-checks/run', jwtAuth, async (c: Ctx) => {
    const projectId = c.req.param('id') ?? ''
    if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'Not a project id.', 400)
    const db = getServiceClient()
    const access = await userCanAccessProject(db, c.get('userId') as string, projectId)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
    const denied = denyViewerWrite(c, access.role ?? null, 'check a pull request')
    if (denied) return denied
    const body = (await c.req.json().catch(() => ({}))) as { repo?: unknown; number?: unknown }
    const repo = typeof body.repo === 'string' ? body.repo.trim() : ''
    const number = Number(body.number)
    if (!/^[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}$/.test(repo) || !Number.isInteger(number) || number < 1) {
      return jsonError(c, 'VALIDATION_ERROR', 'Send the repo (owner/name) and the pull request number.', 400)
    }
    const out = await checkPullNow(db as never, deps(), { projectId, repo, prNumber: number })
    if (!out.ok) return jsonError(c, out.code, out.message, out.code === 'NOT_FOUND' ? 404 : 409)
    return c.json({ ok: true, data: { check: mushiCheckView(out.row, null) } })
  })

  app.post('/v1/admin/pr-checks/:id/recheck', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const found = await checkFor(c, db)
    if (found instanceof Response) return found
    const denied = denyViewerWrite(c, found.role, 'check a pull request again')
    if (denied) return denied
    const row = await recheckPrCheck(db as never, deps(), found.row.id)
    if (!row) return jsonError(c, 'NOT_FOUND', 'Check not found.', 404)
    return c.json({ ok: true, data: { check: mushiCheckView(row, null) } })
  })

  app.post('/v1/admin/pr-checks/:id/override', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const found = await checkFor(c, db)
    if (found instanceof Response) return found
    if (found.role !== 'owner' && found.role !== 'admin') return jsonError(c, 'FORBIDDEN', 'Only an owner or admin can override Mushi check.', 403)
    const body = (await c.req.json().catch(() => ({}))) as { reason?: unknown }
    const reason = typeof body.reason === 'string' ? body.reason.trim() : ''
    if (reason.length < 3 || reason.length > 500) return jsonError(c, 'VALIDATION_ERROR', 'Say why this head may merge (3 to 500 characters). It goes to the audit log and onto the check on GitHub.', 400)
    const userId = c.get('userId') as string
    // Audit first (ADR 0090): the override counts only once its record is written.
    const refused = await requireAudit(c, db, {
      projectId: found.row.project_id,
      actorId: userId,
      action: 'pr_check.overridden',
      resourceType: 'pull_request',
      resourceId: `${found.row.repo}#${found.row.pr_number}`,
      metadata: { check_id: found.row.id, head_sha: found.row.head_sha, outcome: found.row.outcome, reason },
    })
    if (refused) return refused
    const out = await overridePrCheck(db as never, deps(), { checkId: found.row.id, userId, reason })
    if (!out.ok) return jsonError(c, out.code, out.message, out.code === 'NOT_FOUND' ? 404 : 409)
    return c.json({ ok: true, data: { check: mushiCheckView(out.row, null) } })
  })
}
