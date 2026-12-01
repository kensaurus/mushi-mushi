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
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useRecheckOnFocus } from '../../lib/useRecheckOnFocus'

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
}

interface SetupStep {
  step: 'key' | 'variable' | 'workflow'
  ok: boolean
  message: string
  permission?: string | null
  fixUrl?: string | null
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
  if (!a.connected) return `Connect GitHub for ${a.repo} so Mushi can add the capture workflow. Until then, drop screenshots below.`
  if (a.installed) return `The capture workflow is in ${a.repo}. Each capture records the app's version and build.`
  return `Mushi adds a small workflow to ${a.repo}: it opens your app on an emulator, takes each screen and sends it here.`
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

const day = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' })

export type TickId = 'key' | 'workflow' | 'capture'
export type FixAction = 'setup' | 'merge' | 'open_pr' | 'capture' | null

export interface Tick {
  id: TickId
  label: string
  done: boolean
  /** What is true now, in a few words. */
  detail: string
  /** The button that fixes this step; null when it is done or nothing here can fix it. */
  fix: FixAction
}

export interface CardView {
  state: 'working' | 'problem'
  /** The one problem, in one line ("Working…" when there is none). */
  line: string
  /** The one primary button. */
  primary: { action: Exclude<FixAction, null>; label: string } | null
  ticks: Tick[]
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
  const last = a.lastCapture ?? null
  const ticks: Tick[] = [
    { id: 'key', label: 'Key set', done: keyDone, detail: keyDetail, fix: keyDone ? null : 'setup' },
    { id: 'workflow', label: 'Workflow merged', done: merged, detail: workflowDetail, fix: merged ? null : canMerge ? 'merge' : pr?.state === 'open' ? 'open_pr' : 'setup' },
    { id: 'capture', label: 'Last capture', done: !!last, detail: last ? day(last.at) : 'None yet.', fix: keyDone && merged ? 'capture' : null },
  ]
  if (!keyDone && !merged && !pr) return { state: 'problem', line: 'Not set up yet: one press adds the key and the workflow.', primary: { action: 'setup', label: 'Set it up for me' }, ticks }
  if (!keyDone) return { state: 'problem', line: 'The capture workflow has no key, so captures cannot upload.', primary: { action: 'setup', label: 'Set it up for me' }, ticks }
  if (!merged && canMerge) return { state: 'problem', line: `Merge pull request #${pr!.number} to add the workflow.`, primary: { action: 'merge', label: 'Merge it' }, ticks }
  if (!merged && pr) return { state: 'problem', line: `Pull request #${pr.number} adds the workflow. ${prWhere}`, primary: { action: 'open_pr', label: 'Open the pull request' }, ticks }
  if (!merged) return { state: 'problem', line: 'The workflow is not in the repo yet.', primary: { action: 'setup', label: 'Set it up for me' }, ticks }
  if (!last) return { state: 'problem', line: 'Ready. No capture yet.', primary: { action: 'capture', label: 'Capture now' }, ticks }
  return { state: 'working', line: `Working. Last capture ${day(last.at)}.`, primary: null, ticks }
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
      className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-2xs font-semibold ${done ? 'bg-ok text-ok-fg' : 'border border-edge text-fg-secondary'}`}
    >
      {done ? '✓' : n}
    </span>
  )
}

export function ScreensAutoCapture({ projectId }: { projectId: string }) {
  const q = usePageData<Automation>(`/v1/admin/projects/${projectId}/ux-captures/automation`)
  const [busy, setBusy] = useState<string | null>(null)
  const [result, setResult] = useState<SetupResult | null>(null)
  const [appId, setAppId] = useState('')
  const [note, setNote] = useState<{ text: string; href?: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showSteps, setShowSteps] = useState(false)
  const a = q.data ?? null
  // Back from GitHub (a permission granted, a pull request merged there): check again by itself.
  useRecheckOnFocus(q.reload, !!a?.connected)

  const setup = async (pickedAppId?: string) => {
    setBusy('setup')
    setError(null)
    setNote(null)
    const r = await apiFetchMutate<SetupResult>(`/v1/admin/projects/${projectId}/ux-captures/automation/setup`, {
      method: 'POST',
      body: JSON.stringify(pickedAppId ? { appId: pickedAppId } : {}),
    })
    setBusy(null)
    if (!r.ok || !r.data) return setError(r.error?.message ?? 'Mushi could not set it up. Try again.')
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
    q.reload()
  }

  const capture = async (platform: 'android' | 'ios') => {
    setBusy(platform)
    setError(null)
    const r = await apiFetchMutate<{ actionsUrl: string }>(`/v1/admin/projects/${projectId}/ux-captures/automation/run`, { method: 'POST', body: JSON.stringify({ platform }) })
    setBusy(null)
    if (!r.ok || !r.data) return setError(r.error?.message ?? 'The capture did not start.')
    setNote({ text: 'Capture started. The new screens show here when it finishes, usually in 15 to 30 minutes.', href: r.data.actionsUrl })
    q.reload()
  }

  const view = a?.connected ? screensCard(a) : null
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
        <a href={pr.url} target="_blank" rel="noreferrer" className="text-xs font-medium text-brand underline">
          {label}
        </a>
      ) : null
    }
    // Setting up mints a key: owners and admins only. Everyone else is told who can.
    if (action === 'setup' && !canManage) return <span className="text-2xs text-fg-muted">An owner or admin of this app can set it up.</span>
    return (
      <Btn size="sm" variant={primary ? 'primary' : 'ghost'} onClick={() => run(action)} loading={busy === (action === 'capture' ? 'android' : action)} disabled={!!busy}>
        {label}
      </Btn>
    )
  }

  return (
    <section className="flex flex-col gap-2 rounded-md border border-edge-subtle bg-surface p-3" data-testid="screens-auto-capture">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-semibold text-fg">Phone app: automatic captures</h3>
        {view?.state === 'working' ? <span className="text-xs font-medium text-ok">Working</span> : null}
      </div>
      {q.loading && !a ? <p className="text-xs text-fg-muted">Checking your repo…</p> : null}
      {a && !a.connected ? (
        <div className="flex flex-wrap items-center gap-2">
          <p className="text-xs text-fg-secondary">{automationLine(a)}</p>
          <Link to={`/integrations?project=${encodeURIComponent(projectId)}#platform-card-github`} className="text-xs font-medium text-brand underline">
            Connect GitHub
          </Link>
        </div>
      ) : null}
      {view && a ? (
        <>
          <div className="flex flex-wrap items-center gap-2" data-testid="screens-auto-capture-status">
            <p className="min-w-0 flex-1 text-xs text-fg-secondary">{view.state === 'working' ? view.line.replace(/^Working\. /, '') : view.line}</p>
            {view.primary ? actionButton(view.primary.action, view.primary.label, true) : null}
            {view.state === 'working' ? actionButton('capture', 'Capture now', false) : null}
            <button type="button" className="text-2xs text-fg-muted underline" onClick={() => q.reload()}>
              Check again
            </button>
          </div>
          {refused.length > 0 ? (
            <ul className="flex flex-col gap-1" role="alert">
              {refused.map((s) => (
                <li key={s.step} className="flex flex-wrap items-center gap-2 text-xs text-danger">
                  <span className="min-w-0 flex-1">{s.message}</span>
                  {s.fixUrl ? (
                    <a href={s.fixUrl} target="_blank" rel="noreferrer" className="font-medium text-brand underline">
                      Grant it on GitHub
                    </a>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
          {choices && choices.length > 0 ? (
            <fieldset className="flex flex-col gap-1 text-xs text-fg-secondary">
              <legend className="mb-1">Pick the app id your debug build installs:</legend>
              {appIdChoices({ appIds: choices }).android.map((f) => (
                <label key={f.id} className="flex items-center gap-2">
                  <input type="radio" name="screens-app-id" checked={appId === f.id} onChange={() => setAppId(f.id)} />
                  <span className="font-mono text-fg">{f.id}</span>
                  <span className="text-2xs text-fg-muted">from {f.from}</span>
                </label>
              ))}
              <div>
                <Btn size="sm" variant="primary" onClick={() => void setup(appId)} loading={busy === 'setup'} disabled={!appId || !!busy}>
                  Use this id
                </Btn>
              </div>
            </fieldset>
          ) : choices ? (
            <label className="flex flex-wrap items-end gap-2 text-xs text-fg-secondary">
              <span className="flex flex-col gap-1">
                Mushi did not find your app's id in the repo. Enter it once:
                <input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="com.example.app" className="rounded-sm border border-edge-subtle bg-surface px-2 py-1 text-sm text-fg" />
              </span>
              <Btn size="sm" variant="primary" onClick={() => void setup(appId.trim())} loading={busy === 'setup'} disabled={!appId.trim() || !!busy}>
                Use this id
              </Btn>
            </label>
          ) : null}
          {view.state !== 'working' || showSteps ? (
            <ol className="flex flex-col gap-1.5" data-testid="screens-auto-capture-steps">
              {view.ticks.map((t, i) => (
                <li key={t.id} className="flex flex-wrap items-center gap-2 text-xs text-fg">
                  <TickMark n={i + 1} done={t.done} />
                  <span className="font-semibold">{t.label}</span>
                  <span className="min-w-0 flex-1 text-fg-secondary">{t.detail}</span>
                  {t.id === 'capture' && a.lastRun ? (
                    <a href={a.lastRun.url} target="_blank" rel="noreferrer" className="text-2xs text-brand underline">
                      Last run {RUN_WORDS[a.lastRun.status]}
                    </a>
                  ) : null}
                  {t.fix && t.fix !== view.primary?.action
                    ? actionButton(t.fix, t.fix === 'merge' ? 'Merge it' : t.fix === 'open_pr' ? 'Open on GitHub' : t.fix === 'capture' ? 'Capture now' : 'Fix it', false)
                    : null}
                  {t.id === 'capture' && t.fix === 'capture' ? (
                    <Btn size="sm" variant="ghost" onClick={() => void capture('ios')} loading={busy === 'ios'} disabled={!!busy}>
                      iPhone
                    </Btn>
                  ) : null}
                </li>
              ))}
            </ol>
          ) : (
            <button type="button" className="self-start text-2xs text-fg-muted underline" onClick={() => setShowSteps(true)}>
              Show the steps
            </button>
          )}
        </>
      ) : null}
      {note ? (
        <p className="text-xs text-fg-secondary" role="status">
          {note.text}{' '}
          {note.href ? <a href={note.href} target="_blank" rel="noreferrer" className="text-brand underline">Open on GitHub</a> : null}
        </p>
      ) : null}
      {error ? <p className="text-xs text-danger" role="alert">{error}</p> : null}
    </section>
  )
}
