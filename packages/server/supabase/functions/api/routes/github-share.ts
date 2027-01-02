/**
 * FILE: packages/server/supabase/functions/api/routes/github-share.ts
 * PURPOSE: "Use the same GitHub access as <app>" (owner, 2026-12-01: "stop
 *          making it a hassle"). When an app cannot reach its repo while
 *          another app the same person owns or administers can, one press
 *          gives this app that access. Nobody pastes a token. Served by
 *          `api-loop` (`api` forwards the paths).
 *
 *   GET  /v1/admin/projects/:pid/github/share-candidates
 *        { repo ("owner/repo" | null), candidate: { projectId, name, via:
 *          app | token } | null }. The candidate is checked on the server
 *        before it is offered: an App installation must list this repo, a
 *        token must have push on it (every token reads a public repo).
 *   POST /v1/admin/projects/:pid/github/share-from { sourceProjectId }
 *        { via, probe: { status, detail } }. Owner or admin of BOTH apps.
 *        - via `app`: the other app's GitHub App installation reaches this
 *          repo, so this app's repo row gets that installation (what
 *          "Finish connecting" does after a trip to GitHub).
 *        - via `token`: the other app's stored token is copied, inside the
 *          server, into this app's own Vault name
 *          (settingsSecretName(projectId, 'github', 'github_installation_token_ref'))
 *          and the column points at it.
 *        The value never leaves the server and is never returned or logged.
 *        An audit entry is written, and the GitHub check runs again at once
 *        (a new integration_health_history row).
 *
 * Console session only (jwtAuth): it moves a credential between apps.
 */

import type { Hono } from 'npm:hono@4'
import type { Variables } from '../types.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { jwtAuth } from '../../_shared/auth.ts'
import { logAudit } from '../../_shared/audit.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { mintInstallationToken, parseGithubRepoUrl, type GithubRepoRef } from '../../_shared/github.ts'
import { dereferenceMaybeVault, storeSettingsSecret } from '../../_shared/settings-secrets.ts'
import { shareSourceOrder, type ShareSource } from '../../_shared/connections-health.ts'
import { retryAfter } from '../../_shared/retry-after.ts'
import { callerCanAccessProject, callerCanAccessProjects, enumerateAccessibleProjectIds, jsonError } from '../shared.ts'

const slog = log.child('github-share')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
/** Other apps read per check: one person rarely runs more. */
const MAX_SOURCES = 25
/** GitHub checks per lookup, so a long list never waits on 25 round trips. */
const MAX_PROBES = 6
const SHARES_PER_HOUR = 10
/** A refused read is not "no repo" and not "no access": it is said as what it is. */
const UNREAD = 'unread' as const
const SAFE_UNREAD_TEXT = "Mushi Mushi could not read the apps' GitHub settings. Try again."

type Db = ReturnType<typeof getServiceClient>

interface TargetRepo {
  ref: GithubRepoRef
  /** The project_repos row to give an installation to; null when the repo is only the legacy setting. */
  rowId: string | null
}

/** This app's repo: its primary repo row, else the first row, else the legacy setting. */
async function targetRepo(db: Db, projectId: string): Promise<TargetRepo | null | typeof UNREAD> {
  const [{ data: rows, error: rowsError }, { data: settings, error: settingsError }] = await Promise.all([
    db.from('project_repos').select('id, repo_url, is_primary').eq('project_id', projectId),
    db.from('project_settings').select('github_repo_url').eq('project_id', projectId).maybeSingle(),
  ])
  if (rowsError || settingsError) return UNREAD
  const list = ((rows ?? []) as Array<{ id: string; repo_url: string | null; is_primary: boolean | null }>).filter((r) => r.repo_url)
  const row = list.find((r) => r.is_primary) ?? list[0] ?? null
  const ref = parseGithubRepoUrl(row?.repo_url ?? (settings as { github_repo_url?: string | null } | null)?.github_repo_url ?? null)
  return ref ? { ref, rowId: row?.id ?? null } : null
}

/** The other apps this person owns or administers, with the GitHub access each has stored. */
async function managedSources(c: Parameters<typeof callerCanAccessProjects>[0], db: Db, userId: string, exclude: string): Promise<ShareSource[] | typeof UNREAD> {
  const ids = (await enumerateAccessibleProjectIds(c, db, userId)).filter((id) => id !== exclude).slice(0, MAX_SOURCES)
  if (ids.length === 0) return []
  const roles = await callerCanAccessProjects(c, db, userId, ids)
  const managed = ids.filter((id) => {
    const a = roles.get(id)
    return a?.allowed && (a.role === 'owner' || a.role === 'admin')
  })
  if (managed.length === 0) return []
  const [{ data: projects, error: projectsError }, { data: settings, error: settingsError }, { data: repos, error: reposError }] = await Promise.all([
    db.from('projects').select('id, name').in('id', managed),
    db.from('project_settings').select('project_id, github_installation_token_ref').in('project_id', managed),
    db.from('project_repos').select('project_id, repo_url, github_app_installation_id').in('project_id', managed),
  ])
  if (projectsError || settingsError || reposError) return UNREAD
  return shareSourceOrder({
    projects: (projects ?? []) as Array<{ id: string; name: string | null }>,
    settings: (settings ?? []) as Array<{ project_id: string; github_installation_token_ref: string | null }>,
    repos: (repos ?? []) as Array<{ project_id: string; repo_url: string | null; github_app_installation_id: number | null }>,
  })
}

/** An App installation is written to this app's repo row, so without a row only a token can be shared. */
const usableFor = (sources: ShareSource[], target: TargetRepo) => sources.filter((s) => s.via === 'token' || target.rowId)

/** The source's access as a usable token, or null when it no longer works. Never logged. */
async function sourceToken(db: Db, source: ShareSource): Promise<string | null> {
  if (source.via === 'app') return await mintInstallationToken(source.installationId!).catch(() => null)
  return await dereferenceMaybeVault(db, source.tokenRef ?? null).catch(() => null)
}

const ghHeaders = (token: string) => ({ Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' })

/**
 * This access can WRITE to the repo, not merely read it: every token reads a
 * public repo, so a plain GET /repos would pass for access that 404s on every
 * push. An App installation must list the repo among its repositories; a
 * stored token must have push permission on it.
 */
async function reaches(token: string, ref: GithubRepoRef, via: 'app' | 'token'): Promise<boolean> {
  const full = `${ref.owner}/${ref.repo}`.toLowerCase()
  if (via === 'app') {
    for (let page = 1; page <= 3; page++) {
      const res = await fetch(`https://api.github.com/installation/repositories?per_page=100&page=${page}`, { headers: ghHeaders(token), signal: AbortSignal.timeout(8_000) }).catch(() => null)
      if (!res?.ok) return false
      const j = (await res.json().catch(() => null)) as { repositories?: Array<{ full_name?: string }> } | null
      const list = j?.repositories ?? []
      if (list.some((r) => r.full_name?.toLowerCase() === full)) return true
      if (list.length < 100) return false
    }
    return false
  }
  const res = await fetch(`https://api.github.com/repos/${ref.owner}/${ref.repo}`, { headers: ghHeaders(token), signal: AbortSignal.timeout(8_000) }).catch(() => null)
  if (!res?.ok) return false
  const j = (await res.json().catch(() => null)) as { permissions?: { push?: boolean } } | null
  return j?.permissions?.push === true
}

/** The first source (same GitHub owner first) whose access reaches the repo. */
async function firstWorking(db: Db, sources: ShareSource[], ref: GithubRepoRef): Promise<{ source: ShareSource; token: string } | null> {
  const owner = ref.owner.toLowerCase()
  const ordered = [...sources].sort((a, b) => Number(b.repoOwners.includes(owner)) - Number(a.repoOwners.includes(owner)))
  for (const source of ordered.slice(0, MAX_PROBES)) {
    const token = await sourceToken(db, source)
    if (token && (await reaches(token, ref, source.via))) return { source, token }
  }
  return null
}

export function registerGithubShareRoutes(app: Hono<{ Variables: Variables }>): void {
  app.get('/v1/admin/projects/:pid/github/share-candidates', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const db = getServiceClient()
    const access = await callerCanAccessProject(c, db, userId, projectId)
    if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'Not a member of this project', 403)
    const target = await targetRepo(db, projectId)
    if (target === UNREAD) return jsonError(c, 'DB_ERROR', SAFE_UNREAD_TEXT, 500)
    const repo = target ? `${target.ref.owner}/${target.ref.repo}` : null
    // Only someone who may change this app's access is offered the button.
    if (!target || (access.role !== 'owner' && access.role !== 'admin')) return c.json({ ok: true, data: { repo, candidate: null } })
    const sources = await managedSources(c, db, userId, projectId)
    if (sources === UNREAD) return jsonError(c, 'DB_ERROR', SAFE_UNREAD_TEXT, 500)
    const found = await firstWorking(db, usableFor(sources, target), target.ref)
    return c.json({
      ok: true,
      data: { repo, candidate: found ? { projectId: found.source.projectId, name: found.source.name, via: found.source.via } : null },
    })
  })

  app.post('/v1/admin/projects/:pid/github/share-from', jwtAuth, async (c) => {
    const userId = c.get('userId') as string
    const projectId = c.req.param('pid')!
    const body = (await c.req.json().catch(() => null)) as { sourceProjectId?: unknown } | null
    const sourceId = typeof body?.sourceProjectId === 'string' ? body.sourceProjectId.trim().toLowerCase() : ''
    if (!UUID_RE.test(sourceId) || sourceId === projectId.toLowerCase()) return jsonError(c, 'VALIDATION_ERROR', 'Name the other app: sourceProjectId.')
    const db = getServiceClient()
    // Owner or admin of BOTH apps: it moves one app's access to another.
    const [mine, theirs] = await Promise.all([
      callerCanAccessProject(c, db, userId, projectId),
      callerCanAccessProject(c, db, userId, sourceId),
    ])
    if (!mine.allowed || !theirs.allowed) return jsonError(c, 'FORBIDDEN', 'You need access to both apps.', 403)
    const admin = (r: string | null) => r === 'owner' || r === 'admin'
    if (!admin(mine.role) || !admin(theirs.role)) return jsonError(c, 'FORBIDDEN', 'Only an owner or admin of both apps can share GitHub access.', 403)
    const rate = await claimTenantRateLimit(db, `project:${projectId}:github_share`, SHARES_PER_HOUR, 3600)
    if (!rate.allowed) return retryAfter(rate.retryAfterSec ?? 3600, jsonError(c, 'RATE_LIMITED', `At most ${SHARES_PER_HOUR} tries an hour.`, 429))
    const target = await targetRepo(db, projectId)
    if (target === UNREAD) return jsonError(c, 'DB_ERROR', SAFE_UNREAD_TEXT, 500)
    if (!target) return jsonError(c, 'NO_REPO', "Link this app's GitHub repo first (Integrations, GitHub).", 409)

    const sources = await managedSources(c, db, userId, projectId)
    if (sources === UNREAD) return jsonError(c, 'DB_ERROR', SAFE_UNREAD_TEXT, 500)
    // The App first (short-lived tokens, nothing copied), then a stored token; only one that reaches this repo.
    const usable = usableFor(sources.filter((s) => s.projectId === sourceId), target)
    const found = await firstWorking(db, usable, target.ref)
    if (!found) {
      return jsonError(c, 'SOURCE_CANNOT_REACH', `That app's GitHub access cannot open ${target.ref.owner}/${target.ref.repo}. Connect GitHub for this app instead.`, 409)
    }

    if (found.source.via === 'app') {
      const { error } = await db.from('project_repos').update({ github_app_installation_id: found.source.installationId }).eq('id', target.rowId!).eq('project_id', projectId)
      if (error) return jsonError(c, 'DB_ERROR', 'Mushi Mushi could not save the access. Try again.', 500)
    } else {
      let ref: string
      try {
        ref = await storeSettingsSecret(db, projectId, 'github', 'github_installation_token_ref', found.token)
      } catch {
        return jsonError(c, 'VAULT_ERROR', 'Mushi Mushi could not save the access. Try again.', 500)
      }
      const { error } = await db.from('project_settings').upsert({ project_id: projectId, github_installation_token_ref: ref }, { onConflict: 'project_id' })
      if (error) return jsonError(c, 'DB_ERROR', 'Mushi Mushi could not save the access. Try again.', 500)
      // An installation on the repo row is used before the stored token (resolveProjectGithubToken), so the
      // old one goes: with it left there, every call would still go out with the access that did not work.
      if (target.rowId) {
        const { error: rowError } = await db.from('project_repos').update({ github_app_installation_id: null }).eq('id', target.rowId).eq('project_id', projectId)
        if (rowError) return jsonError(c, 'DB_ERROR', 'Mushi Mushi could not save the access. Try again.', 500)
      }
    }

    await logAudit(db, projectId, userId, 'settings.updated', 'github_access', projectId, {
      githubAccessFrom: sourceId,
      via: found.source.via,
    }).catch(() => null)

    // The GitHub check runs again now (GET the repo with the access this app now has), so every card
    // shows the new answer. Not probeIntegration: it would pull every probe into this function's upload.
    const started = Date.now()
    const ok = await reaches(found.token, target.ref, found.source.via)
    const probe = { status: ok ? ('ok' as const) : ('down' as const), detail: ok ? '' : 'GitHub refused the shared access.', httpStatus: 0, latencyMs: Date.now() - started }
    {
      const { error } = await db.from('integration_health_history').insert({
        project_id: projectId,
        kind: 'github',
        status: probe.status,
        latency_ms: probe.latencyMs,
        message: probe.detail || (probe.httpStatus ? `HTTP ${probe.httpStatus}` : null),
        source: 'manual',
      })
      if (error) slog.error('integration_health_history insert failed', { projectId, err: errorForLog(error) })
    }
    return c.json({ ok: true, data: { via: found.source.via, from: found.source.name, probe: { status: probe.status, detail: probe.detail } } })
  })
}
