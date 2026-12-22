/**
 * FILE: packages/server/supabase/functions/api/routes/project-videos.ts
 * PURPOSE: App videos (ADR 0074, note of 2026-12-22): finished videos of an app,
 *          shown in the console under Releases → App videos, no release needed.
 *          Served by `api-loop` (api forwards these paths).
 *
 * A key needs the scope in brackets, or `videos:write`: the narrow key "Connect Lazycow" makes.
 *
 *   GET    /v1/admin/projects/:id/videos                   (mcp:read)  → { videos } ready ones, newest first, links signed for 1 h
 *   POST   /v1/admin/projects/:id/videos                   (mcp:write) { title, app, format, file, source, ref, take? } → { video, upload | null }
 *   POST   /v1/admin/projects/:id/videos/:vid/finalize     (mcp:write) after the PUT: size and hash checked → { video }
 *   DELETE /v1/admin/projects/:id/videos/:vid              (mcp:write) the file and its row
 *
 * Mushi never renders video: Lazycow Studio makes it on the person's computer and sends it here
 * (docs/integrations/lazycow-release-kit.md).
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import type { Variables } from '../types.ts'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import { toPublicSupabaseUrl } from '../../_shared/public-url.ts'
import {
  deleteVideo,
  finalizeVideo,
  listVideos,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_MS,
  reserveVideo,
  VIDEO_FORMATS,
  VIDEO_MIME,
  VIDEO_SOURCES,
  VideosMigrationPending,
  type VideoRefusal,
} from '../../_shared/project-videos.ts'
import { callerCanAccessProject, jsonError } from '../shared.ts'
import { denyViewerWrite } from '../viewer-gate.ts'

const vlog = log.child('project-videos')
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const VIEW_URL_TTL_SEC = 3600

type Db = ReturnType<typeof getServiceClient>

export interface ProjectVideoRouteDeps {
  getServiceClient: () => Db
  readAuth: MiddlewareHandler
  writeAuth: MiddlewareHandler
  callerCanAccessProject: typeof callerCanAccessProject
  publicUrl: (u: string) => string
  now: () => Date
}

export const defaultProjectVideoRouteDeps: ProjectVideoRouteDeps = {
  getServiceClient,
  readAuth: adminOrApiKey({ scope: ['mcp:read', 'videos:write'] }) as MiddlewareHandler,
  writeAuth: adminOrApiKey({ scope: ['mcp:write', 'videos:write'] }) as MiddlewareHandler,
  callerCanAccessProject,
  publicUrl: (u) => toPublicSupabaseUrl(u),
  now: () => new Date(),
}

const createSchema = z.object({
  title: z.string().trim().min(1).max(120),
  app: z.string().trim().min(1).max(80),
  format: z.enum(VIDEO_FORMATS),
  file: z.object({
    name: z.string().min(1).max(120),
    mime: z.literal(VIDEO_MIME),
    bytes: z.number().int().positive().max(MAX_VIDEO_BYTES),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
    width: z.number().int().positive().max(8192),
    height: z.number().int().positive().max(8192),
    durationMs: z.number().int().positive().max(MAX_VIDEO_MS),
  }),
  source: z.enum(VIDEO_SOURCES),
  ref: z.string().trim().min(1).max(120),
  take: z.number().int().min(0).max(1_000_000).nullable().optional(),
})

export function registerProjectVideoRoutes(app: Hono<{ Variables: Variables }>, deps: ProjectVideoRouteDeps = defaultProjectVideoRouteDeps): void {
  // Literal paths: the route manifest reads them as written.
  app.get('/v1/admin/projects/:id/videos', deps.readAuth, (c) => withProject(c, deps, 'read', getVideos))
  app.post('/v1/admin/projects/:id/videos', deps.writeAuth, (c) => withProject(c, deps, 'write', postVideo))
  app.post('/v1/admin/projects/:id/videos/:vid/finalize', deps.writeAuth, (c) => withProject(c, deps, 'write', postFinalize))
  app.delete('/v1/admin/projects/:id/videos/:vid', deps.writeAuth, (c) => withProject(c, deps, 'write', removeVideo))
}

type Handler = (c: Context, deps: ProjectVideoRouteDeps, db: Db, projectId: string) => Promise<Response>

async function withProject(c: Context, deps: ProjectVideoRouteDeps, mode: 'read' | 'write', handler: Handler): Promise<Response> {
  const projectId = c.req.param('id') ?? ''
  if (!UUID_RE.test(projectId)) return jsonError(c, 'VALIDATION_ERROR', 'id must be a uuid', 400)
  const vid = c.req.param('vid')
  if (vid !== undefined && !UUID_RE.test(vid)) return jsonError(c, 'VALIDATION_ERROR', 'vid must be a uuid', 400)
  const db = deps.getServiceClient()
  const access = await deps.callerCanAccessProject(c, db, c.get('userId') as string, projectId)
  if (!access.allowed) return jsonError(c, 'FORBIDDEN', 'You cannot read this project.', 403)
  if (mode === 'write') {
    const viewer = denyViewerWrite(c, (access.role as string | null | undefined) ?? null, 'add or delete app videos')
    if (viewer) return viewer
  }
  try {
    return await handler(c, deps, db, projectId)
  } catch (err) {
    if (err instanceof VideosMigrationPending) return jsonError(c, 'MIGRATION_PENDING', err.message, 409)
    vlog.warn('app video request failed', { projectId, err: String(err).slice(0, 200) })
    return jsonError(c, 'DB_ERROR', 'The app videos could not be read or saved. Try again in a moment.', 500)
  }
}

const REFUSAL_STATUS = { NOT_FOUND: 404, TOO_MANY: 400, ASSET_REFUSED: 409 } as const
const refusal = (c: Context, r: VideoRefusal['refused']): Response => jsonError(c, r.code, r.message, REFUSAL_STATUS[r.code])

async function getVideos(c: Context, deps: ProjectVideoRouteDeps, db: Db, projectId: string): Promise<Response> {
  return c.json({ ok: true, data: { videos: await listVideos(db, projectId, VIEW_URL_TTL_SEC, deps.publicUrl) } })
}

async function postVideo(c: Context, deps: ProjectVideoRouteDeps, db: Db, projectId: string): Promise<Response> {
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return jsonError(c, 'VALIDATION_ERROR', 'That video is not valid.', 400, { issues: parsed.error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message })) })
  const { file, take, ...said } = parsed.data
  const r = await reserveVideo(
    db,
    projectId,
    { ...said, take: take ?? null, bytes: file.bytes, sha256: file.sha256, width: file.width, height: file.height, durationMs: file.durationMs },
    { now: deps.now(), ttlSec: VIEW_URL_TTL_SEC, publicUrl: deps.publicUrl },
  )
  if ('refused' in r) return refusal(c, r.refused)
  if (!r.uploadUrl) return c.json({ ok: true, data: { video: r.video, upload: null } })
  return c.json({ ok: true, data: { video: r.video, upload: { url: r.uploadUrl, method: 'PUT', headers: { 'Content-Type': VIDEO_MIME } } } }, 201)
}

async function postFinalize(c: Context, deps: ProjectVideoRouteDeps, db: Db, projectId: string): Promise<Response> {
  const r = await finalizeVideo(db, projectId, c.req.param('vid')!, { ttlSec: VIEW_URL_TTL_SEC, publicUrl: deps.publicUrl })
  return 'refused' in r ? refusal(c, r.refused) : c.json({ ok: true, data: r })
}

async function removeVideo(c: Context, _deps: ProjectVideoRouteDeps, db: Db, projectId: string): Promise<Response> {
  return (await deleteVideo(db, projectId, c.req.param('vid')!)) ? c.json({ ok: true, data: { removed: true } }) : jsonError(c, 'NOT_FOUND', 'No such video in this app.', 404)
}
