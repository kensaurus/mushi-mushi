/**
 * FILE: apps/admin/src/lib/appVideos.ts
 * PURPOSE: App videos (ADR 0074, 2026-12-22): the list /v1/admin/projects/:id/videos answers,
 *          grouped into one entry per video with its takes, and the words the view shows.
 */

export type VideoFormat = 'tall' | 'wide' | 'square' | 'store'

export interface AppVideo {
  id: string
  title: string
  app: string
  format: VideoFormat
  ref: string
  take: number | null
  source: 'lazycow' | 'upload'
  width: number
  height: number
  durationMs: number
  bytes: number
  createdAt: string
  /** Signed for an hour; null when the file could not be signed. */
  url: string | null
}

/** One video: its takes, newest first. */
export interface VideoGroup {
  ref: string
  takes: AppVideo[]
}

/** The most an app keeps (the server's MAX_PROJECT_VIDEOS). */
export const MAX_APP_VIDEOS = 60
/** A signed link works for an hour: read the list again, and swap a held link, before that. */
export const LINK_FRESH_MS = 45 * 60_000

export const FORMAT_SHORT: Record<VideoFormat, string> = { tall: 'Tall', wide: 'Wide', square: 'Square', store: 'App Store preview' }
export const FORMAT_WORDS: Record<VideoFormat, string> = {
  tall: 'Tall, for Reels, Shorts and TikTok',
  wide: 'Wide, for YouTube and Google Play',
  square: 'Square, for feeds',
  store: 'App Store preview',
}

const newerFirst = (a: AppVideo, b: AppVideo) =>
  (a.take !== null && b.take !== null ? b.take - a.take : 0) || Date.parse(b.createdAt) - Date.parse(a.createdAt)

/** One entry per `ref`, the video with the latest upload first; in each, the newest take first. */
export function groupVideos(videos: readonly AppVideo[]): VideoGroup[] {
  const byRef = new Map<string, AppVideo[]>()
  for (const v of videos) byRef.set(v.ref, [...(byRef.get(v.ref) ?? []), v])
  const latest = (g: VideoGroup) => Math.max(...g.takes.map((t) => Date.parse(t.createdAt)))
  return [...byRef].map(([ref, takes]) => ({ ref, takes: takes.sort(newerFirst) })).sort((a, b) => latest(b) - latest(a))
}

/** 24500 → "0:25". */
export function lengthText(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

/** 24500 → "25 seconds", 65000 → "1 minute 5 seconds": for a screen reader, which reads "0:25" as a time of day. */
export function lengthWords(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  const part = (n: number, word: string) => (n ? `${n} ${word}${n === 1 ? '' : 's'}` : '')
  return [part(Math.floor(s / 60), 'minute'), part(s % 60, 'second')].filter(Boolean).join(' ')
}

/** The signed link, asking storage to send the file as a download named after its title. */
export function downloadUrl(video: Pick<AppVideo, 'title'>, url: string): string {
  const name = video.title.replace(/[\\/:*?"<>|\p{Cc}]+/gu, ' ').replace(/\s+/g, ' ').trim() || 'app-video'
  return `${url}${url.includes('?') ? '&' : '?'}download=${encodeURIComponent(`${name}.mp4`)}`
}
