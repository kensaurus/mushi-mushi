/**
 * FILE: apps/admin/src/components/rewards/tabs/TierLadderTab.tsx
 * PURPOSE: The Rewards Tier ladder tab.
 */

import { useState, useCallback } from 'react'
import { apiFetch } from '../../../lib/supabase'
import { usePageData } from '../../../lib/usePageData'
import { useToast } from '../../../lib/toast'
import { Section, Badge, Btn, Input, EmptyState, ErrorAlert } from '../../ui'
import { IconRewards } from '../../icons'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { type RewardTier, TIER_BADGE } from './panelShared'

export function TierLadderTab({ canEdit }: { canEdit: boolean }) {
  const toast = useToast()
  const { data: tiers, loading, error, reload } = usePageData<RewardTier[]>(
    `/v1/admin/rewards/tiers`,
  )
  const [saving, setSaving] = useState(false)
  const [edited, setEdited] = useState<Record<string, Partial<RewardTier>>>({})

  const patch = (id: string, key: keyof RewardTier, value: unknown) => {
    setEdited((prev) => ({ ...prev, [id]: { ...prev[id], [key]: value } }))
  }

  const saveAll = useCallback(async () => {
    if (!canEdit) return
    setSaving(true)
    const payload = (tiers ?? []).map((t) => ({ ...t, ...(edited[t.id] ?? {}) }))
    const res = await apiFetch('/v1/admin/rewards/tiers', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    setSaving(false)
    if (res.ok) { toast.success('Tiers saved'); setEdited({}); reload() }
    else toast.error('Save failed')
  }, [tiers, edited, canEdit, reload, toast])

  if (loading) return <TableSkeleton rows={4} />
  if (error) return <ErrorAlert message={error} />

  const allTiers = (tiers ?? []).sort((a, b) => a.points_threshold - b.points_threshold)

  return (
    <div className="space-y-4">
      {!canEdit && (
        <div className="rounded-xl p-3 text-xs bg-warn-muted/50 text-warn-foreground border border-warn/25">
          Upgrade to Builder or higher to edit tier thresholds.
        </div>
      )}

      <Section
        title="Tier ladder"
        icon={<IconRewards />}
        action={
          canEdit ? (
            <Btn kind="save"
              variant="primary"
              size="sm"
              loading={saving}
              onClick={saveAll}
              disabled={Object.keys(edited).length === 0}
            >
              Save tiers
            </Btn>
          ) : undefined
        }
      >
        {allTiers.length === 0 ? (
          <EmptyState
            title="Using default tiers"
            description="Free → Explorer (100 pts) → Contributor (500 pts) → Champion (2 000 pts)"
          />
        ) : (
          // Flat rows, not cards in the section card; on a phone the badge and switch sit on
          // one line and the fields stack full width (2026-11-18: "Contr", "Champ", "200").
          <div className="divide-y divide-edge-subtle" data-testid="rewards-tier-rows">
            {allTiers.map((tier) => {
              const e = edited[tier.id] ?? {}
              const cur = { ...tier, ...e }
              const badgeCls = TIER_BADGE[tier.slug.toLowerCase()] ?? 'bg-surface-overlay text-fg-secondary'
              return (
                <div key={tier.id} className="py-3 first:pt-0 last:pb-0 flex flex-col gap-2 sm:flex-row sm:items-start sm:gap-3">
                  <div className="flex items-center justify-between gap-3 sm:w-36 sm:shrink-0 sm:flex-col sm:items-start">
                    <Badge className={`inline-flex items-center rounded-full px-2.5 py-1 text-2xs font-semibold capitalize ${badgeCls}`}>
                      {cur.display_name}
                    </Badge>
                    <label className="flex items-center gap-1.5 text-2xs text-fg-muted">
                      <input
                        type="checkbox"
                        checked={Boolean(cur.enabled)}
                        onChange={(ev) => patch(tier.id, 'enabled', ev.target.checked)}
                        disabled={!canEdit}
                        className="h-3.5 w-3.5 rounded border-edge text-brand focus:ring-brand/50"
                      />
                      Enabled
                    </label>
                  </div>
                  <div className="flex-1 grid grid-cols-1 gap-2.5 text-xs sm:grid-cols-3">
                    <Input
                      label="Points threshold"
                      id={`tier-${tier.id}-threshold`}
                      type="number"
                      value={String(cur.points_threshold)}
                      onChange={(ev) => patch(tier.id, 'points_threshold', parseInt(ev.target.value, 10))}
                      disabled={!canEdit}
                      // mushi-mushi-allowlist: threshold input sized to its digits (8 digits, never clipped)
                      className="min-w-[8ch]"
                    />
                    <Input
                      label="Display name"
                      id={`tier-${tier.id}-name`}
                      value={cur.display_name}
                      onChange={(ev) => patch(tier.id, 'display_name', ev.target.value)}
                      disabled={!canEdit}
                    />
                    {cur.monetary_reward_usd != null && (
                      <Input
                        label="Monetary reward (USD)"
                        id={`tier-${tier.id}-usd`}
                        type="number"
                        step="0.01"
                        value={String(cur.monetary_reward_usd)}
                        onChange={(ev) => patch(tier.id, 'monetary_reward_usd', parseFloat(ev.target.value))}
                        disabled={!canEdit}
                        // mushi-mushi-allowlist: threshold input sized to its digits (8 digits, never clipped)
                        className="min-w-[8ch]"
                      />
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </Section>
    </div>
  )
}
