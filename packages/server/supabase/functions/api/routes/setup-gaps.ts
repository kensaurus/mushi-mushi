/**
 * FILE: packages/server/supabase/functions/api/routes/setup-gaps.ts
 * PURPOSE: Setup gaps for the console's Set up page (console ops plan
 *          2026-10-27, P1), served by `api-ext` (deploy size limit; `api`
 *          forwards the path).
 *
 *   GET /v1/admin/setup-gaps   ?projectId= one app, or every app the caller can open
 *                              &refresh=1 re-check now (not more than once a minute)
 *
 * Read-only. The rules live in `_shared/setup-gaps.ts`; this file does the
 * reads and the GitHub probes. The probes are harmless reads (the App's
 * token mint, GET on the repo, its pulls, Actions runs and the secrets
 * public key); Mushi never writes to find out whether it may write. Tokens
 * are never logged or returned. Mushi's own fallback token (GITHUB_TOKEN)
 * is never probed: the repo URL is the tenant's, so the answer would say
 * what Mushi's token can reach.
 *
 * Every check reads on its own with a deadline: a slow or failing read makes
 * that line `unknown`, never a missing line. Results are cached for
 * SETUP_GAPS_CACHE_MS per app, after the access check. Platform secrets
 * (audience 'platform') are not here: they are in the super-admin doctor.
 */

import { loadAgentCredits } from '../../_shared/agent-credits-load.ts'
import type { AgentCreditsState } from '../../_shared/agent-credits.ts'
import type { Context, Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { fetchWithTimeout } from '../../_shared/http.ts'
import { runInBackground } from '../../_shared/background.ts'
import { mintInstallationAccess, parseGithubRepoUrl, platformGithubTokenFor, resolveProjectGithubToken, type GithubRepoRef } from '../../_shared/github.ts'
import { readFollowupKeyGap } from '../../_shared/setup-gap-followup.ts'
import { readLlmBudgetState } from '../../_shared/llm-budget.ts'
import {
  abilitiesFromClassicScopes,
  abilitiesFromInstallation,
  abilitiesFromReadProbes,
  autofixKeyGap,
  withFollowupCredits,
  clearRepoAbilities,
  countByStatus,
  deployGap,
  forAudience,
  githubAccessGap,
  llmBudgetGap,
  noRepoGap,
  rememberRepoAbilities,
  SETUP_GAPS_CACHE_MS,
  slackGap,
  sortGaps,
  tokenScopesGap,
  type RepoAccessInput,
  type SetupGap,
  type TokenAbilities,
} from '../../_shared/setup-gaps.ts'
import { createTtlCache } from '../../_shared/ttl-cache.ts'
import { readDispatchers, type DispatcherProject } from './pipeline.ts'
import { dbError, enumerateAccessibleProjectIds, userCanAccessProject } from '../shared.ts'
import { readFixerOnRequest } from '../../_shared/fix-availability-db.ts'

const slog = log.child('setup-gaps')

type Ctx = Context<{ Variables: Variables }>
type Db = ReturnType<typeof getServiceClient>

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Each check's budget; a slower one reads `unknown`. */
const CHECK_MS = 12_000
/** Each GitHub call's budget. */
const GITHUB_MS = 6_000
/** Repos probed per app; the rest are listed as not checked. */
const MAX_REPOS = 5
/** Apps checked per request in "every app" mode, and at once. */
const MAX_PROJECTS = 30
const PROJECT_CONCURRENCY = 4
/** A refresh within this long of the last check reuses it. */
const REFRESH_MIN_MS = 60_000
/**
 * A stored result older than SETUP_GAPS_CACHE_MS but younger than this is
 * shown at once and re-checked in the background. The in-memory cache is per
 * isolate, so most visits missed it and waited 4–9 s for GitHub (console sweep
 * #37, measured 2026-10-29); `setup_gap_results` holds the last answer across
 * isolates.
 */
const STORED_STALE_MAX_MS = 24 * 3600_000

export interface ProjectGaps {
  projectId: string
  name: string
  checkedAt: string
  gaps: SetupGap[]
}

const cache = createTtlCache<ProjectGaps>(SETUP_GAPS_CACHE_MS)
/** Apps this isolate is already re-checking in the background. */
const refreshing = new Set<string>()

/** @internal Tests reset the per-isolate cache between cases. */
export function clearSetupGapsCache(): void {
  cache.clear()
  refreshing.clear()
  clearRepoAbilities()
}

/** The last stored answer per app; an unreadable or missing table reads as none. */
async function readStored(db: Db, ids: string[]): Promise<Map<string, { value: ProjectGaps; at: number }>> {
  const out = new Map<string, { value: ProjectGaps; at: number }>()
  if (!ids.length) return out
  const { data, error } = await db.from('setup_gap_results').select('project_id, value, checked_at').in('project_id', ids)
  if (error) {
    slog.warn('stored setup gaps unreadable; checking live', { err: errorForLog(error) })
    return out
  }
  for (const row of (data ?? []) as Array<{ project_id: string; value: ProjectGaps; checked_at: string }>) {
    const at = Date.parse(row.checked_at)
    if (Number.isFinite(at) && row.value && Array.isArray(row.value.gaps)) out.set(row.project_id, { value: row.value, at })
  }
  return out
}

/**
 * The last answer about one app, at most a day old, or null. It starts no check,
 * also not in the background, so nothing goes out to GitHub. The caller checks access first.
 */
export async function knownSetupGaps(db: Db, projectId: string, nowMs: number): Promise<ProjectGaps | null> {
  const hit = cache.get(projectId, nowMs)
  if (hit) return hit.value
  const last = (await readStored(db, [projectId])).get(projectId)
  return last && nowMs - last.at < STORED_STALE_MAX_MS ? last.value : null
}

async function storeResult(db: Db, result: ProjectGaps): Promise<void> {
  const { error } = await db
    .from('setup_gap_results')
    .upsert({ project_id: result.projectId, value: result, checked_at: result.checkedAt }, { onConflict: 'project_id' })
  if (error) slog.warn('setup gaps not stored', { projectId: result.projectId, err: errorForLog(error) })
}

interface RepoRow {
  repo_url: string | null
  github_app_installation_id: number | string | null
  is_primary: boolean | null
}

export interface SetupGapsDeps {
  now: () => Date
  mintInstallation: typeof mintInstallationAccess
  resolvePat: (db: Db, projectId: string) => Promise<string | null>
  /** The platform token when this app may use it (the operator's own apps only). */
  platformToken: (db: Db, projectId: string) => Promise<string | null>
  /** A GitHub GET: its status and the classic-token scope header (null when GitHub sent none). */
  githubGet: (token: string, path: string) => Promise<{ status: number; scopes: string | null } | null>
  readDispatchers: typeof readDispatchers
}

export const defaultSetupGapsDeps: SetupGapsDeps = {
  now: () => new Date(),
  mintInstallation: mintInstallationAccess,
  resolvePat: (db, projectId) => resolveProjectGithubToken(db, projectId, null, { allowEnvFallback: false }),
  platformToken: (db, projectId) => platformGithubTokenFor(db, projectId),
  githubGet: async (token, path) => {
    const res = await fetchWithTimeout(
      `https://api.github.com${path}`,
      { headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' } },
      GITHUB_MS,
    ).catch(() => null)
    if (!res) return null
    await res.body?.cancel().catch(() => {})
    return { status: res.status, scopes: res.headers.get('x-oauth-scopes') }
  },
  // Looked up when called, not when this module loads, so a module that only
  // reads stored answers (Home, through health-checks.ts) can import this one.
  readDispatchers: (...args) => readDispatchers(...args),
}

function within<T>(p: PromiseLike<T>, what: string, ms = CHECK_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms / 1000}s`)), ms)
  })
  return Promise.race([Promise.resolve(p), deadline]).finally(() => clearTimeout(timer))
}

/** The reason in plain words: a database statement timeout is not shown as its raw Postgres text. */
function why(err: unknown): string {
  const text = err instanceof Error ? err.message : typeof err === 'object' && err && 'message' in err ? String((err as { message: unknown }).message) : String(err)
  const code = typeof err === 'object' && err && 'code' in err ? String((err as { code: unknown }).code) : ''
  if (code === '57014' || /statement timeout|canceling statement/i.test(text)) return 'the database was too slow to answer; try again in a minute'
  return text.slice(0, 160)
}

const reachable = (status: number | null | undefined): boolean | null =>
  status == null ? null : status >= 200 && status < 300 ? true : status === 403 || status === 404 ? false : null

/** What the token Mushi would use for this repo can do, from harmless reads only. */
async function probeRepo(db: Db, projectId: string, repo: GithubRepoRef, installationId: number | null, deps: SetupGapsDeps): Promise<RepoAccessInput> {
  const name = `${repo.owner}/${repo.repo}`
  const path = `/repos/${repo.owner}/${repo.repo}`
  // 1. The GitHub App, when this repo has an installation (the order resolveProjectGithubToken uses).
  if (installationId && installationId > 0) {
    const minted = await deps.mintInstallation(installationId).catch(() => null)
    if (minted) {
      const r = await deps.githubGet(minted.token, path)
      const reach = reachable(r?.status)
      if (reach === null && !minted.permissions) return { projectId, repo: name, source: 'app', abilities: null, readError: 'GitHub did not answer' }
      return { projectId, repo: name, source: 'app', abilities: abilitiesFromInstallation(minted.permissions, reach), readError: null }
    }
  }
  // 2. A stored token (the app's, then its team's).
  const pat = await deps.resolvePat(db, projectId)
  if (!pat) {
    // 3. Mushi's own fallback token is never probed: the repo URL is the
    // tenant's choice, so the answer would tell any app owner what Mushi's
    // token can reach.
    return { projectId, repo: name, source: (await deps.platformToken(db, projectId)) ? 'platform' : 'none', abilities: null, readError: null }
  }
  const token = pat
  const head = await deps.githubGet(token, path)
  if (!head || (head.status >= 500 && head.status < 600)) {
    return { projectId, repo: name, source: 'pat_fine_grained', abilities: null, readError: head ? `GitHub answered ${head.status}` : 'GitHub did not answer' }
  }
  // A classic token states its scopes on every answer; a fine-grained one does not.
  if (head.scopes !== null) {
    return { projectId, repo: name, source: 'pat_classic', abilities: abilitiesFromClassicScopes(head.scopes, head.status === 200), readError: null, classicScopes: head.scopes }
  }
  let abilities: TokenAbilities
  if (reachable(head.status) === false) {
    abilities = { contents: 'no', pullRequests: 'no', actions: 'no', secrets: 'no', workflows: 'no' }
  } else {
    const [contents, pulls, runs, secrets] = await Promise.all([
      deps.githubGet(token, `${path}/commits?per_page=1`),
      deps.githubGet(token, `${path}/pulls?per_page=1&state=all`),
      deps.githubGet(token, `${path}/actions/runs?per_page=1`),
      deps.githubGet(token, `${path}/actions/secrets/public-key`),
    ])
    abilities = abilitiesFromReadProbes({
      contents: contents?.status ?? null,
      pullRequests: pulls?.status ?? null,
      actions: runs?.status ?? null,
      secrets: secrets?.status ?? null,
    })
  }
  return { projectId, repo: name, source: 'pat_fine_grained', abilities, readError: null }
}

async function githubGaps(db: Db, projectId: string, deps: SetupGapsDeps): Promise<SetupGap[]> {
  let rows: RepoRow[]
  try {
    const { data, error } = await within(
      db.from('project_repos').select('repo_url, github_app_installation_id, is_primary').eq('project_id', projectId).limit(50),
      'repos',
    )
    if (error) throw new Error(error.message)
    rows = (data ?? []) as RepoRow[]
  } catch (err) {
    return [{ ...noRepoGap(projectId), status: 'unknown', summary: `Mushi Mushi could not read this app's repos (${why(err)}).` }]
  }
  const repos = rows
    .map((r) => ({ ref: parseGithubRepoUrl(r.repo_url), installationId: Number(r.github_app_installation_id) || null, primary: !!r.is_primary }))
    .filter((r): r is { ref: GithubRepoRef; installationId: number | null; primary: boolean } => !!r.ref)
    .sort((a, b) => Number(b.primary) - Number(a.primary))
  if (repos.length === 0) return [noRepoGap(projectId)]
  let classicScopes: string | undefined
  const out = await Promise.all(
    repos.slice(0, MAX_REPOS).map(async (r) => {
      const name = `${r.ref.owner}/${r.ref.repo}`
      try {
        const access = await within(probeRepo(db, projectId, r.ref, r.installationId, deps), `GitHub check of ${name}`)
        classicScopes ??= access.classicScopes
        if (access.abilities) rememberRepoAbilities(projectId, name, access.abilities, deps.now().getTime())
        return githubAccessGap(access)
      } catch (err) {
        return githubAccessGap({ projectId, repo: name, source: 'app', abilities: null, readError: why(err) })
      }
    }),
  )
  for (const r of repos.slice(MAX_REPOS)) {
    const name = `${r.ref.owner}/${r.ref.repo}`
    out.push(githubAccessGap({ projectId, repo: name, source: 'app', abilities: null, readError: `only the first ${MAX_REPOS} repos are checked` }))
  }
  if (classicScopes !== undefined) out.push(tokenScopesGap(projectId, classicScopes))
  return out
}

/** The shared read (setup-gap-followup.ts), with this route's deadline and wording of a failed read. */
function followupGap(db: Db, project: DispatcherProject): Promise<SetupGap> {
  return readFollowupKeyGap(db as never, project, { within: (p, what) => within(p, what), why })
}

async function dispatchGap(db: Db, project: DispatcherProject, now: Date, deps: SetupGapsDeps, credits: AgentCreditsState | null): Promise<SetupGap> {
  const [list, fixerOnRequest] = await Promise.all([
    within(deps.readDispatchers(db, [project.id], [project], now), 'auto-fix setting').catch(() => null),
    // J5: the rule Spend credits and Home share; a failed read keeps the old wording.
    within(readFixerOnRequest(db as never, project.id), 'fix availability').catch(() => undefined),
  ])
  return autofixKeyGap({ projectId: project.id, dispatcher: list?.find((d) => d.projectId === project.id) ?? null, credits, fixerOnRequest })
}

async function deployEventsGap(db: Db, projectId: string, now: Date): Promise<SetupGap> {
  try {
    const { data, error } = await within(
      db.from('deploy_observations').select('observed_at').eq('project_id', projectId).order('observed_at', { ascending: false }).limit(1),
      'deploy events',
    )
    if (error) throw new Error(error.message)
    const lastDeployAt = ((data ?? []) as Array<{ observed_at: string }>)[0]?.observed_at ?? null
    // Never deployed: a gap only once a fix has shipped (a failed read counts as shipped).
    let hasMergedFix = true
    if (lastDeployAt === null) {
      const merged = await within(
        db.from('fix_attempts').select('id').eq('project_id', projectId).not('shipped_at', 'is', null).limit(1),
        'merged fixes',
      ).catch(() => null)
      if (merged && !merged.error) hasMergedFix = (merged.data ?? []).length > 0
    }
    return deployGap(projectId, lastDeployAt, now, hasMergedFix)
  } catch (err) {
    return { ...deployGap(projectId, undefined, now), summary: `Mushi Mushi could not read the deploy events (${why(err)}).` }
  }
}

async function slackTokenGap(db: Db, projectId: string, now: Date): Promise<SetupGap> {
  try {
    const [settings, health] = await within(
      Promise.all([
        db.from('project_settings').select('slack_bot_token_ref').eq('project_id', projectId).maybeSingle(),
        db
          .from('integration_health_history')
          .select('status, message, checked_at')
          .eq('project_id', projectId)
          .eq('kind', 'slack')
          .order('checked_at', { ascending: false })
          .limit(1),
      ]),
      'Slack',
    )
    if (settings.error) throw new Error(settings.error.message)
    if (health.error) throw new Error(health.error.message)
    const connected = !!(settings.data as { slack_bot_token_ref: string | null } | null)?.slack_bot_token_ref
    const latest = ((health.data ?? []) as Array<{ status: string; message: string | null; checked_at: string }>)[0] ?? null
    return slackGap({ projectId, connected, latest }, now)
  } catch (err) {
    return { ...slackGap({ projectId, connected: null, latest: null }, now), summary: `Mushi Mushi could not read the Slack connection (${why(err)}).` }
  }
}

async function budgetGap(db: Db, projectId: string, now: Date): Promise<SetupGap> {
  try {
    return llmBudgetGap(projectId, await within(readLlmBudgetState(db as never, projectId, now), 'AI budget'))
  } catch (err) {
    return { ...llmBudgetGap(projectId, undefined), summary: `Mushi Mushi could not read this month's AI spend (${why(err)}).` }
  }
}

/** Every app-owner check for one app. Each check settles on its own. */
export async function checkProject(db: Db, project: DispatcherProject, deps: SetupGapsDeps): Promise<ProjectGaps> {
  const now = deps.now()
  // Out of credits is its own answer (agent-credits.ts); a failed read is "not out".
  const credits = await within(loadAgentCredits(db as never, null, [project.id], now), 'fix agent credits').catch(() => null)
  const [github, followupRead, dispatch, deploy, slack, budget] = await Promise.all([
    githubGaps(db, project.id, deps),
    followupGap(db, project),
    dispatchGap(db, project, now, deps, credits),
    deployEventsGap(db, project.id, now),
    slackTokenGap(db, project.id, now),
    budgetGap(db, project.id, now),
  ])
  // "Their Cursor key is active" is not the whole truth while the agents are out of credits.
  const followup = withFollowupCredits(followupRead, credits)
  // A token that can do too much breaks nothing, so it comes after every gap that does.
  const isScopes = (g: SetupGap) => g.id === 'github_token_scopes'
  return {
    projectId: project.id,
    name: project.name,
    checkedAt: now.toISOString(),
    gaps: sortGaps(forAudience([...github.filter((g) => !isScopes(g)), followup, dispatch, deploy, slack, budget, ...github.filter(isScopes)], 'app_owner')),
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length)
  let next = 0
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++
        out[i] = await fn(items[i])
      }
    }),
  )
  return out
}

export interface LoadSetupGapsOptions {
  /** Re-check now (not more than once a minute per app). */
  refresh?: boolean
  /**
   * false: never wait for a live check. An app with no answer under a day old
   * is checked in the background and left out of this answer (Home uses this,
   * so it never waits on GitHub). Default true.
   */
  waitForLive?: boolean
}

/**
 * Each app's setup gaps: this isolate's cache, else the stored answer (under
 * 10 minutes as is, under a day shown and re-checked in the background), else
 * a live check. Callers check access first. Shared by GET /v1/admin/setup-gaps
 * and GET /v1/admin/health-checks (health-checks.ts route).
 */
export async function loadSetupGaps(db: Db, projects: DispatcherProject[], deps: SetupGapsDeps = defaultSetupGapsDeps, opts: LoadSetupGapsOptions = {}): Promise<ProjectGaps[]> {
  const refresh = opts.refresh === true
  const waitForLive = opts.waitForLive !== false
  const nowMs = deps.now().getTime()
  const stored = refresh ? new Map<string, { value: ProjectGaps; at: number }>() : await readStored(db, projects.map((p) => p.id))
  const checkAndStore = async (p: DispatcherProject): Promise<ProjectGaps> => {
    const fresh = await checkProject(db, p, deps)
    cache.set(p.id, fresh, deps.now().getTime())
    await storeResult(db, fresh)
    return fresh
  }
  const inBackground = (p: DispatcherProject) => {
    if (refreshing.has(p.id)) return
    refreshing.add(p.id)
    runInBackground(checkAndStore(p).finally(() => refreshing.delete(p.id)), 'setup-gaps-refresh')
  }
  const results = await mapLimit(projects, PROJECT_CONCURRENCY, async (p): Promise<ProjectGaps | null> => {
    const hit = cache.get(p.id, nowMs)
    if (hit && (!refresh || nowMs - hit.at < REFRESH_MIN_MS)) return hit.value
    const last = stored.get(p.id)
    if (last && nowMs - last.at < SETUP_GAPS_CACHE_MS) {
      cache.set(p.id, last.value, last.at)
      return last.value
    }
    if (last && nowMs - last.at < STORED_STALE_MAX_MS) {
      // Show the last answer now; the next visit sees the re-check.
      inBackground(p)
      return last.value
    }
    if (!waitForLive) {
      inBackground(p)
      return null
    }
    return await checkAndStore(p)
  })
  return results.filter((r): r is ProjectGaps => r !== null)
}

export function registerSetupGapsRoutes(app: Hono<{ Variables: Variables }>, deps: SetupGapsDeps = defaultSetupGapsDeps): void {
  app.get('/v1/admin/setup-gaps', jwtAuth, async (c: Ctx) => {
    const db = getServiceClient()
    const userId = c.get('userId') as string
    const requested = c.req.query('projectId') ?? undefined
    // Access first: the cache is read only for apps the caller may open.
    let ids: string[]
    if (requested) {
      if (!UUID_RE.test(requested)) return c.json({ ok: false, error: { code: 'VALIDATION_ERROR', message: 'projectId is not a uuid.' } }, 400)
      const access = await userCanAccessProject(db, userId, requested)
      if (!access.allowed) return c.json({ ok: false, error: { code: 'NOT_FOUND', message: 'Project not found' } }, 404)
      ids = [requested]
    } else {
      ids = await enumerateAccessibleProjectIds(c, db, userId)
    }
    const truncated = ids.length > MAX_PROJECTS
    ids = ids.slice(0, MAX_PROJECTS)
    if (ids.length === 0) return c.json({ ok: true, data: { generatedAt: deps.now().toISOString(), projects: [], counts: countByStatus([]), truncated: false } })

    const { data: projectRows, error } = await db.from('projects').select('id, name, organization_id, owner_id').in('id', ids)
    if (error) return dbError(c, error)
    const projects = (projectRows ?? []) as DispatcherProject[]
    const results = await loadSetupGaps(db, projects, deps, { refresh: c.req.query('refresh') === '1' })
    const all = results.flatMap((r) => r.gaps)
    slog.info('setup gaps read', { projects: results.length, ...countByStatus(all) })
    return c.json({
      ok: true,
      data: {
        generatedAt: deps.now().toISOString(),
        projects: results.sort((a, b) => a.name.localeCompare(b.name)),
        counts: countByStatus(all),
        truncated,
      },
    })
  })
}
