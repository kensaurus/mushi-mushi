/**
 * FILE: packages/server/supabase/functions/_shared/project-videos.ts
 * PURPOSE: App videos (ADR 0074, note of 2026-12-22): finished MP4s kept with an
 *          app, no release needed. The database and storage part of
 *          api/routes/project-videos.ts, on the release kit's pattern: reserve
 *          a row and a signed upload URL, PUT, then finalize by size and hash.
 *
 * Files live in the private `release-kits` bucket under <project>/videos/.
 * A kit's folder is <project>/<kit uuid>/, and deleting a project empties
 * <project>/ whole (project-files.ts), so these files go with it.
 */

import { createHash } from 'node:crypto'
import { RELEASE_KITS_BUCKET } from './connectors/store-media.ts'
import type { getServiceClient } from './db.ts'
import { removeStoredFiles } from './storage-remove.ts'

type Db = ReturnType<typeof getServiceClient>

export const VIDEO_FORMATS = ['tall', 'wide', 'square', 'store'] as const
export const VIDEO_SOURCES = ['lazycow', 'upload'] as const
export const VIDEO_MIME = 'video/mp4'
export const MAX_VIDEO_BYTES = 100 * 1024 * 1024
export const MAX_VIDEO_MS = 120_000
/** Ready videos an app keeps. */
export const MAX_PROJECT_VIDEOS = 60
/** Uploads an app may have open at once; they are cleared after UNFINISHED_MS. */
export const MAX_UNFINISHED = 20
/** A signed upload URL works for 2 hours; a day later the upload is not coming back. */
export const UNFINISHED_MS = 24 * 3600_000

export interface NewVideo {
  title: string
  app: string
  format: (typeof VIDEO_FORMATS)[number]
  source: (typeof VIDEO_SOURCES)[number]
  ref: string
  take: number | null
  bytes: number
  sha256: string
  width: number
  height: number
  durationMs: number
}

interface VideoRow {
  id: string
  title: string
  app: string
  format: NewVideo['format']
  source: NewVideo['source']
  ref: string
  take: number | null
  storage_path: string
  bytes: number
  sha256: string
  width: number
  height: number
  duration_ms: number
  status: 'pending' | 'ready'
  created_at: string
}

/** One video as the API answers it. `url` is null until the file is stored and checked. */
export interface ProjectVideo {
  id: string
  title: string
  app: string
  format: NewVideo['format']
  ref: string
  take: number | null
  source: NewVideo['source']
  width: number
  height: number
  durationMs: number
  bytes: number
  status: 'pending' | 'ready'
  createdAt: string
  url: string | null
}

export type VideoRefusal = { refused: { code: 'NOT_FOUND' | 'TOO_MANY' | 'ASSET_REFUSED'; message: string } }

export class VideosMigrationPending extends Error {
  constructor(migration: string) {
    super(`App videos are not switched on for this server yet (migration ${migration}).`)
    this.name = 'VideosMigrationPending'
  }
}

const COLS = 'id, title, app, format, source, ref, take, storage_path, bytes, sha256, width, height, duration_ms, status, created_at'
const missing = (e: { code?: string } | null | undefined) => !!e && ['42P01', 'PGRST205', '42703', 'PGRST204'].includes(e.code ?? '')

/** Throws on a database error; a table that is not there yet names its migration. */
export function checkVideosDb(error: { code?: string; message?: string } | null | undefined, what: string, migration: string): void {
  if (missing(error)) throw new VideosMigrationPending(migration)
  if (error) throw new Error(`${what}: ${(error.message ?? '').slice(0, 160)}`)
}

const check = (error: Parameters<typeof checkVideosDb>[0], what: string): void => checkVideosDb(error, what, '20261222100000_project_videos')

export const videoPath = (projectId: string, videoId: string): string => `${projectId}/videos/${videoId}.mp4`

const tooMany = (): VideoRefusal => ({ refused: { code: 'TOO_MANY', message: `This app already has ${MAX_PROJECT_VIDEOS} videos, the most it can keep. Delete one you no longer need, then send this one again.` } })

function shape(r: VideoRow, url: string | null): ProjectVideo {
  return {
    id: r.id, title: r.title, app: r.app, format: r.format, ref: r.ref, take: r.take, source: r.source,
    width: r.width, height: r.height, durationMs: r.duration_ms, bytes: Number(r.bytes), status: r.status, createdAt: r.created_at, url,
  }
}

async function signed(db: Db, rows: readonly VideoRow[], ttlSec: number, publicUrl: (u: string) => string): Promise<ProjectVideo[]> {
  const ready = rows.filter((r) => r.status === 'ready')
  const urls = new Map<string, string>()
  if (ready.length) {
    const { data, error } = await db.storage.from(RELEASE_KITS_BUCKET).createSignedUrls(ready.map((r) => r.storage_path), ttlSec)
    if (error) throw new Error(`The videos could not be signed: ${String(error.message ?? '').slice(0, 160)}`)
    for (const s of (data ?? []) as Array<{ path?: string; signedUrl?: string }>) if (s.path && s.signedUrl) urls.set(s.path, publicUrl(s.signedUrl))
  }
  return rows.map((r) => shape(r, urls.get(r.storage_path) ?? null))
}

async function countOf(db: Db, projectId: string, status: 'pending' | 'ready'): Promise<number> {
  const { count, error } = await db.from('project_videos').select('id', { count: 'exact', head: true }).eq('project_id', projectId).eq('status', status)
  check(error, 'The videos could not be counted')
  return count ?? 0
}

/** The app's ready videos, newest first, each with a signed link. */
export async function listVideos(db: Db, projectId: string, ttlSec: number, publicUrl: (u: string) => string): Promise<ProjectVideo[]> {
  const { data, error } = await db.from('project_videos').select(COLS).eq('project_id', projectId).eq('status', 'ready').order('created_at', { ascending: false }).limit(MAX_PROJECT_VIDEOS)
  check(error, 'The videos could not be read')
  return signed(db, (data ?? []) as VideoRow[], ttlSec, publicUrl)
}

/** Remove uploads that were started and never finished: the file first, then its row. */
async function clearUnfinished(db: Db, projectId: string, now: Date): Promise<void> {
  const { data, error } = await db.from('project_videos').select('id, storage_path').eq('project_id', projectId).eq('status', 'pending').lt('created_at', new Date(now.getTime() - UNFINISHED_MS).toISOString()).limit(100)
  check(error, 'Unfinished uploads could not be read')
  const old = (data ?? []) as Array<{ id: string; storage_path: string }>
  if (!old.length) return
  const { error: rmErr } = await removeStoredFiles(db, RELEASE_KITS_BUCKET, old.map((r) => r.storage_path))
  // The rows stay while their files do; the next upload tries again.
  if (rmErr) return
  await db.from('project_videos').delete().in('id', old.map((r) => r.id)).eq('status', 'pending')
}

/**
 * Reserve a video and a signed upload URL. The same file again is not a second video: a ready one comes
 * back with no upload, an unfinished one gets a fresh URL and what the caller says about it now. A ready one from
 * Lazycow takes the name Lazycow has for it now; a file added by hand never renames it.
 */
export async function reserveVideo(
  db: Db,
  projectId: string,
  v: NewVideo,
  input: { now: Date; ttlSec: number; publicUrl: (u: string) => string },
): Promise<{ video: ProjectVideo; uploadUrl: string | null } | VideoRefusal> {
  await clearUnfinished(db, projectId, input.now)
  const bySha = async (): Promise<VideoRow | null> => {
    const { data, error } = await db.from('project_videos').select(COLS).eq('project_id', projectId).eq('sha256', v.sha256).maybeSingle()
    check(error, 'The videos could not be read')
    return (data as VideoRow | null) ?? null
  }
  let row = await bySha()
  if (row?.status !== 'ready') {
    if (await countOf(db, projectId, 'ready') >= MAX_PROJECT_VIDEOS) return tooMany()
    const said = {
      title: v.title, app: v.app, format: v.format, source: v.source, ref: v.ref, take: v.take, bytes: v.bytes,
      width: v.width, height: v.height, duration_ms: v.durationMs, created_at: input.now.toISOString(),
    }
    if (!row) {
      if (await countOf(db, projectId, 'pending') >= MAX_UNFINISHED) {
        return { refused: { code: 'TOO_MANY', message: `This app has ${MAX_UNFINISHED} uploads that were started and not finished. Finish one, or try again tomorrow when they are cleared.` } }
      }
      const id = crypto.randomUUID()
      const { data, error } = await db.from('project_videos').insert({ id, project_id: projectId, ...said, sha256: v.sha256, storage_path: videoPath(projectId, id), status: 'pending' }).select(COLS).single()
      // Two uploads of one file at once: the second takes the first one's row.
      if (error?.code === '23505') row = await bySha()
      else {
        check(error, 'The video could not be reserved')
        row = data as VideoRow
      }
    } else {
      const { data, error } = await db.from('project_videos').update(said).eq('id', row.id).eq('status', 'pending').select(COLS).maybeSingle()
      check(error, 'The video could not be reserved')
      row = (data as VideoRow | null) ?? await bySha()
    }
    if (!row) throw new Error('The video could not be reserved: no row')
  }
  if (row.status === 'ready' && v.source === 'lazycow' && row.source === 'lazycow' && row.title !== v.title) {
    const { data, error } = await db.from('project_videos').update({ title: v.title }).eq('id', row.id).eq('project_id', projectId).select(COLS).maybeSingle()
    check(error, 'The video could not be renamed')
    row = (data as VideoRow | null) ?? row
  }
  const [video] = await signed(db, [row], input.ttlSec, input.publicUrl)
  if (row.status === 'ready') return { video, uploadUrl: null }
  const { data: slot, error: signErr } = await db.storage.from(RELEASE_KITS_BUCKET).createSignedUploadUrl(row.storage_path, { upsert: true })
  if (signErr || !slot?.signedUrl) throw new Error('Could not sign an upload URL.')
  return { video, uploadUrl: input.publicUrl(slot.signedUrl) }
}

/**
 * Size and SHA-256 of a stored file, read piece by piece. Whole videos do not fit: a function has 256 MB for all the
 * requests it is serving, and a 60 MB file held twice ended it with a 546 (2026-12-23).
 */
async function measure(file: ReadableStream<Uint8Array>, most: number): Promise<{ size: number; sha256: string }> {
  const hash = createHash('sha256')
  const reader = file.getReader()
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return { size, sha256: hash.digest('hex') }
    size += value.byteLength
    // Longer than declared is already the wrong file.
    if (size > most) {
      await reader.cancel()
      return { size, sha256: '' }
    }
    hash.update(value)
  }
}

/** After the PUT: the stored file must be there, as long as the caller said and with the same hash. */
export async function finalizeVideo(
  db: Db,
  projectId: string,
  videoId: string,
  input: { ttlSec: number; publicUrl: (u: string) => string },
): Promise<{ video: ProjectVideo } | VideoRefusal> {
  const { data, error } = await db.from('project_videos').select(COLS).eq('id', videoId).eq('project_id', projectId).maybeSingle()
  check(error, 'The video could not be read')
  const row = data as VideoRow | null
  if (!row) return { refused: { code: 'NOT_FOUND', message: 'No such video in this app.' } }
  if (row.status === 'ready') return { video: (await signed(db, [row], input.ttlSec, input.publicUrl))[0] }

  const { data: file, error: dlErr } = await db.storage.from(RELEASE_KITS_BUCKET).download(row.storage_path).asStream()
  if (dlErr || !file) return { refused: { code: 'ASSET_REFUSED', message: 'The file is not uploaded yet.' } }
  const refuse = async (message: string): Promise<VideoRefusal> => {
    // A file that is not the one promised is not kept. The row waits for the right one, or is cleared in a day.
    await removeStoredFiles(db, RELEASE_KITS_BUCKET, [row.storage_path])
    return { refused: { code: 'ASSET_REFUSED', message } }
  }
  const declared = Number(row.bytes)
  const got = await measure(file as ReadableStream<Uint8Array>, declared)
  if (got.size > declared) return refuse(`The uploaded file is longer than the ${declared} bytes declared.`)
  if (got.size < declared) return refuse(`The uploaded file is ${got.size} bytes, not the ${declared} declared.`)
  if (got.sha256 !== row.sha256) return refuse('The uploaded file does not match the sha256 the uploader sent.')

  // Several uploads can be open at once, so the limit is asked again here.
  if (await countOf(db, projectId, 'ready') >= MAX_PROJECT_VIDEOS) return tooMany()
  const { data: updated, error: upErr } = await db.from('project_videos').update({ status: 'ready' }).eq('id', row.id).eq('project_id', projectId).select(COLS).maybeSingle()
  check(upErr, 'The video could not be saved')
  if (!updated) return { refused: { code: 'NOT_FOUND', message: 'No such video in this app.' } }
  return { video: (await signed(db, [updated as VideoRow], input.ttlSec, input.publicUrl))[0] }
}

/** Delete the file, then the row. False = no such video. Throws, with the row kept, when the file would not go. */
export async function deleteVideo(db: Db, projectId: string, videoId: string): Promise<boolean> {
  const { data, error } = await db.from('project_videos').select('id, storage_path').eq('id', videoId).eq('project_id', projectId).maybeSingle()
  check(error, 'The video could not be read')
  const row = data as { id: string; storage_path: string } | null
  if (!row) return false
  const { error: rmErr } = await removeStoredFiles(db, RELEASE_KITS_BUCKET, [row.storage_path])
  if (rmErr) throw new Error(`The video file could not be deleted: ${rmErr.message.slice(0, 160)}`)
  const { error: delErr } = await db.from('project_videos').delete().eq('id', row.id).eq('project_id', projectId)
  check(delErr, 'The video could not be deleted')
  return true
}
