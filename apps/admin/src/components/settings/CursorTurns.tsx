/**
 * FILE: apps/admin/src/components/settings/CursorTurns.tsx
 * PURPOSE: "Take turns between accounts" under "Who writes the fixes" when that
 *          is Cursor (ADR 0109, amendment 2026-12-07): which Cursor accounts
 *          share this app's fixes. Reads when its dialog opens.
 *
 *          GET/PUT /v1/admin/projects/:id/cursor-turns (cursor-turns.ts). An
 *          account can be ticked only by someone who may manage its key.
 */

import { useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { ConfirmDialog } from '../ConfirmDialog'
import { Btn, Checkbox } from '../ui'

interface Turns {
  accounts: Array<{ id: string; label: string; on: boolean; can_tick: boolean }>
  can_change: boolean
}

export function CursorTurns({ projectId }: { projectId: string }) {
  const toast = useToast()
  const path = `/v1/admin/projects/${projectId}/cursor-turns`
  const [open, setOpen] = useState(false)
  const [turns, setTurns] = useState<Turns | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [ticked, setTicked] = useState<readonly string[]>([])
  const [saving, setSaving] = useState(false)

  async function show() {
    setOpen(true)
    setTurns(null)
    setError(null)
    const res = await apiFetch<Turns>(path, { cache: 'no-store' })
    if (!res.ok || !Array.isArray(res.data?.accounts)) {
      setError(res.error?.message ?? 'Mushi could not read the Cursor accounts. Close this and try again.')
      return
    }
    setTurns(res.data)
    setTicked(res.data.accounts.filter((a) => a.on).map((a) => a.id))
  }

  async function save() {
    setSaving(true)
    const res = await apiFetch(path, { method: 'PUT', body: JSON.stringify({ keyIds: ticked }) })
    setSaving(false)
    if (!res.ok) {
      setError(res.error?.message ?? 'Not saved. Try again.')
      return
    }
    setOpen(false)
    toast.success('Saved', ticked.length ? `${ticked.length} accounts take turns from the next fix.` : 'Accounts no longer take turns.')
  }

  return (
    <>
      <Btn size="sm" variant="ghost" onClick={() => void show()} data-testid="cursor-turns-open">
        Take turns between accounts
      </Btn>
      {open ? (
        <ConfirmDialog
          title="Take turns between these accounts"
          body="Tick the Cursor accounts that share this app's fixes. The one that paid longest ago goes next. Only ticked accounts pay: when none of them can, the fix stops and asks you."
          confirmLabel="Save"
          loading={saving}
          confirmDisabled={!turns?.can_change || ticked.length === 1}
          onCancel={() => setOpen(false)}
          onConfirm={() => void save()}
        >
          <div className="mt-3 flex flex-col gap-2" data-testid="cursor-turns">
            {error ? <p className="text-xs text-danger" role="alert">{error}</p> : null}
            {!turns && !error ? <p className="text-xs text-fg-muted" role="status">Loading accounts…</p> : null}
            {turns?.accounts.map((a) => {
              const on = ticked.includes(a.id)
              return (
                <Checkbox
                  key={a.id}
                  label={a.can_tick || a.on ? a.label : `${a.label} (only someone who manages this key can tick it)`}
                  checked={on}
                  disabled={!turns.can_change || (!a.can_tick && !a.on)}
                  onChange={(next) => setTicked((ids) => (next ? [...ids, a.id] : ids.filter((id) => id !== a.id)))}
                />
              )
            })}
            {turns && turns.accounts.length < 2 ? <p className="text-xs text-fg-muted">This takes two or more Cursor accounts. Add them in Settings, AI keys.</p> : null}
            {turns && ticked.length === 1 ? <p className="text-xs text-fg-muted">Tick two or more, or none to turn this off.</p> : null}
            {turns && !turns.can_change ? <p className="text-xs text-fg-muted">Only a project owner or admin can change this.</p> : null}
          </div>
        </ConfirmDialog>
      ) : null}
    </>
  )
}
