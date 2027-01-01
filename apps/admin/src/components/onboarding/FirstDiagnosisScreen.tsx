/**
 * FILE: apps/admin/src/components/onboarding/FirstDiagnosisScreen.tsx
 * PURPOSE: Onboarding screen 2 — "See your first diagnosis".
 *
 *          One button sends a realistic synthetic report through the admin
 *          test-report endpoint, the screen polls the report row until the
 *          classifier has written a diagnosis, then renders it inline
 *          (title, severity, summary, root cause, link to the full report).
 *          Once the aha has landed we show ONE next step, the SDK install
 *          snippet, plus the tour trigger. GitHub and the Cursor MCP connect
 *          button wait for the first real report (P1.2, 2026-12-06).
 *
 *          `FirstDiagnosisInline` is the compact variant the Overview and
 *          Reports empty states embed — same machine, no install block.
 *
 *          Decisions live in `lib/firstDiagnosis.ts` (pure reducer, tested);
 *          this file owns timers, network, and rendering.
 */

import { mayManageActiveOrg } from '../../lib/orgPermissions'
import { useEntitlements } from '../../lib/useEntitlements'
import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { getMcpClient } from '@mushi-mushi/mcp/clients'
import { apiFetch, invalidateApiCache } from '../../lib/supabase'
import { trackAdHoc, trackSelf } from '../../lib/track'
import { useOnlineStatus } from '../../lib/onlineStatus'
import { useTimeToFirstDiagnosis } from '../../lib/useTimeToFirstDiagnosis'
import { RESOLVED_EXTERNAL_API_URL, RESOLVED_MCP_HTTP_URL } from '../../lib/env'
import { CATEGORY_LABELS } from '../../lib/tokens'
import { reportDetailPath } from '../../lib/reportUrl'
import { LINK_ACCENT } from '../../lib/chipTone'
import {
  FIRST_DIAGNOSIS_INITIAL,
  FIRST_DIAGNOSIS_POLL_INTERVAL_MS,
  SAMPLE_DIAGNOSIS,
  firstDiagnosisCopy,
  isPolling,
  reduceFirstDiagnosis,
  trackedReportId,
  type Diagnosis,
  type FirstDiagnosisState,
  type PolledReport,
} from '../../lib/firstDiagnosis'
import { Badge, Btn, Card, CodeValue, PageEmpty, ResultChip, SeverityPill } from '../ui'
import { ContainedBlock, SignalChip } from '../report-detail/ReportSurface'
import { SdkInstallCard } from '../SdkInstallCard'
import { GitHubConnectCard } from '../GitHubConnectCard'
import { isReturningFromGithub } from '../../lib/githubConnect'
import { ClientConnectButton } from '../ClientConnectButton'
import { startFirstRunTour } from '../FirstRunTour'
import { recordDiagnosisViewed, type DiagnosisSurface } from '../../lib/diagnosisViewed'
import { firstDiagnosisGuide } from '../../lib/fieldGuide'
import { AgentSetupOffer } from './AgentSetupOffer'
import { SetupQuestions, type SetupQuestionsView } from './SetupQuestions'
import { useWaitingSetupPlan } from '../../lib/useWaitingSetupPlan'
import { SetupCount, type SetupProgress } from './SetupCount'
import { cliCommand } from '../../lib/cliSetupCommands'
import { Mascot } from '../mascot/Mascot'
import { useStartingPointOn } from '../../lib/startingPoint'
import { HelpNote } from '../ui/HelpNote'

// ─── Hook ────────────────────────────────────────────────────────────────────

interface UseFirstDiagnosisOptions {
  projectId: string
  /** Where this machine renders — the `surface` of `diagnosis_viewed`. */
  surface: DiagnosisSurface
  /** Fires once per diagnosed report — callers refetch setup / lists. */
  onDiagnosed?: (reportId: string) => void
}

function useFirstDiagnosis({ projectId, surface, onDiagnosed }: UseFirstDiagnosisOptions) {
  const [state, dispatch] = useReducer(reduceFirstDiagnosis, FIRST_DIAGNOSIS_INITIAL)
  const { online } = useOnlineStatus()
  const trackedRef = useRef<string | null>(null)
  const onDiagnosedRef = useRef(onDiagnosed)
  onDiagnosedRef.current = onDiagnosed

  // Browser connectivity → machine. `went_offline` is a no-op outside the
  // sending / polling phases; `back_online` only resumes a parked poll.
  const wasOnline = useRef(online)
  useEffect(() => {
    if (wasOnline.current === online) return
    wasOnline.current = online
    if (online) dispatch({ type: 'back_online', at: Date.now() })
    else dispatch({ type: 'went_offline' })
  }, [online])

  const send = useCallback(async () => {
    dispatch({ type: 'send' })
    const res = await apiFetch<{ reportId: string; projectName: string }>(
      `/v1/admin/projects/${projectId}/test-report`,
      { method: 'POST' },
    )
    if (res.ok && res.data?.reportId) {
      // `test_report_sent` is emitted server-side by the test-report route
      // (dedup per report); the console only records the diagnosis being seen.
      dispatch({ type: 'send_ok', reportId: res.data.reportId, at: Date.now() })
    } else {
      dispatch({
        type: 'send_failed',
        code: res.error?.code ?? 'ERROR',
        message: res.error?.message ?? 'Could not send the test report.',
      })
    }
  }, [projectId])

  // Poll while queued / classifying. Every reducer step returns a fresh
  // object, so the effect re-arms itself after each tick until a terminal
  // phase (diagnosed / failed / quota / offline / timed out) is reached.
  useEffect(() => {
    if (!isPolling(state)) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      const res = await apiFetch<PolledReport>(`/v1/admin/reports/${state.reportId}?seen=0`, {
        cache: 'no-store',
      })
      if (cancelled) return
      if (res.ok && res.data) {
        dispatch({ type: 'poll_ok', report: res.data, at: Date.now() })
      } else {
        dispatch({
          type: 'poll_failed',
          code: res.error?.code ?? 'ERROR',
          message: res.error?.message ?? 'Poll failed',
          at: Date.now(),
        })
      }
    }, FIRST_DIAGNOSIS_POLL_INTERVAL_MS)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [state])

  // The inline diagnosis IS the report being opened — count it as the
  // Habit event, record `diagnosis_viewed` (the report is always the sample
  // test report here; lib/diagnosisViewed.ts owns the dedup) and let the page
  // refetch (setup steps, report lists).
  useEffect(() => {
    if (state.phase !== 'diagnosed') return
    if (trackedRef.current === state.reportId) return
    trackedRef.current = state.reportId
    trackSelf('report_opened', { report_id: state.reportId, project_id: projectId, via: 'first_diagnosis' })
    recordDiagnosisViewed({ projectId, reportId: state.reportId, surface, sample: true })
    invalidateApiCache('/v1/admin/reports')
    invalidateApiCache('/v1/admin/setup')
    onDiagnosedRef.current?.(state.reportId)
  }, [state, projectId, surface])

  const keepWaiting = useCallback(() => dispatch({ type: 'keep_waiting', at: Date.now() }), [])
  const retryConnection = useCallback(() => dispatch({ type: 'back_online', at: Date.now() }), [])

  return { state, send, keepWaiting, retryConnection }
}

// ─── Diagnosis card ──────────────────────────────────────────────────────────

function DiagnosisCard({
  diagnosis,
  projectId,
  onTour,
}: {
  diagnosis: Diagnosis
  projectId: string
  /** Absent where the starting point retired the tour (ADR 0128 decision 7). */
  onTour?: () => void
}) {
  const categoryLabel = diagnosis.category
    ? (CATEGORY_LABELS[diagnosis.category] ?? diagnosis.category)
    : null
  const showSummary = Boolean(diagnosis.summary) && diagnosis.summary !== diagnosis.title

  return (
    <Card className="p-4 border-ok/30 bg-ok/5 space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2" data-testid="first-diagnosis-card">
        <div className="min-w-0 flex-1">
          <SignalChip tone="ok" className="text-3xs font-semibold">
            {/* This card only ever shows the sample bug; "Your first diagnosis" is for a real one. */}
            Sample diagnosis
          </SignalChip>
          <h3 className="mt-1.5 text-sm font-semibold text-fg text-pretty">{diagnosis.title}</h3>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-1">
          {diagnosis.severity && <SeverityPill severity={diagnosis.severity} />}
          {categoryLabel && <Badge tone="neutral">{categoryLabel}</Badge>}
        </div>
      </div>

      {showSummary && (
        <ContainedBlock tone="muted">
          <p className="text-xs leading-relaxed text-fg-secondary">{diagnosis.summary}</p>
        </ContainedBlock>
      )}

      {diagnosis.rootCause && (
        <div>
          <p className="text-3xs font-semibold text-fg-secondary">Likely root cause</p>
          <p className="mt-0.5 text-xs leading-relaxed text-fg-secondary">{diagnosis.rootCause}</p>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3 pt-1">
        <Link
          to={reportDetailPath(diagnosis.reportId, projectId)}
          className={`text-xs underline underline-offset-2 ${LINK_ACCENT}`}
        >
          Open the full report →
        </Link>
        {onTour ? (
          <Btn kind="open" size="sm" variant="ghost" onClick={onTour}>
            Take the 2-minute tour
          </Btn>
        ) : null}
      </div>
    </Card>
  )
}

// ─── The example, before anything is sent ────────────────────────────────────

const SAMPLE_PARTS = [
  { name: 'What broke', text: SAMPLE_DIAGNOSIS.summary },
  { name: 'Why', text: SAMPLE_DIAGNOSIS.rootCause },
  { name: 'Where the fix starts', text: SAMPLE_DIAGNOSIS.suggestedFix },
] as const

/** What a person came to see: a whole diagnosis, marked as made up. */
function SampleDiagnosis() {
  return (
    <figure className="min-w-0 border-t border-rule-subtle pt-4 lg:border-l lg:border-t-0 lg:pl-10 lg:pt-0" data-testid="sample-diagnosis">
      <figcaption className="text-sm font-medium text-fg-secondary">Made-up example</figcaption>
      <p className="mt-1 font-ground text-xl font-bold text-fg text-pretty">{SAMPLE_DIAGNOSIS.title}</p>
      <dl className="mt-3 max-w-prose space-y-3 text-sm">
        {SAMPLE_PARTS.map((p) => (
          <div key={p.name}>
            <dt className="font-semibold text-fg">{p.name}</dt>
            <dd className="mt-0.5 leading-relaxed text-fg">{p.text}</dd>
          </div>
        ))}
      </dl>
    </figure>
  )
}

// ─── Phase row (status chip + the right recovery action) ─────────────────────

function PhaseRow({
  state,
  onSend,
  onKeepWaiting,
  onRetryConnection,
  projectId,
}: {
  state: FirstDiagnosisState
  onSend: () => void
  onKeepWaiting: () => void
  onRetryConnection: () => void
  projectId: string
}) {
  const copy = firstDiagnosisCopy(state)
  if (!copy || state.phase === 'diagnosed') return null
  const reportId = trackedReportId(state)

  return (
    <div className="space-y-2" aria-live="polite">
      <ResultChip tone={copy.tone}>
        <span className="font-medium">{copy.headline}</span>
        <span className="text-fg-muted"> — {copy.detail}</span>
      </ResultChip>
      <div className="flex flex-wrap items-center gap-2">
        {state.phase === 'quota_exhausted' && (
          <>
            <Link to="/billing" className={`text-xs underline underline-offset-2 ${LINK_ACCENT}`}>
              Open Billing →
            </Link>
            <Btn kind="run" glyph="plane" size="sm" variant="ghost" onClick={onSend}>
              Try again
            </Btn>
          </>
        )}
        {state.phase === 'classifier_failed' && (
          <>
            <Btn kind="run" glyph="plane" size="sm" variant="primary" onClick={onSend}>
              Send another test report
            </Btn>
            {reportId && (
              <Btn kind="quiet" size="sm" variant="ghost" onClick={onKeepWaiting}>
                Keep waiting
              </Btn>
            )}
          </>
        )}
        {state.phase === 'offline' && (
          <Btn kind="run" glyph="plane" size="sm" variant="ghost" onClick={reportId ? onRetryConnection : onSend}>
            Retry now
          </Btn>
        )}
        {state.phase === 'timed_out' && (
          <>
            <Btn kind="quiet" size="sm" variant="primary" onClick={onKeepWaiting}>
              Keep waiting
            </Btn>
            {reportId && (
              <Link
                to={reportDetailPath(reportId, projectId)}
                className={`text-xs underline underline-offset-2 ${LINK_ACCENT}`}
              >
                Open it in Reports →
              </Link>
            )}
          </>
        )}
        {state.phase === 'send_failed' && (
          <Btn kind="run" glyph="plane" size="sm" variant="primary" onClick={onSend}>
            Try again
          </Btn>
        )}
      </div>
    </div>
  )
}

// ─── Full screen (onboarding S2) ─────────────────────────────────────────────

interface FirstDiagnosisScreenProps {
  /** External project id — what the SDK sends and what the admin routes key on. */
  projectId: string
  projectName: string
  projectSlug?: string | null
  /** Plaintext ingest key, only available right after project creation. */
  apiKey?: string | null
  /** Called once the diagnosis renders — refetch setup status / stats. */
  onDiagnosed?: (reportId: string) => void
  /** The four setup steps the sidebar and Home count, so this screen says the same number. */
  setupProgress?: SetupProgress
  /**
   * A real report has arrived (setup step `first_report_received`, which skips the console's test
   * report). Until then the screen asks for ONE next step, the report button; GitHub and Cursor
   * wait (adoption research P1.2, 2026-12-06: 0 outside teams ever went live, and the drop is at
   * install, so three asks at once cost the one that matters).
   */
  hasRealReport?: boolean
  /** The starting point applies: no coach-mark tour (ADR 0128 decision 7). */
  tourRetired?: boolean
}

export function FirstDiagnosisScreen({
  projectId,
  projectName,
  projectSlug,
  apiKey,
  onDiagnosed,
  setupProgress,
  hasRealReport = false,
  tourRetired = false,
}: FirstDiagnosisScreenProps) {
  const { state, send, keepWaiting, retryConnection } = useFirstDiagnosis({
    projectId,
    surface: 'onboarding',
    onDiagnosed,
  })
  const mayManage = mayManageActiveOrg(useEntitlements().projectRole)
  // Asked only once a real report is in: the setup step says that it came, not which one it is.
  const firstReportId = useTimeToFirstDiagnosis(hasRealReport, projectId).data?.firstReportId
  const [showInstall, setShowInstall] = useState(false)
  const diagnosed = state.phase === 'diagnosed'
  const buttonIsNext = setupProgress?.steps?.some((s) => s.id === 'sdk' && s.status === 'waiting') ?? false
  const busy = state.phase === 'sending' || isPolling(state)
  // Back from GitHub (connect flow): the steps below must render so the
  // repository picker can take the grant, even before a diagnosis this visit.
  const [githubReturn] = useState(() => isReturningFromGithub(projectId))
  // A plan that waits opens the part it belongs to, and pressing it must not close that part again.
  const waiting = useWaitingSetupPlan(projectId)
  if (waiting.plan && !showInstall) setShowInstall(true)
  const [setupView, setSetupView] = useState<SetupQuestionsView>({ main: false, agentPlan: false })
  const installVisible = diagnosed || showInstall || githubReturn
  // GitHub and Cursor come after the first real report; a return from GitHub's connect flow keeps
  // its card so the repository picker can take the grant.
  const connectVisible = hasRealReport || githubReturn

  return (
    <div className="space-y-4" data-testid="onboarding-first-diagnosis">
      <Card className="p-5 space-y-4">
        <div>
          {setupProgress ? (
            <div className="mb-5"><SetupCount progress={setupProgress} /></div>
          ) : null}
          {/* The step line above says "Add the report button": this says why something else comes first. */}
          <h2 className="section-title">
            {diagnosed ? 'A sample diagnosis' : buttonIsNext ? 'Before you add the button: see what a diagnosis looks like' : 'See what a diagnosis looks like'}
          </h2>
          <p className="mt-1 max-w-prose text-sm text-fg-secondary">
            A sample bug, with an answer written in advance.
            Nothing to install yet: connecting your app comes next.
          </p>
        </div>
        <div
          // mushi-mushi-allowlist: the steps keep a readable width, the sample takes the rest
          className={diagnosed ? 'space-y-4' : 'grid gap-x-10 gap-y-6 lg:grid-cols-[minmax(0,24rem)_minmax(0,1fr)]'}
        >
        <div className="space-y-4">

        <Mascot {...firstDiagnosisGuide(state)} size="md" data-testid="first-diagnosis-guide" />

        {!diagnosed && (
          <div className="flex flex-wrap items-center gap-3">
            <Btn kind="run" glyph="plane"
              size="md"
              // Once the install part is open, its own next step is the one solid button (ADR 0099).
              variant={installVisible && mayManage ? 'tonal' : 'primary'}
              onClick={() => void send()}
              loading={busy}
              disabled={busy}
              data-testid="first-diagnosis-send"
            >
              {state.phase === 'idle' ? 'Send test report' : busy ? 'Waiting for diagnosis…' : 'Send test report'}
            </Btn>
            {state.phase === 'idle' && !showInstall && (
              <Btn
                size="sm"
                variant="ghost"
                onClick={() => {
                  // Which S2 path a builder takes; not a funnel step.
                  trackAdHoc('onboarding_install_first_clicked', { project_id: projectId })
                  setShowInstall(true)
                }}
                className="border-0! bg-transparent! shadow-none! px-0! py-0! text-sm text-fg-secondary hover:text-fg"
              >
                Install the SDK first instead
              </Btn>
            )}
          </div>
        )}

        <PhaseRow
          state={state}
          onSend={() => void send()}
          onKeepWaiting={keepWaiting}
          onRetryConnection={retryConnection}
          projectId={projectId}
        />

        {diagnosed && (
          <DiagnosisCard
            diagnosis={state.diagnosis}
            projectId={projectId}
            onTour={tourRetired ? undefined : () => startFirstRunTour({ reportId: state.reportId })}
          />
        )}
        </div>
        {diagnosed ? null : <SampleDiagnosis />}
        </div>
      </Card>

      {hasRealReport && (
        <p className="px-1 text-sm text-fg-secondary" data-testid="onboarding-first-real-report">
          The first report from your app is here.{' '}
          <Link to={firstReportId ? reportDetailPath(firstReportId, projectId) : '/reports'} className={LINK_ACCENT}>
            {firstReportId ? 'Open it' : 'Open your bugs'}
          </Link>
        </p>
      )}

      {installVisible && (
        <>
          <Card className="p-4 space-y-3">
            <div>
              <h3 className="text-sm font-semibold text-fg">
                {diagnosed ? 'Now get this for real bugs' : 'Put the report button in your app'}
              </h3>
              <HelpNote className="mt-0.5">
                Add the report button to your live app, and every bug your users report gets the same explanation.
              </HelpNote>
            </div>
            {mayManage && !setupView.agentPlan && <AgentSetupOffer projectId={projectId} connected={hasRealReport} byHand="In Lovable or Bolt, copy the code under Script tag and paste it into the chat." codeId="setup-code" quiet={setupView.main} />}
            <SetupQuestions key={projectId} projectId={projectId} appName={projectName} mayManage={mayManage} offer waiting={waiting} onView={setSetupView} />
            <div id="setup-code" tabIndex={-1} className="scroll-mt-16 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40">
            <SdkInstallCard
              projectId={projectId}
              projectSlug={projectSlug}
              apiKey={apiKey ?? undefined}
              compact
              embedded
              agentOfferAbove={mayManage}
            />
            </div>
          </Card>

          {!connectVisible && (
            <p className="px-1 text-xs text-fg-muted" data-testid="onboarding-after-first-report">
              After your first real report arrives, connect GitHub and your editor here so fixes can reach your code.
            </p>
          )}

          {connectVisible && <GitHubConnectCard projectId={projectId} returnTo="onboarding" canManage={mayManage} />}

          {connectVisible && (
          <Card className="p-4 space-y-3" data-testid="onboarding-cursor-card">
            <div>
              <h3 className="text-sm font-semibold text-fg">Pull fixes into your editor</h3>
              <HelpNote className="mt-0.5">
                Connect Cursor once and ask it for the fix context of any report — the diagnosis,
                the logs, and the code it points at.
              </HelpNote>
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <ClientConnectButton
                client={getMcpClient('cursor')}
                projectId={projectId}
                projectName={projectName}
                endpoint={RESOLVED_EXTERNAL_API_URL}
                mcpHttpUrl={RESOLVED_MCP_HTTP_URL}
                variant="primary"
                size="sm"
                mayMakeKey={mayManage}
              />
              <span className="text-2xs text-fg-faint">or from a terminal:</span>
              <CodeValue value={cliCommand('npx mushi-mushi setup --ide cursor')} inline />
            </div>
          </Card>
          )}
        </>
      )}
    </div>
  )
}

// ─── Compact variant (Overview / Reports empty states) ───────────────────────

interface FirstDiagnosisInlineProps {
  projectId: string
  projectName: string
  /** The page embedding the card — reported as `diagnosis_viewed.surface`. */
  surface: Extract<DiagnosisSurface, 'overview' | 'reports'>
  /** Called once the diagnosis renders — refetch the surrounding list. */
  onDiagnosed?: (reportId: string) => void
  className?: string
}

export function FirstDiagnosisInline({
  projectId,
  projectName,
  surface,
  onDiagnosed,
  className = '',
}: FirstDiagnosisInlineProps) {
  const { state, send, keepWaiting, retryConnection } = useFirstDiagnosis({ projectId, surface, onDiagnosed })
  // The coach-mark tour is retired where the starting point applies (ADR 0128 decision 7).
  const tourRetired = useStartingPointOn(projectId)
  const diagnosed = state.phase === 'diagnosed'
  const busy = state.phase === 'sending' || isPolling(state)

  // Bugs with nothing in it: the page a new user sees first has the head of every other empty page.
  if (surface === 'reports' && !diagnosed) {
    return (
      <div className={className} data-testid="first-diagnosis-inline">
        <PageEmpty
          title="No reports yet"
          sentence="Send a test report. It comes back with its cause and a fix prompt, like a real one."
          // Once a try has stopped, the line under this one holds the button for it.
          action={state.phase === 'idle' || busy ? (
            <Btn kind="run" glyph="plane" size="sm" variant="primary" onClick={() => void send()} loading={busy} disabled={busy}>
              {busy ? 'Waiting…' : 'Send test report'}
            </Btn>
          ) : undefined}
          secondary={<Link to="/onboarding" className={`text-sm ${LINK_ACCENT}`}>Open the setup guide</Link>}
        />
        <div className="mx-auto max-w-reading">
          <PhaseRow
            state={state}
            onSend={() => void send()}
            onKeepWaiting={keepWaiting}
            onRetryConnection={retryConnection}
            projectId={projectId}
          />
        </div>
      </div>
    )
  }

  return (
    <Card className={`p-4 space-y-3 ${className}`}>
      <div className="flex flex-wrap items-start justify-between gap-3" data-testid="first-diagnosis-inline">
        <div className="min-w-0 flex-1">
          <h3 className="text-sm font-semibold text-fg">No reports yet. See a sample diagnosis</h3>
          <HelpNote className="mt-0.5">
            Open a sample bug for <span className="font-medium text-fg-secondary">{projectName}</span> with a
            pre-written explanation and fix prompt, so you see what a real report gets. Takes a few seconds.
          </HelpNote>
        </div>
        {!diagnosed && (
          <Btn kind="run" glyph="plane"
            size="sm"
            variant="primary"
            onClick={() => void send()}
            loading={busy}
            disabled={busy}
            className="shrink-0"
          >
            {busy ? 'Waiting…' : 'Send test report'}
          </Btn>
        )}
      </div>

      <Mascot {...firstDiagnosisGuide(state)} size="sm" data-testid="first-diagnosis-guide" />

      <PhaseRow
        state={state}
        onSend={() => void send()}
        onKeepWaiting={keepWaiting}
        onRetryConnection={retryConnection}
        projectId={projectId}
      />

      {diagnosed && (
        <DiagnosisCard
          diagnosis={state.diagnosis}
          projectId={projectId}
          onTour={tourRetired ? undefined : () => startFirstRunTour({ reportId: state.reportId })}
        />
      )}

      <p className="text-2xs text-fg-faint">
        Ready to wire your app?{' '}
        <Link to="/onboarding" className="underline underline-offset-2 hover:text-fg">
          Open the setup guide →
        </Link>
      </p>
    </Card>
  )
}
