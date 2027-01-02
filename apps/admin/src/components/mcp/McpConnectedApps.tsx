/**
 * FILE: apps/admin/src/components/mcp/McpConnectedApps.tsx
 * PURPOSE: Connected apps: the MCP clients (Claude, Cursor, ...) the signed-in
 *          user approved on the consent page, with one Remove each. Remove ends
 *          every key that app got, so it must sign in again; when nobody else
 *          uses its sign-in, that is deleted too. Shown on Editor agents (all
 *          connections) and on an app's Keys section (`projectId`: only the
 *          ones that reach that app).
 *
 * API: GET /v1/admin/mcp/connections[?project_id=], DELETE /v1/admin/mcp/connections/:clientId
 */

import { useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { Btn } from '../ui'
import { PageLoadError } from '../PageLoadError'
import { ConfirmDialog } from '../ConfirmDialog'
import { consoleDate } from '../../lib/format'

export interface ConnectedAppRow {
  client_id: string
  name: string
  /** The host of the app's client metadata document (e.g. claude.ai), when it has one. */
  host: string | null
  can_write: boolean
  all_projects: boolean
  projects: Array<{ id: string; name: string }>
  keys: Array<{ id: string; prefix: string | null; label: string | null }>
  connected_at: string
  last_used_at: string | null
}

export interface ConnectionRemoved {
  name: string
  removed_keys: number
  registration_deleted: boolean
  shared: boolean
}

/**
 * What one connection reaches, in words.
 * @internal Exported for tests only.
 */
export function connectionReach(row: Pick<ConnectedAppRow, 'all_projects' | 'projects'>): string {
  if (row.all_projects) return 'All your projects'
  if (row.projects.length === 0) return 'No projects you can still open'
  return row.projects.map((p) => p.name).join(', ')
}

/**
 * The result toast after a Remove: what stopped, and whether the app's sign-in
 * was deleted or stays because other people use it.
 * @internal Exported for tests only.
 */
export function connectionRemovedToast(res: ConnectionRemoved): { title: string; body: string } {
  const keys = `${res.removed_keys} key${res.removed_keys === 1 ? '' : 's'}`
  if (res.shared) {
    return {
      title: `Removed your access to ${res.name}`,
      body: `Its ${keys} stopped working for you. Other people use this app's sign-in, so it stays for them.`,
    }
  }
  if (res.registration_deleted) {
    return { title: `Removed ${res.name}`, body: `Its ${keys} stopped working and its sign-in was deleted. Sign in from the app to connect it again.` }
  }
  return { title: `Removed ${res.name}`, body: `Its ${keys} stopped working. Sign in from the app to connect it again.` }
}

function lastUsed(row: ConnectedAppRow): string {
  return row.last_used_at ? `last used ${consoleDate(new Date(row.last_used_at))}` : 'not used yet'
}

export function McpConnectedApps({ projectId, onRemoved }: { projectId?: string; onRemoved?: () => void }) {
  const toast = useToast()
  const path = projectId ? `/v1/admin/mcp/connections?project_id=${encodeURIComponent(projectId)}` : '/v1/admin/mcp/connections'
  const { data, loading, error, reload } = usePageData<{ connections: ConnectedAppRow[] }>(path, { scope: 'none' })
  const [confirming, setConfirming] = useState<ConnectedAppRow | null>(null)
  const [removing, setRemoving] = useState(false)

  async function remove(row: ConnectedAppRow) {
    setRemoving(true)
    const res = await apiFetch<ConnectionRemoved>(`/v1/admin/mcp/connections/${encodeURIComponent(row.client_id)}`, { method: 'DELETE' })
    setRemoving(false)
    setConfirming(null)
    if (res.ok && res.data) {
      const msg = connectionRemovedToast({ ...res.data, name: res.data.name || row.name })
      toast.success(msg.title, msg.body)
      onRemoved?.()
    } else {
      toast.error(`Could not remove ${row.name}`, res.error?.message ?? 'Refresh the list and try again.')
    }
    reload()
  }

  // On an app's Keys section: nothing while loading or when empty, so the section stays quiet.
  if (loading) return projectId ? null : <p className="text-xs text-fg-secondary">Loading connected apps…</p>
  if (error) return <PageLoadError resource="the connected apps" error={error} onRetry={reload} />

  const rows = data?.connections ?? []
  if (rows.length === 0) {
    if (projectId) return null
    return (
      <p className="text-xs text-fg-secondary" data-testid="mcp-connected-apps-empty">
        No apps connected. An editor or Claude you sign in to Mushi Mushi from shows up here.
      </p>
    )
  }

  const list = (
    <>
      <ul className="divide-y divide-edge-subtle border-y border-edge-subtle" data-testid="mcp-connected-apps">
        {rows.map((row) => (
          <li key={row.client_id} className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-fg">
                {row.name}
                {row.host ? <span className="ml-1.5 text-xs font-normal text-fg-secondary">from {row.host}</span> : null}
              </p>
              {/* Text walls round 3: three chips, not one sentence per row; sr-only keeps the words. */}
              <p className="mt-0.5 flex flex-wrap items-center gap-1 text-xs text-fg-secondary">
                <span className="sr-only">
                  {connectionReach(row)} · {row.can_write ? 'can read and make changes' : 'read only'} · {lastUsed(row)}
                </span>
                <span className="rounded-sm border border-edge-subtle px-1 text-fg-secondary" aria-hidden="true" title={connectionReach(row)}>
                  {row.all_projects ? 'All projects' : connectionReach(row)}
                </span>
                <span
                  className={`rounded-sm border px-1 ${row.can_write ? 'border-warn/40 text-warn' : 'border-edge-subtle text-fg-secondary'}`}
                  aria-hidden="true"
                >
                  {row.can_write ? 'read + change' : 'read only'}
                </span>
                <span className="text-fg-secondary" aria-hidden="true">{lastUsed(row)}</span>
              </p>
            </div>
            <Btn kind="destructive" variant="ghost" size="sm" onClick={() => setConfirming(row)} aria-label={`Remove ${row.name}`}>
              Remove
            </Btn>
          </li>
        ))}
      </ul>

      {confirming && (
        <ConfirmDialog confirmKind="destructive"
          title={`Remove ${confirming.name}?`}
          body="It stops working at once in every project it reaches. To use it again, sign in from the app."
          details={
            <span className="text-xs">
              {connectionReach(confirming)} · {confirming.keys.length} key{confirming.keys.length === 1 ? '' : 's'}
            </span>
          }
          confirmLabel="Remove"
          tone="danger"
          loading={removing}
          onConfirm={() => void remove(confirming)}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  )
  if (!projectId) return list
  // On an app's panel: one closed line like "Keys (N)", not three rows of Remove buttons in the
  // middle of the setup checks (owner, 2026-12-04). Open it to see and remove them.
  return (
    <details className="mx-4 mb-2 border-t border-rule-subtle pt-2" data-testid="mcp-connected-apps-for-app">
      <summary className="cursor-pointer text-xs text-fg-secondary select-none hover:text-fg">
        Connected apps ({rows.length})
      </summary>
      <div className="mt-2">{list}</div>
    </details>
  )
}
