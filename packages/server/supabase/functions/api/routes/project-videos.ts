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
 *   PUT    /v1/admin/projects/:id/videos/voices            (mcp:write) { ref, app, lang, line, current, options } → { voices } a set replaces the one before and clears its pick
 *   GET    /v1/admin/projects/:id/videos/voices?ref=…      (mcp:read)  → { voices } with audio, or null
 *   GET    /v1/admin/projects/:id/videos/voices/picks      (mcp:read)  → { picks } every set, no audio
 *   POST   /v1/admin/projects/:id/videos/voices/pick       (mcp:write) { ref, id } → { ref, pick, pickedAt }; id null clears it
 *
 * Mushi never renders video: Lazycow Studio makes it on the person's computer and sends it here
 * (docs/integrations/lazycow-release-kit.md).
 */

import type { Context, Hono, MiddlewareHandler } from 'npm:hono@4'
import { z } from 'npm:zod@3'
import type { Variables } from '../types.ts'
import { adminOrApiKey } from '../../_shared/auth.ts'
import { boundedArray } from '../../_shared/bounded-array.ts'
import { getServiceClient } from '../../_shared/db.ts'
import { log } from '../../_shared/logger.ts'
import { errorForLog } from '../../_shared/log-error.ts'
import { toPublicSupabaseUrl } from '../../_shared/public-url.ts'
import { readBodyCapped } from '../../_shared/read-body-capped.ts'
import { getVoices, listPicks, MAX_VOICES, MIN_VOICES, pickVoice, putVoices, VOICE_LANGS, voiceAudioProblem } from '../../_shared/project-video-voices.ts'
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
/** 16 samples of 90,000 bytes in base64 are 1.92 MB; the rest is for their names. */
const MAX_VOICES_BODY_BYTES = 2_500_000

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

const REF = z.string().trim().min(1).max(120)
const VOICE_ID = z.string().min(1).max(300)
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
  ref: REF,
  take: z.number().int().min(0).max(1_000_000).nullable().optional(),
})

const voicesSchema = z.object({
  ref: REF,
  app: z.string().trim().min(1).max(80),
  lang: z.enum(VOICE_LANGS),
  line: z.string().trim().min(1).max(300),
  current: VOICE_ID.nullable(),
  options: boundedArray(
    z.object({
      id: VOICE_ID,
      name: z.string().trim().min(1).max(80),
      group: z.string().trim().min(1).max(60),
      paid: z.boolean(),
      audio: z.string().superRefine((audio, ctx) => {
        const message = voiceAudioProblem(audio)
        if (message) ctx.addIssue({ code: 'custom', message })
      }),
    }),
    MAX_VOICES,
    { min: MIN_VOICES },
  ).refine((all) => new Set(all.map((o) => o.id)).size === all.length, 'each voice needs its own id'),
})
const pickSchema = z.object({ ref: REF, id: VOICE_ID.nullable() })

export function registerProjectVideoRoutes(app: Hono<{ Variables: Variables }>, deps: ProjectVideoRouteDeps = defaultProjectVideoRouteDeps): void {
  // Literal paths: the route manifest reads them as written.
  app.get('/v1/admin/projects/:id/videos', deps.readAuth, (c) => withProject(c, deps, 'read', getVideos))
  app.post('/v1/admin/projects/:id/videos', deps.writeAuth, (c) => withProject(c, deps, 'write', postVideo))
  app.post('/v1/admin/projects/:id/videos/:vid/finalize', deps.writeAuth, (c) => withProject(c, deps, 'write', postFinalize))
  app.delete('/v1/admin/projects/:id/videos/:vid', deps.writeAuth, (c) => withProject(c, deps, 'write', removeVideo))
  app.put('/v1/admin/projects/:id/videos/voices', deps.writeAuth, (c) => withProject(c, deps, 'write', putVoiceSet))
  app.get('/v1/admin/projects/:id/videos/voices', deps.readAuth, (c) => withProject(c, deps, 'read', getVoiceSet))
  app.get('/v1/admin/projects/:id/videos/voices/picks', deps.readAuth, (c) => withProject(c, deps, 'read', getVoicePicks))
  app.post('/v1/admin/projects/:id/videos/voices/pick', deps.writeAuth, (c) => withProject(c, deps, 'write', postVoicePick))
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
    const viewer = denyViewerWrite(c, (access.role as string | null | undefined) ?? null, 'change app videos or their voices')
    if (viewer) return viewer
  }
  try {
    return await handler(c, deps, db, projectId)
  } catch (err) {
    if (err instanceof VideosMigrationPending) return jsonError(c, 'MIGRATION_PENDING', err.message, 409)
    vlog.warn('app video request failed', { projectId, err: errorForLog(err) })
    return jsonError(c, 'DB_ERROR', 'The app videos could not be read or saved. Try again in a moment.', 500)
  }
}

/** The 400 for a body that does not fit: which fields and why, never their values. */
const invalid = (c: Context, what: string, error: z.ZodError): Response =>
  jsonError(c, 'VALIDATION_ERROR', what, 400, { issues: error.issues.slice(0, 10).map((i) => ({ path: i.path.join('.'), message: i.message })) })

const REFUSAL_STATUS = { NOT_FOUND: 404, TOO_MANY: 400, ASSET_REFUSED: 409 } as const
const refusal = (c: Context, r: VideoRefusal['refused']): Response => jsonError(c, r.code, r.message, REFUSAL_STATUS[r.code])

async function getVideos(c: Context, deps: ProjectVideoRouteDeps, db: Db, projectId: string): Promise<Response> {
  return c.json({ ok: true, data: { videos: await listVideos(db, projectId, VIEW_URL_TTL_SEC, deps.publicUrl) } })
}

async function postVideo(c: Context, deps: ProjectVideoRouteDeps, db: Db, projectId: string): Promise<Response> {
  const parsed = createSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return invalid(c, 'That video is not valid.', parsed.error)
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

async function putVoiceSet(c: Context, deps: ProjectVideoRouteDeps, db: Db, projectId: string): Promise<Response> {
  const text = await readBodyCapped(c.req.raw, MAX_VOICES_BODY_BYTES)
  if (text === null) return jsonError(c, 'PAYLOAD_TOO_LARGE', 'These voices are too large. Send at most 16, each up to 90,000 bytes.', 413)
  let said: unknown = null
  try {
    said = JSON.parse(text)
  } catch { /* the schema answers it */ }
  const parsed = voicesSchema.safeParse(said)
  if (!parsed.success) return invalid(c, 'Those voices are not valid.', parsed.error)
  const r = await putVoices(db, projectId, parsed.data, deps.now())
  return 'refused' in r ? refusal(c, r.refused) : c.json({ ok: true, data: { voices: r } })
}

async function getVoiceSet(c: Context, _deps: ProjectVideoRouteDeps, db: Db, projectId: string): Promise<Response> {
  const ref = REF.safeParse(c.req.query('ref'))
  if (!ref.success) return jsonError(c, 'VALIDATION_ERROR', 'ref must be 1 to 120 characters.', 400)
  return c.json({ ok: true, data: { voices: await getVoices(db, projectId, ref.data) } })
}

async function getVoicePicks(c: Context, _deps: ProjectVideoRouteDeps, db: Db, projectId: string): Promise<Response> {
  return c.json({ ok: true, data: { picks: await listPicks(db, projectId) } })
}

async function postVoicePick(c: Context, deps: ProjectVideoRouteDeps, db: Db, projectId: string): Promise<Response> {
  const parsed = pickSchema.safeParse(await c.req.json().catch(() => null))
  if (!parsed.success) return invalid(c, 'That pick is not valid.', parsed.error)
  const r = await pickVoice(db, projectId, parsed.data.ref, parsed.data.id, deps.now())
  if (r === 'no-set') return jsonError(c, 'NOT_FOUND', 'No voices to compare for this video.', 404)
  if (r === 'no-voice') return jsonError(c, 'VALIDATION_ERROR', 'That voice is not one of the voices for this video.', 400)
  return c.json({ ok: true, data: r })
}
