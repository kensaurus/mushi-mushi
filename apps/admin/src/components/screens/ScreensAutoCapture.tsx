/**
 * FILE: apps/admin/src/components/screens/ScreensAutoCapture.tsx
 * PURPOSE: "Set up automatic captures" for a phone app on Screens. Mushi
 *          never drives a device: it opens a pull request that adds a capture
 *          workflow to the app's own repo, and "Capture now" runs it. The new
 *          check (with the app's version and build) then shows on this page.
 *          Without GitHub connected, one line says how to connect; dropping
 *          screenshots always works.
 *
 *          Live walk 2026-12-01: after the pull request opened, a reload
 *          forgot it and the button stayed live (a second press opened a
 *          second one), and the form asked for an app id the repo already
 *          names. Now the server remembers the pull request and reads the id
 *          from the repo; the card shows three steps, "1 Add the key · 2 Merge
 *          pull request #1042 · 3 Capture now", each ticked when GitHub says
 *          it is done. A disabled button always says why.
 */

import { useEffect, useState } from 'react'
import { Btn } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'

interface FoundAppId {
  id: string
  platform: 'android' | 'ios' | 'both'
  from: string
}

interface Automation {
  repo: string | null
  connected: boolean
  installed: boolean | null
  workflowPath: string
  actionsUrl: string | null
  /** The latest setup pull request (absent from older servers). */
  pr?: { url: string; number: number; state: 'open' | 'merged' | 'closed' | null; appId: string | null } | null
  keyPresent?: boolean | null
  variablePresent?: boolean | null
  secretsUrl?: string | null
  projectId?: string
  appIds?: FoundAppId[]
}

const APP_ID_RE = /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z0-9_]+)+$/

/** Pure: the one line that says where setup stands. @internal Exported for tests. */
export function automationLine(a: Pick<Automation, 'repo' | 'connected' | 'installed'> | null): string {
  if (!a) return ''
  if (!a.repo) return "Link your app's GitHub repo first (Code, Repos). Until then, drop screenshots below."
  if (!a.connected) return `Connect GitHub for ${a.repo} (Settings, GitHub) so Mushi can add the capture workflow. Until then, drop screenshots below.`
  if (a.installed) return `The capture workflow is in ${a.repo}. Each capture records the app's version and build.`
  return `Mushi adds a small workflow to ${a.repo}: it opens your app on an emulator, takes each screen and sends it here.`
}

/** Pure: the setup pull request still matters (open, merged, or GitHub did not say). @internal Exported for tests. */
export function livePr(a: Pick<Automation, 'pr' | 'installed'> | null): Automation['pr'] | null {
  const pr = a?.pr ?? null
  // Only what GitHub confirmed: an unknown state never blocks a new pull request (the server refuses only a known open one).
  return pr && (pr.state === 'open' || pr.state === 'merged') ? pr : null
}

/** Pure: the three steps and which are done, as far as GitHub can tell. @internal Exported for tests. */
export function setupSteps(a: Pick<Automation, 'installed' | 'pr' | 'keyPresent' | 'variablePresent'>): Array<{ id: 'key' | 'merge' | 'capture'; label: string; done: boolean }> {
  const pr = livePr(a)
  const forId = pr?.appId ? ` for ${pr.appId}` : ''
  return [
    { id: 'key', label: 'Add the key', done: a.keyPresent === true && a.variablePresent === true },
    { id: 'merge', label: pr ? `Merge pull request #${pr.number}${forId}` : 'Merge the pull request', done: a.installed === true || pr?.state === 'merged' },
    { id: 'capture', label: 'Capture now', done: false },
  ]
}

/** Pure: the ids found for Android (and app-wide ones) and for iPhone. @internal Exported for tests. */
export function appIdChoices(a: Pick<Automation, 'appIds'> | null): { android: FoundAppId[]; ios: FoundAppId[] } {
  const all = a?.appIds ?? []
  const once = (list: FoundAppId[]) => list.filter((f, i) => list.findIndex((g) => g.id === f.id) === i)
  return { android: once(all.filter((f) => f.platform !== 'ios')), ios: once(all.filter((f) => f.platform !== 'android')) }
}

/** Pure: why "Open the pull request" cannot be pressed, or null when it can. @internal Exported for tests. */
export function prBlockedReason(a: Pick<Automation, 'pr' | 'installed'> | null, appId: string): string | null {
  const pr = livePr(a)
  if (pr?.state === 'open') return `Pull request #${pr.number} is open: merge it first.`
  if (!appId.trim()) return "Enter your app's id."
  if (!APP_ID_RE.test(appId.trim())) return 'An app id looks like com.example.app.'
  return null
}

function StepMark({ n, done }: { n: number; done: boolean }) {
  return (
    <span
      aria-hidden
      className={`grid h-5 w-5 shrink-0 place-items-center rounded-full text-2xs font-semibold ${done ? 'bg-ok text-ok-fg' : 'border border-edge text-fg-secondary'}`}
    >
      {done ? '✓' : n}
    </span>
  )
}

function CopyBtn({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false)
  return (
    <Btn
      size="sm"
      variant="ghost"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text)
          setCopied(true)
          setTimeout(() => setCopied(false), 1500)
        } catch {
          setCopied(false)
        }
      }}
    >
      {copied ? 'Copied' : label}
    </Btn>
  )
}

export function ScreensAutoCapture({ projectId }: { projectId: string }) {
  const q = usePageData<Automation>(`/v1/admin/projects/${projectId}/ux-captures/automation`)
  const [appId, setAppId] = useState('')
  const [bundleId, setBundleId] = useState('')
  const [ios, setIos] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [done, setDone] = useState<{ text: string; href?: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const a = q.data ?? null
  const choices = appIdChoices(a)

  // Prefill the ids the repo names, once, so nobody types them.
  useEffect(() => {
    if (!appId && choices.android[0]) setAppId(choices.android[0].id)
    if (!bundleId && choices.ios[0]) setBundleId(choices.ios[0].id)
  }, [choices.android[0]?.id, choices.ios[0]?.id])

  const openPr = async () => {
    setBusy('pr')
    setError(null)
    const iosId = bundleId.trim()
    const body = { appId: appId.trim(), ios, ...(ios && iosId && iosId !== appId.trim() ? { bundleId: iosId } : {}) }
    const r = await apiFetchMutate<{ prUrl: string; prNumber: number }>(`/v1/admin/projects/${projectId}/ux-captures/automation/pr`, { method: 'POST', body: JSON.stringify(body) })
    setBusy(null)
    if (!r.ok || !r.data) {
      // Already open elsewhere (another tab): show it.
      q.reload()
      return setError(r.error?.message ?? 'The pull request was not opened.')
    }
    setDone(null)
    q.reload()
  }

  const capture = async (platform: 'android' | 'ios') => {
    setBusy(platform)
    setError(null)
    const r = await apiFetchMutate<{ actionsUrl: string }>(`/v1/admin/projects/${projectId}/ux-captures/automation/run`, { method: 'POST', body: JSON.stringify({ platform }) })
    setBusy(null)
    if (!r.ok || !r.data) return setError(r.error?.message ?? 'The capture did not start.')
    setDone({ text: 'Capture started. The new check shows here when it finishes, usually in 15 to 30 minutes.', href: r.data.actionsUrl })
  }

  const pr = livePr(a)
  const showSteps = !!a?.connected && (a.installed === true || !!pr)
  const steps = a ? setupSteps(a) : []
  const merged = steps[1]?.done === true
  const closedPr = a?.pr && a.pr.state === 'closed' ? a.pr : null
  // GitHub did not answer about the last pull request: say so, and leave the way forward open.
  const unknownPr = a?.pr && a.pr.state == null ? a.pr : null
  const blocked = prBlockedReason(a, appId)

  // Its buttons are quiet: Add screens has one dark button, the site check's (live walk 2026-12-01: four).
  return (
    <section className="flex flex-col gap-2 rounded-md border border-edge-subtle bg-surface p-3" data-testid="screens-auto-capture">
      <div>
        <h3 className="text-sm font-semibold text-fg">Phone app: set up automatic captures</h3>
        <p className="text-xs text-fg-muted">{q.loading && !a ? 'Checking your repo…' : automationLine(a)}</p>
      </div>
      {showSteps && a ? (
        <ol className="flex flex-col gap-2" data-testid="screens-auto-capture-steps">
          <li className="flex flex-wrap items-center gap-2 text-xs text-fg">
            <StepMark n={1} done={steps[0]!.done} />
            <span className="min-w-0 flex-1">
              <span className="font-semibold">{steps[0]!.label}</span>
              <span className="text-fg-secondary">
                {' '}
                In GitHub, add the secret MUSHI_API_KEY (a key from Settings, Keys) and the variable MUSHI_PROJECT_ID.
                {steps[0]!.done ? ' Both are set.' : a.keyPresent === true ? ' The key is set; the variable is not yet.' : ''}
              </span>
            </span>
            <CopyBtn text="MUSHI_API_KEY" label="Copy key name" />
            {a.projectId ? <CopyBtn text={a.projectId} label="Copy project id" /> : null}
            {a.secretsUrl ? (
              <a href={a.secretsUrl} target="_blank" rel="noreferrer" className="text-xs font-medium text-brand underline">
                Open GitHub secrets
              </a>
            ) : null}
          </li>
          <li className="flex flex-wrap items-center gap-2 text-xs text-fg">
            <StepMark n={2} done={merged} />
            <span className="min-w-0 flex-1">
              <span className="font-semibold">{steps[1]!.label}</span>
              <span className="text-fg-secondary">{merged ? ' Merged.' : ' Check its build step builds your debug app, then merge it.'}</span>
            </span>
            {pr ? (
              <a href={pr.url} target="_blank" rel="noreferrer" className="text-xs font-medium text-brand underline">
                Open on GitHub
              </a>
            ) : null}
          </li>
          <li className="flex flex-wrap items-center gap-2 text-xs text-fg">
            <StepMark n={3} done={false} />
            <span className="font-semibold">{steps[2]!.label}</span>
            <Btn size="sm" variant="ghost" onClick={() => void capture('android')} loading={busy === 'android'} disabled={!!busy || !merged}>
              Capture now
            </Btn>
            <Btn size="sm" variant="ghost" onClick={() => void capture('ios')} loading={busy === 'ios'} disabled={!!busy || !merged}>
              Capture iPhone screens
            </Btn>
            <span className="text-2xs text-fg-muted">
              {merged ? 'iPhone runs on a macOS runner, about 10 times the cost of an Android minute.' : 'Merge the pull request first.'}
            </span>
          </li>
        </ol>
      ) : a?.connected ? (
        <div className="flex flex-col gap-2">
          {closedPr ? <p className="text-xs text-fg-secondary">Pull request #{closedPr.number} was closed without merging. Open a new one below.</p> : null}
          {unknownPr ? (
            <p className="text-xs text-fg-secondary" data-testid="screens-auto-capture-unknown-pr">
              GitHub did not say whether pull request #{unknownPr.number} is still open.{' '}
              <a href={unknownPr.url} target="_blank" rel="noreferrer" className="font-medium text-brand underline">
                Check it on GitHub
              </a>{' '}
              before opening another.
            </p>
          ) : null}
          {choices.android.length > 1 ? (
            <fieldset className="flex flex-col gap-1 text-xs text-fg-secondary">
              <legend className="mb-1">Your app's id: your repo names {choices.android.length}. Pick the one your debug build installs.</legend>
              {choices.android.map((f) => (
                <label key={f.id} className="flex items-center gap-2">
                  <input type="radio" name="screens-app-id" checked={appId === f.id} onChange={() => setAppId(f.id)} />
                  <span className="font-mono text-fg">{f.id}</span>
                  <span className="text-2xs text-fg-muted">from {f.from}</span>
                </label>
              ))}
            </fieldset>
          ) : null}
          <label className="flex flex-col gap-1 text-xs text-fg-secondary sm:max-w-sm">
            {choices.android.length > 1 ? 'Or type another id' : "Your app's id"}
            <input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="com.example.app" className="rounded-sm border border-edge-subtle bg-surface px-2 py-1 text-sm text-fg" />
            {choices.android.length === 1 && appId === choices.android[0]!.id ? <span className="text-2xs text-fg-muted">Read from {choices.android[0]!.from} in your repo.</span> : null}
            {!choices.android.length && a.appIds ? <span className="text-2xs text-fg-muted">Mushi did not find it in your repo. It is the applicationId in android/app/build.gradle.</span> : null}
          </label>
          <label className="flex items-center gap-2 text-xs text-fg-secondary">
            <input type="checkbox" checked={ios} onChange={(e) => setIos(e.target.checked)} />
            Also iPhone (a macOS runner, about 10 times the cost of an Android minute; runs only when you ask)
          </label>
          {ios ? (
            <label className="flex flex-col gap-1 text-xs text-fg-secondary sm:max-w-sm">
              iPhone bundle id
              <input value={bundleId} onChange={(e) => setBundleId(e.target.value)} placeholder={appId || 'com.example.app'} className="rounded-sm border border-edge-subtle bg-surface px-2 py-1 text-sm text-fg" />
              <span className="text-2xs text-fg-muted">{choices.ios[0] && bundleId === choices.ios[0].id ? `Read from ${choices.ios[0].from}.` : 'Leave empty to use the app id.'}</span>
            </label>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Btn size="sm" variant="ghost" onClick={() => void openPr()} loading={busy === 'pr'} disabled={!!busy || !!blocked}>
              Open the pull request
            </Btn>
            {blocked ? <span className="text-2xs text-fg-muted" data-testid="screens-auto-capture-why">{blocked}</span> : null}
          </div>
        </div>
      ) : null}
      {done ? (
        <p className="text-xs text-fg-secondary" role="status">
          {done.text}{' '}
          {done.href ? <a href={done.href} target="_blank" rel="noreferrer" className="text-brand underline">Open on GitHub</a> : null}
        </p>
      ) : null}
      {error ? <p className="text-xs text-danger" role="alert">{error}</p> : null}
    </section>
  )
}
