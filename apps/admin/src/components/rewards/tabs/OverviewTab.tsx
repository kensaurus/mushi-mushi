/**
 * FILE: apps/admin/src/components/rewards/tabs/OverviewTab.tsx
 * PURPOSE: The Rewards Overview tab.
 */

import { useState } from 'react'
import { useRealtimeReload } from '../../../lib/realtime'
import { usePageData } from '../../../lib/usePageData'
import { Section, Badge, EmptyState, ErrorAlert, RelativeTime } from '../../ui'
import { IconRewards, IconGauge } from '../../icons'
import { TableSkeleton } from '../../skeletons/TableSkeleton'
import { RewardsOverviewHighlights } from '../RewardsOverviewHighlights'
import { eventsInLast24h, groupActivityEvents, sortTiersByLadder, tierEmptyMessage } from '../overviewHelpers'
import { tierHoldersLabel } from '../rewardsView'
import { activityActionLabel, metadataPairs } from './activityMetadata'
import { type ActivityFeed, type RewardTier, TIER_BADGE } from './panelShared'

interface OverviewData {
  active_contributors_30d: number
  points_awarded_30d: number
  tier_distribution: Record<string, number>
  pending_payout_liability_usd: number
}

/** Feed groups shown before "Show all": no inner scroll box with a half-cut last row (2026-11-19). */
const FEED_PREVIEW = 5

export function OverviewTab({ projectId = null }: { projectId?: string | null } = {}) {
  const [feedAll, setFeedAll] = useState(false)
  const { data, loading, error, reload } = usePageData<OverviewData>(
    `/v1/admin/rewards/overview`,
  )
  // One "Updated" stamp per tab: the page status line carries it (2026-11-18: 2-3 per tab).
  const { data: feedData, reload: reloadFeed } = usePageData<ActivityFeed>(
    `/v1/admin/rewards/activity`,
  )
  const { data: tierList } = usePageData<RewardTier[]>('/v1/admin/rewards/tiers')

  useRealtimeReload(
    ['end_user_activity', 'end_user_points'],
    () => { reload(); reloadFeed() },
    { debounceMs: 2_000, projectId },
  )

  if (loading) return <TableSkeleton rows={3} />
  if (error) return <ErrorAlert message={error} />

  // Ladder order, not head count (2026-11-18: Explorer, Champion, Contributor).
  const tierEntries = sortTiersByLadder(Object.entries(data?.tier_distribution ?? {}), tierList)

  const totalHolders = tierEntries.reduce((sum, [, n]) => sum + n, 0)
  const pendingLiability = data?.pending_payout_liability_usd ?? 0
  // The server's feed can reach past a day; the section promises the last 24 h.
  const recentEvents = eventsInLast24h(feedData?.events ?? [])
  const recentGroups = groupActivityEvents(recentEvents)

  return (
    <div className="space-y-4">
      {/* First: who earns most, what you owe, and what testers are working on. */}
      <RewardsOverviewHighlights pendingPayoutUsd={pendingLiability} projectId={projectId} />

      <Section title="Tier distribution" icon={<IconRewards />}>
        {tierEntries.length > 0 && (
          // Scope said, so it never reads as the 30-day tester count above it.
          <p className="mb-2 text-2xs text-fg-muted" data-testid="rewards-tier-scope">{tierHoldersLabel(totalHolders)}</p>
        )}
        {tierEntries.length === 0 ? (
          <EmptyState {...tierEmptyMessage(data?.active_contributors_30d ?? 0)} />
        ) : (
          <div className="space-y-2">
            {tierEntries.map(([slug, count]) => {
              const pct = totalHolders > 0 ? Math.round((count / totalHolders) * 100) : 0
              const badgeCls = TIER_BADGE[slug.toLowerCase()] ?? 'bg-surface-overlay text-fg-secondary'
              return (
                <div key={slug} className="flex items-center gap-3">
                  <Badge className={`inline-flex items-center rounded-full px-2 py-0.5 text-2xs font-semibold capitalize shrink-0 w-28 ${badgeCls}`}>
                    {slug}
                  </Badge>
                  <div className="flex-1 min-w-0">
                    <div className="h-1.5 rounded-full bg-surface-overlay overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-[transform,opacity] ${TIER_BAR[slug.toLowerCase()] ?? 'bg-fg-faint'}`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>
                  </div>
                  <span className="text-xs text-fg-muted tabular-nums shrink-0 whitespace-nowrap text-right">
                    {count} ({pct}%)
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </Section>


      {/* ── Debug: 24h activity feed ── */}
      {/* Every app in the team: the open app's rewards switch does not scope this feed. */}
      <Section title="Activity feed · all apps · last 24 h" icon={<IconGauge />}>
        {/* One inline strip (2026-11-18): four grey boxes sat inside this card. */}
        {feedData && (
          <p className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted" data-testid="rewards-feed-strip">
            <span className="whitespace-nowrap"><span className="font-semibold tabular-nums text-fg">{feedData.stats_24h.total}</span> events</span>
            <span className="whitespace-nowrap"><span className="font-semibold tabular-nums text-fg">{feedData.stats_24h.accepted}</span> accepted</span>
            <span className={`whitespace-nowrap ${feedData.stats_24h.rejected > 0 ? 'text-danger-foreground' : ''}`}>
              <span className={`font-semibold tabular-nums ${feedData.stats_24h.rejected > 0 ? '' : 'text-fg'}`}>{feedData.stats_24h.rejected}</span> rejected
              {feedData.stats_24h.rejection_rate_pct > 0 ? ` (${feedData.stats_24h.rejection_rate_pct}%)` : ''}
            </span>
            <span className="whitespace-nowrap"><span className="font-semibold tabular-nums text-fg">+{feedData.stats_24h.points_awarded.toLocaleString()}</span> pts</span>
          </p>
        )}

        {feedData && feedData.stats_24h.top_actions.length > 0 && (
          <div className="mb-3 flex flex-wrap gap-1.5">
            {feedData.stats_24h.top_actions.map(({ action, count }) => (
              <Badge tone="neutral" key={action} title={action}>
                <span className="text-fg">{activityActionLabel(action)}</span>
                <span className="text-fg-faint">×{count}</span>
              </Badge>
            ))}
          </div>
        )}

        {recentEvents.length === 0 ? (
          <EmptyState title="No events in last 24 hours" description="Activity events will appear here as SDK clients send data." />
        ) : (
          <>
          <div
            role="region"
            aria-label="Activity in the last 24 hours"
            className="divide-y divide-edge-subtle text-xs"
          >
            {/* Grouped by tester and action (2026-11-18: 32 "session minute +1" rows). */}
            {(feedAll ? recentGroups : recentGroups.slice(0, FEED_PREVIEW)).map((g) => {
              const ev = g.latest
              const rejected = !!g.rejectedReason
              return (
                <div key={g.key} className={`py-1.5 flex items-start gap-2 ${rejected ? 'opacity-50' : ''}`} data-testid="rewards-feed-group">
                  {/* A name, not a status: neutral (2026-11-19: green chips). */}
                  <span
                    className={`shrink-0 inline-flex items-center rounded-sm px-1.5 py-0.5 text-2xs mt-0.5 max-w-64 break-words bg-surface-overlay ${rejected ? 'text-fg-faint' : 'text-fg-secondary'}`}
                    title={g.action}
                  >
                    {activityActionLabel(g.action, ev.metadata)}
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-1.5 justify-between">
                      <span className="min-w-0 break-words text-fg-muted">
                        <span className="text-fg">{g.tester}</span>
                        {g.count > 1 && <span className="tabular-nums"> · {g.count} events</span>}
                      </span>
                      <div className="flex items-center gap-2 shrink-0">
                        {!rejected && (g.count > 1 || ev.points_awarded != null) && (
                          <span className="font-semibold text-ok-foreground tabular-nums">+{g.points}</span>
                        )}
                        {rejected && g.rejectedReason && (
                          // mushi-mushi-allowlist: intentional arbitrary layout (calc/fr/%/canvas)
                          <span className="text-fg-faint text-2xs truncate max-w-[100px]">{g.rejectedReason}</span>
                        )}
                        <span className="text-fg-faint text-2xs whitespace-nowrap">
                          <RelativeTime value={ev.created_at} />
                        </span>
                      </div>
                    </div>
                    {(() => {
                      const pairs = metadataPairs(ev.metadata)
                      if (pairs.length === 0) return null
                      return (
                        <div className="text-2xs text-fg-faint mt-0.5 truncate">
                          {g.count > 1 ? 'latest: ' : ''}
                          {pairs.map((pair, i) => (
                            <span key={pair.key}>
                              {i > 0 ? ' · ' : ''}
                              {pair.label}: <span className="font-mono">{pair.value}</span>
                            </span>
                          ))}
                        </div>
                      )
                    })()}
                  </div>
                </div>
              )
            })}
          </div>
          {recentGroups.length > FEED_PREVIEW && (
            <button
              type="button"
              className="mt-2 text-2xs text-accent-foreground underline underline-offset-2 hover:text-accent"
              aria-expanded={feedAll}
              onClick={() => setFeedAll((v) => !v)}
              data-testid="rewards-feed-toggle"
            >
              {feedAll ? 'Show fewer' : `Show all ${recentGroups.length}`}
            </button>
          )}
          </>
        )}
      </Section>
    </div>
  )
}

const TIER_BAR: Record<string, string> = {
  free:        'bg-fg-faint',
  explorer:    'bg-info',
  contributor: 'bg-brand',
  champion:    'bg-fg-secondary',
}
