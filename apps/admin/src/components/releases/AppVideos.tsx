/**
 * FILE: apps/admin/src/components/releases/AppVideos.tsx
 * PURPOSE: Releases → App videos (/releases?view=videos&video=<id>): the finished videos of the
 *          app, sent by Lazycow Studio, with no release needed (ADR 0074, 2026-12-22). A list of
 *          videos beside one player; a video made more than once plays its earlier takes from the
 *          same second, so old and new can be compared. A video Lazycow sent voices for has
 *          "Compare voices" (CompareVoicesDialog.tsx).
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router-dom'
import {
  downloadUrl,
  FORMAT_SHORT,
  FORMAT_WORDS,
  groupVideos,
  lengthText,
  lengthWords,
  LINK_FRESH_MS,
  MAX_APP_VIDEOS,
  type AppVideo,
  type VideoGroup,
} from '../../lib/appVideos'
import { actionErrorText } from '../../lib/actionErrorText'
import { consoleDate } from '../../lib/format'
import { LAZYCOW_GET_URL } from '../../lib/releaseShipView'
import { apiFetchMutate } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { usePageData, type PageDataState } from '../../lib/usePageData'
import { ConfirmDialog } from '../ConfirmDialog'
import { PageLoadError } from '../PageLoadError'
import { Btn, Callout, PageEmpty, PageFirstStep, Skeleton } from '../ui'
import { CompareVoicesDialog } from './CompareVoicesDialog'

/** The player's height: a tall video fits a laptop screen with the page's header over it. */
const STAGE = '[--stage:clamp(18rem,calc(100dvh-26rem),38rem)] @3xl:[--stage:clamp(18rem,calc(100dvh-19rem),38rem)]'

interface Props {
  projectId: string
  canEdit: boolean
  /** The list, read by the page: its header depends on whether there are videos. */
  read: PageDataState<{ videos: AppVideo[] }>
  /** Null when the person cannot make a key (owners and admins can). */
  connect: { start: () => void; busy: boolean } | null
}

export function AppVideos({ projectId, canEdit, read, connect }: Props) {
  const { data, loading, error, errorCode, errorEndpoint, reload, lastFetchedAt, isValidating } = read
  const [params, setParams] = useSearchParams()
  const toast = useToast()
  const [deleting, setDeleting] = useState<AppVideo | null>(null)
  const [busy, setBusy] = useState(false)
  // Out of the list at once, before the next read confirms it.
  const [removed, setRemoved] = useState<readonly string[]>([])
  // The videos with voices to compare. While it cannot be read (an older server too), no video offers them.
  const { data: voices, reload: reloadVoices } = usePageData<{ picks: Array<{ ref: string }> }>(`/v1/admin/projects/${projectId}/videos/voices/picks`)
  const [comparing, setComparing] = useState<string | null>(null)
  const readAgain = useCallback(() => {
    reload()
    reloadVoices()
  }, [reload, reloadVoices])
  const { linkOf, renew } = useHeldLinks(data?.videos, lastFetchedAt, readAgain)

  const wanted = params.get('video')
  const choose = useCallback(
    (id: string | null) =>
      setParams((prev) => {
        const next = new URLSearchParams(prev)
        if (id) next.set('video', id)
        else next.delete('video')
        return next
      }, { replace: true }),
    [setParams],
  )

  if (errorCode === 'MIGRATION_PENDING') {
    return <PageEmpty title="App videos are not switched on yet" sentence="This server needs its newest database update first." data-testid="app-videos-pending" />
  }
  if (error && !data) return <PageLoadError error={error} code={errorCode} resource="app videos" endpoint={errorEndpoint} onRetry={reload} />
  if (loading || !data) return <VideosSkeleton />

  const videos = data.videos.filter((v) => !removed.includes(v.id))
  const groups = groupVideos(videos)
  if (groups.length === 0) {
    return connect ? (
      <PageFirstStep
        placement="page"
        title="No app videos yet"
        sentence="Connect Lazycow once, and the videos you send from it play here."
        action={{ label: 'Connect Lazycow', onClick: connect.start, loading: connect.busy }}
        learnMore={{ label: 'Get Lazycow (free)', href: LAZYCOW_GET_URL }}
        data-testid="app-videos-empty"
      />
    ) : (
      <PageEmpty
        title="No app videos yet"
        sentence={canEdit ? 'Add a video file, or ask an owner or admin to connect Lazycow.' : 'A video plays here once someone who can edit this app sends one.'}
        data-testid="app-videos-empty"
      />
    )
  }

  const group = groups.find((g) => g.takes.some((t) => t.id === wanted)) ?? groups[0]
  const video = group.takes.find((t) => t.id === wanted) ?? group.takes[0]
  // Not while the list is being read: the video may have just been added.
  const gone = wanted !== null && video.id !== wanted && !isValidating

  const remove = async () => {
    if (!deleting) return
    setBusy(true)
    const res = await apiFetchMutate(`/v1/admin/projects/${projectId}/videos/${deleting.id}`, { method: 'DELETE' })
    setBusy(false)
    if (!res.ok) {
      toast.error('The video was not deleted', actionErrorText(res.error))
      return
    }
    toast.success('Video deleted', deleting.title)
    // The next take of the same video, else the newest video.
    choose(groups.find((g) => g.ref === deleting.ref)?.takes.find((t) => t.id !== deleting.id)?.id ?? null)
    setRemoved((prev) => [...prev, deleting.id])
    setDeleting(null)
    reload()
  }

  return (
    <div className="@container min-w-0" data-testid="app-videos">
      {gone ? <Callout tone="info" className="mb-4">That video is no longer here. This is the newest one.</Callout> : null}
      {videos.length >= MAX_APP_VIDEOS ? (
        <Callout tone="warn" className="mb-4">{`This app has ${MAX_APP_VIDEOS} videos, the most it can keep. Delete one before you send another.`}</Callout>
      ) : null}
      <div className={`grid grid-cols-1 items-start gap-4 @3xl:grid-cols-[17rem_minmax(0,1fr)] @3xl:gap-6 ${STAGE}`}>
        <VideoList groups={groups} current={group.ref} linkOf={linkOf} onChoose={choose} />
        <section aria-label={video.title} className="flex min-w-0 flex-wrap items-start justify-center gap-x-6 gap-y-4 @3xl:justify-start">
          <Player video={video} url={linkOf(video)} hush={comparing !== null} onRetry={renew} />
          <Details
            group={group}
            video={video}
            url={linkOf(video)}
            canEdit={canEdit}
            onChoose={choose}
            onDelete={() => setDeleting(video)}
            onCompare={voices?.picks.some((p) => p.ref === group.ref) ? () => setComparing(group.ref) : undefined}
          />
        </section>
      </div>
      {comparing !== null ? <CompareVoicesDialog projectId={projectId} videoRef={comparing} canEdit={canEdit} onClose={() => setComparing(null)} /> : null}
      {deleting ? (
        <ConfirmDialog
          title="Delete this video?"
          body={`"${deleting.title}" is deleted from Mushi Mushi for everyone in the team. The file on the computer that made it stays.`}
          confirmLabel="Delete video"
          confirmKind="destructive"
          tone="danger"
          loading={busy}
          onConfirm={remove}
          onCancel={() => setDeleting(null)}
        />
      ) : null}
    </div>
  )
}

/**
 * Every read signs new links, and a new link would restart a video that is playing. A link is kept
 * until it is close to its hour, then the next read's takes its place. `renew` drops them all.
 */
function useHeldLinks(videos: AppVideo[] | undefined, readAt: string | null, reload: () => void) {
  const [held, setHeld] = useState<ReadonlyMap<string, { url: string; at: number }>>(new Map())
  const drop = useRef(false)
  useEffect(() => {
    if (!videos) return
    const at = readAt ? Date.parse(readAt) : Date.now()
    const all = drop.current
    drop.current = false
    setHeld((prev) => new Map(videos.flatMap((v) => {
      const old = prev.get(v.id)
      if (old && !all && Date.now() - old.at < LINK_FRESH_MS) return [[v.id, old] as const]
      return v.url ? [[v.id, { url: v.url, at }] as const] : []
    })))
  }, [videos, readAt])
  // Back from Lazycow: a video it just sent is in the list without a refresh.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState === 'visible') reload()
    }
    const timer = setInterval(reload, LINK_FRESH_MS + 60_000)
    document.addEventListener('visibilitychange', back)
    return () => {
      clearInterval(timer)
      document.removeEventListener('visibilitychange', back)
    }
  }, [reload])
  const linkOf = useCallback((v: AppVideo) => held.get(v.id)?.url ?? v.url, [held])
  const renew = useCallback(() => {
    drop.current = true
    reload()
  }, [reload])
  return { linkOf, renew }
}

function VideoList({ groups, current, linkOf, onChoose }: { groups: VideoGroup[]; current: string; linkOf: (v: AppVideo) => string | null; onChoose: (id: string) => void }) {
  return (
    <ul
      aria-label="Videos"
      data-testid="app-videos-list"
      className="flex min-w-0 snap-x gap-2 overflow-x-auto p-0.5 @3xl:max-h-(--stage) @3xl:snap-none @3xl:flex-col @3xl:gap-1 @3xl:overflow-x-hidden @3xl:overflow-y-auto"
    >
      {groups.map((g) => {
        const v = g.takes[0]
        const on = g.ref === current
        return (
          <li key={g.ref} className="w-60 shrink-0 snap-start @3xl:w-full">
            <button
              type="button"
              aria-current={on || undefined}
              onClick={() => onChoose(v.id)}
              className={`flex w-full items-center gap-3 rounded-sm p-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 ${on ? 'bg-surface-overlay' : 'hover:bg-surface-overlay'}`}
            >
              <Thumb video={v} url={linkOf(v)} />
              <span className="min-w-0 flex-1">
                <span className={`line-clamp-2 text-sm text-fg wrap-break-word ${on ? 'font-semibold' : 'font-medium'}`}>{v.title}</span>
                <span className="block text-xs text-fg-muted" data-meta="">
                  {FORMAT_SHORT[v.format]} · <Length ms={v.durationMs} />
                </span>
                {g.takes.length > 1 ? <span className="block text-xs text-fg-muted" data-meta="">{g.takes.length} takes</span> : null}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function Length({ ms }: { ms: number }) {
  return (
    <>
      <span aria-hidden="true" className="tabular-nums">{lengthText(ms)}</span>
      <span className="sr-only">{lengthWords(ms)}</span>
    </>
  )
}

/** A frame from the middle of the video, loaded once the entry is on screen. */
function Thumb({ video, url }: { video: AppVideo; url: string | null }) {
  const box = useRef<HTMLSpanElement>(null)
  const [seen, setSeen] = useState(typeof IntersectionObserver === 'undefined')
  useEffect(() => {
    if (seen || !box.current) return
    const io = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) setSeen(true)
    })
    io.observe(box.current)
    return () => io.disconnect()
  }, [seen])
  return (
    <span ref={box} aria-hidden="true" className="grid size-14 shrink-0 place-items-center overflow-hidden rounded-sm bg-surface-overlay">
      {seen && url ? (
        <video src={`${url}#t=${(video.durationMs / 2000).toFixed(1)}`} muted playsInline preload="metadata" tabIndex={-1} className="pointer-events-none max-h-14 max-w-14" />
      ) : null}
    </span>
  )
}

function Player({ video, url, hush, onRetry }: { video: AppVideo; url: string | null; hush: boolean; onRetry: () => void }) {
  const el = useRef<HTMLVideoElement>(null)
  // The voices are open over it: two sounds at once compare nothing.
  useEffect(() => {
    if (hush) el.current?.pause()
  }, [hush])
  // Where the person is in this video, kept when another take or a fresh link replaces the file.
  const spot = useRef({ ref: video.ref, time: 0, playing: false })
  const [failed, setFailed] = useState<string | null>(null)
  const ratio = video.width / video.height

  const keep = () => {
    const v = el.current
    // While a file loads its clock reads 0: that is not where the person is.
    if (v && v.readyState > 0) spot.current = { ref: video.ref, time: v.ended ? 0 : v.currentTime, playing: !v.paused && !v.ended }
  }
  const resume = () => {
    const v = el.current
    const { ref, time, playing } = spot.current
    if (!v || ref !== video.ref) return
    if (time > 0) v.currentTime = Math.min(time, Math.max(0, v.duration - 0.1))
    if (playing) void v.play()?.catch(() => {})
  }

  return (
    <div
      className="relative max-w-full shrink-0 overflow-hidden rounded-sm bg-surface-overlay"
      style={{ aspectRatio: `${video.width} / ${video.height}`, width: `min(100%, calc(var(--stage) * ${ratio.toFixed(4)}))` }}
    >
      {!url || failed === url ? (
        <div role="alert" className="flex h-full flex-col items-center justify-center gap-3 p-4 text-center">
          <p className="text-sm text-fg">This video did not load.</p>
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => { setFailed(null); onRetry() }}>Retry</Btn>
        </div>
      ) : (
        <video
          ref={el}
          src={url}
          controls
          playsInline
          preload="metadata"
          aria-label={video.title}
          data-testid="app-video-player"
          className="size-full"
          onTimeUpdate={keep}
          onSeeked={keep}
          onPlay={keep}
          onPause={keep}
          onLoadedMetadata={resume}
          onError={() => setFailed(url)}
        />
      )}
    </div>
  )
}

function Details({ group, video, url, canEdit, onChoose, onDelete, onCompare }: {
  group: VideoGroup
  video: AppVideo
  url: string | null
  canEdit: boolean
  onChoose: (id: string) => void
  onDelete: () => void
  /** Only when there are voices to compare for this video. */
  onCompare?: () => void
}) {
  return (
    <div className="flex min-w-0 flex-1 basis-60 flex-col gap-4">
      <div className="min-w-0">
        <h2 className="text-base font-semibold text-fg wrap-break-word">{video.title}</h2>
        <p className="mt-1 text-sm text-fg-secondary">{FORMAT_WORDS[video.format]}</p>
        <p className="text-sm text-fg-secondary">
          <Length ms={video.durationMs} /> · {consoleDate(video.createdAt)} · {video.app}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {url ? <Btn kind="open" glyph="tray" size="sm" variant="primary" href={downloadUrl(video, url)} external={false}>Download</Btn> : null}
        {onCompare ? <Btn kind="open" size="sm" variant="ghost" onClick={onCompare}>Compare voices</Btn> : null}
        <Btn
          kind="destructive"
          size="sm"
          variant="ghost"
          onClick={onDelete}
          disabled={!canEdit}
          title={canEdit ? undefined : 'Viewers have read-only access and cannot delete videos.'}
        >
          Delete
        </Btn>
      </div>
      {group.takes.length > 1 ? (
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-fg" id="app-video-takes">Takes</h3>
          <ul aria-labelledby="app-video-takes" className="mt-1 flex max-h-56 flex-wrap gap-2 overflow-y-auto p-0.5">
            {group.takes.map((t, i) => (
              <li key={t.id}>
                <button
                  type="button"
                  aria-current={t.id === video.id || undefined}
                  onClick={() => onChoose(t.id)}
                  className={`min-h-8 rounded-sm px-2.5 py-1 text-left text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/50 max-sm:min-h-11 ${t.id === video.id ? 'bg-surface-overlay font-semibold text-fg' : 'text-fg-secondary hover:bg-surface-overlay hover:text-fg'}`}
                >
                  {i === 0 ? 'Newest' : 'Earlier'} · {consoleDate(t.createdAt, { time: true })}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  )
}

function VideosSkeleton() {
  return (
    <div className="@container min-w-0" role="status" aria-label="Loading app videos">
      <div className={`grid grid-cols-1 gap-4 @3xl:grid-cols-[17rem_minmax(0,1fr)] @3xl:gap-6 ${STAGE}`}>
        <div className="flex gap-2 @3xl:flex-col">
          <Skeleton className="h-18 w-60 @3xl:w-full" />
          <Skeleton className="h-18 w-60 @3xl:w-full" />
        </div>
        <Skeleton className="h-(--stage) w-full" />
      </div>
    </div>
  )
}
