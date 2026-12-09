/**
 * FILE: apps/admin/src/components/report-detail/ReportCloseDialog.tsx
 * PURPOSE: The owner's ways to close one report, in one place: "It is fixed: close", "Not a code
 *          bug", "Happened once, not reproducible" and, on a security finding, "Accept the risk".
 *          The bug header's ⋯ menu (DeleteReportMenu) and the agent's decision menu
 *          (AgentVerdictChoices) both open this dialog. PATCH /v1/admin/reports/:id.
 *
 * Owner's live walk 2026-12-09:
 *   - F27: a report on an app with no fix destination offered no way to close it; its ⋯ held only
 *     "Delete report". Closing never depends on a fix destination or on fixes being allowed.
 *   - F1: "Happened once, not reproducible" (closed_reason `not_reproducible`): the reporter is told
 *     "We couldn't reproduce it. Reply if it happens again.", and a reply reopens it.
 *   - F14: an advisory with no patched version had nothing to upgrade to. "Accept the risk"
 *     (closed_reason `accepted_risk`, security findings only) needs a reason and a day to look
 *     again. Nobody is told. Mushi Mushi keeps the day with the report; nothing reopens it on that
 *     day by itself, and the dialog says so (ADR 0131 N4).
 */

import { useState } from 'react'
import { ConfirmDialog } from '../ConfirmDialog'
import { SelectField } from '../ui'
import { FixedHowField } from '../reports/FixedHowField'
import { CloseNoteField } from '../reports/CloseReasonSelect'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { CLOSE_NOTE_MAX, closeNoteField } from '../../lib/closeReasons'
import { closeResultLine, type CloseAnswer } from '../../lib/closeResult'
import { dayAfter } from '../../lib/securityCheckView'

export type ReportCloseKind = 'fixed' | 'not_a_bug' | 'not_reproducible' | 'accepted_risk'

export const REPORT_CLOSE_LABEL: Readonly<Record<ReportCloseKind, string>> = {
  fixed: 'It is fixed: close',
  not_a_bug: 'Not a code bug',
  not_reproducible: 'Happened once, not reproducible',
  accepted_risk: 'Accept the risk',
}

/** Security findings (server ACCEPTED_RISK_SOURCES): their risk can be accepted. */
const ACCEPTED_RISK_SOURCES: ReadonlySet<string> = new Set(['security_advisory', 'security_scan', 'security_check'])
const CLOSED: ReadonlySet<string> = new Set(['fixed', 'verified', 'resolved', 'dismissed'])

/** Days ahead for "Look again" (as the Security page's "Fix later"). */
export const LOOK_AGAIN_DAYS = [
  { days: 30, label: 'in 30 days' },
  { days: 90, label: 'in 90 days' },
  { days: 180, label: 'in 6 months' },
  { days: 365, label: 'in a year' },
] as const

/** The ways to close this report, or none when it is closed already. Nothing here asks for a fix destination. */
export function reportCloseKinds(report: { status: string | null | undefined; source?: string | null }): ReportCloseKind[] {
  if (!report.status || CLOSED.has(report.status)) return []
  const kinds: ReportCloseKind[] = ['fixed', 'not_reproducible']
  if (report.source && ACCEPTED_RISK_SOURCES.has(report.source)) kinds.push('accepted_risk')
  kinds.push('not_a_bug')
  return kinds
}

interface CloseInput {
  note: string
  fixedHow: string
  /** "Accept the risk": the day to look again (YYYY-MM-DD). */
  until: string | null
}

/** The PATCH body for one way to close. @internal Exported for tests. */
export function reportClosePatch(kind: ReportCloseKind, input: CloseInput): Record<string, string> {
  if (kind === 'fixed') {
    const how = input.fixedHow.trim()
    return { status: 'fixed', ...(how ? { fixed_how: how } : {}) }
  }
  if (kind === 'accepted_risk') {
    return { status: 'dismissed', closed_reason: 'accepted_risk', ...closeNoteField(input.note), ...(input.until ? { accepted_until: input.until } : {}) }
  }
  return { status: 'dismissed', closed_reason: kind === 'not_a_bug' ? 'working_as_intended' : 'not_reproducible', ...closeNoteField(input.note) }
}

const ASK: Readonly<Record<ReportCloseKind, { body: string; confirm: string; done: string }>> = {
  fixed: { body: 'Closes this bug as fixed and tells its reporter. Check your app first.', confirm: 'Close as fixed', done: 'Closed as fixed; its reporter is told.' },
  not_a_bug: {
    body: 'Closes it as config, an outage or expected behaviour. Its reporter is told “This is expected behaviour.”',
    confirm: 'Close it',
    done: 'Closed as not a code bug; its reporter is told.',
  },
  not_reproducible: {
    body: 'Closes it. Its reporter is told “We couldn’t reproduce it. Reply if it happens again.” A reply opens it again.',
    confirm: 'Close it',
    done: 'Closed as not reproducible; its reporter is told.',
  },
  accepted_risk: {
    body: 'Closes this finding without a fix, and nobody is told. The reason and the day to look again stay with the report. Mushi Mushi does not reopen it on that day by itself.',
    confirm: 'Accept the risk',
    done: 'Risk accepted; the finding is closed.',
  },
}

export function ReportCloseDialog({ reportId, kind, onCancel, onClosed }: { reportId: string; kind: ReportCloseKind; onCancel: () => void; onClosed: () => void }) {
  const toast = useToast()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState('')
  const [fixedHow, setFixedHow] = useState('')
  const [days, setDays] = useState<number>(90)
  const [refusal, setRefusal] = useState<string | null>(null)
  const accept = kind === 'accepted_risk'
  const why = note.trim()

  const close = async () => {
    setBusy(true)
    setRefusal(null)
    const body = reportClosePatch(kind, { note, fixedHow, until: accept ? dayAfter(days) : null })
    const res = await apiFetch<CloseAnswer>(`/v1/admin/reports/${encodeURIComponent(reportId)}`, { method: 'PATCH', body: JSON.stringify(body) })
    setBusy(false)
    if (!res.ok) {
      // ADR 0131 N3: what happened, and the dialog stays open with the words in it.
      setRefusal(res.error?.message ?? 'It was not closed. Try again in a minute.')
      return
    }
    toast.success(closeResultLine(ASK[kind].done, res.data))
    if (res.data?.warning) toast.error(res.data.warning)
    onClosed()
  }

  return (
    <ConfirmDialog
      confirmKind="send"
      title={REPORT_CLOSE_LABEL[kind]}
      body={ASK[kind].body}
      confirmLabel={ASK[kind].confirm}
      loading={busy}
      confirmDisabled={accept && !why}
      onCancel={onCancel}
      onConfirm={() => void close()}
    >
      {kind === 'fixed' ? <FixedHowField value={fixedHow} onChange={setFixedHow} /> : null}
      {kind === 'not_a_bug' || kind === 'not_reproducible' ? <CloseNoteField value={note} onChange={setNote} disabled={busy} /> : null}
      {accept ? (
        <div className="mt-3 space-y-2" data-testid="report-close-accept-risk">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-fg-secondary" htmlFor="accept-risk-why">
              Why you accept it
            </label>
            <input
              id="accept-risk-why"
              type="text"
              value={note}
              maxLength={CLOSE_NOTE_MAX}
              disabled={busy}
              onChange={(e) => setNote(e.currentTarget.value)}
              placeholder="No patched version; the affected call is never reached"
              className="w-full rounded-sm border border-edge-subtle bg-surface-raised px-2 py-1.5 text-sm text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/40"
              data-testid="report-close-accept-why"
              data-autofocus
            />
            <p className="text-xs text-fg-muted">Kept as a team note on the report.</p>
          </div>
          <SelectField label="Look again" value={String(days)} onChange={(e) => setDays(Number(e.currentTarget.value))} disabled={busy} data-testid="report-close-accept-days">
            {LOOK_AGAIN_DAYS.map((o) => (
              <option key={o.days} value={o.days}>{o.label}</option>
            ))}
          </SelectField>
        </div>
      ) : null}
      {refusal ? (
        <p role="alert" className="mt-2 text-xs text-danger" data-testid="report-close-refusal">
          Not closed: {refusal}
        </p>
      ) : null}
    </ConfirmDialog>
  )
}
