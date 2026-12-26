/**
 * FILE: apps/admin/src/components/screens/ScreensAutoCapture.tsx
 * PURPOSE: Automatic captures for a phone app on Screens. Mushi never drives
 *          a device: a small workflow in the app's own repo takes the screens
 *          and sends them here.
 *
 *          Owner, 2026-12-01: "make it easy to configure from the mushi
 *          console please? stop making it a hassle please." Nobody copies a
 *          key. One button, "Set it up for me", does it all on the server:
 *          the capture key saved as the repo's MUSHI_API_KEY secret, the
 *          MUSHI_PROJECT_ID variable, and the workflow pull request
 *          (api/routes/ux-capture-setup.ts). The card says the one problem in
 *          one line with one button that fixes it, then three ticks: key set,
 *          workflow merged, last capture. When all is well it reads "Working".
 *          A permission GitHub refused opens the exact GitHub page that
 *          grants it, and the card checks again when the person comes back.
 *
 *          ADR 0079 (2026-12-01): the workflow only builds the app; a computer
 *          of the person's with Android Studio's emulator takes the screens.
 *          The card says in one line whether one can ("Captures run on your
 *          computer k", or what is missing), follows a capture from build to
 *          screens, and offers to update an old workflow that still starts an
 *          emulator on GitHub.
 */

import { useEffect, useRef, useState } from 'react'
import { Btn, Card } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { useFollowRun } from '../../lib/useFollowRun'
import { usePageData } from '../../lib/usePageData'
import { useRecheckOnFocus } from '../../lib/useRecheckOnFocus'
import { inOrder } from '../../lib/stepOrder'
import { WorkerUpdateHint } from '../pipeline/WorkerUpdateHint'
import { MIN_BACKGROUND_REFRESH_MS, tabVisible } from '../../lib/useFocusRefresh'
import { HelpNote } from '../ui/HelpNote'
import { consoleDate } from '../../lib/format'
import { ConnectGithubAgain } from '../ConnectGithubAgain'

interface FoundAppId {
  id: string
  platform: 'android' | 'ios' | 'both'
  from: string
}

type KeyState = 'set' | 'set_by_hand' | 'stale' | 'missing' | 'unknown'
type VariableState = 'set' | 'wrong' | 'missing' | 'unknown'

interface Automation {
  repo: string | null
  connected: boolean
  installed: boolean | null
  workflowPath: string
  actionsUrl: string | null
  pr?: { url: string; number: number; state: 'open' | 'merged' | 'closed' | null; appId: string | null } | null
  prChecks?: { passing: boolean; pending: number; failing: number } | null
  keyState?: KeyState
  variableState?: VariableState
  keySetAt?: string | null
  lastRun?: { status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'; url: string; startedAt: string } | null
  lastCapture?: { at: string; platform: string | null; status: string | null } | null
  secretsUrl?: string | null
  projectId?: string
  appIds?: FoundAppId[]
  canManage?: boolean
  /** 2: the build-only workflow (ADR 0079); 1: the older one that starts an emulator on GitHub. */
  workflowVersion?: 1 | 2 | null
  /** The computer that takes captures, in one plain line. */
  worker?: {
    state: 'ready' | 'busy' | 'none' | 'offline' | 'paused' | 'outdated'
    hostname: string | null
    line: string
    /** Set when the line says to update the CLI: the console shows the command for the machine's platform. */
    update?: { platform: string | null } | null
  } | null
  /** The newest capture a computer took or is taking. */
  workerRun?: { runId: string; status: string; step: 'building' | 'waiting' | 'capturing' | 'done' | 'failed' | 'stopped'; startedAt: string; pages: number; why: string | null } | null
}

interface SetupStep {
  step: 'key' | 'variable' | 'workflow'
  ok: boolean
  message: string
  permission?: string | null
  fixUrl?: string | null
  /** Why GitHub refused, when it was not a missing permission. */
  code?: string
}

interface SetupResult {
  steps: SetupStep[]
  prUrl: string | null
  needsAppId: FoundAppId[] | null
  done: boolean
}

/** Pure: the one line that says where setup stands. @internal Exported for tests. */
export function automationLine(a: Pick<Automation, 'repo' | 'connected' | 'installed'> | null): string {
  if (!a) return ''
  if (!a.repo) return "Link your app's GitHub repo first. Until then, drop screenshots below."
  if (!a.connected) return `Connect GitHub for ${a.repo} so Mushi Mushi can add the capture workflow. Until then, drop screenshots below.`
  if (a.installed) return `The capture workflow is in ${a.repo}. Each capture records the app's version and build.`
  return `Mushi Mushi adds a small workflow to ${a.repo}: it opens your app on an emulator, takes each screen and sends it here.`
}

/** Pure: the setup pull request while it still matters (open or merged). @internal Exported for tests. */
export function livePr(a: Pick<Automation, 'pr' | 'installed'> | null): Automation['pr'] | null {
  const pr = a?.pr ?? null
  return pr && (pr.state === 'open' || pr.state === 'merged') ? pr : null
}

/** Pure: the ids found for Android (and app-wide ones) and for iPhone. @internal Exported for tests. */
export function appIdChoices(a: Pick<Automation, 'appIds'> | null): { android: FoundAppId[]; ios: FoundAppId[] } {
  const all = a?.appIds ?? []
  const once = (list: FoundAppId[]) => list.filter((f, i) => list.findIndex((g) => g.id === f.id) === i)
  return { android: once(all.filter((f) => f.platform !== 'ios')), ios: once(all.filter((f) => f.platform !== 'android')) }
}

/** How long the card waits before it says the check is slow, and the read's own deadline. */
const SLOW_MS = 6_000
const READ_TIMEOUT_MS = 25_000

export type LoadState = 'checking' | 'slow' | 'failed' | 'ready'

/**
 * Pure: where the card's own read stands (2026-12-01: "Checking your repo…"
 * never ended, and a failed read left the card blank). A read always ends in
 * the answer or an error with Try again. @internal Exported for tests.
 */
export function loadState(q: { loading: boolean; error: string | null; hasData: boolean }, slow: boolean): LoadState {
  if (q.hasData) return 'ready'
  if (q.error) return 'failed'
  if (q.loading) return slow ? 'slow' : 'checking'
  return 'failed'
}

const day = (iso: string) => consoleDate(iso, { timeZone: 'UTC' })

type TickId = 'key' | 'workflow' | 'capture'
export type FixAction = 'setup' | 'merge' | 'open_pr' | 'capture' | null

interface Tick {
  id: TickId
  label: string
  done: boolean
  /** What is true now, in a few words. */
  detail: string
  /** The button that fixes this step; null when it is done or nothing here can fix it. */
  fix: FixAction
}

export interface CardView {
  /** `running`: a capture is on its way (built on GitHub, then taken on the person's computer). */
  state: 'working' | 'problem' | 'running'
  /** The one problem, in one line ("Working…" when there is none). */
  line: string
  /** The one primary button. */
  primary: { action: Exclude<FixAction, null>; label: string } | null
  ticks: Tick[]
  /** The workflow's newest run on GitHub when it failed after the last capture: its page, to see why. */
  failedRun?: { url: string; startedAt: string } | null
  /** Whether a computer of the person's takes the screens, and the line that says so (or what is missing). */
  computer?: { on: boolean; line: string; update?: { platform: string | null } | null } | null
}

/** Pure: a computer of the person's takes captures (ADR 0079). @internal Exported for tests. */
export function capturesOnComputer(a: Pick<Automation, 'worker'>): boolean {
  return a.worker?.state === 'ready' || a.worker?.state === 'busy'
}

/** Pure: where a capture on the person's computer is, in one line; null when none is on its way. @internal Exported for tests. */
export function workerRunLine(a: Pick<Automation, 'worker' | 'workerRun'>): string | null {
  const r = a.workerRun
  const on = a.worker?.hostname ?? null
  if (!r) return null
  if (r.step === 'building') return 'Building your app on GitHub. Your computer takes the screens next.'
  if (r.step === 'waiting') return `The build is ready. Waiting for ${on ?? 'your computer'} to take the screens.`
  if (r.step === 'capturing') return `Taking ${r.pages} screen${r.pages === 1 ? '' : 's'} on ${on ?? 'your computer'}.`
  return null
}

/**
 * Pure: what Capture now says when the server took the press. A capture already on its way is
 * said as such, never as a new start (lets-talk 2026-12-04: "Capture started" while nothing ran).
 * @internal Exported for tests.
 */
export function captureStartedNote(d: { runId?: string; capturedOn?: string | null; reason?: string; already?: boolean }): string {
  const on = d.capturedOn ?? 'your computer'
  if (d.already) return `A capture is already on its way on ${on}. Its screens show here when it lands.`
  if (d.runId) return `Capture started. GitHub builds your app, then ${on} takes the screens. This usually takes 15 to 60 minutes.`
  return `Capture started on GitHub. The new screens show here when it finishes, usually in 15 to 60 minutes.${d.reason ? ` ${d.reason}` : ''}`
}

/**
 * Pure: whether "Capture again" on a failed phone check (Screens Overview) starts a capture here, or
 * only brings this card into view: it starts one only when the card's own next step is a capture
 * (2026-12-05: the Overview line offered "Choose the screenshots again" for a capture that failed on
 * the emulator). @internal Exported for tests.
 */
export function captureOnRetry(view: Pick<CardView, 'state' | 'primary'>): boolean {
  if (view.state === 'running') return false
  return view.state === 'working' || view.primary?.action === 'capture'
}

/** Pure: the card for a connected repo: the one problem, its button, and the three ticks. @internal Exported for tests. */
export function screensCard(a: Automation): CardView {
  const keyDone = (a.keyState === 'set' || a.keyState === 'set_by_hand') && a.variableState === 'set'
  const pr = livePr(a)
  const merged = a.installed === true || pr?.state === 'merged'
  const canMerge = pr?.state === 'open' && a.prChecks?.passing === true
  const keyDetail =
    keyDone ? (a.keyState === 'set_by_hand' ? 'Set in GitHub by hand.' : 'Saved in GitHub.')
      : a.keyState === 'stale' ? 'GitHub holds an older key.'
      : a.keyState === 'unknown' ? 'GitHub did not say.'
      : a.keyState === 'set' && a.variableState !== 'set' ? 'The app id is not set yet.'
      : 'Not set.'
  const prWhere =
    pr?.state === 'open'
      ? a.prChecks?.passing ? 'Checks passed.'
        : a.prChecks && a.prChecks.failing > 0 ? 'A check failed.'
        : 'Checks still running.'
      : ''
  const workflowDetail = merged ? 'Merged.' : pr?.state === 'open' ? `Pull request #${pr.number}. ${prWhere}` : 'Not added yet.'
  // The newest capture whose screens landed: the server leaves out queued, failed and stopped ones.
  const last = a.lastCapture ?? null
  // Ticks follow their order: a later step is never ✓ while an earlier one is not done
  // (re-check 2026-12-01, R14: "✓ Last capture" under a failed "Workflow merged").
  const ticks: Tick[] = inOrder([
    { id: 'key', label: 'Key set', done: keyDone, detail: keyDetail, fix: keyDone ? null : 'setup' },
    { id: 'workflow', label: 'Workflow merged', done: merged, detail: workflowDetail, fix: merged ? null : canMerge ? 'merge' : pr?.state === 'open' ? 'open_pr' : 'setup' },
    { id: 'capture', label: 'Last capture', done: !!last, detail: last ? day(last.at) : 'None yet.', fix: keyDone && merged ? 'capture' : null },
  ])
  if (!keyDone && !merged && !pr) return { state: 'problem', line: 'Not set up yet: one press adds the key and the workflow.', primary: { action: 'setup', label: 'Set it up for me' }, ticks }
  if (!keyDone) return { state: 'problem', line: 'The capture workflow has no key, so captures cannot upload.', primary: { action: 'setup', label: 'Set it up for me' }, ticks }
  if (!merged && canMerge) return { state: 'problem', line: `Merge pull request #${pr!.number} to add the workflow.`, primary: { action: 'merge', label: 'Merge it' }, ticks }
  if (!merged && pr) return { state: 'problem', line: `Pull request #${pr.number} adds the workflow. ${prWhere}`, primary: { action: 'open_pr', label: 'Open the pull request' }, ticks }
  if (!merged) return { state: 'problem', line: 'The workflow is not in the repo yet.', primary: { action: 'setup', label: 'Set it up for me' }, ticks }
  // ADR 0079: a computer of the person's takes the screens; GitHub only builds the app.
  const onComputer = capturesOnComputer(a)
  const computer = a.worker ? { on: onComputer, line: a.worker.line, update: a.worker.update ?? null } : null
  const host = a.worker?.hostname ?? 'your computer'
  if (onComputer && a.installed === true && a.workflowVersion === 1) {
    return { state: 'problem', line: `Your capture workflow still starts an emulator on GitHub, which cannot run there. One press updates it so ${host} takes the screens.`, primary: { action: 'setup', label: 'Update the workflow' }, ticks, computer }
  }
  // A Capture now run that failed on GitHub (the-wanting-mind, 2026-12-01: three runs failed on a
  // runner with no emulator support) is the problem, not "Ready. No capture yet."
  const run = a.lastRun ?? null
  const failedRun = run && run.status === 'failed' && (!last || Date.parse(run.startedAt) > Date.parse(last.at)) ? { url: run.url, startedAt: run.startedAt } : null
  const wr = a.workerRun ?? null
  // A build that failed on GitHub ends the wait for it: the failed run is the problem, not "Building".
  const buildFailed = !!failedRun && wr?.step === 'building' && Date.parse(failedRun.startedAt) >= Date.parse(wr.startedAt) - 120_000
  const going = buildFailed ? null : workerRunLine(a)
  // One capture at a time: no Capture now (or iPhone) while one is on its way.
  if (going) return { state: 'running', line: going, primary: null, ticks: ticks.map((t) => (t.fix === 'capture' ? { ...t, fix: null } : t)), computer }
  if (wr && (wr.step === 'failed' || wr.step === 'stopped') && !failedRun && (!last || Date.parse(wr.startedAt) > Date.parse(last.at))) {
    return { state: 'problem', line: `The last capture on ${host} did not finish${wr.why ? `: ${wr.why}` : '.'}`, primary: { action: 'capture', label: 'Capture again' }, ticks, computer }
  }
  if (failedRun) return { state: 'problem', line: `The last capture run failed on GitHub (${day(failedRun.startedAt)}). Open it to see why, then capture again.`, primary: { action: 'capture', label: 'Capture again' }, ticks, failedRun, computer }
  if (!last) return { state: 'problem', line: 'Ready. No capture yet.', primary: { action: 'capture', label: 'Capture now' }, ticks, computer }
  return { state: 'working', line: `Working. Last capture ${day(last.at)}.`, primary: null, ticks, computer }
}

const RUN_WORDS: Record<NonNullable<Automation['lastRun']>['status'], string> = {
  queued: 'waiting to start',
  running: 'running',
  succeeded: 'finished',
  failed: 'failed',
  cancelled: 'was cancelled',
}

function TickMark({ n, done }: { n: number; done: boolean }) {
  return (
    <span
      aria-hidden
      className={`grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs font-semibold ${done ? 'bg-ok text-ok-fg' : 'border border-edge text-fg-secondary'}`}
    >
      {done ? '✓' : n}
    </span>
  )
}

/** The card's anchor, so the Overview line's "Capture again" can bring it into view. */
const CARD_ID = 'screens-phone-capture'

/** A press of "Capture again" on the Overview line: each new nonce is one press. */
export interface CaptureRetry {
  nonce: number
  platform: 'android' | 'ios'
}

/** A capture on GitHub takes up to an hour. */
const GITHUB_CAPTURE_LIMIT_MS = 90 * 60_000
const GITHUB_CAPTURE_POLL_MS = 60_000

/** Names the newest finished capture; null while GitHub still works on one. */
function captureMark(a: Pick<Automation, 'lastRun' | 'lastCapture'>): string | null {
  if (a.lastRun?.status === 'queued' || a.lastRun?.status === 'running') return null
  return `${a.lastCapture?.at ?? ''} ${a.lastRun?.startedAt ?? ''}`
}

export function ScreensAutoCapture({ projectId, retry }: { projectId: string; retry?: CaptureRetry | null }) {
  const q = usePageData<Automation>(`/v1/admin/projects/${projectId}/ux-captures/automation`, { timeoutMs: READ_TIMEOUT_MS })
  const handledRetry = useRef(0)
  const [slow, setSlow] = useState(false)
  useEffect(() => {
    if (!q.loading) return setSlow(false)
    const t = setTimeout(() => setSlow(true), SLOW_MS)
    return () => clearTimeout(t)
  }, [q.loading])
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<SetupResult | null>(null)
  const [appId, setAppId] = useState('')
  const [note, setNote] = useState<{ text: string; href?: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showSteps, setShowSteps] = useState(false)
  const a = q.data ?? null
  // A capture no computer of the person's takes: GitHub works on it alone, and the card asks now and then.
  const onGithub = useFollowRun({ mark: a ? captureMark(a) : undefined, read: q.reload, limitMs: GITHUB_CAPTURE_LIMIT_MS, pollMs: GITHUB_CAPTURE_POLL_MS })
  const landed = onGithub.state === 'ended'
  useEffect(() => {
    // The card's own line says how it ended.
    if (landed) setNote(null)
  }, [landed])
  // Back from GitHub (a permission granted, a pull request merged there): check again by itself.
  useRecheckOnFocus(q.reload, !!a?.connected)

  const setup = async (pickedAppId?: string) => {
    setBusy('setup')
    setError(null)
    setNote(null)
    onGithub.clear()
    const r = await apiFetchMutate<SetupResult>(`/v1/admin/projects/${projectId}/ux-captures/automation/setup`, {
      method: 'POST',
      body: JSON.stringify(pickedAppId ? { appId: pickedAppId } : {}),
    })
    setBusy(null)
    if (!r.ok || !r.data) return setError(r.error?.message ?? 'Mushi Mushi could not set it up. Try again.')
    setResult(r.data)
    if (r.data.needsAppId?.[0] && !appId) setAppId(r.data.needsAppId[0].id)
    q.reload()
  }

  const merge = async (pr: NonNullable<Automation['pr']>) => {
    const [owner, repo] = (a?.repo ?? '').split('/')
    if (!owner || !repo) return
    setBusy('merge')
    setError(null)
    const r = await apiFetchMutate<{ merged: boolean }>(`/v1/admin/projects/${projectId}/pull-requests/${owner}/${repo}/${pr.number}/merge`, {
      method: 'POST',
      body: JSON.stringify({ method: 'squash' }),
    })
    setBusy(null)
    if (!r.ok) return setError(r.error?.message ?? 'GitHub did not merge the pull request.')
    setNote({ text: `Pull request #${pr.number} is merged.` })
    onGithub.clear()
    q.reload()
  }

  const capture = async (platform: 'android' | 'ios') => {
    setBusy(platform)
    setError(null)
    const r = await apiFetchMutate<{ actionsUrl: string; runId?: string; capturedOn?: string | null; reason?: string; already?: boolean }>(`/v1/admin/projects/${projectId}/ux-captures/automation/run`, { method: 'POST', body: JSON.stringify({ platform }) })
    setBusy(null)
    if (!r.ok || !r.data) return setError(r.error?.message ?? 'The capture did not start.')
    setNote({ text: captureStartedNote(r.data), href: r.data.actionsUrl })
    if (r.data.runId) onGithub.clear()
    else onGithub.start(a ? (captureMark(a) ?? undefined) : undefined)
    q.reload()
  }

  const view = a?.connected ? screensCard(a) : null
  // A capture on its way: check where it is every 20 seconds until it lands.
  const running = view?.state === 'running'
  useEffect(() => {
    if (!running) return
    const t = setInterval(() => {
      if (tabVisible()) q.reload()
    }, MIN_BACKGROUND_REFRESH_MS)
    return () => clearInterval(t)
  }, [running, q.reload])
  // "Capture again" on the Overview line: once this card has read where it stands, bring it into view and,
  // when a capture is its next step, start one (each press once; otherwise its own button says what is first).
  const retryNonce = retry?.nonce ?? 0
  const retryPlatform = retry?.platform ?? 'android'
  const retryStarts = view ? captureOnRetry(view) : null
  useEffect(() => {
    if (!retryNonce || retryStarts === null || handledRetry.current === retryNonce) return
    handledRetry.current = retryNonce
    document.getElementById(CARD_ID)?.scrollIntoView?.({ block: 'center' })
    if (retryStarts) void capture(retryPlatform)
  }, [retryNonce, retryStarts, retryPlatform, capture])
  const canManage = a?.canManage !== false
  const pr = livePr(a)
  // The app-id picker below says the workflow step's problem itself.
  const refused = result?.steps.filter((s) => !s.ok && !(s.step === 'workflow' && result.needsAppId)) ?? []
  const choices = result?.needsAppId ?? null

  const run = (action: Exclude<FixAction, null>) => {
    if (action === 'setup') return void setup()
    if (action === 'merge' && pr) return void merge(pr)
    if (action === 'capture') return void capture('android')
  }

  const actionButton = (action: Exclude<FixAction, null>, label: string, primary: boolean) => {
    if (action === 'open_pr') {
      return pr ? (
        <a href={pr.url} target="_blank" rel="noreferrer" className="inline-flex min-h-8 items-center text-sm font-medium text-link underline">
          {label}
        </a>
      ) : null
    }
    // Setting up mints a key: owners and admins only. Everyone else is told who can.
    if (action === 'setup' && !canManage) return <span className="text-sm text-fg-muted">An owner or admin of this app can set it up.</span>
    return (
      <Btn kind="run" size="sm" variant={primary ? 'primary' : 'ghost'} onClick={() => run(action)} loading={busy === (action === 'capture' ? 'android' : action)} disabled={!!busy}>
        {label}
      </Btn>
    )
  }

  const stateNow = loadState({ loading: q.loading, error: q.error, hasData: !!a }, slow)

  return (
    <Card id={CARD_ID} className="flex flex-col gap-4 p-4 sm:p-5" data-testid="screens-auto-capture">
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
        <div className="min-w-0">
          <h3 className="flex flex-wrap items-center gap-2 text-base font-semibold text-fg">
            Phone app: automatic captures
            {view?.state === 'working' ? (
              <span className="inline-flex items-center gap-1.5 text-sm font-medium text-fg-secondary">
                <span aria-hidden="true" className="size-2 rounded-full bg-ok" />
                Working
              </span>
            ) : null}
          </h3>
          <HelpNote className="mt-0.5">A small workflow in your app's repo builds it. A computer of yours with Android Studio's emulator takes each screen and sends it here.</HelpNote>
          {view?.computer ? (
            <p className="mt-1 flex items-center gap-1.5 text-sm text-fg" data-testid="screens-auto-capture-computer">
              <span aria-hidden="true" className={`size-2 rounded-full ${view.computer.on ? 'bg-ok' : 'bg-warn'}`} />
              {view.computer.line}
            </p>
          ) : null}
          {view?.computer?.update ? <WorkerUpdateHint platform={view.computer.update.platform} testId="screens-auto-capture-update" /> : null}
        </div>
      </div>
      {stateNow === 'checking' || stateNow === 'slow' ? (
        <p className="flex items-center gap-2 text-sm text-fg-secondary" role="status" data-testid="screens-auto-capture-loading">
          <span aria-hidden="true" className="size-2 rounded-full bg-info motion-safe:animate-pulse" />
          {stateNow === 'slow' ? 'Still checking your repo. A big repo can take a few more seconds.' : 'Checking your repo…'}
        </p>
      ) : null}
      {stateNow === 'failed' ? (
        <div className="flex flex-wrap items-center gap-3" role="alert" data-testid="screens-auto-capture-error">
          <p className="min-w-0 flex-1 text-sm text-fg">
            <span className="font-medium">Mushi Mushi could not check your repo.</span>{' '}
            <span className="text-fg-secondary">{q.errorMessage ?? 'The server did not answer.'}</span>
          </p>
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => q.reload()} data-testid="screens-auto-capture-retry">
            Try again
          </Btn>
        </div>
      ) : null}
      {a && !a.connected ? (
        <div className="flex flex-wrap items-center gap-3">
          <p className="min-w-0 flex-1 text-sm text-fg-secondary">{automationLine(a)}</p>
          <Btn kind="open" size="sm" variant="ghost" to={`/integrations?project=${encodeURIComponent(projectId)}#platform-card-github`}>
            Connect GitHub
          </Btn>
        </div>
      ) : null}
      {view && a ? (
        <>
          <div className="flex flex-wrap items-center gap-3" data-testid="screens-auto-capture-status">
            <p className="flex min-w-0 flex-1 items-center gap-2 text-sm text-fg" role={view.state === 'running' ? 'status' : undefined}>
              {view.state === 'running' ? <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-info motion-safe:animate-pulse" /> : null}
              {view.state === 'working' ? view.line.replace(/^Working\. /, '') : view.line}
            </p>
            {view.failedRun ? (
              <Btn kind="open" size="sm" variant="ghost" href={view.failedRun.url} data-testid="screens-auto-capture-failed-run">
                Open on GitHub
              </Btn>
            ) : null}
            {view.primary ? actionButton(view.primary.action, view.primary.label, true) : null}
            {view.state === 'working' ? actionButton('capture', 'Capture now', false) : null}
            <button type="button" className="inline-flex min-h-8 items-center text-xs font-medium text-fg-secondary underline hover:text-fg max-sm:min-h-10" onClick={() => q.reload()}>
              Check again
            </button>
          </div>
          {refused.length > 0 ? (
            <ul className="flex flex-col gap-1" role="alert">
              {refused.map((s) => (
                <li key={s.step} className="flex flex-wrap items-center gap-2 text-sm text-danger">
                  <span className="min-w-0 flex-1">{s.message}</span>
                  {s.fixUrl ? (
                    <a href={s.fixUrl} target="_blank" rel="noreferrer" className="font-medium text-link underline">
                      Grant it on GitHub
                    </a>
                  ) : null}
                  <ConnectGithubAgain code={s.code} projectId={projectId} />
                </li>
              ))}
            </ul>
          ) : null}
          {choices && choices.length > 0 ? (
            <fieldset className="flex flex-col gap-1.5 text-sm text-fg-secondary">
              <legend className="mb-1">Pick the app id your debug build installs:</legend>
              {appIdChoices({ appIds: choices }).android.map((f) => (
                <label key={f.id} className="flex items-center gap-2">
                  <input type="radio" name="screens-app-id" checked={appId === f.id} onChange={() => setAppId(f.id)} />
                  <span className="text-fg">{f.id}</span>
                  <span className="text-xs text-fg-muted">from {f.from}</span>
                </label>
              ))}
              <div>
                <Btn kind="save" size="sm" variant="primary" onClick={() => void setup(appId)} loading={busy === 'setup'} disabled={!appId || !!busy}>
                  Use this id
                </Btn>
              </div>
            </fieldset>
          ) : choices ? (
            <label className="flex flex-wrap items-end gap-2 text-sm text-fg-secondary">
              <span className="flex flex-col gap-1">
                Mushi Mushi did not find your app's id in the repo. Enter it once:
                <input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="com.example.app" className="rounded-sm border border-edge-subtle bg-surface px-2 py-1 text-sm text-fg" />
              </span>
              <Btn kind="save" size="sm" variant="primary" onClick={() => void setup(appId.trim())} loading={busy === 'setup'} disabled={!appId.trim() || !!busy}>
                Use this id
              </Btn>
            </label>
          ) : null}
          {view.state !== 'working' || showSteps ? (
            <ol className="flex flex-col divide-y divide-edge-subtle rounded-lg border border-edge-subtle" data-testid="screens-auto-capture-steps">
              {view.ticks.map((t, i) => (
                <li key={t.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5 text-sm text-fg">
                  <TickMark n={i + 1} done={t.done} />
                  <span className="font-semibold">{t.label}</span>
                  <span className="min-w-0 flex-1 text-fg-secondary">{t.detail}</span>
                  {t.id === 'capture' && a.lastRun ? (
                    <a href={a.lastRun.url} target="_blank" rel="noreferrer" className="text-xs font-medium text-link underline">
                      Last run {RUN_WORDS[a.lastRun.status]}
                    </a>
                  ) : null}
                  {t.fix && t.fix !== view.primary?.action
                    ? actionButton(t.fix, t.fix === 'merge' ? 'Merge it' : t.fix === 'open_pr' ? 'Open on GitHub' : t.fix === 'capture' ? 'Capture now' : 'Fix it', false)
                    : null}
                  {t.id === 'capture' && t.fix === 'capture' ? (
                    <Btn kind="run" size="sm" variant="ghost" onClick={() => void capture('ios')} loading={busy === 'ios'} disabled={!!busy}>
                      iPhone
                    </Btn>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <button type="button" className="inline-flex min-h-8 items-center self-start text-sm font-medium text-accent-foreground hover:text-accent underline underline-offset-2 max-sm:min-h-10" onClick={() => setShowSteps(true)}>
              Show the steps
            </button>
          )}
        </>
      ) : null}
      {note ? (
        <p className="text-sm text-fg-secondary" role="status">
          {onGithub.state === 'late' ? 'No screens after 90 minutes. GitHub shows what the capture did.' : note.text}{' '}
          {note.href ? <a href={note.href} target="_blank" rel="noreferrer" className="text-link underline">Open on GitHub</a> : null}
        </p>
      ) : null}
      {error ? <p className="text-sm text-danger" role="alert">{error}</p> : null}
    </Card>
  )
}
