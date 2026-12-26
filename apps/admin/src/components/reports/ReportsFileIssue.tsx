/**
 * FILE: apps/admin/src/components/reports/ReportsFileIssue.tsx
 * PURPOSE: "Report an issue" on Bugs: the app's owner writes up something
 *          they noticed in their own app (a bug, something slow, something
 *          that looks wrong or confuses, an idea) the way a user would in the
 *          widget, without opening the app. POST /v1/admin/projects/:id/reports
 *          files it, triage classifies it like any report, and "Fix it on"
 *          puts it first in one of the app's local worker lanes (ADR 0048), so
 *          a report can go from the console to a fix PR without a terminal.
 *
 *          A picture can go with it: chosen here, or shared from the phone (useSharedPicture). It is
 *          shown first and leaves only with Send. The line stays asked for: the diagnosis reads words,
 *          and two pictures without words would look like one bug. Without `projectId` (All apps, or a
 *          shared picture) the form asks for the app.
 *
 *          Without a connection the installed app keeps the report and sends it later (waitingReports.ts).
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../../lib/auth'
import { fileReport, type ReportToFile } from '../../lib/fileReport'
import { keepWaiting, useWaitingReports, wasUnheard } from '../../lib/waitingReports'
import { PROJECT_DIRECTORY_PATH, type ProjectDirectory } from '../../lib/crossTeamProject'
import { isReadOnlyRole } from '../../lib/orgPermissions'
import { PICTURE_ACCEPT } from '../../lib/pictureCheck'
import { preparePicture } from '../../lib/reportPicture'
import { reportDetailPath } from '../../lib/reportUrl'
import type { SharedPicture } from '../../lib/useSharedPicture'
import { usePageData } from '../../lib/usePageData'
import { LANES_PATH, type WorkLanesData } from '../../lib/workers'
import { Btn, Card, Input, SelectField, Textarea } from '../ui'
import { Details } from '../ui/Details'
import { HelpNote } from '../ui/HelpNote'

const ISSUE_KINDS = [
  { id: 'bug', label: 'Something is broken' },
  { id: 'slow', label: 'Something is slow' },
  { id: 'visual', label: 'Something looks wrong' },
  { id: 'confusing', label: 'Something is confusing' },
  { id: 'other', label: 'An idea or improvement' },
] as const
type IssueKind = (typeof ISSUE_KINDS)[number]['id']

const SEVERITIES = [
  { id: '', label: 'Let Mushi Mushi decide' },
  { id: 'critical', label: 'Critical: people cannot use the app' },
  { id: 'high', label: 'High: a main task is blocked or wrong' },
  { id: 'medium', label: 'Medium: annoying, there is a way around it' },
  { id: 'low', label: 'Low: small polish' },
] as const

interface Props {
  /** The app it is about; null asks. */
  projectId: string | null
  projectName: string | null
  /** Came in through the phone's share sheet. */
  shared?: SharedPicture | null
  onClose: () => void
  onFiled: () => void
}

interface Filed {
  /** Null when it could not be sent; then `waitsAs` is its id on the phone. */
  reportId: string | null
  waitsAs?: string
  projectId?: string | null
}

/** Every app this person may file in, for the choice. A role we don't know stays in: the server decides. */
function useAppChoice(on: boolean) {
  const { data, loading, error, reload } = usePageData<ProjectDirectory>(on ? PROJECT_DIRECTORY_PATH : null, { scope: 'none' })
  const role = new Map((data?.teams ?? []).map((t) => [t.id, t.role]))
  const apps = (data?.projects ?? [])
    .filter((p) => !isReadOnlyRole(p.organizationId ? role.get(p.organizationId) : null))
    .sort((a, b) => a.name.localeCompare(b.name))
  return { apps, loading: on && loading, failed: on && Boolean(error), reload }
}

export function ReportsFileIssue({ projectId: fixedId, projectName, shared = null, onClose, onFiled }: Props) {
  const choice = useAppChoice(fixedId === null)
  const [picked, setPicked] = useState('')
  const projectId = fixedId ?? (picked || (choice.apps.length === 1 ? choice.apps[0].id : ''))
  const [picture, setPicture] = useState<string | null>(null)
  const [pictureNote, setPictureNote] = useState<string | null>(null)
  const [preparing, setPreparing] = useState(false)
  const [large, setLarge] = useState(false)
  const take = useCallback(async (file: File, note: string | null = null) => {
    setPreparing(true)
    const ready = await preparePicture(file)
    setPreparing(false)
    setPicture(ready.ok ? ready.dataUrl : null)
    setPictureNote(ready.ok ? note : ready.message)
  }, [])
  useEffect(() => {
    if (shared?.file) void take(shared.file, shared.note)
    else if (shared) setPictureNote(shared.note)
  }, [shared, take])
  const [kind, setKind] = useState<IssueKind>('bug')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [component, setComponent] = useState('')
  const [severity, setSeverity] = useState('')
  const [laneId, setLaneId] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [filed, setFiled] = useState<Filed[]>([])
  const { user } = useAuth()
  const waiting = useWaitingReports(user?.id ?? null)
  // The name of the report as it is written now: sent again unchanged, it is still the same report.
  const attempt = useRef<{ words: string; key: string } | null>(null)
  const lanes = usePageData<WorkLanesData>(LANES_PATH)
  // This app's fix lanes; follow-up, conflict and audit lanes take no filed report.
  // Filing queues straight onto a lane only on a machine you own; any other
  // lane gets the report through the lane queue (PUT …/queue), which the
  // Workers page already lets a team editor change.
  const myHosts = new Set((lanes.data?.hosts ?? []).filter((h) => h.mine).map((h) => h.id))
  const fixLanes = (lanes.data?.lanes ?? []).filter((l) => l.projectId === projectId && (l.config?.mode ?? 'fix') === 'fix')
  const chosen = fixLanes.find((l) => l.id === laneId)
  const queueOnFile = chosen && myHosts.has(chosen.hostId)

  // With a picture one line is enough; it is the description too. So it is when the shared one could not be read.
  const canSend = Boolean(projectId) && title.trim().length >= 3 && (description.trim().length > 0 || picture !== null || shared !== null) && !busy && !preparing

  async function send() {
    setBusy(true)
    setError(null)
    const report: ReportToFile = {
      projectId,
      body: {
        title: title.trim(),
        description: description.trim() || title.trim(),
        ...(picture ? { screenshotDataUrl: picture } : {}),
        category: kind,
        ...(component.trim() ? { component: component.trim() } : {}),
        ...(severity ? { severity } : {}),
        ...(chosen && queueOnFile ? { queue: { laneId: chosen.id } } : {}),
      },
      lane: chosen && !queueOnFile ? { id: chosen.id, name: chosen.name } : null,
    }
    const words = JSON.stringify(report)
    if (attempt.current?.words !== words) attempt.current = { words, key: crypto.randomUUID() }
    const key = attempt.current.key
    const res = await fileReport(report, key)
    let reportId: string | null = null
    let waitsAs: string | undefined
    if (res.ok) {
      reportId = res.reportId
      if (res.note) setError(res.note)
    } else {
      const unheard = wasUnheard(res.code)
      const appName = choice.apps.find((a) => a.id === projectId)?.name ?? projectName ?? 'this app'
      waitsAs = (unheard && user && (await keepWaiting({ ...report, userId: user.id, appName, key }))) || undefined
      if (!waitsAs) {
        // An answer was heard, so pressing again is a new try and not the same one.
        if (!unheard) attempt.current = null
        setBusy(false)
        setError(res.message)
        return
      }
    }
    attempt.current = null
    setBusy(false)
    setFiled((f) => [{ reportId, projectId, waitsAs }, ...f])
    setPicture(null)
    setPictureNote(null)
    setTitle('')
    setDescription('')
    setComponent('')
    setSeverity('')
    onFiled()
  }

  // One shared picture is one report: after it, only the way to the bug is left.
  const sent = shared !== null && filed.length > 0

  const appField = fixedId !== null ? null : choice.failed ? (
    <p className="flex flex-wrap items-center gap-2 text-sm text-danger" role="alert">
      Your apps could not be read.
      <Btn kind="bring" glyph="refresh" type="button" size="sm" variant="ghost" onClick={choice.reload}>Try again</Btn>
    </p>
  ) : !choice.loading && choice.apps.length === 0 ? (
    <p className="text-sm text-fg-secondary">You can only read in your apps, so there is none to send a report to.</p>
  ) : (
    <SelectField label="Which app" value={projectId} disabled={choice.loading} onChange={(e) => { setPicked(e.target.value); setLaneId('') }}>
      <option value="">{choice.loading ? 'Reading your apps…' : 'Choose an app'}</option>
      {choice.apps.map((a) => (
        <option key={a.id} value={a.id}>
          {a.name}
        </option>
      ))}
    </SelectField>
  )

  const pictureField = (
    <div className="flex flex-col gap-2">
      <div className={picture && !large ? 'flex items-start gap-3' : 'flex flex-col items-start gap-2'}>
        {picture && (
          <button type="button" onClick={() => setLarge((v) => !v)} aria-expanded={large} aria-label={large ? 'Show the picture smaller' : 'Show the picture larger'} className="max-w-full shrink-0 rounded-sm border border-edge">
            {/* mushi-mushi-allowlist: the larger picture leaves room on every screen for what is written under it */}
            <img src={picture} alt="The picture that goes with this report" className={large ? 'max-h-[70dvh] max-w-full object-contain' : 'h-28 max-w-40 object-contain'} data-testid="mushi-reports-file-issue-picture" />
          </button>
        )}
        <div className="flex min-w-0 flex-col gap-2">
          {picture && <p className="text-xs text-fg-secondary">Tap it to look closer: names and addresses on it go along.</p>}
          <div className="flex flex-wrap items-center gap-2">
            <label className={`relative inline-flex min-h-8 items-center rounded-sm border border-edge px-2.5 text-xs font-medium text-fg focus-within:ring-2 focus-within:ring-brand/60 max-sm:min-h-11 ${busy || preparing ? 'opacity-50' : 'cursor-pointer hover:bg-surface-overlay'}`}>
              <input
                type="file"
                accept={PICTURE_ACCEPT}
                disabled={busy || preparing}
                className="sr-only"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  // The same file can be chosen again after Remove.
                  e.target.value = ''
                  if (file) void take(file)
                }}
              />
              {preparing ? 'Reading the picture…' : picture ? 'Change' : 'Add a picture'}
              {picture && !preparing && <span className="sr-only"> the picture</span>}
            </label>
            {picture && (
              <Btn kind="quiet" type="button" variant="ghost" size="sm" disabled={busy} onClick={() => { setPicture(null); setPictureNote(null) }}>
                Remove<span className="sr-only"> the picture</span>
              </Btn>
            )}
          </div>
        </div>
      </div>
      {pictureNote && <p className="text-xs text-fg-secondary" role="status">{pictureNote}</p>}
    </div>
  )

  const lineField = (
    <Input
      label={shared ? 'What is wrong, in one line' : 'In one line'}
      placeholder="e.g. The Account page takes 5 seconds to open"
      value={title}
      maxLength={200}
      onChange={(e) => setTitle(e.target.value)}
    />
  )

  const more = (
    <div className="flex flex-col gap-3">
      <SelectField label="What kind of issue" value={kind} onChange={(e) => setKind(e.target.value as IssueKind)}>
        {ISSUE_KINDS.map((k) => (
          <option key={k.id} value={k.id}>
            {k.label}
          </option>
        ))}
      </SelectField>
      {!shared && lineField}
      <Textarea
        label={picture ? 'What happened, and what you expected (optional)' : 'What happened, and what you expected'}
        placeholder={'Steps: 1. Open … 2. Tap …\nWhat I saw: …\nWhat I expected: …'}
        value={description}
        maxLength={10_000}
        rows={6}
        onChange={(e) => setDescription(e.target.value)}
      />
      <div className="grid gap-3 sm:grid-cols-2">
        <Input
          label="Where (screen or page, optional)"
          placeholder="e.g. Account, Transfer, Search"
          value={component}
          maxLength={200}
          onChange={(e) => setComponent(e.target.value)}
        />
        <SelectField label="How bad" value={severity} onChange={(e) => setSeverity(e.target.value)}>
          {SEVERITIES.map((s) => (
            <option key={s.id} value={s.id}>
              {s.label}
            </option>
          ))}
        </SelectField>
      </div>
      {fixLanes.length > 0 && (
        <SelectField label="Fix it on (optional)" value={laneId} onChange={(e) => setLaneId(e.target.value)}>
          <option value="">Let Mushi Mushi pick (cloud or any lane)</option>
          {fixLanes.map((l) => (
            <option key={l.id} value={l.id}>
              Local worker lane {l.name}
            </option>
          ))}
        </SelectField>
      )}
    </div>
  )

  return (
    <Card className="p-4 flex flex-col gap-3" data-testid="mushi-reports-file-issue">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-fg">{shared ? 'Report from a picture' : fixedId === null ? 'Report an issue' : `Report an issue in ${projectName ?? 'this app'}`}</h2>
          <HelpNote>
            Write it the way a user would. Mushi Mushi explains it and, with a worker lane chosen, opens a fix PR.
          </HelpNote>
        </div>
        <Btn kind="quiet" type="button" variant="ghost" size="sm" onClick={onClose} aria-label="Close report form">
          Close
        </Btn>
      </div>

      {sent ? null : shared ? (
        // A shared picture asks for two things, so Send stays on a phone's screen; the rest is below it.
        <>
          {pictureField}
          {appField}
          {lineField}
        </>
      ) : (
        <>
          {appField}
          {more}
          {pictureField}
        </>
      )}

      {error && (
        <p className="text-xs text-danger" role="alert">
          {error}
        </p>
      )}
      {!sent && (
        <div className="flex flex-wrap items-center gap-2">
          <Btn kind="run" glyph="plane" type="button" size="sm" onClick={() => void send()} disabled={!canSend} data-testid="mushi-reports-file-issue-send">
            {busy ? 'Filing…' : 'File report'}
          </Btn>
          <span className="text-2xs text-fg-faint">Counts toward the app's diagnoses, like a report from the widget.</span>
        </div>
      )}

      {shared && !sent && <Details summary="Add more (optional)">{more}</Details>}

      {filed.length > 0 && (
        <ul className="flex flex-col gap-1 text-xs" aria-label="Filed reports">
          {filed.map((f) =>
            f.reportId === null ? (
              waiting.some((w) => w.id === f.waitsAs) && <li key={f.waitsAs}>No connection. The report waits here and goes when this app is open and has one.</li>
            ) : (
              <li key={f.reportId}>
                Filed. <Link to={reportDetailPath(f.reportId, f.projectId)} className="underline">Open the report</Link>
              </li>
            ),
          )}
        </ul>
      )}
    </Card>
  )
}
