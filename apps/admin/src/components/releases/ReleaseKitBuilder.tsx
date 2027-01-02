/**
 * FILE: apps/admin/src/components/releases/ReleaseKitBuilder.tsx
 * PURPOSE: A release's kit for a product video (Plan 025 P5, ADR 0074): the
 *          before/after screenshots of the screens that changed, clips and
 *          device recordings, the changelog lines and brand, checked inline
 *          against the preset it is built for (App Store preview, Play promo,
 *          9:16 or 1:1 social). Export hands a signed manifest to a video tool
 *          (lazycow `make_product_video({ kitUrl, preset })`); Mushi never
 *          renders video. Two tabs share the one read: Video, and Stores
 *          (StoreUploadCards); the parent picks which is shown.
 *
 * Data: GET    /v1/admin/projects/:pid/releases/:rid/kit?preset=
 *       PUT    …/kit                         { preset | changelog | clipsEnabled }
 *       POST   …/kit/refresh                 copy the before/after baselines
 *       POST   …/kit/uploads                 signed upload URLs
 *       POST   …/kit/assets/:aid/finalize    { sha256 }
 *       DELETE …/kit/assets/:aid
 *       POST   …/kit/export                  { kitUrl, expiresAt, manifest }
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { apiFetch, apiFetchMutate } from '../../lib/supabase'
import { ServerUpdateWords } from './ServerUpdateWords'
import { actionErrorText } from '../../lib/actionErrorText'
import { uploadStopped } from '../../lib/connection'
import {
  bytesText,
  handoffSnippet,
  LAZYCOW_GET_URL,
  lazycowOpenUrl,
  LAZYCOW_PRESET,
  isVideo,
  KIND_LABEL,
  pairScreenshots,
  parseChangelog,
  PRESET_OPTIONS,
  presetFacts,
  PRESET_RATIO,
  sha256Hex,
  videoAssets,
  type KitAsset,
  type KitExport,
  type KitPreset,
  type ReleaseKitData,
} from '../../lib/releaseShipView'
import { storesTab, videoTab, type TabState } from '../../lib/releaseDrawerView'
import { StatusMark, type RunStatus } from '../signal/StatusMark'
import { IconPlay } from '../icons'
import { Badge, Btn, Callout, CodeValue, CopyButton, ImageZoom, RelativeTime, SegmentedControl, Skeleton, Textarea, Toggle } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { PageLoadError } from '../PageLoadError'
import { StoreUploadCards } from './StoreUploadCards'
import { HelpNote } from '../ui/HelpNote'
import { AssetChecks } from './AssetChecks'
import { LINK_ACCENT } from '../../lib/chipTone'

interface Props {
  projectId: string
  releaseId: string
  canEdit: boolean
  /** Which tab is on screen. Both stay mounted, so a typed line or a running upload survives. */
  view?: 'video' | 'stores'
  /** Stores sends you here when it has nothing to upload. */
  onVideo?: () => void
  onVideoState?: (state: TabState) => void
  onStoresState?: (state: TabState) => void
}

type Load =
  | { kind: 'loading' }
  | { kind: 'ready'; data: ReleaseKitData }
  | { kind: 'pending' }
  | { kind: 'error'; message: string; code: string | null }

type Notice = { tone: 'ok' | 'danger' | 'info'; text: string } | null

const RECORDING_ACCEPT = 'video/mp4,video/quicktime,video/webm,.mp4,.mov,.m4v,.webm'

export function ReleaseKitBuilder({ projectId, releaseId, canEdit, view = 'video', onVideo, onVideoState, onStoresState }: Props) {
  const base = `/v1/admin/projects/${projectId}/releases/${releaseId}/kit`
  const [preset, setPreset] = useState<KitPreset | null>(null)
  const [load, setLoad] = useState<Load>({ kind: 'loading' })
  const [busy, setBusy] = useState<string | null>(null)
  const [notice, setNotice] = useState<Notice>(null)
  const [exported, setExported] = useState<KitExport | null>(null)
  const [removing, setRemoving] = useState<KitAsset | null>(null)
  const [changelogText, setChangelogText] = useState<string | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  // The preset a re-read asks checks for; a ref so reload stays stable.
  const presetRef = useRef<KitPreset | null>(null)

  // The signed kit is a picture of the kit at that moment. Any change to the kit takes its links away.
  const reload = useCallback(async (p?: KitPreset | null) => {
    setExported(null)
    const want = p === undefined ? presetRef.current : p
    const res = await apiFetch<ReleaseKitData>(`${base}${want ? `?preset=${want}` : ''}`, { cache: 'no-store' })
    if (res.ok && res.data && Array.isArray(res.data.assets) && res.data.kit) {
      const data = { ...res.data, storeTargets: res.data.storeTargets ?? [], storeActions: res.data.storeActions ?? [], presets: res.data.presets ?? [] }
      setLoad({ kind: 'ready', data })
      if (!presetRef.current) presetRef.current = data.kit.preset
      setPreset(presetRef.current)
    } else if (res.error?.code === 'MIGRATION_PENDING') setLoad({ kind: 'pending' })
    else setLoad({ kind: 'error', message: res.error?.message ?? 'The release kit could not be read.', code: res.error?.code ?? null })
  }, [base])

  useEffect(() => {
    presetRef.current = null
    void reload(null)
  }, [reload])

  const uploading = busy === 'upload'
  useEffect(() => {
    if (load.kind !== 'ready') return
    onVideoState?.(videoTab(load.data, uploading))
    onStoresState?.(storesTab(load.data))
  }, [load, uploading, onVideoState, onStoresState])

  const mutate = async (key: string, path: string, init: { method: string; body?: string }, okText: string): Promise<boolean> => {
    setBusy(key)
    setNotice(null)
    try {
      const res = await apiFetchMutate(path, init)
      setNotice(res.ok ? { tone: 'ok', text: okText } : { tone: 'danger', text: actionErrorText(res.error, 'That did not work. Try again in a minute.') })
      return res.ok
    } finally {
      setBusy(null)
    }
  }

  const choosePreset = async (next: KitPreset) => {
    presetRef.current = next
    setPreset(next)
    if (canEdit) await mutate('preset', base, { method: 'PUT', body: JSON.stringify({ preset: next }) }, `Built for ${PRESET_OPTIONS.find((o) => o.id === next)?.label ?? next}.`)
    await reload(next)
  }

  const refresh = async () => {
    setBusy('refresh')
    setNotice(null)
    try {
      const res = await apiFetchMutate<{ source: string; copied: number; skipped: number }>(`${base}/refresh`, { method: 'POST', body: '{}' })
      if (!res.ok || !res.data) setNotice({ tone: 'danger', text: actionErrorText(res.error, 'The screenshots could not be copied.') })
      else if (res.data.copied === 0 && res.data.skipped > 0) setNotice({ tone: 'danger', text: `${res.data.skipped} screenshot${res.data.skipped === 1 ? '' : 's'} could not be copied. Try again, or run the scorecard on the Screen scores page for new ones.` })
      else if (res.data.copied === 0) setNotice({ tone: 'info', text: 'Mushi Mushi has no screenshots of this app yet. Run the scorecard on the Screen scores page, then press this again. Or upload a screen recording.' })
      else setNotice({ tone: 'ok', text: `Copied ${res.data.copied} screenshot${res.data.copied === 1 ? '' : 's'} from ${res.data.source === 'ux_baseline' ? 'the pinned baselines' : 'the latest Screen repairs'}${res.data.skipped ? ` (${res.data.skipped} could not be read)` : ''}.` })
    } finally {
      setBusy(null)
      await reload()
    }
  }

  const uploadRecording = async (file: File) => {
    setBusy('upload')
    setNotice(null)
    try {
      const mime = file.type || (file.name.endsWith('.mov') ? 'video/quicktime' : file.name.endsWith('.webm') ? 'video/webm' : 'video/mp4')
      const reserve = await apiFetchMutate<{ uploads: Array<{ name: string; assetId: string; signedUrl: string }> }>(`${base}/uploads`, {
        method: 'POST',
        body: JSON.stringify({ files: [{ name: file.name.slice(0, 120), kind: 'device_recording', mime, bytes: file.size, source: 'upload', platform: null }] }),
      })
      const slot = reserve.ok ? reserve.data?.uploads?.[0] : undefined
      if (!slot) {
        setNotice({ tone: 'danger', text: actionErrorText(reserve.error, 'The recording could not be reserved.') })
        return
      }
      const buf = await file.arrayBuffer()
      const put = await fetch(slot.signedUrl, { method: 'PUT', headers: { 'Content-Type': mime }, body: buf }).catch(() => null)
      if (!put?.ok) {
        setNotice({ tone: 'danger', text: put ? `The upload stopped (storage answered ${put.status}). Try again.` : uploadStopped() })
        return
      }
      const fin = await apiFetchMutate(`${base}/assets/${slot.assetId}/finalize`, { method: 'POST', body: JSON.stringify({ sha256: await sha256Hex(buf) }) })
      setNotice(fin.ok ? { tone: 'ok', text: `${file.name} is in the kit.` } : { tone: 'danger', text: actionErrorText(fin.error, 'The recording did not check out.') })
    } finally {
      setBusy(null)
      if (fileInput.current) fileInput.current.value = ''
      await reload()
    }
  }

  const exportKit = async () => {
    setBusy('export')
    setNotice(null)
    try {
      const res = await apiFetchMutate<KitExport>(`${base}/export`, { method: 'POST', body: '{}' })
      if (res.ok && res.data) setExported(res.data)
      else setNotice({ tone: 'danger', text: actionErrorText(res.error, 'The kit could not be exported.') })
    } finally {
      setBusy(null)
    }
  }

  if (load.kind === 'loading') {
    return (
      <div className="space-y-2" aria-busy="true" aria-label="Reading the release kit">
        <Skeleton className="h-4 w-1/2" />
        <Skeleton className="h-24 w-full" />
      </div>
    )
  }
  if (load.kind === 'pending') {
    return (
      <Callout tone="neutral">
        <span role="status">Release kits are not switched on for this server yet. <ServerUpdateWords /></span>
      </Callout>
    )
  }
  if (load.kind === 'error') return <PageLoadError error={load.message} code={load.code} resource="release kit" endpoint={base} onRetry={() => void reload()} />

  const d = load.data
  const active = preset ?? d.kit.preset
  const spec = d.presets.find((p) => p.id === active) ?? null
  const pairs = pairScreenshots(d.assets)
  const videos = videoAssets(d.assets)
  const changelog = changelogText ?? d.kit.changelog.join('\n')
  const parsed = parseChangelog(changelog)

  const lines = d.kit.changelog.length
  const hero = pairs.find((p) => p.after?.url)?.after?.url ?? null
  const note = (
    <HelpNote label="About this format">
      {spec && <span className="block">{spec.output.note} Goes to: {spec.destination}.</span>}
      {(d.readiness.recommended ?? []).map((p) => <span key={p} className="mt-1 block" data-testid="kit-recommended">{p}</span>)}
    </HelpNote>
  )

  return (
    <section aria-label="Release kit" data-testid="release-kit">
      <div hidden={view !== 'video'}>
      <div className="ci-rise space-y-4">
      <SegmentedControl<KitPreset>
        ariaLabel="Build the kit for"
        size="sm"
        value={active}
        options={PRESET_OPTIONS.map((o) => ({ ...o, icon: <Shape ratio={PRESET_RATIO[o.id]} /> }))}
        onChange={(p) => void choosePreset(p)}
        wrap
        disabled={busy === 'preset'}
      />

      <div className="flex items-start gap-4 max-sm:gap-3">
        <Frame ratio={PRESET_RATIO[active]} src={hero} accent={d.kit.brand.accent} />
        <div className="min-w-0 flex-1 space-y-3">
          <div className="flex items-center gap-1.5 text-xs text-fg-secondary" data-testid="kit-brand">
            {d.kit.brand.accent && <span aria-hidden className="h-2.5 w-2.5 rounded-full border border-edge-subtle" style={{ backgroundColor: d.kit.brand.accent }} />}
            <span className="font-semibold text-fg">{d.kit.brand.name}</span>
          </div>
          <ul role="list" className="space-y-1.5" aria-label="What the video needs">
            <Need status={d.readiness.screenshots > 0 ? 'passed' : d.readiness.ready ? 'idle' : 'waiting'} label="Screens" count={d.readiness.screenshots} />
            <Need status={uploading ? 'running' : d.readiness.videos > 0 ? 'passed' : 'idle'} label="Recordings" count={d.readiness.videos} optional />
            <Need status={lines > 0 ? 'passed' : 'idle'} label="Lines of text" count={lines} optional />
          </ul>
          {/* With nothing in the kit the list above already says what is missing. */}
          {d.assets.length > 0 && d.readiness.problems.length > 0 && (
            <ul role="status" className="space-y-1 border-l-2 border-st-waiting pl-2.5 text-xs text-fg">
              {d.readiness.problems.map((p) => <li key={p}>{p}</li>)}
            </ul>
          )}
          {spec && (
            <div className="text-xs text-fg-secondary" data-testid="preset-spec">
              <ul role="list" className="flex flex-wrap items-center gap-x-3 gap-y-0.5 tabular-nums">
                {presetFacts(spec).map((f) => <li key={f} className="whitespace-nowrap">{f}</li>)}
                <li>{note}</li>
              </ul>
            </div>
          )}
        </div>
      </div>

      <div className="flex flex-wrap gap-2">
        <Btn kind="bring" glyph="copy" size="sm" variant="ghost" loading={busy === 'refresh'} disabled={!canEdit || busy !== null} title={canEdit ? 'Copies the screens that changed in this release' : 'Viewers cannot change the kit.'} onClick={() => void refresh()}>Add screens</Btn>
        <Btn kind="bring" glyph="tray" size="sm" variant="ghost" loading={uploading} disabled={!canEdit || busy !== null} title={canEdit ? `A screen recording from a device, up to ${d.settings.clipMaxMb} MB` : 'Viewers cannot change the kit.'} onClick={() => fileInput.current?.click()}>Upload recording</Btn>
        <input
          ref={fileInput}
          type="file"
          accept={RECORDING_ACCEPT}
          className="sr-only"
          aria-label="Choose a device recording"
          tabIndex={-1}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) void uploadRecording(f)
          }}
        />
        <Btn kind="bring" glyph="download" size="sm" variant="primary" loading={busy === 'export'} disabled={!canEdit || busy !== null} title={canEdit ? 'Sign the kit for a video tool (24 hours)' : 'Viewers cannot export the kit.'} onClick={() => void exportKit()}>Make a video from this</Btn>
      </div>

      {notice && (
        <Callout tone={notice.tone}>
          <span role="status">{notice.text}</span>
        </Callout>
      )}

      {exported && (
        <div className="space-y-1 border-t border-rule-subtle pt-2 text-xs" data-testid="kit-export">
          <p className="flex flex-wrap items-center gap-2">
            <a href={lazycowOpenUrl(exported.kitUrl, exported.preset ?? LAZYCOW_PRESET[active])} target="_blank" rel="noopener noreferrer" className="inline-flex items-center rounded-sm border border-edge px-2 py-1 font-medium text-fg hover:bg-surface-overlay" data-testid="open-in-lazycow">Open in Lazycow</a>
            <span className="text-fg-muted">Lazycow makes the video on this computer, so it has to be running. <a href={LAZYCOW_GET_URL} target="_blank" rel="noopener noreferrer" className={LINK_ACCENT}>Get it (free)</a></span>
          </p>
          <div className="flex flex-wrap items-center gap-1 text-fg-secondary">
            <StatusMark status="passed" />
            <span>Kit link, valid until</span>
            <RelativeTime value={exported.expiresAt} />
            <CopyButton value={exported.kitUrl} label="Copy the kit URL" />
          </div>
          <p className="text-fg-faint">Or ask your coding agent, with the Lazycow MCP server:</p>
          <CodeValue value={handoffSnippet(exported.kitUrl, exported.preset ?? LAZYCOW_PRESET[active])} multiline />
        </div>
      )}

      {pairs.length > 0 && (
        <div>
          <h4 className="mb-1 text-xs font-semibold text-fg-secondary">Before and after</h4>
          <ul role="list" className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-testid="kit-pairs">
            {pairs.map((p) => (
              <li key={p.key} className="space-y-1">
                <p className="truncate text-xs font-medium text-fg">{p.surfacePath ?? 'Screen'}{p.viewport ? ` · ${p.viewport}` : ''}</p>
                <div className="grid grid-cols-2 gap-1.5">
                  {([['Before', p.before], ['After', p.after]] as const).map(([label, a]) => (
                    <figure key={label} className="min-w-0 space-y-0.5">
                      {a?.url ? (
                        <ImageZoom src={a.url} alt={`${p.surfacePath ?? 'Screen'} ${label.toLowerCase()}`} thumbClassName="h-24" />
                      ) : (
                        <div className="flex h-24 items-center justify-center rounded-sm border border-dashed border-edge-subtle text-2xs text-fg-secondary">No {label.toLowerCase()}</div>
                      )}
                      <figcaption className="text-2xs text-fg-secondary">{label}</figcaption>
                      {a && <AssetChecks asset={a} />}
                      {a && canEdit && <Btn kind="destructive" size="sm" variant="ghost" aria-label={`Remove the ${label.toLowerCase()} screenshot of ${p.surfacePath ?? 'this screen'}`} onClick={() => setRemoving(a)}>Remove</Btn>}
                    </figure>
                  ))}
                </div>
              </li>
            ))}
          </ul>
        </div>
      )}

      {videos.length > 0 && (
        <div>
          <h4 className="mb-1 text-xs font-semibold text-fg-secondary">Clips and recordings</h4>
          <ul role="list" className="grid grid-cols-1 gap-4 sm:grid-cols-2" data-testid="kit-videos">
            {videos.map((v) => (
              <li key={v.id} className="space-y-1">
                <div className="flex flex-wrap items-center gap-1.5 text-xs">
                  <Badge tone="neutral">{KIND_LABEL[v.kind]}</Badge>
                  <span className="truncate text-fg">{v.label ?? v.storage_path.split('/').pop()}</span>
                  {v.status !== 'ready' && <Badge tone={v.status === 'rejected' ? 'danger' : 'warn'}>{v.status === 'rejected' ? 'Rejected' : 'Uploading'}</Badge>}
                </div>
                {v.url && isVideo(v) ? (
                  <video src={v.url} controls muted preload="metadata" playsInline className="max-h-48 w-full rounded-sm border border-edge-subtle bg-surface-overlay" aria-label={v.label ?? KIND_LABEL[v.kind]}>
                    <track kind="captions" />
                  </video>
                ) : (
                  <div className="flex h-20 items-center justify-center rounded-sm border border-dashed border-edge-subtle text-2xs text-fg-secondary">Preview after the upload finishes</div>
                )}
                <p className="text-2xs text-fg-secondary">
                  {[v.width && v.height ? `${v.width}×${v.height}` : null, v.duration_ms ? `${(v.duration_ms / 1000).toFixed(1)} s` : null, v.fps ? `${v.fps} fps` : null, bytesText(v.bytes), v.metadata_from === 'declared' ? 'as declared' : null].filter(Boolean).join(' · ')}
                </p>
                <AssetChecks asset={v} />
                {canEdit && <Btn kind="destructive" size="sm" variant="ghost" aria-label={`Remove ${v.label ?? 'this video'}`} onClick={() => setRemoving(v)}>Remove</Btn>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-1">
        <Textarea
          label="What the video says, one line each"
          value={changelog}
          rows={3}
          disabled={!canEdit}
          error={parsed.problem ?? undefined}
          onChange={(e) => setChangelogText(e.target.value)}
        />
        {changelogText !== null && (
          <Btn kind="save"
            size="sm"
            variant="ghost"
            loading={busy === 'changelog'}
            disabled={!canEdit || !!parsed.problem || busy !== null}
            onClick={() => void mutate('changelog', base, { method: 'PUT', body: JSON.stringify({ changelog: parsed.lines }) }, 'Lines saved.').then((ok) => { if (ok) setChangelogText(null); return reload() })}
          >
            Save lines
          </Btn>
        )}
      </div>

      <div className="flex flex-wrap items-start gap-2">
        <Toggle
          label="Record clips for release kits"
          checked={d.settings.clipsEnabled}
          disabled={!canEdit || busy !== null}
          onChange={(next) => void mutate('clips', base, { method: 'PUT', body: JSON.stringify({ clipsEnabled: next }) }, next ? 'Clips are on for this app.' : 'Clips are off.').then(() => reload())}
        />
        <HelpNote>For web apps. When on, <code className="font-mono">mushi-ux clips</code> may record your top flows with Playwright: at most {d.settings.clipMaxSeconds} s and {d.settings.clipMaxMb} MB each, 12 per kit. Clips are WebM footage for the video tool, not store-ready on their own. For a native app, upload a screen recording.</HelpNote>
      </div>
      </div>
      </div>

      <div hidden={view !== 'stores'}>
        <div className="ci-rise">
          <StoreUploadCards projectId={projectId} releaseId={releaseId} data={d} canEdit={canEdit} onChanged={() => void reload()} onVideo={onVideo} />
        </div>
      </div>

      {removing && (
        <ConfirmDialog confirmKind="destructive"
          title="Remove this from the kit?"
          body="The file is deleted from the kit. An upload already sent to a store is not affected."
          confirmLabel="Remove"
          tone="danger"
          loading={busy === 'remove'}
          onCancel={() => setRemoving(null)}
          onConfirm={async () => {
            await mutate('remove', `${base}/assets/${removing.id}`, { method: 'DELETE' }, 'Removed.')
            setRemoving(null)
            await reload()
          }}
        />
      )}
    </section>
  )
}

/** The preset's shape as a small outline, so 9:16 and 16:9 are seen, not read. */
function Shape({ ratio }: { ratio: number }) {
  return <span aria-hidden className="inline-block rounded-xs border-2 border-current" style={ratio >= 1 ? { width: 16, height: 16 / ratio } : { height: 16, width: 16 * ratio }} />
}

/** The video's frame at its real shape: the newest "after" screen in it, or an empty stage. */
function Frame({ ratio, src, accent }: { ratio: number; src: string | null; accent: string | null }) {
  return (
    <div
      aria-hidden
      data-testid="kit-frame"
      className={`ci-pop relative flex shrink-0 items-center justify-center overflow-hidden rounded-lg border-2 text-fg-muted ${src ? 'border-fg' : 'border-dashed border-edge'} bg-surface-overlay`}
      style={ratio >= 1 ? { width: 176, aspectRatio: ratio } : { height: 208, aspectRatio: ratio }}
    >
      {src ? <img src={src} alt="" className="h-full w-full object-cover object-top" /> : <IconPlay size={28} />}
      {accent && <span className="absolute inset-x-0 bottom-0 h-1" style={{ backgroundColor: accent }} />}
    </div>
  )
}

function Need({ status, label, count, optional = false }: { status: RunStatus; label: string; count: number; optional?: boolean }) {
  return (
    <li className="flex items-center gap-2 text-sm text-fg">
      <StatusMark key={status} status={status} size={14} className="ci-pop" />
      <span className="font-semibold tabular-nums">{count}</span>
      <span>{label}</span>
      {optional && count === 0 && <span className="text-xs text-fg-muted">optional</span>}
    </li>
  )
}
