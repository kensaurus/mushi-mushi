/**
 * FILE: apps/admin/src/components/anti-gaming/WithheldRedemptionRow.tsx
 * PURPOSE: One gift-card request the anti-fraud checks paused (super-admin only): who, what, how long it
 *          has waited, and Approve or Deny, each asked twice.
 */

import { useState } from 'react'
import { consoleDate } from '../../lib/format'
import { plainApiError } from '../../lib/humanizeApiError'
import { apiFetch } from '../../lib/supabase'
import { useToast } from '../../lib/toast'
import { isE2eTestHandle, withheldWaitWords } from '../../lib/withheldRedemption'
import { ConfirmDialog } from '../ConfirmDialog'
import { Badge, Btn } from '../ui'

export interface WithheldRedemption {
  id: string
  tester_id: string
  kind: string
  points_spent: number
  face_value_usd: number | null
  requested_at: string
  mushi_testers?: { public_handle: string | null } | null
}

export function WithheldRedemptionRow({
  redemption,
  onAction,
}: {
  redemption: WithheldRedemption
  onAction: () => void
}) {
  const toast = useToast()
  const [acting, setActing] = useState<'approve' | 'deny' | null>(null)
  // Approve releases a real gift card; deny refunds the points. Both are
  // confirmed so a mis-click cannot pay out or reverse a payout.
  const [confirming, setConfirming] = useState<'approve' | 'deny' | null>(null)

  const act = async (action: 'approve' | 'deny') => {
    setActing(action)
    try {
      const res = await apiFetch(`/v1/admin/tester-redemptions/${redemption.id}/${action}`, { method: 'POST' })
      if (!res.ok) {
        toast.error(plainApiError(res.error, action === 'approve' ? 'Could not approve the redemption.' : 'Could not deny the redemption.'))
        return
      }
      toast.success(action === 'approve' ? 'Redemption approved' : 'Redemption denied, points refunded')
      onAction()
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Action failed')
    } finally {
      setActing(null)
      setConfirming(null)
    }
  }

  const handle = redemption.mushi_testers?.public_handle ?? 'unknown tester'
  const value = redemption.face_value_usd ? `$${redemption.face_value_usd} ` : ''

  return (
    <li className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-rule-subtle px-4 py-2">
      <div className="min-w-0 flex-1 basis-56 space-y-0.5">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium truncate">@{handle}</span>
          <Badge tone="warn">{redemption.kind.replace(/_/g, ' ')}</Badge>
          {redemption.face_value_usd && (
            <span className="text-xs text-fg-secondary">${redemption.face_value_usd} gift card</span>
          )}
          <span className="text-xs text-fg-muted">{redemption.points_spent.toLocaleString()} pts</span>
        </div>
        <p className="text-xs text-fg-muted" data-testid="withheld-redemption-age">
          Requested {consoleDate(redemption.requested_at)}
          {withheldWaitWords(redemption.requested_at) ? ` · ${withheldWaitWords(redemption.requested_at)}` : ''}
        </p>
        {isE2eTestHandle(redemption.mushi_testers?.public_handle) ? (
          // Walk r9 #45: not a live payout waiting on you today; the decision stays the operator's.
          <p className="text-xs text-fg-secondary" data-testid="withheld-redemption-test">
            The handle is the end-to-end test suite's, so this looks like a test account&apos;s request, not a person&apos;s.
          </p>
        ) : null}
      </div>
      <div className="flex gap-1.5 flex-shrink-0">
        <Btn kind="send" glyph="pay" size="sm" variant="primary" disabled={!!acting} onClick={() => setConfirming('approve')}>
          {acting === 'approve' ? '…' : 'Approve'}
        </Btn>
        <Btn kind="destructive" glyph="stop" size="sm" variant="ghost" disabled={!!acting} onClick={() => setConfirming('deny')}>
          {acting === 'deny' ? '…' : 'Deny'}
        </Btn>
      </div>
      {confirming && (
        <ConfirmDialog confirmKind={confirming === 'approve' ? 'send' : 'destructive'}
          title={confirming === 'approve' ? `Release this ${value}redemption?` : 'Deny this redemption?'}
          body={
            confirming === 'approve'
              ? `@${handle} will receive it. A gift card is ordered for real and cannot be taken back.`
              : `@${handle} gets their ${redemption.points_spent.toLocaleString()} points back and the redemption is cancelled.`
          }
          confirmLabel={confirming === 'approve' ? 'Release redemption' : 'Deny and refund'}
          tone={confirming === 'approve' ? 'default' : 'danger'}
          loading={acting === confirming}
          onConfirm={() => act(confirming)}
          onCancel={() => setConfirming(null)}
        />
      )}
    </li>
  )
}
