/**
 * pq-readiness.ts — post-quantum readiness by layer (ADR 0136), Security › Encryption.
 * Served by `api-more` (the Security page's groups; api's upload budget); `api` forwards these paths.
 *
 *   GET  /v1/admin/projects/:id/pq-readiness       jwtAuth, any member
 *        { available: false } while release flag pq_readiness is off for the app; otherwise the
 *        latest run as one row per layer: state, one sentence, findings (file:line, fix prompt).
 *   POST /v1/admin/projects/:id/pq-readiness/run   jwtAuth, owner or admin, 6/h per app
 *        Runs the check now in the background (202). The daily radar run also runs it.
 *
 * Mushi Mushi checks and explains; it never encrypts, proxies, rotates keys or changes a setting.
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import { jwtAuth } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import { runInBackground } from '../../_shared/background.ts'
import { releaseFlagOn } from '../../_shared/rollout.ts'
import { claimTenantRateLimit } from '../../_shared/tenant-observability.ts'
import { PQ_FLAG, PQ_RUNS_PER_HOUR, readPqReadiness, runPqCheck, type PqRunDeps } from '../../_shared/pq-check/run.ts'
import { defaultPqRunDeps } from '../../_shared/pq-check/default-deps.ts'
import { jsonError, userCanAccessProject } from '../shared.ts'
import type { Variables } from '../types.ts'

const plog = log.child('pq-readiness')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

type Db = ReturnType<typeof getServiceClient>

export interface PqRouteDeps {
  getServiceClient: () => Db
  jwtAuth: MiddlewareHandler
  userCanAccessProject: typeof userCanAccessProject
  flagOn: (db: Db, projectId: string) => Promise<boolean>
  claimRateLimit: typeof claimTenantRateLimit
  runInBackground: typeof runInBackground
  run: typeof runPqCheck
  read: typeof readPqReadiness
  pq: PqRunDeps
  now: () => Date
}

export const defaultPqRouteDeps: PqRouteDeps = {
  getServiceClient,
  jwtAuth: jwtAuth as MiddlewareHandler,
  userCanAccessProject,
  flagOn: (db, projectId) => releaseFlagOn(db as never, projectId, PQ_FLAG).catch(() => false),
  claimRateLimit: claimTenantRateLimit,
  runInBackground,
  run: runPqCheck,
  read: readPqReadiness,
  pq: defaultPqRunDeps,
  now: () => new Date(),
}

async function access(c: Context, deps: PqRouteDeps, db: Db): Promise<{ projectId: string; role: string | null } | Response> {
  const projectId = c.req.param('id') ?? ''
  if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'id must be a uuid', 400)
  const a = await deps.userCanAccessProject(db, c.get('userId') as string, projectId)
  if (!a.allowed) return jsonError(c, 'NOT_FOUND', 'Project not found', 404)
  return { projectId, role: (a.role as string | null | undefined) ?? null }
}

export function registerPqReadinessRoutes(app: Hono<{ Variables: Variables }>, deps: PqRouteDeps = defaultPqRouteDeps): void {
  app.get('/v1/admin/projects/:id/pq-readiness', deps.jwtAuth, async (c) => {
    const db = deps.getServiceClient()
    const a = await access(c, deps, db)
    if (a instanceof Response) return a
    if (!(await deps.flagOn(db, a.projectId))) return c.json({ ok: true, data: { available: false } })
    try {
      return c.json({ ok: true, data: await deps.read(db, a.projectId) })
    } catch (err) {
      plog.error('pq readiness read failed', { projectId: a.projectId, err: (err as Error)?.message })
      return jsonError(c, 'PQ_READ_FAILED', 'The encryption check could not be read. Try again in a minute.', 500)
    }
  })

  app.post('/v1/admin/projects/:id/pq-readiness/run', deps.jwtAuth, async (c) => {
    const db = deps.getServiceClient()
    const a = await access(c, deps, db)
    if (a instanceof Response) return a
    if (a.role !== 'owner' && a.role !== 'admin') return jsonError(c, 'FORBIDDEN', 'Only an owner or admin of this app can run the encryption check.', 403)
    if (!(await deps.flagOn(db, a.projectId))) return jsonError(c, 'NOT_AVAILABLE', 'The encryption check is not on for this app yet.', 404)
    const rate = await deps.claimRateLimit(db as never, `project:${a.projectId}:pq_readiness`, PQ_RUNS_PER_HOUR, 3600)
    if (!rate.allowed) {
      c.header('Retry-After', String(rate.retryAfterSec ?? 3600))
      return jsonError(c, 'RATE_LIMITED', `An app can be checked ${PQ_RUNS_PER_HOUR} times an hour.`, 429)
    }
    const projectId = a.projectId
    deps.runInBackground(
      deps.run(db, projectId, deps.pq, 'manual').catch((err) => plog.error('pq readiness run failed', { projectId, err: (err as Error)?.message })),
      'pq-readiness-run',
    )
    return c.json({ ok: true, data: { queued: true, projectId, startedAt: deps.now().toISOString() } }, 202)
  })
}
