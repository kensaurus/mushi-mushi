/**
 * FILE: apps/admin/src/components/screens/ScreensAutoCapture.tsx
 * PURPOSE: "Set up automatic captures" for a phone app on Screens. Mushi
 *          never drives a device: it opens a pull request that adds a capture
 *          workflow to the app's own repo, and "Capture now" runs it. The new
 *          check (with the app's version and build) then shows on this page.
 *          Without GitHub connected, one line says how to connect; dropping
 *          screenshots always works.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'

interface Automation {
  repo: string | null
  connected: boolean
  installed: boolean | null
  workflowPath: string
  actionsUrl: string | null
}

/** Pure: the one line that says where setup stands. @internal Exported for tests. */
export function automationLine(a: Pick<Automation, 'repo' | 'connected' | 'installed'> | null): string {
  if (!a) return ''
  if (!a.repo) return "Link your app's GitHub repo first (Code, Repos). Until then, drop screenshots below."
  if (!a.connected) return `Connect GitHub for ${a.repo} (Settings, GitHub) so Mushi can add the capture workflow. Until then, drop screenshots below.`
  if (a.installed) return `The capture workflow is in ${a.repo}. Each capture records the app's version and build.`
  return `Mushi adds a small workflow to ${a.repo}: it opens your app on an emulator, takes each screen and sends it here.`
}

export function ScreensAutoCapture({ projectId }: { projectId: string }) {
  const q = usePageData<Automation>(`/v1/admin/projects/${projectId}/ux-captures/automation`)
  const [appId, setAppId] = useState('')
  const [ios, setIos] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [done, setDone] = useState<{ text: string; href?: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const a = q.data ?? null

  const openPr = async () => {
    setBusy('pr')
    setError(null)
    const r = await apiFetchMutate<{ prUrl: string }>(`/v1/admin/projects/${projectId}/ux-captures/automation/pr`, { method: 'POST', body: JSON.stringify({ appId: appId.trim(), ios }) })
    setBusy(null)
    if (!r.ok || !r.data) return setError(r.error?.message ?? 'The pull request was not opened.')
    setDone({ text: 'Pull request opened. Add the key it names, merge it, then come back and press Capture now.', href: r.data.prUrl })
  }

  const capture = async (platform: 'android' | 'ios') => {
    setBusy(platform)
    setError(null)
    const r = await apiFetchMutate<{ actionsUrl: string }>(`/v1/admin/projects/${projectId}/ux-captures/automation/run`, { method: 'POST', body: JSON.stringify({ platform }) })
    setBusy(null)
    if (!r.ok || !r.data) return setError(r.error?.message ?? 'The capture did not start.')
    setDone({ text: 'Capture started. The new check shows here when it finishes, usually in 15 to 30 minutes.', href: r.data.actionsUrl })
  }

  // Its buttons are quiet: Add screens has one dark button, the site check's (live walk 2026-12-01: four).
  return (
    <section className="flex flex-col gap-2 rounded-md border border-edge-subtle bg-surface p-3" data-testid="screens-auto-capture">
      <div>
        <h3 className="text-sm font-semibold text-fg">Phone app: set up automatic captures</h3>
        <p className="text-xs text-fg-muted">{q.loading && !a ? 'Checking your repo…' : automationLine(a)}</p>
      </div>
      {a?.connected && a.installed ? (
        <div className="flex flex-wrap items-center gap-2">
          <Btn size="sm" variant="ghost" onClick={() => void capture('android')} loading={busy === 'android'} disabled={!!busy}>Capture now</Btn>
          <Btn size="sm" variant="ghost" onClick={() => void capture('ios')} loading={busy === 'ios'} disabled={!!busy}>Capture iPhone screens</Btn>
          <span className="text-2xs text-fg-muted">iPhone runs on a macOS runner, about 10 times the cost of an Android minute.</span>
        </div>
      ) : a?.connected ? (
        <div className="flex flex-col gap-2">
          <label className="flex flex-col gap-1 text-xs text-fg-secondary sm:max-w-sm">
            Your app's id
            <input value={appId} onChange={(e) => setAppId(e.target.value)} placeholder="com.example.app" className="rounded-sm border border-edge-subtle bg-surface px-2 py-1 text-sm text-fg" />
          </label>
          <label className="flex items-center gap-2 text-xs text-fg-secondary">
            <input type="checkbox" checked={ios} onChange={(e) => setIos(e.target.checked)} />
            Also iPhone (a macOS runner, about 10 times the cost of an Android minute; runs only when you ask)
          </label>
          <div>
            <Btn size="sm" variant="ghost" onClick={() => void openPr()} loading={busy === 'pr'} disabled={!!busy || !appId.trim()}>Open the pull request</Btn>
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
