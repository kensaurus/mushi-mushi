/**
 * FILE: apps/admin/src/components/connections/ConnectionsView.tsx
 * PURPOSE: Connections for every app (Apps, Connections view; owner,
 *          2026-12-01: "make it easy to configure from the mushi console
 *          please? stop making it a hassle please"). Each app's GitHub,
 *          Sentry, fix agent and Screens captures: a problem is one plain
 *          line with the one button that fixes it ("Use the same GitHub access
 *          as <app>", "Set it up for me", "Reconnect"). An app with nothing to
 *          fix collapses to "Working". Home shows "1 app needs attention" from
 *          the same answer (ConnectionsAttentionLink).
 *
 * Server: api/routes/connections.ts (rules in _shared/connections-health.ts).
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useRecheckOnFocus } from '../../lib/useRecheckOnFocus'

type State = 'ok' | 'problem' | 'off' | 'unknown'
type Fix =
  | { kind: 'share_github'; fromProjectId: string; fromName: string; label: string }
  | { kind: 'screens_setup'; label: string }
  | { kind: 'open'; href: string; label: string }

interface Connection {
  state: State
  reason: string
  fix: Fix | null
}

export interface AppConnections {
  projectId: string
  name: string
  canManage: boolean
  repo: string | null
  github: Connection
  sentry: Connection
  fixAgent: Connection
  screens: Connection
  needsAttention: boolean
}

export interface ConnectionsData {
  apps: AppConnections[]
  needsAttention: number
  truncated: boolean
}

export const CONNECTIONS_PATH = '/v1/admin/connections'
export const CONNECTIONS_VIEW_HREF = '/portfolio?view=connections'

const ROWS: Array<{ key: 'github' | 'sentry' | 'fixAgent' | 'screens'; label: string }> = [
  { key: 'github', label: 'GitHub' },
  { key: 'sentry', label: 'Sentry' },
  { key: 'fixAgent', label: 'Fix agent' },
  { key: 'screens', label: 'Screens captures' },
]

const DOT: Record<State, string> = { ok: 'bg-ok', problem: 'bg-danger', off: 'bg-edge', unknown: 'bg-warn' }

/** Pure: "1 app needs attention", or null when none does. @internal Exported for tests. */
export function attentionLine(d: Pick<ConnectionsData, 'needsAttention'> | null): string | null {
  if (!d || d.needsAttention <= 0) return null
  return `${d.needsAttention} app${d.needsAttention === 1 ? ' needs' : 's need'} attention`
}

/** Pure: the rows an app shows: every problem, or none when it works (collapsed to "Working"). @internal Exported for tests. */
export function visibleRows(app: AppConnections): Array<{ key: (typeof ROWS)[number]['key']; label: string; c: Connection }> {
  return ROWS.map((r) => ({ ...r, c: app[r.key] })).filter((r) => r.c.state === 'problem' || r.c.state === 'unknown')
}

function FixButton({ app, fix, onDone }: { app: AppConnections; fix: Fix; onDone: (text: string, ok: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  if (fix.kind === 'open') {
    return (
      <Link to={fix.href} className="text-xs font-medium text-brand underline">
        {fix.label}
      </Link>
    )
  }
  const press = async () => {
    setBusy(true)
    if (fix.kind === 'share_github') {
      const r = await apiFetchMutate<{ probe: { status: string } | null }>(`/v1/admin/projects/${app.projectId}/github/share-from`, {
        method: 'POST',
        body: JSON.stringify({ sourceProjectId: fix.fromProjectId }),
      })
      setBusy(false)
      if (!r.ok) return onDone(r.error?.message ?? 'Mushi could not share the access.', false)
      return onDone(r.data?.probe?.status === 'ok' ? `${app.name} now uses ${fix.fromName}'s GitHub access.` : 'Saved, but GitHub still refused. Reconnect GitHub for this app.', r.data?.probe?.status === 'ok')
    }
    const r = await apiFetchMutate<{ done: boolean; steps: Array<{ ok: boolean; message: string }> }>(`/v1/admin/projects/${app.projectId}/ux-captures/automation/setup`, {
      method: 'POST',
      body: '{}',
    })
    setBusy(false)
    if (!r.ok || !r.data) return onDone(r.error?.message ?? 'Mushi could not set it up.', false)
    const failed = r.data.steps.find((s) => !s.ok)
    onDone(r.data.done ? 'Set up. Captures can upload now.' : failed?.message ?? 'Finish it on Screens.', r.data.done)
  }
  return (
    <Btn size="sm" variant="primary" onClick={() => void press()} loading={busy}>
      {fix.label}
    </Btn>
  )
}

function AppRow({ app, onChanged }: { app: AppConnections; onChanged: () => void }) {
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null)
  const rows = visibleRows(app)
  return (
    <li className="space-y-1.5 py-3" data-testid={`connections-app-${app.projectId}`}>
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-semibold text-fg">{app.name}</span>
        {app.repo ? <span className="font-mono text-2xs text-fg-muted">{app.repo}</span> : null}
        {rows.length === 0 ? <span className="text-xs font-medium text-ok">Working</span> : null}
      </div>
      {rows.map(({ key, label, c }) => (
        <div key={key} className="flex flex-wrap items-center gap-2 text-xs">
          <span aria-hidden className={`h-2 w-2 shrink-0 rounded-full ${DOT[c.state]}`} />
          <span className="w-28 shrink-0 font-medium text-fg">{label}</span>
          <span className="min-w-0 flex-1 text-fg-secondary">{c.reason}</span>
          {c.fix ? (
            <FixButton
              app={app}
              fix={c.fix}
              onDone={(text, ok) => {
                setMsg({ text, ok })
                onChanged()
              }}
            />
          ) : null}
        </div>
      ))}
      {msg ? (
        <p className={`text-xs ${msg.ok ? 'text-ok' : 'text-danger'}`} role="status">
          {msg.text}
        </p>
      ) : null}
    </li>
  )
}

export function ConnectionsView() {
  const q = usePageData<ConnectionsData>(CONNECTIONS_PATH, { scope: 'enumeration' })
  // Back from GitHub, Sentry or Cursor: check again by itself.
  useRecheckOnFocus(q.reload)
  const d = q.data
  const line = attentionLine(d)
  return (
    <section className="space-y-3" data-testid="connections-view">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-base font-semibold text-fg">Connections</h2>
        <span className="text-xs text-fg-muted">{d ? line ?? 'Every app works.' : q.loading ? 'Checking your apps…' : ''}</span>
        <button type="button" className="text-2xs text-fg-muted underline" onClick={() => q.reload()}>
          Check again
        </button>
      </div>
      {q.error && !d ? <p className="text-xs text-danger">Mushi could not read your apps. Check again in a moment.</p> : null}
      {d ? (
        <ul className="divide-y divide-edge-subtle">
          {d.apps.map((app) => (
            <AppRow key={app.projectId} app={app} onChanged={q.reload} />
          ))}
        </ul>
      ) : null}
      <p className="text-2xs text-fg-muted">
        Workers on your own machines are on{' '}
        <Link to="/fixes?view=pipeline&tab=workers" className="underline">
          Fixes, Progress, Workers
        </Link>
        , with "Use Cursor credits on this worker".
      </p>
      {d?.truncated ? <p className="text-2xs text-fg-muted">Showing your first 50 apps.</p> : null}
    </section>
  )
}

/** Home: a small link when an app needs attention; nothing otherwise. */
export function ConnectionsAttentionLink() {
  const q = usePageData<ConnectionsData>(CONNECTIONS_PATH, { scope: 'enumeration' })
  const line = attentionLine(q.data)
  if (!line) return null
  return (
    <Link to={CONNECTIONS_VIEW_HREF} className="inline-flex items-center gap-1.5 text-xs font-medium text-danger underline" data-testid="home-connections-attention">
      <span aria-hidden className="h-2 w-2 rounded-full bg-danger" />
      {line}
    </Link>
  )
}
