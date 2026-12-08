/**
 * FILE: packages/server/supabase/functions/api/routes/fix-attention.ts
 * PURPOSE: What a fix PR asks of its reviewer, and console views of a fix as
 *          review attention (ADR 0124). Served by api-more (api forwards the
 *          paths; api's size budget).
 *
 *   GET  /v1/admin/fixes/:id/expectation
 *        The expectation contract of the fix PR's latest checked head (phase
 *        1, show only), or null when Mushi check has not computed one. Any
 *        member of the app.
 *   POST /v1/admin/fixes/:id/attention  { viewId, dwellMs, automated? }
 *        One row per view: how long the fix's detail stayed open, as a bucket
 *        (under 10 s, 1 min, 5 min, 15 min, longer). Who looked is never
 *        stored; a console under browser automation is stored as automation,
 *        never as a person. The console sends it once, when the view ends.
 *        Any member of the app (viewers too: looking is not a change).
 *        ADR 0132: a headless user agent (`automationSignals.headless`) is
 *        automation too, because a read now lets a high-risk fix merge.
 *   GET  /v1/admin/fixes/:id/diff
 *        The fix PR's changed files with their diffs (ADR 0132), so a person
 *        can read a high-risk change in the console before it merges. Patches
 *        are capped; `complete` is false when GitHub listed more files.
 */

import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { dbError, jsonError, userCanAccessProject } from '../shared.ts'
import { consoleViewRow, recordAttention } from '../../_shared/fix-attention.ts'
import { isReadRow } from '../../_shared/diff-read-gate.ts'
import { requeueAfterRead } from '../../_shared/diff-read-db.ts'
import { expectationSentence, expectationSummary, type Expectation } from '../../_shared/expectation-contract.ts'
import { fetchPullRequestFiles, installationIdForAttempt, resolveProjectGithubToken } from '../../_shared/github.ts'
import { githubJobScope } from '../../_shared/github-job-scope.ts'
import { canonicalPrUrl, parsePullRequestUrl } from '../../_shared/pr-substance.ts'
import { connectedRepoRefs, sameRepo } from '../../_shared/github-pr-checks.ts'

/** Per-file and whole-answer caps for the console's diff: enough to read, never a huge payload. */
const PATCH_MAX = 20_000
const DIFF_TOTAL_MAX = 200_000

type Ctx = Context<{ Variables: Variables }>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export function registerFixAttentionRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/fixes/:id/expectation', jwtAuth, async (c: Ctx) => {
    const id = c.req.param('id') ?? ''
    if (!UUID_RE.test(id)) return jsonError(c, 'VALIDATION_ERROR', 'Not a fix id.', 400)
    const db = getServiceClient()
    const { data: fix, error } = await db.from('fix_attempts').select('id, project_id').eq('id', id).maybeSingle()
    if (error) return dbError(c, error)
    if (!fix) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    const access = await userCanAccessProject(db, c.get('userId') as string, fix.project_id as string)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    // Read on its own: a database without the column (before the migration) answers "none yet".
    const { data: row, error: readErr } = await db.from('fix_attempts').select('expectation').eq('id', id).maybeSingle()
    const e = readErr ? null : ((row as { expectation?: unknown } | null)?.expectation ?? null)
    const contract = e && typeof e === 'object' && (e as { version?: unknown }).version === 1 ? (e as Expectation) : null
    return c.json({ ok: true, data: { expectation: contract, sentence: contract ? expectationSentence(contract) : null, summary: contract ? expectationSummary(contract) : null } })
  })

  app.post('/v1/admin/fixes/:id/attention', jwtAuth, async (c: Ctx) => {
    const id = c.req.param('id') ?? ''
    if (!UUID_RE.test(id)) return jsonError(c, 'VALIDATION_ERROR', 'Not a fix id.', 400)
    let body: { viewId?: unknown; dwellMs?: unknown; automated?: unknown; automationSignals?: { headless?: unknown } } = {}
    try {
      body = await c.req.json()
    } catch {
      return jsonError(c, 'VALIDATION_ERROR', 'Send { viewId, dwellMs }.', 400)
    }
    const db = getServiceClient()
    const { data: fix, error } = await db.from('fix_attempts').select('id, project_id, commit_sha, combined_into').eq('id', id).maybeSingle()
    if (error) return dbError(c, error)
    if (!fix) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    const access = await userCanAccessProject(db, c.get('userId') as string, fix.project_id as string)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    // A combined fix's other reports show the lead's PR (ADR 0111): the view is of the lead's head (ADR 0132).
    let head = (fix.commit_sha as string | null) ?? null
    if (fix.combined_into) {
      const { data: lead } = await db.from('fix_attempts').select('commit_sha').eq('id', fix.combined_into as string).maybeSingle()
      head = ((lead as { commit_sha?: string | null } | null)?.commit_sha) ?? head
    }
    const row = consoleViewRow({ id: fix.id as string, project_id: fix.project_id as string, commit_sha: head }, {
      viewId: typeof body.viewId === 'string' ? body.viewId : '',
      dwellMs: typeof body.dwellMs === 'number' ? body.dwellMs : Number.NaN,
      // ADR 0132: a headless browser that hides navigator.webdriver is not a person either.
      automated: body.automated === true || body.automationSignals?.headless === true,
      at: new Date(),
    })
    if (!row) return jsonError(c, 'VALIDATION_ERROR', 'viewId (8-64 letters, digits, - or _) and dwellMs (0 or more) are required.', 400)
    const recorded = await recordAttention(db, [row])
    // ADR 0132: a read frees the merge queue row the gate blocked for it.
    if (recorded && isReadRow(row)) await requeueAfterRead(db, [fix.id as string])
    return c.json({ ok: true, data: { recorded } }, 202)
  })

  app.get('/v1/admin/fixes/:id/diff', jwtAuth, async (c: Ctx) => {
    const id = c.req.param('id') ?? ''
    if (!UUID_RE.test(id)) return jsonError(c, 'VALIDATION_ERROR', 'Not a fix id.', 400)
    const db = getServiceClient()
    const { data: fix, error } = await db.from('fix_attempts').select('id, project_id, pr_url, commit_sha, repo_id').eq('id', id).maybeSingle()
    if (error) return dbError(c, error)
    if (!fix) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    const access = await userCanAccessProject(db, c.get('userId') as string, fix.project_id as string)
    if (!access.allowed) return jsonError(c, 'NOT_FOUND', 'Fix not found.', 404)
    const pr = parsePullRequestUrl(canonicalPrUrl(fix.pr_url as string | null) ?? '')
    if (!pr) return jsonError(c, 'NO_PR', 'This fix has no pull request yet.', 409)
    // Repo contents go to the caller: only a repo this app connected (C1, ADR 0088), and never
    // through the platform token (the digest and diagram routes' rule).
    const own = await connectedRepoRefs(db, fix.project_id as string)
    if (!own.some((r) => sameRepo(r, { owner: pr.owner, repo: pr.repo }))) {
      return jsonError(c, 'REPO_NOT_IN_PROJECT', "This pull request is not in one of this app's repositories. Open it on GitHub.", 403)
    }
    let listed: Awaited<ReturnType<typeof fetchPullRequestFiles>> = null
    try {
      const token = await resolveProjectGithubToken(db, fix.project_id as string, await installationIdForAttempt(db, fix as never), {
        scope: githubJobScope('read', `${pr.owner}/${pr.repo}`),
        allowEnvFallback: false,
      })
      if (!token) return jsonError(c, 'GITHUB_NOT_CONNECTED', 'Connect GitHub for this app to read the diff here, or open it on GitHub.', 409)
      listed = await fetchPullRequestFiles(token, { owner: pr.owner, repo: pr.repo }, pr.number, { maxPages: 3 })
    } catch {
      return jsonError(c, 'GITHUB_READ_FAILED', 'GitHub did not return the diff. Try again, or open it on GitHub.', 502)
    }
    if (!listed) return jsonError(c, 'NOT_FOUND', 'GitHub did not find the pull request.', 404)
    let total = 0
    let complete = listed.complete
    const files: Array<{ filename: string; status: string; additions: number; deletions: number; patch: string | null }> = []
    for (const f of listed.files) {
      const patch = f.patch && f.patch.length > PATCH_MAX ? `${f.patch.slice(0, PATCH_MAX)}\n… (cut: open it on GitHub for the rest)` : f.patch
      total += patch?.length ?? 0
      if (total > DIFF_TOTAL_MAX) {
        complete = false
        break
      }
      files.push({ filename: f.filename, status: f.status, additions: f.additions, deletions: f.deletions, patch })
    }
    return c.json({ ok: true, data: { files, complete, headSha: (fix.commit_sha as string | null) ?? null, prUrl: fix.pr_url } })
  })
}
