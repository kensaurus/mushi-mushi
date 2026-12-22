/**
 * FILE: packages/server/supabase/functions/_shared/project-video-voices.ts
 * PURPOSE: "Compare voices" for an app video (ADR 0074, second note of 2026-12-22): the samples
 *          Lazycow Studio sends (one line of the video, read by several voices) and the voice a
 *          person picked. The database part of the /videos/voices routes in
 *          api/routes/project-videos.ts. Mushi makes no audio.
 *
 * The MP3s are base64 inside the row: a set is small, replaced whole, and goes with its project.
 * Never put `options` or a request body in a log or an error.
 */

import type { getServiceClient } from './db.ts'
import { checkVideosDb, type VideoRefusal } from './project-videos.ts'

type Db = ReturnType<typeof getServiceClient>

const MIGRATION = '20261222140000_project_video_voices'
export const VOICE_LANGS = ['ja', 'en'] as const
export const MIN_VOICES = 2
export const MAX_VOICES = 16
/** One sample, decoded. */
export const MAX_VOICE_BYTES = 90_000
/** Sets an app keeps: one per video, as many as it keeps videos. */
export const MAX_VOICE_SETS = 60

export interface VoiceOption {
  id: string
  name: string
  /** The engine's name. */
  group: string
  paid: boolean
  /** An MP3, base64. */
  audio: string
}

export interface NewVoiceSet {
  ref: string
  app: string
  lang: (typeof VOICE_LANGS)[number]
  line: string
  current: string | null
  options: VoiceOption[]
}

export interface VoiceSet extends NewVoiceSet {
  pick: string | null
  pickedAt: string | null
  updatedAt: string
}

export interface VoicePick {
  ref: string
  pick: string | null
  pickedAt: string | null
}

const check = (error: Parameters<typeof checkVideosDb>[0], what: string): void => checkVideosDb(error, what, MIGRATION)

/** Null when `audio` is a base64 MP3 of an allowed size, else what is wrong with it. */
export function voiceAudioProblem(audio: string): string | null {
  if (!audio || audio.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(audio)) return 'must be base64'
  const bytes = (audio.length / 4) * 3 - (audio.endsWith('==') ? 2 : audio.endsWith('=') ? 1 : 0)
  if (bytes > MAX_VOICE_BYTES) return `must be at most ${MAX_VOICE_BYTES} bytes`
  const head = atob(audio.slice(0, 4))
  const [a, b] = [head.charCodeAt(0), head.charCodeAt(1)]
  // An ID3 tag, or an MPEG frame: 11 sync bits, then layer III (which AAC's own sync is not).
  return head === 'ID3' || (a === 0xff && (b & 0xe0) === 0xe0 && (b & 0x06) === 0x02) ? null : 'must be an MP3'
}

/** Keep a set for `ref` in place of the one before it, with no pick. */
export async function putVoices(db: Db, projectId: string, set: NewVoiceSet, now: Date): Promise<{ ref: string; count: number; updatedAt: string } | VideoRefusal> {
  const { data: kept, error: readErr } = await db.from('project_video_voices').select('ref').eq('project_id', projectId).order('updated_at', { ascending: true })
  check(readErr, 'The voices could not be read')
  const refs = ((kept ?? []) as Array<{ ref: string }>).map((r) => r.ref)
  if (refs.length >= MAX_VOICE_SETS && !refs.includes(set.ref)) {
    // Nobody can open the voices of a video that is not here any more: the oldest such set makes room.
    const { data: videos, error } = await db.from('project_videos').select('ref').eq('project_id', projectId)
    check(error, 'The videos could not be read')
    const shown = new Set(((videos ?? []) as Array<{ ref: string }>).map((v) => v.ref))
    const gone = refs.find((ref) => !shown.has(ref))
    if (gone === undefined) {
      return { refused: { code: 'TOO_MANY', message: `This app already has voices for ${MAX_VOICE_SETS} videos, the most it can keep. Delete a video you no longer need, then send these again.` } }
    }
    const { error: delErr } = await db.from('project_video_voices').delete().eq('project_id', projectId).eq('ref', gone)
    check(delErr, 'The old voices could not be removed')
  }
  const updatedAt = now.toISOString()
  const { error } = await db.from('project_video_voices').upsert({ project_id: projectId, ...set, pick: null, picked_at: null, updated_at: updatedAt }, { onConflict: 'project_id,ref' })
  check(error, 'The voices could not be saved')
  return { ref: set.ref, count: set.options.length, updatedAt }
}

export async function getVoices(db: Db, projectId: string, ref: string): Promise<VoiceSet | null> {
  const { data, error } = await db.from('project_video_voices').select('ref, app, lang, line, current, options, pick, picked_at, updated_at').eq('project_id', projectId).eq('ref', ref).maybeSingle()
  check(error, 'The voices could not be read')
  if (!data) return null
  const r = data as NewVoiceSet & { pick: string | null; picked_at: string | null; updated_at: string }
  return { ref: r.ref, app: r.app, lang: r.lang, line: r.line, current: r.current, options: r.options, pick: r.pick, pickedAt: r.picked_at, updatedAt: r.updated_at }
}

/** Every set of the app, without its audio. */
export async function listPicks(db: Db, projectId: string): Promise<Array<VoicePick & { updatedAt: string }>> {
  const { data, error } = await db.from('project_video_voices').select('ref, pick, picked_at, updated_at').eq('project_id', projectId).order('updated_at', { ascending: false })
  check(error, 'The picks could not be read')
  return ((data ?? []) as Array<{ ref: string; pick: string | null; picked_at: string | null; updated_at: string }>).map((r) => ({ ref: r.ref, pick: r.pick, pickedAt: r.picked_at, updatedAt: r.updated_at }))
}

/** Pick one voice of a set; null clears it. 'no-set' and 'no-voice' say what was not found. */
export async function pickVoice(db: Db, projectId: string, ref: string, id: string | null, now: Date): Promise<VoicePick | 'no-set' | 'no-voice'> {
  // One statement: a set replaced at this moment cannot keep a pick it does not have. A string, because
  // supabase-js writes an array as a Postgres array and `options` is jsonb.
  let update = db.from('project_video_voices').update({ pick: id, picked_at: id === null ? null : now.toISOString() }).eq('project_id', projectId).eq('ref', ref)
  if (id !== null) update = update.contains('options', JSON.stringify([{ id }]))
  const { data, error } = await update.select('ref, pick, picked_at').maybeSingle()
  check(error, 'The pick could not be saved')
  if (data) {
    const row = data as { ref: string; pick: string | null; picked_at: string | null }
    return { ref: row.ref, pick: row.pick, pickedAt: row.picked_at }
  }
  if (id === null) return 'no-set'
  const { data: set, error: readErr } = await db.from('project_video_voices').select('ref').eq('project_id', projectId).eq('ref', ref).maybeSingle()
  check(readErr, 'The voices could not be read')
  return set ? 'no-voice' : 'no-set'
}
