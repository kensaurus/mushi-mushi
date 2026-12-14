/**
 * FILE: apps/admin/src/components/rewards/tabs/RetentionAnalyticsTab.tsx
 * PURPOSE: The Rewards Retention analytics tab.
 */

import { usePageData } from '../../../lib/usePageData'
import { Section, EmptyState } from '../../ui'
import { IconDashboard } from '../../icons'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { retentionLift, type RetentionData } from '../rewardsView'

export function RetentionAnalyticsTab() {
  const { data, loading, error } = usePageData<RetentionData>('/v1/admin/rewards/retention-impact')

  if (loading) return <TableSkeleton rows={3} />
  if (error) return <EmptyState title="Could not load retention data" description={String(error)} />

  // One rule for the number, its colour and the callout: a 0 base or a tiny cohort is
  // "Not enough data", never a percentage (2026-11-18: "+45708510%" over "Others median 0d").
  const lift = retentionLift(data)
  const top = data?.top_tier
  const rest = data?.all_others

  return (
    <Section title="Retention impact" icon={<IconDashboard />}>
      <p className="text-2xs text-fg-muted mb-4">
        Median days between first and last visit: testers who reached the top tier vs everyone else.
      </p>

      {!top || !rest ? (
        <EmptyState title="Not enough data" description={lift.kind === 'insufficient' ? lift.reason : 'Retention appears once testers earn points.'} />
      ) : (
        <div className="space-y-4" data-testid="rewards-retention">
          {/* One flat row in the card, not three bordered tiles inside it; a median that the
              lift can't use reads "—", not "0d" beside "Not enough data" (2026-11-19). */}
          <dl className="flex flex-wrap gap-x-8 gap-y-2" data-testid="rewards-retention-stats">
            {[
              {
                label: `${top.display_name} median`,
                value: top.count > 0 && top.median_retention_days >= 1 ? `${top.median_retention_days}d` : '—',
                hint: `Median active span for ${top.count} top-tier tester${top.count !== 1 ? 's' : ''}.`,
                tone: 'text-fg',
              },
              {
                label: 'Others median',
                value: rest.count > 0 && rest.median_retention_days >= 1 ? `${rest.median_retention_days}d` : '—',
                hint: `Median active span for the other ${rest.count} testers.`,
                tone: 'text-fg',
              },
              {
                label: 'Retention lift',
                value: lift.kind === 'lift' ? `${lift.pct > 0 ? '+' : ''}${lift.pct.toLocaleString()}%` : 'Not enough data',
                hint: lift.kind === 'insufficient' ? lift.reason : 'Top-tier median relative to the others median.',
                tone: lift.kind === 'lift' ? (lift.tone === 'ok' ? 'text-ok-foreground' : lift.tone === 'danger' ? 'text-danger-foreground' : 'text-warn-foreground') : 'text-fg-muted',
              },
            ].map((m) => (
              <div key={m.label} className="min-w-0" title={m.hint}>
                <dt className="text-2xs text-fg-muted">{m.label}</dt>
                <dd className={`text-lg font-semibold tabular-nums ${m.tone}`}>{m.value}</dd>
              </div>
            ))}
          </dl>

          {lift.kind === 'lift' && lift.strong && (
            <p className="text-xs text-fg-secondary">
              Top-tier testers stay <strong className="text-fg">{lift.pct.toLocaleString()}% longer</strong> than the others.
            </p>
          )}
          {lift.kind === 'lift' && lift.negative && (
            <div className="rounded-xl p-3 text-xs bg-warn-muted/50 text-warn-foreground border border-warn/25">
              Top contributors are retaining <strong>less</strong> than average. Consider adding
              recurring incentives or time-gated perks to retain power users after they hit the top tier.
            </div>
          )}

          <p className="text-2xs text-fg-faint">Recounted daily from each tester&apos;s first and last visit.</p>
        </div>
      )}
    </Section>
  )
}
