/**
 * FILE: apps/admin/src/components/releases/CompareVoicesDialog.tsx
 * PURPOSE: Releases → App videos → "Compare voices": one line of a video read by several voices,
 *          sent by Lazycow Studio (ADR 0074, 2026-12-22). A person plays them and picks one; the
 *          pick is saved at once, and Lazycow reads it when it makes the video again.
 */

import { useEffect, useId, useRef, useState } from 'react'
import { actionErrorText } from '../../lib/actionErrorText'
import { LAZYCOW_LOCAL } from '../../lib/releaseShipView'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { Modal } from '../Modal'
import { PageLoadError } from '../PageLoadError'
import { Badge, Btn, Callout, Skeleton } from '../ui'

interface Voice {
  id: string
  name: string
  /** The engine's name. */
  group: string
  paid: boolean
  /** An MP3, base64. */
  audio: string
}

interface VoiceSet {
  ref: string
  lang: 'ja' | 'en'
  line: string
  /** The voice the video has now. */
  current: string | null
  options: Voice[]
  pick: string | null
  updatedAt: string
}

interface Pick {
  /** The set it belongs to: a set sent again starts without one. */
  set: string
  id: string | null
  state: 'saved' | 'saving' | 'failed'
  /** What was not saved, and why. */
  failed?: { id: string | null; why: string }
}

export function CompareVoicesDialog({ projectId, videoRef, canEdit, onClose }: { projectId: string; videoRef: string; canEdit: boolean; onClose: () => void }) {
  const read = usePageData<{ voices: VoiceSet | null }>(`/v1/admin/projects/${projectId}/videos/voices?ref=${encodeURIComponent(videoRef)}`)
  // Opened a second time, the first paint is the answer from before the last pick: wait for this one.
  const answered = useRef(false)
  if (!read.isValidating) answered.current = true
  const set = answered.current ? (read.data?.voices ?? null) : null
  const { pick, save } = usePick(projectId, set)
  const list = useRef<HTMLDivElement>(null)

  const clear = () => {
    // The Clear button goes away with the pick: the keyboard stays on the voice.
    list.current?.querySelector<HTMLInputElement>('input:checked')?.focus()
    save(null)
  }

  let footer = null
  if (pick?.failed) {
    const { id, why } = pick.failed
    footer = (
      <Callout tone="danger" role="alert" className="w-full" label="Your pick was not saved" action={<Btn kind="save" glyph="refresh" size="sm" variant="ghost" onClick={() => save(id)}>Try again</Btn>}>
        {why}
      </Callout>
    )
  } else if (canEdit && pick?.id) {
    footer = (
      <>
        <p className="mr-auto self-center text-sm text-fg">Lazycow uses it when it makes this video again.</p>
        <Btn kind="quiet" size="sm" variant="ghost" onClick={clear}>Clear</Btn>
        <Btn kind="open" size="sm" variant="ghost" href={`${LAZYCOW_LOCAL}/#/product`}>Open Lazycow</Btn>
      </>
    )
  }

  return (
    <Modal open onClose={onClose} title="Compare voices" footer={footer}>
      {set && pick ? (
        <div ref={list}>
          <p lang={set.lang} className="text-base text-fg wrap-break-word">{set.line}</p>
          <Voices key={set.updatedAt} set={set} pick={pick} canEdit={canEdit} onPick={save} />
        </div>
      ) : !answered.current ? (
        <div role="status" aria-label="Loading voices" className="space-y-2">
          <Skeleton className="h-6 w-3/4" />
          <Skeleton className="h-24 w-full" />
        </div>
      ) : read.error ? (
        <PageLoadError error={read.error} code={read.errorCode} resource="voices" endpoint={read.errorEndpoint} onRetry={read.reload} />
      ) : (
        <p className="text-sm text-fg">These voices are no longer here.</p>
      )}
      <p role="status" className="sr-only">{pick?.state === 'saving' ? 'Saving' : pick?.state === 'saved' && pick.id ? 'Saved' : ''}</p>
    </Modal>
  )
}

/** The pick on screen, and saving it: one request at a time, and only the last choice of several. */
function usePick(projectId: string, set: VoiceSet | null): { pick: Pick | null; save: (id: string | null) => void } {
  const [mine, setMine] = useState<Pick | null>(null)
  const work = useRef<{ busy: boolean; want: string | null; saved: string | null }>({ busy: false, want: null, saved: null })
  const pick: Pick | null = !set ? null : mine?.set === set.updatedAt ? mine : { set: set.updatedAt, id: set.pick, state: 'saved' }

  const save = async (id: string | null) => {
    if (!set || !pick) return
    const w = work.current
    if (!w.busy) w.saved = pick.id
    w.want = id
    setMine({ set: set.updatedAt, id, state: 'saving' })
    if (w.busy) return
    w.busy = true
    for (;;) {
      const asked = w.want
      const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/videos/voices/pick`, { method: 'POST', body: JSON.stringify({ ref: set.ref, id: asked }) })
      if (res.ok) w.saved = asked
      // Another voice was chosen meanwhile: that one counts.
      if (w.want !== asked) continue
      setMine(
        res.ok
          ? { set: set.updatedAt, id: asked, state: 'saved' }
          : { set: set.updatedAt, id: w.saved, state: 'failed', failed: { id: asked, why: actionErrorText(res.error) } },
      )
      break
    }
    w.busy = false
  }
  return { pick, save: (id) => void save(id) }
}

function Voices({ set, pick, canEdit, onPick }: { set: VoiceSet; pick: Pick; canEdit: boolean; onPick: (id: string) => void }) {
  const name = useId()
  const { audio, playing, broken, toggle } = useSample()
  const groups = [...new Set(set.options.map((o) => o.group))].map((group) => ({ group, voices: set.options.filter((o) => o.group === group) }))
  return (
    <div role="radiogroup" aria-label="Voice" className="mt-3 space-y-3">
      {audio}
      {groups.map(({ group, voices }, i) => {
        const allPaid = voices.every((v) => v.paid)
        return (
          <div key={group} role="group" aria-labelledby={`${name}-${i}`}>
            <h4 id={`${name}-${i}`} className="flex items-center gap-2 text-sm font-semibold text-fg">
              {group}
              {allPaid ? <Badge>Paid</Badge> : null}
            </h4>
            <div className="mt-1 grid grid-cols-1 gap-2 sm:grid-cols-2">
              {voices.map((v) => {
                const on = pick.id === v.id
                const live = playing === v.id
                return (
                  <div key={v.id} data-testid="voice" className={`flex min-w-0 items-center gap-2 rounded-sm border p-1.5 ${on ? 'border-brand bg-surface-overlay' : 'border-edge-subtle'}`}>
                    <Btn kind="open" glyph={live ? 'pause' : 'play'} size="sm" variant="ghost" className="shrink-0" onClick={() => toggle(v)}>
                      <span className="sr-only">{live ? 'Pause' : 'Play'} {v.name}</span>
                    </Btn>
                    <label
                      className={`flex min-h-8 min-w-0 flex-1 items-center gap-2 max-sm:min-h-11 ${canEdit ? 'cursor-pointer' : ''}`}
                      title={canEdit ? undefined : 'Viewers have read-only access and cannot pick a voice.'}
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm text-fg wrap-break-word">{v.name}</span>
                        {v.id === set.current ? <span className="block text-xs text-fg-muted">In this video</span> : null}
                        {broken === v.id ? <span role="alert" className="block text-xs text-danger-foreground">Did not play</span> : null}
                      </span>
                      {v.paid && !allPaid ? <Badge>Paid</Badge> : null}
                      {on ? <Badge tone={pick.state === 'saving' ? 'neutral' : 'ok'}>{pick.state === 'saving' ? 'Saving' : 'Saved'}</Badge> : null}
                      <input type="radio" name={name} value={v.id} checked={on} disabled={!canEdit} onChange={() => onPick(v.id)} className="size-4 shrink-0" />
                    </label>
                  </div>
                )
              })}
            </div>
          </div>
        )
      })}
    </div>
  )
}

/** One player for every sample, so starting one stops the other. Its file is a blob made from the sample. */
function useSample() {
  const el = useRef<HTMLAudioElement>(null)
  const loaded = useRef<{ id: string; url: string } | null>(null)
  const [playing, setPlaying] = useState<string | null>(null)
  const [broken, setBroken] = useState<string | null>(null)

  useEffect(() => {
    const player = el.current
    return () => {
      // An element taken off the page keeps playing.
      player?.pause()
      if (loaded.current) URL.revokeObjectURL(loaded.current.url)
      loaded.current = null
    }
  }, [])

  const toggle = (voice: Voice) => {
    const player = el.current
    if (!player) return
    if (playing === voice.id) {
      player.pause()
      setPlaying(null)
      return
    }
    setBroken(null)
    if (loaded.current?.id !== voice.id) {
      const old = loaded.current?.url
      const bytes = Uint8Array.from(atob(voice.audio), (c) => c.charCodeAt(0))
      loaded.current = { id: voice.id, url: URL.createObjectURL(new Blob([bytes], { type: 'audio/mpeg' })) }
      player.src = loaded.current.url
      if (old) URL.revokeObjectURL(old)
    }
    setPlaying(voice.id)
    void player.play()?.catch((err: unknown) => {
      // Stopped by the next sample or by a pause: nothing is wrong with this one.
      if (loaded.current?.id !== voice.id || (err instanceof DOMException && err.name === 'AbortError')) return
      setPlaying(null)
      setBroken(voice.id)
    })
  }

  const audio = (
    <audio
      ref={el}
      hidden
      // Its end, or a media key. A pause that arrives after the next sample started says nothing about it.
      onPause={() => {
        if (el.current?.paused) setPlaying(null)
      }}
    />
  )
  return { audio, playing, broken, toggle }
}
