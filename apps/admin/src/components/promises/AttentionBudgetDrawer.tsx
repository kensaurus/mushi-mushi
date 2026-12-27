/**
 * FILE: apps/admin/src/components/promises/AttentionBudgetDrawer.tsx
 * PURPOSE: The app owner sets their weekly reading time (owner's console audit, 2026-12-16): "minutes
 *          a week I can read fixes". Unset, nothing waits and this says so; set, a fix Mushi Mushi would
 *          start on its own that is likely to need them starts only while the week's new reading, plus
 *          it, fits in the part of the week for new fixes (ADR 0142, operators' feature attention_budget). What
 *          already waits is a pile with its own line, never compared with the week. The number is the owner's own: the field
 *          starts empty and nothing is suggested.
 *
 *          PUT /v1/admin/projects/:id/attention-budget { weeklyMinutes, backlogShare? } (owner only; null clears).
 *          Promises is a status page (IA rule 5), so the form lives in a drawer; the page shows the
 *          budget against the debt.
 */

import { saveSetting, type SettingMarks } from '../../lib/settingMarks'
import { SettingMarkChip } from '../settings/SettingMarkChip'
import { useVerifyItsYou } from '../security/VerifyItsYouDialog'
import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Btn } from '../ui'
import { Drawer } from '../Drawer'
import { Input } from '../ui/forms'
import { HelpNote } from '../ui/HelpNote'
import { apiFetch } from '../../lib/supabase'
import { agedOutWords, backlogPaceWords, budgetWords, debtPartsWords, minutesWords, type AttentionSummary } from '../../lib/attention'
import { FACTS, factAttrs, factWords, supervisionDebt, weekReading } from '../../lib/facts'
import { StackedShareBar, type ShareSegment } from '../charts/StackedShareBar'
import { Sign } from '../signal/Sign'

const MIN = 15
const MAX = 10_080

/** The owner's week as one bar: new fixes' reading, what is left for new ones, and the part kept for the pile. */
function weekSegments(w: NonNullable<AttentionSummary['week']>): ShareSegment[] {
  return [
    { key: 'used', label: 'New fixes, last 7 days', value: w.usedMinutes, barClass: 'bg-info', textClass: 'text-info', glyph: '●' },
    { key: 'left', label: 'Left for new ones', value: Math.max(0, w.leftMinutes), barClass: 'bg-ok', textClass: 'text-ok', glyph: '■' },
    { key: 'kept', label: 'Kept for what already waits', value: Math.max(0, w.budgetMinutes - w.forNewMinutes), barClass: 'bg-warn', textClass: 'text-warn', glyph: '▲' },
  ]
}

function parseMinutes(v: string): number | null {
  const n = Number(v.trim())
  return v.trim() !== '' && Number.isInteger(n) && n >= MIN && n <= MAX ? n : null
}

export function AttentionBudgetDrawer({ projectId, attention, onSaved, marks }: { projectId: string; attention: AttentionSummary; onSaved: () => void; marks?: SettingMarks | null }) {
  const proof = useVerifyItsYou()
  const [open, setOpen] = useState(false)
  const saved = attention.budgetMinutes
  const [value, setValue] = useState(saved == null ? '' : String(saved))
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const minutes = parseMinutes(value)
  // The share kept for the pile is asked for once a time is set; until then the server's default holds.
  const savedPercent = attention.week ? Math.round(attention.week.backlogShare * 100) : null
  const [kept, setKept] = useState(savedPercent == null ? '' : String(savedPercent))
  const keptPercent = /^\d{1,3}$/.test(kept.trim()) && Number(kept) <= 100 ? Number(kept) : null
  const newShare = savedPercent != null && keptPercent != null && keptPercent !== savedPercent ? keptPercent / 100 : null
  const debt = supervisionDebt(attention)
  const put = async (weeklyMinutes: number | null) => {
    if (busy) return
    setBusy(true)
    setMessage(null)
    const body = { weeklyMinutes, ...(newShare == null || weeklyMinutes == null ? {} : { backlogShare: newShare }) }
    const change = weeklyMinutes == null ? 'Weekly reading time: cleared' : `Weekly reading time: ${budgetWords(weeklyMinutes)}${newShare == null ? '' : `, ${Math.round(newShare * 100)}% kept for what already waits`}`
    const res = await saveSetting(proof.ask, change, () => apiFetch(`/v1/admin/projects/${projectId}/attention-budget`, { method: 'PUT', body: JSON.stringify(body) }))
    setBusy(false)
    if (!res) return
    if (!res.ok) {
      setMessage(res.error?.message ?? 'Your weekly reading time was not saved.')
      return
    }
    setMessage('Saved.')
    onSaved()
  }
  const week = weekReading(attention)
  const backlogNotes = [backlogPaceWords(attention), agedOutWords(attention, { withTime: true })].filter((w): w is string => w != null)
  return (
    <section id="attention" aria-label="Your weekly reading time" className="layout-section space-y-2" data-testid="attention-budget">
      {/* Two numbers, never one against the other: the week's new reading, and the pile (ADR 0142). */}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-fg">
        <p data-testid="attention-budget-line">
          {saved == null ? (
            <span className="font-medium text-warn-foreground">
              <Sign char="◷" />{' '}Your weekly reading time is not set, so no fix waits for it
            </span>
          ) : (
            <>
              <span className="font-medium">{FACTS['supervision.week_minutes'].name}: </span>
              <span {...factAttrs('supervision.week_minutes', week)}>{week ? factWords('supervision.week_minutes', week) : 'could not be added up'}</span>
              {attention.gateOn ? null : `. You set ${budgetWords(saved)}, and no fix on this app waits for it yet`}
            </>
          )}
        </p>
        <Btn kind="open" size="sm" variant="ghost" onClick={() => setOpen(true)} data-testid="attention-budget-open">
          {saved == null ? 'Set your weekly reading time' : 'Change your weekly reading time'}
        </Btn>
        {saved == null ? null : <SettingMarkChip marks={marks} keys={['attention_budget', 'backlog_share']} />}
        {proof.dialog}
      </div>
      {attention.week ? <StackedShareBar className="max-w-xl" segments={weekSegments(attention.week)} ariaLabel={`Your ${minutesWords(attention.week.budgetMinutes)} a week, in minutes`} /> : null}
      <p className="text-sm text-fg" data-testid="attention-backlog-line">
        <span className="font-medium">{FACTS['supervision.debt_minutes'].name}: </span>
        <span {...factAttrs('supervision.debt_minutes', debt)}>{debt ? factWords('supervision.debt_minutes', debt) : 'could not be added up'}</span>
        {backlogNotes.map((w) => ` · ${w}`).join('')}
        {debt && debt.value > 0 ? (
          <>
            {' · '}
            <Link to="/sign-offs" className="text-link hover:underline">
              Open Changes to read
            </Link>
          </>
        ) : null}
      </p>
      <Drawer padded open={open} onClose={() => setOpen(false)} title="Your weekly reading time" ariaLabel="Your weekly reading time">
        <HelpNote className="mb-2 text-xs text-fg-secondary" lead="How many minutes a week can you read fixes that need you?" label="What this changes">
          Mushi Mushi adds up the fixes it started in the last 7 days that are likely to need you. When they fill your time for new fixes, the next one waits, and the most urgent goes first. Part of your time stays for what already waits. Your own Fix it, and fixes unlikely to need you, never wait.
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
          {savedPercent != null ? (
            <Input
              label="Percent kept for what already waits"
              type="number"
              inputMode="numeric"
              min={0}
              max={100}
              value={kept}
              onChange={(e) => setKept(e.target.value)}
              error={keptPercent == null ? 'Whole percent from 0 to 100' : undefined}
              containerClassName="w-64 max-w-full"
              data-testid="attention-budget-kept"
            />
          ) : null}
          <Btn kind="save" size="sm" loading={busy} disabled={minutes == null || (savedPercent != null && keptPercent == null)} onClick={() => void put(minutes)} data-testid="attention-budget-save">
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
