/**
 * FILE: apps/admin/src/components/report-detail/BreakdownCorrection.tsx
 * PURPOSE: "Not how it broke?" (ADR 0133 decision 5): a person picks the right plain label and
 *          says why in one line. The server (PATCH /v1/admin/reports/:id `breakdown`) keeps the
 *          person's label as the source, so no model or rule overwrites it, and keeps the change
 *          as a relabel. Those relabels are the labels the breakdown is calibrated against, so
 *          the control is one click and one line.
 *          "No experience impact" is not offered: it hides the strip, and with it this control.
 */
import { useState } from 'react'
import { Btn } from '../ui'
import { Input, SelectField } from '../ui/forms'
import { ConfirmDialog } from '../ConfirmDialog'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { humanizeApiError } from '../../lib/humanizeApiError'
import { EB_CODES, EB_LABEL, isEbCode, type EbCode } from '../../lib/experienceBreakdown'

/** The labels a person can pick: every breakdown but "No experience impact". */
const CORRECTION_CODES: readonly EbCode[] = EB_CODES.filter((c) => c !== 'none')
const CORRECTION_REASON_MAX = 200

interface Props {
  reportId: string
  current: string | null | undefined
  onChanged: () => void
}

export function BreakdownCorrection({ reportId, current, onChanged }: Props) {
  const toast = useToast()
  const [open, setOpen] = useState(false)
  const [code, setCode] = useState<EbCode | ''>('')
  const [reason, setReason] = useState('')
  const [busy, setBusy] = useState(false)

  const close = () => {
    setOpen(false)
    setCode('')
    setReason('')
  }
  const save = async () => {
    if (!isEbCode(code)) return
    setBusy(true)
    const res = await apiFetch(`/v1/admin/reports/${reportId}`, {
      method: 'PATCH',
      body: JSON.stringify({ breakdown: { primary: code, reason: reason.trim() || null } }),
    })
    setBusy(false)
    if (!res.ok) {
      toast.error('Not saved', humanizeApiError(res.error?.message ?? 'Request failed', res.error?.code)?.title ?? 'Try again in a moment.')
      return
    }
    close()
    toast.success('Saved', `Now “${EB_LABEL[code]}”. Mushi Mushi will not change it.`)
    onChanged()
  }

  return (
    <>
      <Btn kind="open" glyph="none" size="sm" variant="link" className="px-0! text-xs! font-normal! underline decoration-edge underline-offset-2" onClick={() => setOpen(true)} data-testid="fbs-correct">
        Not how it broke?
      </Btn>
      {open ? (
        <ConfirmDialog
          confirmKind="save"
          title="How did it break?"
          body="Pick what the person went through. Your answer stays, and it teaches Mushi Mushi which of its guesses were right."
          confirmLabel="Save"
          confirmDisabled={!isEbCode(code) || code === current}
          loading={busy}
          onCancel={close}
          onConfirm={() => void save()}
        >
          <div className="space-y-2">
            <SelectField
              label="It was"
              value={code}
              onChange={(e) => setCode(isEbCode(e.currentTarget.value) ? e.currentTarget.value : '')}
              data-testid="fbs-correct-code"
            >
              <option value="">Pick one</option>
              {CORRECTION_CODES.map((c) => (
                <option key={c} value={c} disabled={c === current}>
                  {EB_LABEL[c]}
                </option>
              ))}
            </SelectField>
            <Input
              label="Why (optional, one line)"
              value={reason}
              maxLength={CORRECTION_REASON_MAX}
              onChange={(e) => setReason(e.currentTarget.value)}
              data-testid="fbs-correct-reason"
            />
          </div>
        </ConfirmDialog>
      ) : null}
    </>
  )
}
