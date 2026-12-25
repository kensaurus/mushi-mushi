/**
 * FILE: apps/admin/src/components/billing/BillingPredictabilityControls.tsx
 * PURPOSE: The team's monthly spend cap: PUT /v1/admin/billing/spend-cap. The server keeps it on the
 *          team's subscription, whichever app sends it. (Where usage alerts go is per app: AppUsageRows.)
 */

import { useCallback, useState } from 'react'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { Btn, Input } from '../ui'

interface Props {
  projectId: string
  isSubscribed: boolean
  /** Annual plans have no overage, so a spend cap has nothing to cap. */
  noOverage?: boolean
  /** The cap in force. */
  spendCapUsd: number | null
  /** The plan's own cap, from the plan list; null when the plan is not in it. */
  planDefaultCapUsd: number | null
  /** Somebody who may look but not change reads the cap; there is no field to fill in. */
  readOnly?: boolean
  onSaved?: () => void
}

/** Where the banner's "Raise the cap" goes. */
export const SPEND_CAP_ID = 'spend-cap'

export function SpendCapControl({
  projectId,
  isSubscribed,
  noOverage = false,
  spendCapUsd,
  planDefaultCapUsd,
  readOnly = false,
  onSaved,
}: Props) {
  const toast = useToast()
  const saved = spendCapUsd != null ? String(spendCapUsd) : ''
  const [capInput, setCapInput] = useState(saved)
  const [savingCap, setSavingCap] = useState(false)

  const saveCap = useCallback(async () => {
    setSavingCap(true)
    const trimmed = capInput.trim()
    const capRaw =
      trimmed === '' ? null : Number(trimmed)
    if (capRaw !== null && (Number.isNaN(capRaw) || capRaw < 0 || capRaw > 100_000)) {
      toast.error('Invalid cap', 'Enter 0–100000 or leave blank to use plan default.')
      setSavingCap(false)
      return
    }
    const res = await apiFetch<{ spend_cap_usd: number | null }>(
      '/v1/admin/billing/spend-cap',
      {
        method: 'PUT',
        body: JSON.stringify({ project_id: projectId, spend_cap_usd: capRaw }),
      },
    )
    setSavingCap(false)
    if (!res.ok) {
      toast.error('Could not save cap', res.error?.message ?? 'Try again.')
      return
    }
    toast.success('Spend cap updated', capRaw == null ? 'Using plan default.' : `$${capRaw}/mo cap saved.`)
    onSaved?.()
  }, [capInput, projectId, toast, onSaved])

  return (
    <section aria-label="Spend cap" id={isSubscribed && !noOverage ? SPEND_CAP_ID : undefined} className="space-y-1.5">
      <h4 className="text-xs font-semibold text-fg">Spend cap</h4>
      {/* A cap only where extra use is billed (review 2026-12-18: Free saw a disabled cap field). */}
      {!isSubscribed || noOverage ? (
        <p className="text-xs text-fg-secondary" data-testid="no-spend-cap">
          {noOverage
            ? 'Annual plans have no extra charges: diagnoses stop at the monthly allowance.'
            : 'Free is never charged for extra use: new diagnoses pause at the limit.'}
        </p>
      ) : (
        <>
          {readOnly ? (
            <p className="text-xs text-fg">Monthly spend cap (USD): {spendCapUsd != null ? `$${spendCapUsd}` : 'Plan default'}</p>
          ) : (
          <div className="flex items-end gap-2">
            <Input
              label="Monthly spend cap (USD)"
              helpId="billing.spend_cap"
              type="number"
              min={0}
              max={100000}
              step={1}
              containerClassName="w-52"
              value={capInput}
              onChange={(e) => setCapInput(e.target.value)}
              placeholder={planDefaultCapUsd != null ? String(planDefaultCapUsd) : 'Plan default'}
              disabled={savingCap}
            />
            <Btn kind="save" variant="ghost" size="sm" onClick={saveCap} loading={savingCap} disabled={capInput.trim() === saved}>
              Save cap
            </Btn>
          </div>
          )}
          <p className="text-xs text-fg-secondary text-pretty">
            {planDefaultCapUsd != null
              ? `Caps the whole team's extra charges. Plan default: $${planDefaultCapUsd} a month. Leave blank to reset.`
              : "Caps the whole team's extra charges. Leave blank for the plan's own cap."}
          </p>
        </>
      )}
    </section>
  )
}
