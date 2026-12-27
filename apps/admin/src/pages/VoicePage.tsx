// mushi-mushi-allowlist: opens with the record button, no posture stack (award console 2026-12-25)
/**
 * FILE: apps/admin/src/pages/VoicePage.tsx
 * PURPOSE: Phone-first voice intake (plan docs/execplans/dead-code-voice-agent-loop.md,
 *          C1 "PWA" adapter + C5 push + C7 activity card). Tap-to-talk or
 *          upload a clip → signed upload → POST /v1/intake/voice → verbatim
 *          transcript + proposed action → Confirm / Cancel gate → the draft
 *          PR comes back to this phone as a push. Also the landing route for
 *          the manifest share_target (`?shared=1`). It was the PWA start_url
 *          until 2026-12-24, and an installed app may still open it.
 */

import { NoAppState } from '../components/NoAppState'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, Navigate, useSearchParams } from 'react-router-dom'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../lib/pageLayout'
import { useEntitlements } from '../lib/useEntitlements'
import { usePageData } from '../lib/usePageData'
import { usePublishPageContext } from '../lib/pageContext'
import { useRealtimeReload } from '../lib/realtime'
import { useActiveProjectId } from '../components/ProjectSwitcher'
import { useSetupStatus } from '../lib/useSetupStatus'
import { useToast } from '../lib/toast'
import { takeShared } from '../lib/sharedFile'
import {
  VOICE_SESSIONS_PATH,
  canConfirmVoiceSession,
  cancelVoiceSession,
  confirmVoiceSession,
  effectiveVoiceStatus,
  isVoiceIntakeEnabled,
  submitVoiceTranscript,
  uploadAndSubmitVoice,
  wasUnanswered,
  voiceActionLabel,
  voiceStatusLabel,
  voiceStatusTone,
  type VoiceSession,
} from '../lib/voiceIntake'
import { Badge, Btn, DisclosurePanel, FreshnessPill, PageEmpty, PanelGroup, Section } from '../components/ui'
import { PageHeaderBar } from '../components/PageHeaderBar'
import { ReadOnlyLine } from '../components/ReadOnlyLine'
import { PhoneLead } from '../components/phone/PhoneBar'
import { PanelSkeleton } from '../components/skeletons/PanelSkeleton'
import { VoiceRecorderCard, WaitingChip, type SubmitStage, type VoiceApp, type WaitingRecording } from '../components/voice/VoiceRecorderCard'
import { VoiceSessionsList } from '../components/voice/VoiceSessionsList'
import { voiceSteps } from '../lib/voiceSteps'
import { StatusMark } from '../components/signal/StatusMark'
import { StepLine } from '../components/signal/StepLine'
import { fixesForReportPath } from '../lib/fixDeepLink'
import { LINK_ACCENT } from '../lib/chipTone'
import { PushNotifyCard } from '../components/voice/PushNotifyCard'
import { PageLoadError } from '../components/PageLoadError'

const HELP = {
  title: 'About voice intake',
  whatIsIt:
    'Talk a bug or a fix request into your phone. Mushi Mushi transcribes it server-side, shows you the exact words and the action it inferred, and only after you confirm does it create the report and send an agent to open a draft PR — never merged automatically.',
  useCases: [
    'Dictate a bug you just hit on your phone without typing a ticket',
    'Ask for a small fix from the couch and get the draft PR link pushed back',
    'Share a voice memo from Google Recorder straight into the console (Android)',
  ],
  howToUse:
    'Turn the feature on under Settings → Report by voice first. Tap to talk (max 2 minutes), or upload a clip. Read the transcript, then Confirm or Cancel. Open Notifications and tap "Notify this device" once so the PR link comes back as a push.',
}

interface VoiceProjectSettings {
  voice_intake_enabled?: boolean
  voice_languages?: string[]
}

export function VoicePage() {
  const toast = useToast()
  const activeProjectId = useActiveProjectId()
  const { canEditProject } = useEntitlements()
  const setup = useSetupStatus(activeProjectId)
  const projectName = setup.activeProject?.project_name ?? null
  const [searchParams, setSearchParams] = useSearchParams()

  const sessionsPath = activeProjectId ? VOICE_SESSIONS_PATH : null
  const {
    data: sessionsData,
    loading,
    error,
    reload,
    lastFetchedAt,
    isValidating,
  } = usePageData<{ sessions: VoiceSession[] }>(sessionsPath, { deps: [activeProjectId] })
  const { data: settings } = usePageData<VoiceProjectSettings>(activeProjectId ? '/v1/admin/settings' : null, {
    deps: [activeProjectId],
  }) // error-handled-by-parent
  useRealtimeReload(['voice_intake_sessions'], reload, { enabled: Boolean(activeProjectId), projectId: activeProjectId })

  // Off unless the project turned it on: the column defaults to false and a
  // project with no settings row gets `{}`, which the intake refuses too.
  const intakeEnabled = isVoiceIntakeEnabled(settings)
  const settingsKnown = settings != null

  const app: VoiceApp = { id: activeProjectId ?? '', name: projectName ?? `app ${activeProjectId?.slice(0, 8)}` }
  const openApp = useRef(app.id)
  openApp.current = app.id
  const [current, setCurrent] = useState<{ session: VoiceSession; appId: string } | null>(null)
  const [busyStage, setBusyStage] = useState<SubmitStage | null>(null)
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [waiting, setWaiting] = useState<WaitingRecording[]>([])
  const unansweredText = useRef<{ text: string; externalId: string } | null>(null)
  const sharedHandled = useRef(false)
  // Typed words belong to the app they were typed for; shared ones have none until somebody edits or sends them.
  const [typed, setTyped] = useState<Record<string, string>>({})
  const [sharedWords, setSharedWords] = useState(searchParams.get('text') ?? '')
  const text = typed[app.id] ?? sharedWords
  const setText = useCallback((appId: string, words: string) => {
    setTyped((all) => ({ ...all, [appId]: words }))
    setSharedWords('')
  }, [])

  const sessions = useMemo(() => sessionsData?.sessions ?? [], [sessionsData])
  const awaitingCount = sessions.filter((s) => effectiveVoiceStatus(s) === 'awaiting_confirm').length

  usePublishPageContext({
    route: '/voice',
    title: 'Report by voice',
    summary: awaitingCount > 0 ? `${awaitingCount} awaiting confirmation` : undefined,
    filters: { project_id: activeProjectId ?? undefined },
    criticalCount: awaitingCount,
  })

  const arrived = useCallback(
    (session: VoiceSession, app: VoiceApp) => {
      if (app.id !== openApp.current) {
        toast.success(`Sent for ${app.name}`, `Open ${app.name} to read the words and confirm them.`)
        return
      }
      setCurrent({ session, appId: app.id })
      reload()
    },
    [reload, toast],
  )

  const submitFile = useCallback(
    async (file: File, app: VoiceApp) => {
      const keep = () => setWaiting((all) => (all.some((w) => w.file === file) ? all.map((w) => (w.file === file ? { file, app } : w)) : [...all, { file, app }]))
      // Another app was opened while it was being spoken.
      if (app.id !== openApp.current || busyStage) return keep()
      setCurrent(null)
      const res = await uploadAndSubmitVoice(file, app.id, setBusyStage)
      setBusyStage(null)
      if (!res.ok) {
        keep()
        toast.error(
          res.code === 'VOICE_INTAKE_DISABLED' ? 'Voice intake is off for this project' : 'Voice request failed',
          res.message,
        )
        return
      }
      setWaiting((all) => all.filter((w) => w.file !== file))
      arrived(res.session, app)
    },
    [arrived, busyStage, toast],
  )

  const submitText = useCallback(
    async (text: string, app: VoiceApp) => {
      if (busyStage) return
      setText(app.id, text)
      setCurrent(null)
      setBusyStage('transcribing')
      const key = `${app.id}:${text}`
      const externalId = unansweredText.current?.text === key ? unansweredText.current.externalId : crypto.randomUUID()
      const res = await submitVoiceTranscript({ transcript: text, externalId, projectId: app.id })
      unansweredText.current = wasUnanswered(res) ? { text: key, externalId } : null
      setBusyStage(null)
      if (!res.ok || !res.data?.session) {
        toast.error('Request failed', res.error?.message ?? 'The server rejected the request')
        return
      }
      setText(app.id, '')
      arrived(res.data.session, app)
    },
    [arrived, busyStage, setText, toast],
  )

  // Web Share Target landing: the SW stashed the shared file; take it once.
  const shared = searchParams.get('shared')
  useEffect(() => {
    if (shared !== '1' || sharedHandled.current) return
    sharedHandled.current = true
    void takeShared('audio').then((file) => {
      const next = new URLSearchParams(searchParams)
      next.delete('shared')
      setSearchParams(next, { replace: true })
      if (!file) {
        toast.info('Nothing to send', 'The shared file was empty, already used, or shared more than an hour ago.')
        return
      }
      // Never sent on its own: another site can post a file to the share address too, and the
      // two look the same here. The person sees the file and presses Send.
      setWaiting((all) => [...all, { file, app: null }])
    })
  }, [shared, searchParams, setSearchParams, toast])

  async function confirm(session: VoiceSession) {
    if (!session.confirm_token) return
    setPendingId(session.id)
    const res = await confirmVoiceSession(session.id, session.confirm_token)
    setPendingId(null)
    if (!res.ok) {
      toast.error('Could not confirm', res.error?.message)
      return
    }
    const next = res.data?.session ?? { ...session, status: res.data?.status ?? 'confirmed', confirm_token: null, message: res.data?.message ?? null }
    setCurrent((c) => (c?.session.id === session.id ? { ...c, session: next } : c))
    toast.success('Confirmed', res.data?.message ?? 'The agent is on it — you will get a push when the draft PR is up.')
    reload()
  }

  async function cancel(session: VoiceSession) {
    if (!session.confirm_token) return
    setPendingId(session.id)
    const res = await cancelVoiceSession(session.id, session.confirm_token)
    setPendingId(null)
    if (!res.ok) {
      toast.error('Could not cancel', res.error?.message)
      return
    }
    setCurrent((c) => (c?.session.id === session.id ? { ...c, session: { ...session, status: 'cancelled', confirm_token: null } } : c))
    toast.info('Cancelled', 'Nothing was started.')
    reload()
  }

  // An older icon on the Home Screen opens this page: without voice there is nothing here, so go Home.
  if (searchParams.get('source') === 'pwa' && settingsKnown && !intakeEnabled) return <Navigate to="/dashboard" replace />

  if (!activeProjectId) {
    return (
      <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-voice">
        <div className={TOP_LINE_CLASS.page}><PageHeaderBar strip={null} title="Report by voice" helpTitle={HELP.title} helpWhatIsIt={HELP.whatIsIt} helpUseCases={HELP.useCases} helpHowToUse={HELP.howToUse} /></div>
        <NoAppState purpose="see its voice requests" />
      </div>
    )
  }

  const here = waiting.filter((w) => !w.app || w.app.id === app.id)
  const elsewhere = waiting.flatMap((w) => (w.app && w.app.id !== app.id ? [{ file: w.file, app: w.app }] : []))

  const off = settingsKnown && !intakeEnabled
  const asks = current?.appId === app.id && canConfirmVoiceSession(current.session)

  return (
    <div className={PAGE_CONTENT_STACK} data-testid="mushi-page-voice">
      <div className={TOP_LINE_CLASS.page}>
      <PageHeaderBar
        strip={null}
        title="Report by voice"
        projectScope={projectName ?? undefined}
        description="Say a bug or a fix request, confirm the words, and get the draft PR on this phone."
        helpTitle={HELP.title}
        helpWhatIsIt={HELP.whatIsIt}
        helpUseCases={HELP.useCases}
        helpHowToUse={HELP.howToUse}
      >
        <PhoneLead>
        {awaitingCount > 0 && <Badge tone="warn">{awaitingCount} to confirm</Badge>}
        </PhoneLead>
        {/* Nothing to refresh while intake is off: no "Updated now" and Refresh over an empty page. */}
        {!off && (
          <>
            <FreshnessPill at={lastFetchedAt} isValidating={isValidating} />
            <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={reload} title="Reload voice requests">
              Refresh
            </Btn>
          </>
        )}
      </PageHeaderBar>
      </div>

      <div data-first-section="">
      <PanelGroup>
          {off ? (
            // An optional feature that is off is not a warning (2026-11-19): one sentence and the switch.
            <PageEmpty
              title="Report by voice is off"
              kind="off"
              sentence={canEditProject ? 'Say a bug or a fix request, read the exact words, and confirm before anything starts.' : 'Someone who can edit this app can turn them on.'}
              action={canEditProject ? <Btn kind="open" variant="primary" to="/settings?tab=voice">Turn on voice reports</Btn> : undefined}
            />
          ) : null}
          {!canEditProject ? <ReadOnlyLine /> : off ? (
            // Off: the recorder only refuses, and the lines above say so: no dead
            // "Talk" accordion (round-2 review). A memo shared into the app while
            // off still shows, so it is not silently lost.
            text || here.length > 0 ? (
            <DisclosurePanel title="Not sent yet (turn on voice intake to send it)">
              <VoiceRecorderCard
                app={app}
                onFile={(file, spokenFor) => void submitFile(file, spokenFor)}
                onTranscript={(words) => void submitText(words, app)}
                busyStage={busyStage}
                disabled
                text={text}
                onText={(words) => setText(app.id, words)}
                waiting={here}
              />
            </DisclosurePanel>
            ) : null
          ) : (
            <VoiceRecorderCard
              app={app}
              onFile={(file, spokenFor) => void submitFile(file, spokenFor)}
              onTranscript={(words) => void submitText(words, app)}
              busyStage={busyStage}
              disabled={false}
              text={text}
              onText={(words) => setText(app.id, words)}
              waiting={here}
              quiet={asks}
            />
          )}
          {elsewhere.map(({ file, app: spoken }, i) => (
            <p key={`${file.name}-${i}`} className="flex flex-wrap items-center gap-x-2 gap-y-1 py-2 text-sm text-fg" data-testid="voice-other-app">
              <WaitingChip file={file} app={spoken} />
              <span><Link to={`/voice?project=${spoken.id}`} className={LINK_ACCENT}>Open {spoken.name}</Link> to send it.</span>
            </p>
          ))}
          {current?.appId === app.id && <VoiceSessionResult session={current.session} pending={pendingId === current.session.id} onConfirm={() => void confirm(current.session)} onCancel={() => void cancel(current.session)} />}

      {loading ? (
        <PanelSkeleton rows={4} label="Loading voice requests" />
      ) : error ? (
        <PageLoadError error={error} resource="voice requests" onRetry={reload} />
      ) : off && sessions.length === 0 ? null : (
        // Off with nothing recorded: the banner is the whole story; an empty list
        // saying "turn on voice intake first" again is not drawn.
        <VoiceSessionsList sessions={sessions} onConfirm={(s) => void confirm(s)} onCancel={(s) => void cancel(s)} pendingId={pendingId} intakeEnabled={!settingsKnown || intakeEnabled} />
      )}

      {/* Pushes only matter once requests can be sent. */}
      {intakeEnabled && (
        <DisclosurePanel title="Notifications">
          <PushNotifyCard compact />
        </DisclosurePanel>
      )}
      </PanelGroup>
      </div>
    </div>
  )
}

function VoiceSessionResult({ session, pending, onConfirm, onCancel }: { session: VoiceSession; pending: boolean; onConfirm: () => void; onCancel: () => void }) {
  const awaiting = canConfirmVoiceSession(session)
  const status = effectiveVoiceStatus(session)
  const refused = session.status === 'refused'
  return (
    <Section title="What Mushi Mushi heard" action={<Badge tone={voiceStatusTone(status)}>{voiceStatusLabel(status)}</Badge>}>
      <div className="space-y-3" data-testid="voice-session-result">
        <StepLine label="This request" steps={voiceSteps(session)} names />
        {/* The person's own words, exactly: they decide on these. */}
        <p className="max-w-reading text-base leading-relaxed text-fg whitespace-pre-wrap">{session.transcript?.trim() ? `“${session.transcript.trim()}”` : 'Nothing was heard.'}</p>
        <p className="max-w-reading text-sm text-fg-secondary">
          <span className="font-semibold text-fg">{voiceActionLabel(session.action)}</span>
          {session.summary?.trim() ? `: ${session.summary.trim()}` : ''}
        </p>
        {session.message && (
          <p className="max-w-reading text-sm text-fg">
            {refused || session.status === 'failed' ? <StatusMark status="failed" className="mr-1.5" /> : null}
            {session.message}
          </p>
        )}
        {awaiting && (
          <div className="flex flex-wrap items-center gap-2">
            <Btn kind="run" variant="primary" onClick={onConfirm} loading={pending} disabled={pending} title="Start exactly what the transcript says">
              Confirm and start
            </Btn>
            <Btn kind="quiet" variant="ghost" onClick={onCancel} disabled={pending} title="Discard this request">
              Cancel
            </Btn>
            <span className="text-sm text-fg-secondary">You have 10 minutes to confirm.</span>
          </div>
        )}
        {session.report_id && (
          <Link to={`/reports/${session.report_id}`} className={`mr-4 text-sm ${LINK_ACCENT}`}>
            Open the report
          </Link>
        )}
        {session.report_id && session.dispatch_id && (
          <Link to={fixesForReportPath(session.report_id)} className={`mr-4 text-sm ${LINK_ACCENT}`}>
            See the fix attempt
          </Link>
        )}
        {session.pr_url && (
          <a href={session.pr_url} target="_blank" rel="noopener noreferrer" className={`mr-4 text-sm ${LINK_ACCENT}`}>
            Open the draft PR
          </a>
        )}
      </div>
    </Section>
  )
}
