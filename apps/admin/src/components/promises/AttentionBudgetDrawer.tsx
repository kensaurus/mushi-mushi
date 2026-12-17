/**
 * FILE: apps/admin/src/components/promises/AttentionBudgetDrawer.tsx
 * PURPOSE: The app owner sets their weekly reading time (owner's console audit, 2026-12-16): "minutes
 *          a week I can read fixes". Unset, nothing waits and this says so; set, a fix Mushi Mushi would
 *          start on its own that is likely to need them starts only while what already waits for them,
 *          plus it, fits (release flag attention_budget). The number is the owner's own: the field
 *          starts empty and nothing is suggested.
 *
 *          PUT /v1/admin/projects/:id/attention-budget { weeklyMinutes } (owner only; null clears).
 *          Promises is a status page (IA rule 5), so the form lives in a drawer; the page shows the
 *          budget against the debt.
 */

import { useState } from 'react'
import { Btn } from '../ui'
import { Drawer } from '../Drawer'
import { Input } from '../ui/forms'
import { HelpNote } from '../ui/HelpNote'
import { apiFetch } from '../../lib/supabase'
import { budgetWords, debtPartsWords, type AttentionSummary } from '../../lib/attention'
import { factAttrs, factWords, supervisionDebt } from '../../lib/facts'

const MIN = 15
const MAX = 10_080

function parseMinutes(v: string): number | null {
  const n = Number(v.trim())
  return v.trim() !== '' && Number.isInteger(n) && n >= MIN && n <= MAX ? n : null
}

export function AttentionBudgetDrawer({ projectId, attention, onSaved }: { projectId: string; attention: AttentionSummary; onSaved: () => void }) {
  const [open, setOpen] = useState(false)
  const saved = attention.budgetMinutes
  const [value, setValue] = useState(saved == null ? '' : String(saved))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const minutes = parseMinutes(value)
  const debt = supervisionDebt(attention)
  const put = async (weeklyMinutes: number | null) => {
    if (busy) return
    setBusy(true)
    setMessage(null)
    const res = await apiFetch(`/v1/admin/projects/${projectId}/attention-budget`, { method: 'PUT', body: JSON.stringify({ weeklyMinutes }) })
    setBusy(false)
    if (!res.ok) {
      setMessage(res.error?.message ?? 'Your weekly reading time was not saved.')
      return
    }
    setMessage('Saved.')
    onSaved()
  }
  const over = saved != null && debt != null && debt.value > saved
  return (
    <section id="attention" aria-label="Your weekly reading time" className="layout-section" data-testid="attention-budget">
      <p className="flex flex-wrap items-center gap-2 text-sm text-fg">
        <span className={saved == null || over ? 'font-medium text-warn-foreground' : 'text-fg-secondary'} data-testid="attention-budget-line">
          <span aria-hidden>{saved == null || over ? '◷ ' : '✓ '}</span>
          <span {...factAttrs('supervision.debt_minutes', debt)}>
            {debt ? `${factWords('supervision.debt_minutes', debt)} waits for you to read` : 'What waits for you to read could not be added up'}
          </span>
          {saved == null ? ' · your weekly reading time: not set, so no fix waits for it' : ` · your weekly reading time: ${budgetWords(saved)}${over ? ', so fixes likely to need you wait' : ''}`}
        </span>
        <Btn kind="open" size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid="attention-budget-open">
          Set your weekly reading time
        </Btn>
      </p>
      <Drawer open={open} onClose={() => setOpen(false)} title="Your weekly reading time" ariaLabel="Your weekly reading time">
        <HelpNote className="mb-2 text-xs text-fg-secondary" lead="How many minutes a week can you read fixes that need you?" label="What this changes">
          While what waits for you is more than that, a fix Mushi Mushi would start on its own that is likely to need you waits. Your own Fix it, and fixes unlikely to need you, never wait.
        </HelpNote>
        {debtPartsWords(attention) ? <p className="mb-2 text-xs text-fg-secondary">Waiting now: {debtPartsWords(attention)}.</p> : null}
        {attention.record ? <p className="mb-2 text-xs text-fg-secondary">This app: {attention.record.basis}.</p> : null}
        <div className="flex flex-wrap items-end gap-3">
          <Input
            label="Minutes a week"
            type="number"
            inputMode="numeric"
            min={MIN}
            max={MAX}
            value={value}
            onChange={(e) => setValue(e.target.value)}
            error={value.trim() !== '' && minutes == null ? `Whole minutes from ${MIN} to ${MAX}` : undefined}
            containerClassName="w-48 max-w-full"
            data-testid="attention-budget-input"
          />
          {minutes != null ? <span className="pb-2 text-xs text-fg-secondary" data-testid="attention-budget-words">{budgetWords(minutes)}</span> : null}
          <Btn kind="save" size="sm" loading={busy} disabled={minutes == null} onClick={() => void put(minutes)} data-testid="attention-budget-save">
            Save
          </Btn>
          {saved != null ? (
            <Btn kind="quiet" size="sm" disabled={busy} onClick={() => void put(null)} data-testid="attention-budget-clear">
              Clear it
            </Btn>
          ) : null}
        </div>
        {message ? (
          <p className="mt-1 text-xs text-fg-secondary" role="status">
            {message}
          </p>
        ) : null}
      </Drawer>
    </section>
  )
}
