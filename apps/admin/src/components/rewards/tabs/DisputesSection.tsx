/**
 * FILE: apps/admin/src/components/rewards/tabs/DisputesSection.tsx
 * PURPOSE: Disputes on the Rewards Settings tab.
 */

import { useState, useCallback } from 'react'
import { apiFetch } from '../../../lib/supabase'
import { usePageData } from '../../../lib/usePageData'
import { useToast } from '../../../lib/toast'
import { Section, Badge, Btn, ErrorAlert, RelativeTime, Tooltip } from '../../ui'
import { IconShield, IconCheck, IconClose } from '../../icons'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { CHIP_TONE, chipToneKeyOf } from '../../../lib/chipTone'
import { plainApiError } from '../../../lib/humanizeApiError'
import { useConfirmAction } from '../useConfirmAction'

interface DisputeRow {
  id: string
  end_user_id: string
  payout_id: string | null
  reason: string
  status: string
  resolution_notes: string | null
  opened_at: string
  resolved_at: string | null
  end_users: { external_user_id: string; display_name: string | null } | null
}

const DISPUTE_BADGE: Record<string, string> = {
  open:         CHIP_TONE.warn,
  under_review: CHIP_TONE.info,
  approved:     CHIP_TONE.ok,
  denied:       CHIP_TONE.danger,
  withdrawn:    'bg-surface-overlay text-fg-secondary',
}

export function DisputesSection({ canEdit = false }: { canEdit?: boolean } = {}) {
  const toast = useToast()
  const confirmDeny = useConfirmAction()
  const { data: disputes, loading, error, reload } = usePageData<DisputeRow[]>('/v1/admin/rewards/disputes')
  const [resolving, setResolving] = useState<string | null>(null)

  const resolve = useCallback(async (id: string, decision: 'approved' | 'denied') => {
    setResolving(id)
    const res = await apiFetch(`/v1/admin/rewards/disputes/${id}/resolve`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    })
    setResolving(null)
    if (res.ok) { toast.success(`Dispute ${decision}`); reload() }
    else toast.error(plainApiError(res.error, 'Could not resolve the dispute. Try again.'))
  }, [reload, toast])

  if (loading) return <TableSkeleton rows={2} />
  if (error) {
    return (
      <Section title="Disputes" icon={<IconShield />}>
        <ErrorAlert message={error} onRetry={reload} />
      </Section>
    )
  }

  if ((disputes ?? []).length === 0) return null

  return (
    <Section title="Disputes" icon={<IconShield />}>
      <p className="text-xs text-fg-secondary mb-3">
        Review flagged rewards. Denied disputes cancel associated pending payouts and remain on the ledger.
      </p>
      <div className="divide-y divide-edge-subtle text-xs">
        {(disputes ?? []).map((d) => (
          <div key={d.id} className="py-3">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="font-medium text-fg">
                    {d.end_users?.display_name ?? d.end_users?.external_user_id ?? d.end_user_id.slice(0, 8)}
                  </span>
                  <Badge tone={chipToneKeyOf(DISPUTE_BADGE[d.status])}>
                    {d.status}
                  </Badge>
                </div>
                <p className="text-xs text-fg-secondary mt-0.5 break-words">{d.reason}</p>
                {d.resolution_notes && (
                  <p className="text-xs text-fg-secondary mt-0.5">Resolution: {d.resolution_notes}</p>
                )}
                <p className="text-xs text-fg-secondary mt-0.5">
                  Opened <RelativeTime value={d.opened_at} />
                  {d.resolved_at && <> · Resolved <RelativeTime value={d.resolved_at} /></>}
                </p>
              </div>
              {canEdit && (d.status === 'open' || d.status === 'under_review') && (
                <div className="flex gap-1.5 shrink-0">
                  {/* Icon is suppressed while loading — Btn renders its spinner
                      in the leading slot and would otherwise show both. */}
                  <Tooltip content="Approve dispute">
                    <Btn kind="send" glyph="none"
                      variant="ghost"
                      size="sm"
                      className="px-2"
                      aria-label="Approve dispute"
                      loading={resolving === d.id}
                      onClick={() => resolve(d.id, 'approved')}
                    >
                      {resolving === d.id ? null : <IconCheck />}
                    </Btn>
                  </Tooltip>
                  <Tooltip content="Deny dispute">
                    <Btn kind="destructive" glyph="none"
                      variant="ghost"
                      size="sm"
                      className="px-2"
                      aria-label="Deny dispute"
                      loading={resolving === d.id}
                      // Deny cancels the linked pending payout: confirm first.
                      onClick={() => confirmDeny.ask({
                        title: 'Deny this dispute?',
                        body: 'Any pending payout linked to it is cancelled. The entry stays on the ledger.',
                        confirmLabel: 'Deny dispute',
                        run: () => resolve(d.id, 'denied'),
                      })}
                    >
                      {resolving === d.id ? null : <IconClose />}
                    </Btn>
                  </Tooltip>
                </div>
              )}
            </div>
          </div>
        ))}
      </div>
      {confirmDeny.dialog}
    </Section>
  )
}
