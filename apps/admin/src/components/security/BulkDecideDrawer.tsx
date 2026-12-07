/**
 * FILE: apps/admin/src/components/security/BulkDecideDrawer.tsx
 * PURPOSE: Several ticked findings at once (console IA r13). The bar says how many are picked and
 *          offers the main action, one pull request for all of them; "Decide…" opens a drawer with
 *          the one reason they share and the two decisions (meant to be this way, or fix later).
 *          The Findings view holds no form.
 */

import { useState } from 'react'
import { Drawer } from '../Drawer'
import { Btn, Input } from '../ui'
import { dayAfter } from '../../lib/securityCheckView'
import { LaterPicker, type SecurityDecision } from './FindingDrawer'

export function BulkDecideBar({ count, busy, onClear, onDecide, onFixTogether = null }: { count: number; busy: boolean; onClear: () => void; onDecide: (action: SecurityDecision, reason: string, until: string | null) => void; onFixTogether?: (() => void) | null }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [days, setDays] = useState<number>(90)
  const why = reason.trim()
  const decide = (action: SecurityDecision, until: string | null) => {
    setOpen(false)
    onDecide(action, why, until)
  }
  return (
    <div className="mb-3 flex flex-wrap items-center gap-2 rounded border border-rule-subtle p-2 text-sm" data-testid="security-bulk">
      <span className="font-medium text-fg">{count} selected</span>
      {/* ADR 0111: the main action for several findings: one pull request that fixes them all. */}
      {onFixTogether && (
        <Btn kind="fix" size="sm" variant="primary" disabled={busy} aria-busy={busy || undefined} onClick={onFixTogether} data-testid="security-fix-together">
          Fix {count} together
        </Btn>
      )}
      <Btn kind="open" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(true)} data-testid="security-bulk-decide">
        Decide…
      </Btn>
      <Btn kind="quiet" size="sm" variant="ghost" disabled={busy} onClick={onClear}>
        Clear
      </Btn>
      <Drawer open={open} onClose={() => setOpen(false)} title={`Decide ${count} findings`} width="md">
        <div className="flex flex-col gap-3 px-4 py-3 text-sm" data-testid="security-bulk-drawer">
          <Input label="Why (kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="Server-only tables: no one else can reach them" />
          <div className="flex flex-wrap items-end gap-2">
            <Btn kind="save" size="sm" disabled={busy || !why} aria-busy={busy || undefined} onClick={() => decide('accept', null)}>
              Accept {count} as meant to be
            </Btn>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <LaterPicker value={days} onChange={setDays} />
            <Btn kind="save" size="sm" variant="ghost" disabled={busy || !why} onClick={() => decide('later', dayAfter(days))}>
              Fix {count} later
            </Btn>
          </div>
        </div>
      </Drawer>
    </div>
  )
}
