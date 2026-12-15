/**
 * FILE: apps/admin/src/components/mcp/McpAccountKeysList.tsx
 * PURPOSE: The signed-in user's account keys — keys with no project of their
 *          own, minted by "All my projects" / "Only the projects I pick" on
 *          the MCP consent page or by the Account key card — and a revoke
 *          button for each (ADR 0026). No project's Keys page lists them.
 *
 * API: GET /v1/admin/mcp/account-keys, DELETE /v1/admin/mcp/account-keys/:id
 */

import { useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { usePageData } from '../../lib/usePageData'
import { useToast } from '../../lib/toast'
import { Btn, ErrorAlert } from '../ui'
import { ConfirmDialog } from '../ConfirmDialog'
import { HelpNote } from '../ui/HelpNote'
import { consoleDate } from '../../lib/format'

export interface AccountKeyRow {
  id: string
  prefix: string | null
  label: string | null
  scopes: string[]
  created_at: string
  last_seen_at: string | null
  /** MCP OAuth keys only (ADR 0097): one hour, renewed by the client; older connections get a one-time date. */
  expires_at?: string | null
  all_projects: boolean
  projects: Array<{ id: string; name: string }>
}

/**
 * What one account key reaches, in words.
 * @internal Exported for tests only.
 */
export function accountKeyReach(key: Pick<AccountKeyRow, 'all_projects' | 'projects'>): string {
  if (key.all_projects) return 'All your projects, including ones you join later'
  if (key.projects.length === 0) return 'No projects you can still reach'
  return key.projects.map((p) => p.name).join(', ')
}

/**
 * The one-time notice for editor connections made before refresh tokens
 * (ADR 0097): they were given 30 days, so the cut-off is 30 days before the
 * deadline. Null when the user has none.
 * @internal Exported for tests only.
 */
export function reauthNotice(reauthBy: string | null | undefined): string | null {
  if (!reauthBy) return null
  const t = Date.parse(reauthBy)
  if (!Number.isFinite(t)) return null
  const madeBefore = new Date(t - 30 * 24 * 60 * 60 * 1000).toISOString()
  return `Editor connections made before ${shortDate(madeBefore)} need one sign-in again by ${shortDate(reauthBy)}. Reconnect from your editor (in Claude Code, /mcp). Connections made since then renew themselves.`
}

/**
 * A connection made before refresh tokens (ADR 0097) has a one-time expiry
 * days away; a current one expires within the hour and renews itself.
 * @internal Exported for tests only.
 */
export function accountKeyExpiryNote(key: Pick<AccountKeyRow, 'expires_at'> & Partial<Pick<AccountKeyRow, 'scopes'>>, nowMs = Date.now()): string | null {
  if (!key.expires_at) return null
  const t = Date.parse(key.expires_at)
  if (!Number.isFinite(t)) return null
  // A local worker's key is not an editor connection: it ends on its date (P4 walk, 2026-12-04).
  if (isWorkerKey(key)) return `Stops working ${shortDate(key.expires_at)}; make a new one in Fix progress › Workers`
  if (t - nowMs > 2 * 60 * 60 * 1000) return `Sign in again from your editor by ${shortDate(key.expires_at)}`
  return 'Renews automatically while the client is connected'
}

/**
 * The expiry as a slim chip (text walls round 3): the full note is the chip's
 * title and sr-only copy, so "Sign in again from your editor by …" is not a
 * sentence repeated under every key.
 */
function accountKeyExpiryChip(key: Pick<AccountKeyRow, 'expires_at' | 'scopes'>, nowMs = Date.now()): string | null {
  if (!key.expires_at) return null
  const t = Date.parse(key.expires_at)
  if (!Number.isFinite(t)) return null
  if (isWorkerKey(key)) return `Stops ${shortDate(key.expires_at)}`
  if (t - nowMs > 2 * 60 * 60 * 1000) return `Sign in by ${shortDate(key.expires_at)}`
  return 'Renews itself'
}

/** What a key reaches, as short chips: names past the third fold into "+N". */
function reachChips(key: Pick<AccountKeyRow, 'all_projects' | 'projects'>): string[] {
  if (key.all_projects) return ['All projects']
  if (key.projects.length === 0) return ['No projects']
  const names = key.projects.map((p) => p.name)
  return names.length > 3 ? [...names.slice(0, 3), `+${names.length - 3}`] : names
}

const KEY_CHIP = 'rounded-sm border border-edge-subtle px-1 text-2xs text-fg-secondary'

/** A key a local worker runs with (`worker:run`), made on Fix progress › Workers. */
function isWorkerKey(key: Partial<Pick<AccountKeyRow, 'scopes'>>): boolean {
  return (key.scopes ?? []).includes('worker:run')
}

function shortDate(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : consoleDate(d)
}

export function McpAccountKeysList() {
  const toast = useToast()
  const { data, loading, error, reload } = usePageData<{ keys: AccountKeyRow[]; reauth_by?: string | null }>('/v1/admin/mcp/account-keys', {
    scope: 'none',
  })
  const [confirming, setConfirming] = useState<AccountKeyRow | null>(null)
  const [revoking, setRevoking] = useState(false)

  async function revoke(key: AccountKeyRow) {
    setRevoking(true)
    const res = await apiFetch(`/v1/admin/mcp/account-keys/${encodeURIComponent(key.id)}`, { method: 'DELETE' })
    setRevoking(false)
    setConfirming(null)
    if (res.ok) {
      toast.success('Account key revoked', 'Any MCP client using it is disconnected.')
    } else {
      toast.error('Could not revoke the key', res.error?.message ?? 'Refresh the list and try again.')
    }
    reload()
  }

  if (loading) return <p className="text-xs text-fg-muted">Loading account keys…</p>
  if (error) return <ErrorAlert message={`Could not load account keys: ${error}`} onRetry={reload} />

  const keys = data?.keys ?? []
  const notice = reauthNotice(data?.reauth_by)
  // Text walls round 3: the required step stays one visible line; the why opens behind the (i).
  const noticeLine = notice ? (
    <div className="flex items-center gap-1.5 text-xs text-fg-secondary" role="status" data-testid="mcp-reauth-notice">
      <span>Older editor connections: sign in again by {shortDate(data?.reauth_by ?? '')}</span>
      <HelpNote label="Why sign in again">{notice}</HelpNote>
    </div>
  ) : null
  if (keys.length === 0) {
    return (
      <>
        {noticeLine}
        <HelpNote data-testid="mcp-account-keys-empty">
          No account keys. Connecting an MCP client with “All my projects” or “Only the projects I pick” creates one here.
        </HelpNote>
      </>
    )
  }

  return (
    <>
      {noticeLine}
      <ul className="divide-y divide-edge-subtle rounded-lg border border-edge-subtle" data-testid="mcp-account-keys">
        {keys.map((key) => (
          <li key={key.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center">
            <div className="min-w-0 flex-1">
              <p className="text-sm font-medium text-fg">
                {key.label ?? 'Account key'}
                <code className="ml-2 font-mono text-2xs text-fg-muted">{key.prefix}…</code>
              </p>
              {/* Text walls round 3: reach, scopes and expiry are chips, not a sentence per key. */}
              <p className="mt-0.5 flex flex-wrap items-center gap-1 text-2xs text-fg-muted">
                <span className="sr-only">{accountKeyReach(key)}</span>
                {reachChips(key).map((chip) => (
                  <span key={chip} className={KEY_CHIP} title={accountKeyReach(key)} aria-hidden="true">{chip}</span>
                ))}
                {key.scopes.length > 0 ? (
                  key.scopes.map((scope) => (
                    <code key={scope} className={`${KEY_CHIP} font-mono`}>{scope}</code>
                  ))
                ) : (
                  <span className={KEY_CHIP}>no scopes</span>
                )}
                <span className="text-fg-faint">created {shortDate(key.created_at)}</span>
                {accountKeyExpiryNote(key) ? (
                  <span data-testid="mcp-account-key-expiry" title={accountKeyExpiryNote(key) ?? undefined}>
                    <span className={KEY_CHIP} aria-hidden="true">{accountKeyExpiryChip(key)}</span>
                    <span className="sr-only">{accountKeyExpiryNote(key)}</span>
                  </span>
                ) : null}
              </p>
            </div>
            <Btn kind="destructive" variant="ghost" size="sm" onClick={() => setConfirming(key)} aria-label={`Revoke ${key.label ?? 'account key'} ${key.prefix ?? ''}`}>
              Revoke
            </Btn>
          </li>
        ))}
      </ul>

      {confirming && (
        <ConfirmDialog confirmKind="destructive"
          title={isWorkerKey(confirming) ? 'Revoke this worker key?' : 'Revoke this account key?'}
          body={
            isWorkerKey(confirming)
              ? 'The worker that runs with it stops taking reports. Make a new key in Fix progress › Workers for that machine.'
              : 'MCP clients using it lose access to every project it reaches. Reconnect from the client to get a new one.'
          }
          details={<code className="font-mono text-2xs">{confirming.prefix}… · {accountKeyReach(confirming)}</code>}
          confirmLabel="Revoke"
          tone="danger"
          loading={revoking}
          onConfirm={() => void revoke(confirming)}
          onCancel={() => setConfirming(null)}
        />
      )}
    </>
  )
}
