/**
 * FILE: apps/admin/src/components/projects/KeyActionScopes.tsx
 * PURPOSE: Two switches on a coding-agent key (ADR 0088): "Can ask to merge"
 *          (fixes:merge) and "Can ask to start fixes" (fixes:dispatch).
 *          Neither is part of mcp:write. A key with one can only ASK: each
 *          request waits on "Waiting for your OK" until a person approves.
 *          Owners and admins only; the server checks that too.
 *
 * Data: PATCH /v1/admin/projects/:id/keys/:keyId/scopes { add?, remove? } → { id, scopes }
 */

import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Toggle } from '../ui'
import { apiFetchMutate } from '../../lib/supabase'
import { useToast } from '../../lib/toast'

const KEY_ACTION_SCOPES = [
  { scope: 'fixes:merge', label: 'Can ask to merge' },
  { scope: 'fixes:dispatch', label: 'Can ask to start fixes' },
] as const

/** Only a key a coding agent uses (MCP, the CLI) asks for these. */
export function isAgentKey(scopes: readonly string[]): boolean {
  return scopes.some((s) => s === 'mcp:read' || s === 'mcp:write' || s === 'fixes:merge' || s === 'fixes:dispatch')
}

interface Props {
  projectId: string
  keyId: string
  keyPrefix: string
  scopes: readonly string[]
  /** Called with the key's new scopes after the server saved them. */
  onChanged?: (scopes: string[]) => void
}

export function KeyActionScopes({ projectId, keyId, keyPrefix, scopes: initial, onChanged }: Props) {
  const [scopes, setScopes] = useState<string[]>([...initial])
  const [saving, setSaving] = useState<string | null>(null)
  const toast = useToast()

  async function set(scope: string, on: boolean) {
    setSaving(scope)
    const res = await apiFetchMutate<{ id: string; scopes: string[] }>(
      `/v1/admin/projects/${projectId}/keys/${keyId}/scopes`,
      { method: 'PATCH', body: JSON.stringify(on ? { add: [scope] } : { remove: [scope] }) },
    )
    setSaving(null)
    if (!res.ok || !res.data) {
      toast.error('Could not change the key', res.error?.message ?? 'Try again in a moment.')
      return
    }
    setScopes(res.data.scopes)
    onChanged?.(res.data.scopes)
  }

  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-1 text-2xs" data-testid={`key-action-scopes-${keyId}`}>
      {KEY_ACTION_SCOPES.map(({ scope, label }) => (
        <Toggle
          key={scope}
          label={label}
          ariaLabel={`${label} (key ${keyPrefix})`}
          checked={scopes.includes(scope)}
          disabled={saving != null}
          onChange={(on) => void set(scope, on)}
        />
      ))}
      <span className="text-fg-muted">
        A person still approves each one <Link to="/approvals" className="text-accent hover:underline">here</Link>.
      </span>
    </div>
  )
}
