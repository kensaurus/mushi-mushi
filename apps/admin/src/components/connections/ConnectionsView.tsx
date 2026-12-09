/**
 * FILE: apps/admin/src/components/connections/ConnectionsView.tsx
 * PURPOSE: Connections for every app (Apps, Connections view; owner,
 *          2026-12-01: "make it easy to configure from the mushi console
 *          please? stop making it a hassle please"). Each app's GitHub,
 *          Sentry, fix agent and Screens captures: a problem is one plain
 *          line with the one button that fixes it ("Use the same GitHub access
 *          as <app>", "Set it up for me", "Reconnect"). An app with nothing to
 *          fix collapses to "Working". Home's header shows "1 app needs
 *          attention", or "Not checked" when a check did not finish
 *          (ConnectionsAttentionLink).
 *
 * Server: api/routes/connections.ts (rules in _shared/connections-health.ts).
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn, Card } from '../ui'
import { PageHeaderBar } from '../PageHeaderBar'
import { PAGE_CONTENT_STACK } from '../../lib/pageLayout'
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
  /** A failed read. Absent on an older server. `not_checked` is never shown as fine. */
  checks?: { health: 'ok' | 'not_checked'; workers: 'ok' | 'not_checked' }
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

function checksFailed(d: Pick<ConnectionsData, 'checks'>): boolean {
  return d.checks?.health === 'not_checked' || d.checks?.workers === 'not_checked'
}

/**
 * Pure: the page line. A warning stays the line. With none, a failed check
 * reads "Not checked", never "Every app works." @internal Exported for tests.
 */
export function connectionsHeadline(d: (Pick<ConnectionsData, 'needsAttention' | 'apps' | 'checks'>) | null): string | null {
  if (!d) return null
  const attention = attentionLine(d)
  if (attention) return attention
  const unreadRow = d.apps.some((a) => visibleRows(a).some((r) => r.c.state === 'unknown'))
  if (checksFailed(d) || unreadRow) return 'Not checked'
  return 'Every app works.'
}

/**
 * Pure: Home's header. The attention count when an app needs it. "Not checked"
 * when a check did not finish and the count is zero. Nothing when that zero
 * is confirmed. @internal Exported for tests.
 */
export function headerLine(d: (Pick<ConnectionsData, 'needsAttention' | 'apps' | 'checks'>) | null): string | null {
  const line = connectionsHeadline(d)
  if (!line || line === 'Every app works.') return null
  return line
}

/**
 * Pure: when a warning is already the headline, the failed check still has
 * its own line and the Check again button retries it. @internal Exported for tests.
 */
export function connectionsRetryLine(d: (Pick<ConnectionsData, 'needsAttention' | 'checks'>) | null): string | null {
  if (!d || !checksFailed(d) || !attentionLine(d)) return null
  return 'Not checked. Check again.'
}

/** Pure: the rows an app shows: every problem or unread check, or none when it works. @internal Exported for tests. */
export function visibleRows(app: AppConnections): Array<{ key: (typeof ROWS)[number]['key']; label: string; c: Connection }> {
  return ROWS.map((r) => ({ ...r, c: app[r.key] })).filter((r) => r.c.state === 'problem' || r.c.state === 'unknown')
}

/** Pure: an app's word. Unread checks read "Not checked", never "Working" and never a problem count. @internal Exported for tests. */
export function appStatusWord(app: AppConnections): string {
  const rows = visibleRows(app)
  const problems = rows.filter((r) => r.c.state === 'problem').length
  if (problems === 1) return '1 problem'
  if (problems > 1) return `${problems} problems`
  if (rows.some((r) => r.c.state === 'unknown')) return 'Not checked'
  return 'Working'
}

function FixButton({ app, fix, onDone }: { app: AppConnections; fix: Fix; onDone: (text: string, ok: boolean) => void }) {
  const [busy, setBusy] = useState(false)
  if (fix.kind === 'open') {
    return (
      <Btn kind="open" size="sm" variant="ghost" to={fix.href}>
        {fix.label}
      </Btn>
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
    <Btn kind="save" size="sm" variant="primary" onClick={() => void press()} loading={busy}>
      {fix.label}
    </Btn>
  )
}

function AppRow({ app, onChanged }: { app: AppConnections; onChanged: () => void }) {
  const [msg, setMsg] = useState<{ text: string; ok: boolean } | null>(null)
  const rows = visibleRows(app)
  const word = appStatusWord(app)
  const mark = word === 'Working' ? 'bg-ok' : word === 'Not checked' ? 'bg-warn' : 'bg-danger'
  return (
    <li className="flex flex-col gap-2 px-4 py-3.5 sm:px-5" data-testid={`connections-app-${app.projectId}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-semibold text-fg">{app.name}</span>
        {app.repo ? <span className="font-mono text-2xs text-fg-muted">{app.repo}</span> : null}
        {/* A state is a dot and a word (ADR 0077), never coloured words. */}
        <span className="ml-auto inline-flex items-center gap-1.5 text-sm text-fg-secondary">
          <span aria-hidden className={`size-2 shrink-0 rounded-full ${mark}`} />
          {word}
        </span>
      </div>
      {rows.map(({ key, label, c }) => (
        <div key={key} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-surface px-3 py-2.5 text-sm">
          <span aria-hidden className={`size-2 shrink-0 rounded-full ${DOT[c.state]}`} />
          <span className="w-32 shrink-0 font-medium text-fg">{label}</span>
          <span className="min-w-0 flex-1 basis-48 text-fg-secondary">{c.reason}</span>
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
        <p className={`text-sm ${msg.ok ? 'text-fg-secondary' : 'text-danger'}`} role="status">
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
  const line = connectionsHeadline(d)
  const retry = connectionsRetryLine(d)
  return (
    <section className={PAGE_CONTENT_STACK} data-testid="connections-view">
      <PageHeaderBar
        title="Connections"
        purpose="Each app's GitHub, Sentry, fix agent and Screens, with one button per problem."
        showCopyLink={false}
      >
        <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => q.reload()} loading={q.isValidating && !!d}>
          Check again
        </Btn>
      </PageHeaderBar>
      <p className="-mt-2 flex items-center gap-2 text-sm font-medium text-fg" role="status">
        {d ? (
          <>
            <span aria-hidden className={`size-2 rounded-full ${attentionLine(d) ? 'bg-danger' : line === 'Not checked' ? 'bg-warn' : 'bg-ok'}`} />
            {line}
          </>
        ) : q.loading ? (
          'Checking your apps…'
        ) : null}
      </p>
      {retry ? <p className="-mt-2 text-sm text-fg-secondary">{retry}</p> : null}
      {q.error && !d ? <p className="text-sm text-danger" role="alert">Mushi could not read your apps. Check again in a moment.</p> : null}
      {d ? (
        <Card className="overflow-hidden">
          <ul className="divide-y divide-edge-subtle">
            {d.apps.map((app) => (
              <AppRow key={app.projectId} app={app} onChanged={q.reload} />
            ))}
          </ul>
        </Card>
      ) : null}
      <p className="text-sm text-fg-muted">
        Workers on your own machines are on{' '}
        <Link to="/fixes?view=pipeline&tab=workers" className="underline">
          Fixes, Progress, Workers
        </Link>
        , with "Use Cursor credits on this worker".
      </p>
      {d?.truncated ? <p className="text-sm text-fg-muted">Showing your first 50 apps.</p> : null}
    </section>
  )
}

/** Home's header: the attention count, or "Not checked" when a check did not finish. Nothing when the zero is confirmed. */
export function ConnectionsAttentionLink() {
  const q = usePageData<ConnectionsData>(CONNECTIONS_PATH, { scope: 'enumeration' })
  const line = headerLine(q.data)
  if (!line) return null
  const unchecked = line === 'Not checked'
  return (
    <Link to={CONNECTIONS_VIEW_HREF} className={`inline-flex items-center gap-1.5 text-xs font-medium underline ${unchecked ? 'text-fg-secondary' : 'text-danger'}`} data-testid="home-connections-attention">
      <span aria-hidden className={`h-2 w-2 rounded-full ${unchecked ? 'bg-warn' : 'bg-danger'}`} />
      {line}
    </Link>
  )
}
