/**
 * FILE: apps/admin/src/lib/appVideoUpload.ts
 * PURPOSE: "Add a video file" (Releases → App videos): send an MP4 from this computer to the app,
 *          with no Lazycow. The same three calls Lazycow makes: reserve, PUT, finalize.
 */

import { actionErrorText } from './actionErrorText'
import type { AppVideo, VideoFormat } from './appVideos'
import { uploadStopped } from './connection'
import { sha256Hex } from './releaseShipView'
import { apiFetchMutate } from './supabase'

const MAX_BYTES = 100 * 1024 * 1024
const MAX_MS = 120_000

export interface VideoFacts {
  width: number
  height: number
  durationMs: number
}

/** The sizes the App Store takes for a preview (iPhone, iPad), upright or on the side. */
const STORE_SIZES = new Set(['886x1920', '1200x1600', '1920x886', '1600x1200'])

/** @internal Exported for the tests. */
export function formatOf(width: number, height: number): VideoFormat {
  if (STORE_SIZES.has(`${width}x${height}`)) return 'store'
  const ratio = width / height
  return ratio > 1.1 ? 'wide' : ratio < 0.9 ? 'tall' : 'square'
}

/** Size and length as this browser reads them. Rejects when it cannot play the file. */
function readVideoFacts(file: File): Promise<VideoFacts> {
  return new Promise((resolve, reject) => {
    // Its type is fixed here, so the browser only ever treats the file as a video.
    const url = URL.createObjectURL(new Blob([file], { type: 'video/mp4' }))
    const v = document.createElement('video')
    const end = (then: () => void) => {
      URL.revokeObjectURL(url)
      then()
    }
    v.preload = 'metadata'
    v.onloadedmetadata = () => end(() => (v.videoWidth > 0 && Number.isFinite(v.duration)
      ? resolve({ width: v.videoWidth, height: v.videoHeight, durationMs: Math.max(1, Math.round(v.duration * 1000)) })
      : reject(new Error('no picture'))))
    v.onerror = () => end(() => reject(new Error('unreadable')))
    v.src = url
  })
}

const titleOf = (name: string) => name.replace(/\.[^.]+$/, '').replace(/[_\s]+/g, ' ').trim().slice(0, 120) || 'App video'

/** Send the file. A file of the same name is a new take of that video. Rejects with the reason in plain words. */
export async function uploadAppVideo(
  projectId: string,
  app: string,
  file: File,
  readFacts: (file: File) => Promise<VideoFacts> = readVideoFacts,
): Promise<{ video: AppVideo; already: boolean }> {
  if (file.type !== 'video/mp4') throw new Error('Choose an MP4 file.')
  if (file.size > MAX_BYTES) throw new Error('This file is over 100 MB, the most a video can be.')
  const facts = await readFacts(file).catch(() => {
    throw new Error('This browser cannot read that file as a video.')
  })
  if (facts.durationMs > MAX_MS) throw new Error('This video is over 2 minutes, the most it can be.')

  const bytes = await file.arrayBuffer()
  const sha256 = await sha256Hex(bytes)
  const title = titleOf(file.name)
  const path = `/v1/admin/projects/${projectId}/videos`
  const reserved = await apiFetchMutate<{ video: AppVideo; upload: { url: string; method: string; headers: Record<string, string> } | null }>(path, {
    method: 'POST',
    body: JSON.stringify({
      title,
      app: app.trim().slice(0, 80) || title.slice(0, 80),
      format: formatOf(facts.width, facts.height),
      file: { name: file.name.slice(0, 120), mime: file.type, bytes: file.size, sha256, ...facts },
      source: 'upload',
      ref: `upload/${title.toLowerCase()}`.slice(0, 120),
    }),
  })
  if (!reserved.ok || !reserved.data) throw new Error(actionErrorText(reserved.error, 'The video could not be sent. Try again in a moment.'))
  const { video, upload } = reserved.data
  if (!upload) return { video, already: true }

  const put = await fetch(upload.url, { method: upload.method, headers: upload.headers, body: bytes }).catch(() => null)
  if (!put?.ok) throw new Error(uploadStopped())
  const done = await apiFetchMutate<{ video: AppVideo }>(`${path}/${video.id}/finalize`, { method: 'POST' })
  if (!done.ok || !done.data) throw new Error(actionErrorText(done.error, 'The video did not check out. Try again.'))
  return { video: done.data.video, already: false }
}
