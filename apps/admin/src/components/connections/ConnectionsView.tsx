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
import { Btn, Card } from '../ui'
import { StatusGlyph, type SignalTone } from '../signal/StatusGlyph'
import { PageHeaderBar } from '../PageHeaderBar'
import { PAGE_CONTENT_STACK, TOP_LINE_CLASS } from '../../lib/pageLayout'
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
  /** The check itself failed just now: checking again can answer it. */
  readFailed?: true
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

const MARK: Record<State, SignalTone> = { ok: 'ok', problem: 'danger', off: 'off', unknown: 'warn' }

/** Pure: "1 app needs attention", or null when none does. @internal Exported for tests. */
export function attentionLine(d: Pick<ConnectionsData, 'needsAttention'> | null): string | null {
  if (!d || d.needsAttention <= 0) return null
  return `${d.needsAttention} app${d.needsAttention === 1 ? ' needs' : 's need'} attention`
}

/** Pure: the rows an app shows: every problem, or none when it works (collapsed to "Working"). @internal Exported for tests. */
export function visibleRows(app: AppConnections): Array<{ key: (typeof ROWS)[number]['key']; label: string; c: Connection }> {
  return ROWS.map((r) => ({ ...r, c: app[r.key] })).filter((r) => r.c.state === 'problem' || r.c.state === 'unknown')
}

/** Pure: what the last visit could not read, whatever else is wrong; null when everything was read. @internal Exported for tests. */
export function unreadLine(d: Pick<ConnectionsData, 'apps'> | null): string | null {
  const n = (d?.apps ?? []).reduce((sum, app) => sum + ROWS.filter((r) => app[r.key].readFailed).length, 0)
  if (!n) return null
  return `${n} connection${n === 1 ? '' : 's'} could not be read. Check again.`
}

/** Pure: an app's state in a word. A connection nobody checked is not a problem. @internal Exported for tests. */
export function appStateWord(rows: ReadonlyArray<{ c: Pick<Connection, 'state'> }>): { tone: 'ok' | 'danger' | 'warn'; word: string } {
  const problems = rows.filter((r) => r.c.state === 'problem').length
  if (problems) return { tone: 'danger', word: problems === 1 ? '1 problem' : `${problems} problems` }
  return rows.length ? { tone: 'warn', word: 'Not checked' } : { tone: 'ok', word: 'Working' }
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
      if (!r.ok) return onDone(r.error?.message ?? 'Mushi Mushi could not share the access.', false)
      return onDone(r.data?.probe?.status === 'ok' ? `${app.name} now uses ${fix.fromName}'s GitHub access.` : 'Saved, but GitHub still refused. Reconnect GitHub for this app.', r.data?.probe?.status === 'ok')
    }
    const r = await apiFetchMutate<{ done: boolean; steps: Array<{ ok: boolean; message: string }> }>(`/v1/admin/projects/${app.projectId}/ux-captures/automation/setup`, {
      method: 'POST',
      body: '{}',
    })
    setBusy(false)
    if (!r.ok || !r.data) return onDone(r.error?.message ?? 'Mushi Mushi could not set it up.', false)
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
  const { tone, word } = appStateWord(rows)
  return (
    <li className="flex flex-col gap-2 py-3" data-testid={`connections-app-${app.projectId}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="text-sm font-semibold text-fg">{app.name}</span>
        {app.repo ? <span className="text-xs text-fg-muted">{app.repo}</span> : null}
        {/* A state is a mark and a word (ADR 0077), never coloured words. */}
        <span className="ml-auto inline-flex items-center gap-1.5 text-sm text-fg-secondary">
          <StatusGlyph tone={tone} />
          {word}
        </span>
      </div>
      {rows.map(({ key, label, c }) => (
        <div key={key} className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
          <StatusGlyph tone={MARK[c.state]} />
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
  const line = attentionLine(d)
  const unread = unreadLine(d)
  return (
    <section className={PAGE_CONTENT_STACK} data-testid="connections-view">
      <div className={TOP_LINE_CLASS.page}>
        <PageHeaderBar
          strip="hub"
          title="Connections"
          purpose="Each app's GitHub, Sentry, fix agent and Screens, with one button per problem."
          showCopyLink={false}
        >
          <Btn kind="bring" glyph="refresh" size="sm" variant="ghost" onClick={() => q.reload()} loading={q.isValidating && !!d}>
            Check again
          </Btn>
        </PageHeaderBar>
      </div>
      {q.error && !d ? <p className="text-sm text-danger" role="alert">Mushi Mushi could not read your apps. Check again in a moment.</p> : null}
      <Card>
        {/* One panel: the state of the list, the list, and where the rest lives (ADR 0147). */}
        <p className="flex items-center gap-2 text-sm font-semibold text-fg" role="status">
          {d ? (
            <>
              <StatusGlyph tone={line ? 'danger' : unread ? 'warn' : 'ok'} />
              {line ?? unread ?? 'Every app works.'}
            </>
          ) : q.loading ? (
            'Checking your apps…'
          ) : null}
        </p>
        {line && unread ? (
          <p className="mt-1 flex items-center gap-2 text-sm text-fg-secondary" role="status">
            <StatusGlyph tone="warn" />
            {unread}
          </p>
        ) : null}
      {d ? (
          <ul className="mt-2 divide-y divide-edge-subtle border-t border-rule-subtle">
            {d.apps.map((app) => (
              <AppRow key={app.projectId} app={app} onChanged={q.reload} />
            ))}
          </ul>
      ) : null}
      <div className="border-t border-rule-subtle pt-2.5">
      <p className="text-sm text-fg-muted">
        Workers on your own machines are on{' '}
        <Link to="/fixes?view=pipeline&tab=workers" className="underline">
          Fixes, Progress, Workers
        </Link>
        , with "Use Cursor credits on this worker".
      </p>
      </div>
      {d?.truncated ? <p className="text-sm text-fg-muted">Showing your first 50 apps.</p> : null}
      </Card>
    </section>
  )
}

/** Home: "1 app needs attention", across every app; null when none does. */
export function useConnectionsAttention(): string | null {
  return attentionLine(usePageData<ConnectionsData>(CONNECTIONS_PATH, { scope: 'enumeration' }).data)
}

/** Home's header: a small link. On a phone the same line is the first row of Needs you (DashboardPage). */
export function ConnectionsAttentionLink({ line }: { line: string }) {
  return (
    <Link to={CONNECTIONS_VIEW_HREF} className="inline-flex items-center gap-1.5 text-xs font-medium text-fg underline decoration-edge underline-offset-2 hover:decoration-fg" data-testid="home-connections-attention">
      <span aria-hidden className="h-2 w-2 rounded-full bg-danger" />
      {line}
    </Link>
  )
}
