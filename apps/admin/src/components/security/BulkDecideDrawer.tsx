/**
 * FILE: apps/admin/src/components/security/BulkDecideDrawer.tsx
 * PURPOSE: Several ticked findings at once (console IA r13). The bar says how many are picked and
 *          offers the main action, one pull request for all of them; "Decide…" opens a drawer with
 *          the one reason they share and the two decisions (meant to be this way, or fix later).
 *          "Meant to be this way?" is the same drawer for one finding. The Findings view holds no form.
 */

import { useState } from 'react'
import { Drawer } from '../Drawer'
import { Btn, Input, SelectField } from '../ui'
import { dayAfter } from '../../lib/securityCheckView'
import type { SecurityDecision } from './FindingPane'

/** "Fix later" choices, in days from today. */
const LATER_DAYS = [
  { days: 30, label: 'in 30 days' },
  { days: 90, label: 'in 90 days' },
  { days: 180, label: 'in 6 months' },
  { days: 365, label: 'in a year' },
] as const

function LaterPicker({ value, onChange }: { value: number; onChange: (days: number) => void }) {
  return (
    <SelectField label="Comes back" value={String(value)} onChange={(e) => onChange(Number(e.target.value))}>
      {LATER_DAYS.map((o) => (
        <option key={o.days} value={o.days}>{o.label}</option>
      ))}
    </SelectField>
  )
}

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
    <div className="flex min-h-10 flex-wrap items-center gap-2 bg-brand-subtle px-4 py-1 text-sm" data-testid="security-bulk">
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

/** The same two decisions for the finding in the pane. */
export function DecideOne({ busy, onDecide }: { busy: boolean; onDecide: (action: SecurityDecision, reason: string | null, until: string | null) => void }) {
  const [open, setOpen] = useState(false)
  const [reason, setReason] = useState('')
  const [days, setDays] = useState<number>(90)
  const why = reason.trim()
  const decide = (action: SecurityDecision, until: string | null) => {
    setOpen(false)
    onDecide(action, why, until)
  }
  return (
    <>
      <Btn kind="save" size="sm" variant="ghost" disabled={busy} onClick={() => setOpen(true)} data-testid="security-accept">
        Meant to be this way?
      </Btn>
      <Drawer open={open} onClose={() => setOpen(false)} title="Meant to be this way?" width="md">
        <div className="flex flex-col gap-3 px-4 py-3 text-sm" data-testid="security-accept-drawer">
          <Input label="Why (kept in the audit log)" value={reason} onChange={(e) => setReason(e.target.value.slice(0, 300))} placeholder="A public product catalog" />
          <div className="flex flex-wrap items-end gap-2">
            <Btn kind="save" size="sm" variant="ghost" disabled={busy || !why} onClick={() => decide('accept', null)}>
              Accept for this app
            </Btn>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <LaterPicker value={days} onChange={setDays} />
            <Btn kind="save" size="sm" variant="ghost" disabled={busy || !why} onClick={() => decide('later', dayAfter(days))}>
              Fix later
            </Btn>
          </div>
        </div>
      </Drawer>
    </>
  )
}
