/**
 * FILE: apps/admin/src/components/screens/ScreensAdd.tsx
 * PURPOSE: Add an app's screens from the console: drop the folder a capture
 *          wrote (or loose PNGs), see what will go in (duplicates kept
 *          once), then one button uploads them and has Claude review each.
 *          Uses the console session (ADR 0073 allows it): no key to mint.
 */

import { useEffect, useRef, useState, type DragEvent } from 'react'
import { Btn } from '../ui'
import { HelpNote } from '../ui/HelpNote'
import { forgetAttempt, prepareScreens, rememberAttempt, reviewSentFolder, SCREENS_MAX_PER_CHECK, stopServerReview, uploadScreens, type PreparedScreens, type UploadProgress } from '../../lib/screens'

/** The most one review may cost: each screen reserves at most this, plus one grouping call. */
const PER_SCREEN_USD = 0.05
const GROUP_USD = 0.08

const PLATFORMS = [
  { id: 'android', label: 'Android' },
  { id: 'ios', label: 'iPhone / iPad' },
  { id: 'web', label: 'Web' },
  { id: 'other', label: 'Other' },
] as const

const STEP_LABEL: Record<UploadProgress['step'], string> = {
  sending: 'Starting',
  uploading: 'Uploading screens',
  reviewing: 'Claude is reviewing each screen',
  grouping: 'Writing the summary…',
  done: 'Done',
}

/** What the last check said about its build, to prefill the fields. */
export interface LastBuild {
  appVersion?: string | null
  platform?: string | null
  device?: string | null
}

export function ScreensAdd({
  projectId,
  appName,
  onDone,
  onFailed,
  initial,
  last,
  primary = true,
  pickNonce,
  openPicker = false,
  onPickerOpened,
  onReadyChange,
}: {
  projectId: string
  appName: string
  onDone: (runId: string) => void
  /** The upload was refused or broke: the page reloads its checks so the failed one shows with its reason. */
  onFailed?: () => void
  /** "Try again": the same files, still in this tab's memory. */
  initial?: PreparedScreens | null
  last?: LastBuild | null
  /** The view's one dark button is here; false when another one leads (a failed check's retry). */
  primary?: boolean
  /** A new value brings the folder button into view and focuses it ("Choose the screenshots again"). */
  pickNonce?: number
  /** "Upload new screenshots" was pressed: open the folder picker at once, then call `onPickerOpened` so it opens once. */
  openPicker?: boolean
  onPickerOpened?: () => void
  /** Screens are ready to review: the page makes Review the one dark button. */
  onReadyChange?: (ready: boolean) => void
}) {
  const [prepared, setPrepared] = useState<PreparedScreens | null>(initial ?? null)
  const [reading, setReading] = useState(false)
  const [progress, setProgress] = useState<UploadProgress | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** The check whose pictures are all saved but whose review did not start. */
  const [unstarted, setUnstarted] = useState<{ runId: string; total: number } | null>(null)
  const [stopping, setStopping] = useState(false)
  const [device, setDevice] = useState(last?.device ?? '')
  const [platform, setPlatform] = useState<(typeof PLATFORMS)[number]['id']>(PLATFORMS.find((o) => o.id === last?.platform)?.id ?? 'android')
  // The version: what the capture says (build.json), else the last check's, for the person to confirm.
  const [appVersion, setAppVersion] = useState(initial?.build.appVersion ?? last?.appVersion ?? '')
  const [buildNumber, setBuildNumber] = useState(initial?.build.buildNumber ?? '')
  const [otaId, setOtaId] = useState(initial?.build.otaId ?? '')
  const [over, setOver] = useState(false)
  const folderInput = useRef<HTMLInputElement>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const dropZone = useRef<HTMLDivElement>(null)
  const ready = (prepared?.screens.length ?? 0) > 0
  useEffect(() => {
    onReadyChange?.(ready)
  }, [ready, onReadyChange])
  useEffect(() => {
    if (!pickNonce) return
    const pick = dropZone.current?.querySelector<HTMLButtonElement>('[data-pick-folder]')
    pick?.scrollIntoView?.({ block: 'center' })
    pick?.focus()
  }, [pickNonce])
  const pickerOpened = useRef(false)
  useEffect(() => {
    if (!openPicker) {
      pickerOpened.current = false
      return
    }
    if (pickerOpened.current) return
    pickerOpened.current = true
    const pick = dropZone.current?.querySelector<HTMLButtonElement>('[data-pick-folder]')
    pick?.scrollIntoView?.({ block: 'center' })
    // Closed without a folder: leave the person on the button that opens it again.
    folderInput.current?.addEventListener('cancel', () => pick?.focus(), { once: true })
    // The press that opened this drawer still counts as the person's own click, which a file picker needs.
    folderInput.current?.click()
    onPickerOpened?.()
  }, [openPicker, onPickerOpened])

  const take = async (files: File[]) => {
    setError(null)
    setReading(true)
    try {
      const p = await prepareScreens(files)
      setPrepared(p)
      if (p.build.appVersion) setAppVersion(p.build.appVersion)
      if (p.build.buildNumber) setBuildNumber(p.build.buildNumber)
      if (p.build.otaId) setOtaId(p.build.otaId)
      if (p.build.deviceModel && !device.trim()) setDevice(p.build.deviceModel)
      if (!p.screens.length) setError('No PNG screenshots in what you added. Add a folder of .png files (or a capture folder with pages/<screen>/settled.png).')
    } finally {
      setReading(false)
    }
  }

  const onDrop = async (e: DragEvent) => {
    e.preventDefault()
    setOver(false)
    const items = [...e.dataTransfer.items]
    const files: File[] = []
    const walk = async (entry: FileSystemEntry | null, prefix: string): Promise<void> => {
      if (!entry) return
      if (entry.isFile) {
        const f = await new Promise<File>((res, rej) => (entry as FileSystemFileEntry).file(res, rej))
        files.push(Object.defineProperty(f, 'webkitRelativePath', { value: `${prefix}${f.name}` }))
      } else if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader()
        let batch: FileSystemEntry[] = []
        do {
          batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej))
          for (const child of batch) await walk(child, `${prefix}${entry.name}/`)
        } while (batch.length)
      }
    }
    for (const it of items) await walk(it.webkitGetAsEntry?.() ?? null, '')
    if (!files.length) files.push(...e.dataTransfer.files)
    await take(files)
  }

  const start = async () => {
    if (!prepared?.screens.length) return
    setError(null)
    const screens = prepared.screens.slice(0, SCREENS_MAX_PER_CHECK)
    rememberAttempt(projectId, prepared)
    const build = {
      ...prepared.build,
      appVersion: appVersion.trim() || undefined,
      buildNumber: buildNumber.trim() || undefined,
      otaId: otaId.trim() || undefined,
    }
    await follow(screens.length, () =>
      uploadScreens(
        projectId,
        screens,
        { platform, device: device.trim() || undefined, app: appName, maxCostUsd: Math.min(20, Math.max(0.05, screens.length * PER_SCREEN_USD + GROUP_USD)), build },
        setProgress,
      ),
    )
  }

  const follow = async (total: number, send: () => ReturnType<typeof uploadScreens>) => {
    setError(null)
    try {
      const r = await send()
      if (r.notStarted) {
        setUnstarted({ runId: r.runId, total })
        setError(r.errors[0] ?? null)
        setProgress(null)
        onFailed?.()
        return
      }
      setUnstarted(null)
      if (r.errors.length) setError(`${r.reviewed == null ? '' : `${r.reviewed} of ${total} reviewed. `}${r.errors.slice(0, 2).join(' · ')}`)
      else forgetAttempt()
      onDone(r.runId)
    } catch (e) {
      setUnstarted(null)
      setError(e instanceof Error ? e.message : String(e))
      setProgress(null)
      onFailed?.()
    }
  }

  const startAgain = async (sent: { runId: string; total: number }) => {
    setProgress({ step: 'reviewing', done: 0, total: sent.total })
    await follow(sent.total, () => reviewSentFolder(projectId, sent.runId, sent.total, setProgress))
  }

  const startOver = async () => {
    if (unstarted) {
      // Left alone, the server would review the folder this person is discarding.
      setStopping(true)
      const r = await stopServerReview(projectId, unstarted.runId)
      setStopping(false)
      if (!r.ok) return setError(r.message)
      onFailed?.()
    }
    setUnstarted(null)
    setPrepared(null)
    setProgress(null)
    setError(null)
    forgetAttempt()
  }

  const count = Math.min(prepared?.screens.length ?? 0, SCREENS_MAX_PER_CHECK)
  const busy = progress != null && progress.step !== 'done'
  // The files are only in this page until they are sent: ask before the tab closes then. The review itself runs on the server.
  const sending = progress != null && (progress.step === 'sending' || progress.step === 'uploading')
  useEffect(() => {
    if (!sending) return
    const hold = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = ''
    }
    window.addEventListener('beforeunload', hold)
    return () => window.removeEventListener('beforeunload', hold)
  }, [sending])
  const pct = progress ? Math.round((stepBase(progress.step) + (progress.total ? progress.done / progress.total : 0) * stepSpan(progress.step)) * 100) : 0

  return (
    <div className="flex flex-col gap-3" data-testid="screens-add">
      {!prepared?.screens.length ? (
        <div
          ref={dropZone}
          onDragOver={(e) => { e.preventDefault(); setOver(true) }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
          className={`flex flex-col items-center gap-2 rounded-md border-2 border-dashed px-4 py-8 text-center ${over ? 'border-brand bg-brand/5' : 'border-edge'}`}
        >
          <p className="text-sm font-semibold text-fg">Drop your app's screenshots here</p>
          <HelpNote>A folder of PNGs from your phone, an emulator or a capture script. The same picture twice is kept once.</HelpNote>
          <div className="mt-1 flex flex-wrap justify-center gap-2">
            <Btn kind="bring" data-pick-folder variant="ghost" onClick={() => folderInput.current?.click()} loading={reading}>Choose a folder</Btn>
            <Btn kind="bring" variant="ghost" onClick={() => fileInput.current?.click()}>Choose files</Btn>
          </div>
          <input ref={folderInput} type="file" className="hidden" multiple {...{ webkitdirectory: '' }} onChange={(e) => void take([...(e.target.files ?? [])])} />
          <input ref={fileInput} type="file" className="hidden" multiple accept="image/png,application/json" onChange={(e) => void take([...(e.target.files ?? [])])} />
        </div>
      ) : (
        <div className="flex flex-col gap-3 rounded-md border border-edge-subtle bg-surface p-3">
          <div>
            <p className="text-sm font-semibold text-fg">{count} {count === 1 ? 'screen' : 'screens'} ready</p>
            <p className="text-xs text-fg-muted">
              {[
                prepared.duplicates.length ? `${prepared.duplicates.length} duplicate ${prepared.duplicates.length === 1 ? 'picture' : 'pictures'} left out` : null,
                prepared.rejected.length ? `${prepared.rejected.length} not added (${prepared.rejected[0]!.why})` : null,
                prepared.screens.length > SCREENS_MAX_PER_CHECK ? `only the first ${SCREENS_MAX_PER_CHECK} go in one check` : null,
              ].filter(Boolean).join(' · ') || 'No duplicates.'}
            </p>
          </div>
          <ul className="flex gap-1.5 overflow-x-auto pb-1" aria-label="Screens to add">
            {prepared.screens.slice(0, 12).map((s) => (
              <li key={s.key} className="w-14 shrink-0">
                <Thumb file={s.file} />
              </li>
            ))}
          </ul>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="flex flex-col gap-1 text-xs text-fg-secondary">
              Platform
              <select value={platform} onChange={(e) => setPlatform(e.target.value as typeof platform)} className="rounded-sm border border-edge-subtle bg-surface px-2 py-1 text-sm text-fg">
                {PLATFORMS.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
              </select>
            </label>
            <label className="flex flex-col gap-1 text-xs text-fg-secondary">
              App version
              <input value={appVersion} onChange={(e) => setAppVersion(e.target.value)} maxLength={40} placeholder="1.4.0" className="rounded-sm border border-edge-subtle bg-surface px-2 py-1 text-sm text-fg" />
            </label>
          </div>
          <details className="text-xs text-fg-secondary">
            <summary className="cursor-pointer">More details (build, update, device)</summary>
            <div className="mt-2 grid gap-2 sm:grid-cols-3">
              <label className="flex flex-col gap-1">
                Build number
                <input value={buildNumber} onChange={(e) => setBuildNumber(e.target.value)} maxLength={40} placeholder="140" className="rounded-sm border border-edge-subtle bg-surface px-2 py-1 text-sm text-fg" />
              </label>
              <label className="flex flex-col gap-1">
                Over-the-air update
                <input value={otaId} onChange={(e) => setOtaId(e.target.value)} maxLength={80} placeholder="ota.12" className="rounded-sm border border-edge-subtle bg-surface px-2 py-1 text-sm text-fg" />
              </label>
              <label className="flex flex-col gap-1">
                Device
                <input value={device} onChange={(e) => setDevice(e.target.value)} maxLength={120} placeholder="Pixel 8, Android emulator" className="rounded-sm border border-edge-subtle bg-surface px-2 py-1 text-sm text-fg" />
              </label>
            </div>
          </details>
          {progress ? (
            <div role="status" className="flex flex-col gap-1">
              <div className="h-2 overflow-hidden rounded-full bg-surface-overlay">
                <div className="h-full bg-brand transition-[width]" style={{ width: `${pct}%` }} />
              </div>
              <p className="text-xs text-fg-secondary">{STEP_LABEL[progress.step]}{progress.step === 'uploading' || progress.step === 'reviewing' ? ` · ${progress.done} of ${progress.total}` : ''}</p>
              {sending ? (
                <p className="text-xs text-fg-secondary">Keep this page open until every picture is sent.</p>
              ) : busy ? (
                <p className="text-xs text-fg-secondary">You can close this page: Mushi Mushi reviews the rest. The result is in Past checks.</p>
              ) : null}
            </div>
          ) : null}
          {unstarted && !busy ? (
            <p className="text-xs text-fg-secondary" role="status" data-testid="screens-add-saved">
              Every picture is saved. Start it here, or Mushi Mushi starts it in about 15 minutes.
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            {unstarted ? (
              <Btn kind="run" variant={primary ? 'primary' : 'ghost'} onClick={() => void startAgain(unstarted)} loading={busy} disabled={busy || stopping} data-testid="screens-add-start-again">
                Start the review
              </Btn>
            ) : (
              <Btn kind="run" variant={primary ? 'primary' : 'ghost'} onClick={() => void start()} loading={busy} disabled={busy || count === 0}>
                Review {count} {count === 1 ? 'screen' : 'screens'} with Claude
              </Btn>
            )}
            <Btn kind="quiet" variant="ghost" onClick={() => void startOver()} disabled={busy || stopping}>Start over</Btn>
            <span className="text-2xs text-fg-muted">Costs at most ${(count * PER_SCREEN_USD + GROUP_USD).toFixed(2)} from your AI budget.</span>
          </div>
        </div>
      )}
      {error ? <p className="text-xs text-danger" role="alert">{error}</p> : null}
    </div>
  )
}

function Thumb({ file }: { file: File }) {
  const [url] = useState(() => URL.createObjectURL(file))
  return <img src={url} alt="" className="aspect-[9/16] w-full rounded-xs border border-edge-subtle object-cover object-top" />
}

/** Progress: upload is the first quarter, review the next 65%, grouping the rest. */
function stepBase(s: UploadProgress['step']): number {
  return s === 'sending' ? 0 : s === 'uploading' ? 0.02 : s === 'reviewing' ? 0.25 : s === 'grouping' ? 0.9 : 1
}
function stepSpan(s: UploadProgress['step']): number {
  return s === 'uploading' ? 0.23 : s === 'reviewing' ? 0.65 : 0
}
